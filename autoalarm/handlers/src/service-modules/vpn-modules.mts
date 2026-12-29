import {DescribeTagsCommand, EC2Client} from '@aws-sdk/client-ec2';
import {getLogger} from '@nr1e/logging';
import {ConfiguredRetryStrategy} from '@smithy/util-retry';
import {VPN_CONFIGS} from '../alarm-configs/_index.mjs';
import {
  deleteExistingAlarms,
  fetchResourceTags,
  manageServiceAlarms,
} from '../alarm-configs/utils/index.mjs';
import type {Tag} from '../types/index.mjs';

const log = getLogger(['AutoAlarm', 'vpn-modules']);
const region = process.env.AWS_REGION;
const retryStrategy = new ConfiguredRetryStrategy(20);
const ec2Client: EC2Client = new EC2Client({
  region: region,
  retryStrategy: retryStrategy,
});

const metricConfigs = VPN_CONFIGS;

export async function fetchVpnTags(
  vpnId: string,
): Promise<{[key: string]: string}> {
  return fetchResourceTags('VPN', vpnId, async () => {
    const response = await ec2Client.send(
      new DescribeTagsCommand({
        Filters: [{Name: 'resource-id', Values: [vpnId]}],
      }),
    );

    const tags: {[key: string]: string} = {};
    response.Tags?.forEach((tag) => {
      if (tag.Key && tag.Value) {
        tags[tag.Key] = tag.Value;
      }
    });

    return tags;
  });
}

export async function manageVpnAlarms(vpnId: string, tags: Tag): Promise<void> {
  await manageServiceAlarms({
    service: 'VPN',
    identifier: vpnId,
    tags,
    configs: metricConfigs,
    dimensions: [{Name: 'VpnId', Value: vpnId}],
  });
}

export async function manageInactiveVpnAlarms(vpnId: string): Promise<void> {
  try {
    await deleteExistingAlarms('VPN', vpnId, metricConfigs);
  } catch (e) {
    log.error('Error deleting VPN alarms', {
      function: 'manageInactiveVpnAlarms',
      err: e,
    });
    // Rethrow so the caller fails the record and SQS retries the deletion.
    // Returning here acknowledges the event and leaves the alarms behind.
    throw new Error(`Error deleting VPN alarms: ${e}`);
  }
}

export async function parseVpnEventAndCreateAlarms(event: any): Promise<{
  vpnId: string;
  eventType: string;
  tags: Record<string, string>;
}> {
  let vpnId: string = '';
  let eventType: string = '';
  let tags: Record<string, string> = {};

  switch (event['detail-type']) {
    case 'Tag Change on Resource':
      // resources[0] is a full ARN (arn:aws:ec2:...:vpn-connection/vpn-xxx);
      // extract the bare 'vpn-...' id to match the VpnId dimension and alarm names
      vpnId = event.resources[0]?.split('/').pop() || '';
      eventType = 'TagChange';
      tags = event.detail.tags || {};
      log.info('Processing Tag Change event', {
        function: 'parseVpnEventAndCreateAlarms',
        eventType: 'TagChange',
        vpnId,
        changedTags: JSON.stringify(event.detail['changed-tag-keys']),
      });
      break;

    case 'AWS API Call via CloudTrail':
      switch (event.detail.eventName) {
        case 'CreateVpnConnection':
          vpnId = event.detail.responseElements?.vpnConnection?.vpnConnectionId;
          eventType = 'Create';
          log.info('Processing CreateVpnConnection event', {
            function: 'parseVpnEventAndCreateAlarms',
            eventType: 'Create',
            vpnId,
            requestId: event.detail.requestID,
          });
          if (vpnId) {
            tags = await fetchVpnTags(vpnId);
            log.info('Fetched tags for new CreateVpnConnection event', {
              function: 'parseVpnEventAndCreateAlarms',
              vpnId,
              tags: JSON.stringify(tags),
            });
          } else {
            log.warn('vpnId not found in CreateVPNConnection event', {
              function: 'parseVpnEventAndCreateAlarms',
              eventType: 'Create',
            });
          }
          break;

        case 'DeleteVpnConnection':
          vpnId = event.detail.requestParameters?.vpnConnectionId;
          eventType = 'Delete';
          log.info('Processing DeleteVpnConnection event', {
            function: 'parseVpnEventAndCreateAlarms',
            eventType: 'Delete',
            vpnId,
            requestId: event.detail.requestID,
          });
          break;

        default:
          log.warn('Unexpected CloudTrail event type', {
            function: 'parseVpnEventAndCreateAlarms',
            eventName: event.detail.eventName,
            requestId: event.detail.requestID,
          });
      }
      break;

    default:
      log.warn('Unexpected event type', {
        function: 'parseVpnEventAndCreateAlarms',
        'detail-type': event['detail-type'],
      });
  }

  if (!vpnId) {
    log.error(
      'Could not resolve VPN identifier from event. Failing record to avoid managing alarms with an empty identifier',
      {function: 'parseVpnEventAndCreateAlarms', vpnId},
    );
    throw new Error(
      'Could not resolve VPN identifier from event. Cannot manage alarms with an empty identifier',
    );
  }

  log.info('Finished processing VPN event', {
    function: 'parseVpnEventAndCreateAlarms',
    vpnId,
    eventType,
  });

  if (vpnId && (eventType === 'Create' || eventType === 'TagChange')) {
    log.info('Starting to manage VPN alarms', {
      function: 'parseVpnEventAndCreateAlarms',
      vpnId,
    });
    await manageVpnAlarms(vpnId, tags);
  } else if (eventType === 'Delete') {
    log.info('Starting to manage inactive VPN alarms', {
      function: 'parseVpnEventAndCreateAlarms',
      vpnId,
    });
    await manageInactiveVpnAlarms(vpnId);
  }

  return {vpnId, eventType, tags};
}
