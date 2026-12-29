import {
  DescribeTagsCommand,
  DescribeTargetGroupsCommand,
  type DescribeTargetGroupsCommandOutput,
  ElasticLoadBalancingV2Client,
  TargetGroupNotFoundException,
} from '@aws-sdk/client-elastic-load-balancing-v2';
import * as arnparser from '@aws-sdk/util-arn-parser';
import {getLogger} from '@nr1e/logging';
import {ConfiguredRetryStrategy} from '@smithy/util-retry';
import {TARGET_GROUP_CONFIGS} from '../alarm-configs/_index.mjs';
import {
  deleteExistingAlarms,
  fetchResourceTags,
  manageServiceAlarms,
} from '../alarm-configs/utils/index.mjs';
import type {Tag} from '../types/index.mjs';

const log = getLogger(['AutoAlarm', 'targetgroup-modules']);
const region = process.env.AWS_REGION;
const retryStrategy = new ConfiguredRetryStrategy(20);
const elbClient: ElasticLoadBalancingV2Client =
  new ElasticLoadBalancingV2Client({
    region,
    retryStrategy,
  });

const metricConfigs = TARGET_GROUP_CONFIGS;

export async function fetchTGTags(targetGroupArn: string): Promise<Tag> {
  return fetchResourceTags('TG', targetGroupArn, async () => {
    const command = new DescribeTagsCommand({
      ResourceArns: [targetGroupArn],
    });
    const response = await elbClient.send(command);
    const tags: Tag = {};

    response.TagDescriptions?.forEach((tagDescription) => {
      tagDescription.Tags?.forEach((tag) => {
        if (tag.Key && tag.Value) {
          tags[tag.Key] = tag.Value;
        }
      });
    });

    return tags;
  });
}

async function manageTGAlarms(
  targetGroupName: string,
  loadBalancerName: string | null,
  tags: Tag,
) {
  // A load balancer is required for all TG metrics. Preserve the original
  // ordering: the enabled check (which may delete alarms) runs first inside
  // manageServiceAlarms, and the missing-LB guard only skips alarm creation
  // when alarms are enabled.
  if (tags['autoalarm:enabled'] === 'true' && !loadBalancerName) {
    log.warn(
      'Load balancer name not found but required, skipping alarm creation',
      {
        function: 'manageTGAlarms',
        TargetGroupName: targetGroupName,
        LoadBalancerName: loadBalancerName,
      },
    );
    return;
  }

  await manageServiceAlarms({
    service: 'TG',
    identifier: targetGroupName,
    tags,
    configs: metricConfigs,
    dimensions: [
      {Name: 'TargetGroup', Value: targetGroupName},
      {Name: 'LoadBalancer', Value: loadBalancerName ?? ''},
    ],
  });
}

export async function manageInactiveTGAlarms(targetGroupName: string) {
  try {
    await deleteExistingAlarms('TG', targetGroupName, metricConfigs);
  } catch (e) {
    log.error('Error deleting target group alarms', {
      function: 'manageInactiveTGAlarms',
      err: e,
    });
    throw new Error(`Error deleting target group alarms: ${e}`);
  }
}

