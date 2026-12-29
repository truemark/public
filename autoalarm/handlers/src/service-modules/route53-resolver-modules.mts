import {
  ListTagsForResourceCommand,
  Route53ResolverClient,
} from '@aws-sdk/client-route53resolver';
import {getLogger} from '@nr1e/logging';
import {ConfiguredRetryStrategy} from '@smithy/util-retry';
import {ROUTE53_RESOLVER_CONFIGS} from '../alarm-configs/_index.mjs';
import {
  deleteExistingAlarms,
  fetchResourceTags,
  manageServiceAlarms,
} from '../alarm-configs/utils/index.mjs';
import type {Tag} from '../types/index.mjs';

const log = getLogger(['AutoAlarm', 'route53-resolver-modules']);
const region = process.env.AWS_REGION;
const retryStrategy = new ConfiguredRetryStrategy(20);
const route53ResolverClient = new Route53ResolverClient({
  region,
  retryStrategy,
});

const metricConfigs = ROUTE53_RESOLVER_CONFIGS;

export async function fetchR53ResolverTags(endpointId: string): Promise<Tag> {
  return fetchResourceTags('R53R', endpointId, async () => {
    const command = new ListTagsForResourceCommand({
      ResourceArn: endpointId,
    });
    const response = await route53ResolverClient.send(command);
    const tags: Tag = {};

    response.Tags?.forEach((tag) => {
      if (tag.Key && tag.Value) {
        tags[tag.Key] = tag.Value;
      }
    });

    return tags;
  });
}

export async function manageR53ResolverAlarms(
  endpointId: string,
  tags: Tag,
): Promise<void> {
  await manageServiceAlarms({
    service: 'R53R',
    identifier: endpointId,
    tags,
    configs: metricConfigs,
    dimensions: [{Name: 'EndpointId', Value: endpointId}],
  });
}

export async function manageInactiveR53ResolverAlarms(endpointId: string) {
  try {
    await deleteExistingAlarms('R53R', endpointId, metricConfigs);
  } catch (e) {
    log.error('Error deleting R53R alarms', {
      function: 'manageInactiveR53ResolverAlarms',
      err: e,
    });
    throw new Error(`Error deleting R53R alarms: ${e}`);
  }
}

function extractR53ResolverNameFromArn(arn: string): string {
  const regex = /resolver-endpoint\/([^/]+)$/;
  const match = arn.match(regex);
  return match ? match[1] : '';
}

/**
 * Builds the full resolver endpoint ARN from a bare endpoint ID using the
 * region and account ID carried on the CloudTrail event detail. The
 * ListTagsForResource API requires an ARN, but CloudTrail events only carry
 * the bare 'rslvr-...' endpoint ID.
 */
function buildR53ResolverArn(event: any, endpointId: string): string {
  const eventRegion = event.detail?.awsRegion || event.region || region;
  const accountId = event.detail?.recipientAccountId || event.account || '';
  return `arn:aws:route53resolver:${eventRegion}:${accountId}:resolver-endpoint/${endpointId}`;
}

export async function parseR53ResolverEventAndCreateAlarms(
  event: any,
): Promise<{
  endpointId: string;
  eventType: string;
  tags: Record<string, string>;
}> {
  let endpointId: string = '';
  let eventType: string = '';
  let tags: Record<string, string> = {};

  switch (event['detail-type']) {
    case 'Tag Change on Resource':
      endpointId = event.resources[0];
      eventType = 'TagChange';
      tags = event.detail.tags || {};
      log.info('Processing Tag Change event', {
        function: 'parseR53ResolverEventAndCreateAlarms',
        eventType: 'TagChange',
        endpointId,
        changedTags: JSON.stringify(event.detail['changed-tag-keys']),
      });
      break;

    case 'AWS API Call via CloudTrail':
      switch (event.detail.eventName) {
        case 'CreateResolverEndpoint':
          endpointId = event.detail.responseElements?.resolverEndpoint?.id;
          eventType = 'Create';
          log.info('Processing CreateResolverEndpoint event', {
            function: 'parseR53ResolverEventAndCreateAlarms',
            eventType: 'Create',
            endpointId,
            requestId: event.detail.requestID,
          });
          if (endpointId) {
            // ListTagsForResource requires an ARN, but the CloudTrail event
            // only carries the bare endpoint ID. Build the ARN from the event.
            tags = await fetchR53ResolverTags(
              buildR53ResolverArn(event, endpointId),
            );
            log.info('Fetched tags for new Route 53 Resolver endpoint', {
              function: 'parseR53ResolverEventAndCreateAlarms',
              endpointId,
              tags: JSON.stringify(tags),
            });
          } else {
            log.warn('Endpoint ID not found in CreateResolverEndpoint event', {
              function: 'parseR53ResolverEventAndCreateAlarms',
              eventType: 'Create',
            });
          }
          break;

        case 'DeleteResolverEndpoint':
          endpointId = event.detail.requestParameters?.resolverEndpointId;
          eventType = 'Delete';
          log.info('Processing DeleteResolverEndpoint event', {
            function: 'parseR53ResolverEventAndCreateAlarms',
            eventType: 'Delete',
            endpointId,
            requestId: event.detail.requestID,
          });
          break;

        default:
          log.warn('Unexpected CloudTrail event type', {
            function: 'parseR53ResolverEventAndCreateAlarms',
            eventName: event.detail.eventName,
            requestId: event.detail.requestID,
          });
      }
      break;

    default:
      log.warn('Unexpected event type', {
        function: 'parseR53ResolverEventAndCreateAlarms',
        'detail-type': event['detail-type'],
      });
  }

  // Resolve the endpoint identifier. CloudTrail events carry a bare
  // 'rslvr-...' endpoint ID while Tag Change events carry the full ARN.
  const resolverName = endpointId?.startsWith('rslvr-')
    ? endpointId
    : extractR53ResolverNameFromArn(endpointId ?? '');
  if (!resolverName) {
    log.error(
      'Resolved Route 53 Resolver endpoint identifier is empty. Aborting to avoid acting on all R53R alarms.',
      {function: 'parseR53ResolverEventAndCreateAlarms', endpointId, eventType},
    );
    throw new Error(
      'Resolved Route 53 Resolver endpoint identifier is empty. Aborting to avoid acting on all R53R alarms.',
    );
  }

  log.info('Finished processing Route 53 Resolver event', {
    function: 'parseR53ResolverEventAndCreateAlarms',
    endpointId,
    eventType,
  });

  if (endpointId && (eventType === 'Create' || eventType === 'TagChange')) {
    log.info('Starting to manage Route 53 Resolver alarms', {
      function: 'parseR53ResolverEventAndCreateAlarms',
      endpointId,
    });
    await manageR53ResolverAlarms(resolverName, tags); // Use resolverName
  } else if (eventType === 'Delete') {
    log.info('Starting to manage inactive Route 53 Resolver alarms', {
      function: 'parseR53ResolverEventAndCreateAlarms',
      endpointId,
    });
    await manageInactiveR53ResolverAlarms(resolverName); // Use resolverName
  }

  return {endpointId, eventType, tags};
}