// TODO Fix the use of any
export async function parseTGEventAndCreateAlarms(event: any): Promise<{
  targetGroupArn: string;
  eventType: string;
  tags: Record<string, string>;
}> {
  let targetGroupArn: string = '';
  let eventType: string = '';
  let tags: Record<string, string> = {};

  switch (event['detail-type']) {
    case 'Tag Change on Resource':
      targetGroupArn = event.resources[0];
      eventType = 'Target Group TagChange';
      tags = event.detail.tags || {};
      log.info('Processing Tag Change event', {
        function: 'parseTGEventAndCreateAlarms',
        eventType,
        targetGroupArn,
        changedTags: JSON.stringify(event.detail['changed-tag-keys']),
      });
      break;

    case 'AWS API Call via CloudTrail':
      switch (event.detail.eventName) {
        case 'CreateTargetGroup':
          targetGroupArn =
            event.detail.responseElements?.targetGroups[0]?.targetGroupArn;
          eventType = 'Create';
          log.info('Processing CreateTargetGroup event', {
            function: 'parseTGEventAndCreateAlarms',
            eventType: 'Create',
            targetGroupArn,
            requestId: event.detail.requestID,
          });
          if (!targetGroupArn) {
            log.warn('TargetGroupArn not found in CreateTargetGroup event', {
              function: 'parseTGEventAndCreateAlarms',
              eventType: 'Create',
            });
          }
          break;

        case 'DeleteTargetGroup':
          targetGroupArn = event.detail.requestParameters?.targetGroupArn;
          eventType = 'Delete';
          log.info('Processing DeleteTargetGroup event', {
            function: 'parseTGEventAndCreateAlarms',
            eventType: 'Delete',
            targetGroupArn,
            requestId: event.detail.requestID,
          });
          break;

        default:
          log.warn('Unexpected CloudTrail event type', {
            function: 'parseTGEventAndCreateAlarms',
            eventName: event.detail.eventName,
            requestId: event.detail.requestID,
          });
      }
      break;

    default:
      log.warn('Unexpected event type', {
        function: 'parseTGEventAndCreateAlarms',
        'detail-type': event['detail-type'],
      });
  }

  // Failed CloudTrail events (e.g. AccessDenied on CreateTargetGroup) carry no
  // ARN in responseElements, and a failed DeleteTargetGroup carries none in
  // requestParameters, leaving targetGroupArn empty. Bail out before
  // arnparser.parse() would throw on the undefined/empty value and poison-pill
  // the record into the DLQ.
  if (!targetGroupArn) {
    log.warn(
      'No target group ARN resolved from event; skipping alarm management',
      {function: 'parseTGEventAndCreateAlarms', eventType},
    );
    return {targetGroupArn: '', eventType, tags};
  }

  /**
   * Extract the target group name from the ARN so we can use it to create or delete alarms as needed.
   */
  const tgArn = arnparser.parse(targetGroupArn);
  const targetGroupName = tgArn.resource;

  /**
   * Delete alarms if a TG is deleted
   */
  if (eventType === 'Delete') {
    log.info('Starting to manage inactive target group alarms', {
      function: 'parseTGEventAndCreateAlarms',
      targetGroupArn,
    });
    await manageInactiveTGAlarms(targetGroupName);
    return {targetGroupArn, eventType, tags};
  }

  /**
   * Defensively describe the target group to confirm it exists. If it doesn't, log an error then return early
   * Purposely not managing alarms for TGs that do not exist in the case that there is a genuine error, and we don't want to manage alarms that may exist and are needed.
   */
  let response: DescribeTargetGroupsCommandOutput;

  try {
    response = await elbClient.send(
      new DescribeTargetGroupsCommand({
        TargetGroupArns: [targetGroupArn],
      }),
    );
  } catch (e) {
    if (e instanceof TargetGroupNotFoundException) {
      log.warn(
        'Target group not found — likely deleted before this stale event was processed; skipping alarm management.',
        {function: 'parseTGEventAndCreateAlarms', targetGroupArn},
      );
      return {targetGroupArn, eventType, tags};
    }
    log.error('Error fetching target group.', {
      function: 'parseTGEventAndCreateAlarms',
      err: e,
      targetGroupArn,
    });
    // Rethrow so the record is retried instead of acknowledged with the
    // target group's alarms unmanaged.
    throw e;
  }

  // Looked up only after the check above, so a target group deleted before
  // its create event was processed is skipped instead of failing the record.
  if (eventType === 'Create') {
    tags = await fetchTGTags(targetGroupArn);
  }

  /**
   * initialize load balancer ARN var to be used to filter through TGs that do not have a load balancer associated with them.
   */
  let loadBalancerArn: string | undefined;

  if (response.TargetGroups && response.TargetGroups.length > 0) {
    const loadBalancerArns = response.TargetGroups[0].LoadBalancerArns;
    if (loadBalancerArns && loadBalancerArns.length > 0) {
      loadBalancerArn = loadBalancerArns[0];
    }
  }

  /**
   * Extract the load balancer name from the ARN so we can filter out TG that do not have a load balancer associated with them.
   */
  const lbArn = loadBalancerArn ? arnparser.parse(loadBalancerArn) : null;
  const loadBalancerName = lbArn
    ? lbArn.resource.replace('loadbalancer/', '')
    : null;

  /*
   * This Logs a warning while still allowing the program to finish running and address other workflows for eligible TGs
   */
  if (!loadBalancerArn) {
    log.warn(
      'Load balancer ARN not found. Target Group Alarms require an associated Load Balancer. No Alarms will be created.',
      {function: 'parseTGEventAndCreateAlarms', targetGroupArn},
    );
  }

  if (!targetGroupName) {
    log.error('Extracted target group name is empty', {
      function: 'parseTGEventAndCreateAlarms',
      targetGroupArn,
    });
    throw new Error('Extracted target group name is empty');
  }

  log.info('Finished processing target group event', {
    function: 'parseTGEventAndCreateAlarms',
    targetGroupArn,
    eventType,
  });

  /**
   * initialize alarm create/modification if a TG is created or a Tg tag is changed
   */
  if (
    targetGroupArn &&
    (eventType === 'Create' || eventType === 'Target Group TagChange')
  ) {
    log.info('Starting to manage target group alarms', {
      function: 'parseTGEventAndCreateAlarms',
      targetGroupArn,
    });
    await manageTGAlarms(targetGroupName, loadBalancerName, tags);
  }

  return {targetGroupArn, eventType, tags};
}
