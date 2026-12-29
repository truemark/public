import {
  DescribeTagsCommand,
  type DescribeTagsCommandOutput,
  ElasticLoadBalancingV2Client,
  LoadBalancerNotFoundException,
} from '@aws-sdk/client-elastic-load-balancing-v2';
import {getLogger} from '@nr1e/logging';
import {ConfiguredRetryStrategy} from '@smithy/util-retry';
import {ALB_CONFIGS} from '../alarm-configs/_index.mjs';
import {
  deleteExistingAlarms,
  fetchResourceTags,
  manageServiceAlarms,
} from '../alarm-configs/utils/index.mjs';
import type {LoadBalancerIdentifiers, Tag} from '../types/index.mjs';

const log = getLogger(['AutoAlarm', 'alb-modules']);
const region = process.env.AWS_REGION;
const retryStrategy = new ConfiguredRetryStrategy(20);
const elbClient: ElasticLoadBalancingV2Client =
  new ElasticLoadBalancingV2Client({
    region,
    retryStrategy,
  });

const metricConfigs = ALB_CONFIGS;

export async function fetchALBTags(loadBalancerArn: string): Promise<Tag> {
  return fetchResourceTags('ALB', loadBalancerArn, async () => {
    const command = new DescribeTagsCommand({
      ResourceArns: [loadBalancerArn],
    });
    let response: DescribeTagsCommandOutput;
    try {
      response = await elbClient.send(command);
    } catch (e) {
      // Deleted before its create event was processed. Retrying cannot
      // succeed, and no tags means any alarms it still has are removed.
      if (e instanceof LoadBalancerNotFoundException) {
        return {};
      }
      throw e;
    }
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

export async function manageALBAlarms(
  loadBalancerName: string,
  tags: Tag,
): Promise<void> {
  await manageServiceAlarms({
    service: 'ALB',
    identifier: loadBalancerName,
    tags,
    configs: metricConfigs,
    dimensions: [{Name: 'LoadBalancer', Value: loadBalancerName}],
  });
}

export async function manageInactiveALBAlarms(loadBalancerName: string) {
  try {
    await deleteExistingAlarms('ALB', loadBalancerName, metricConfigs);
  } catch (e) {
    log.error('Error deleting ALB alarms', {
      function: 'manageInactiveALBAlarms',
      err: e,
    });
    throw new Error(`Error deleting ALB alarms: ${e}`);
  }
}

function extractAlbNameFromArn(
  arn: string | undefined | null,
): LoadBalancerIdentifiers {
  // Classic ELB events carry a loadBalancerName instead of an ARN, so the
  // input may be undefined. Treat that as an unsupported load balancer.
  if (!arn) {
    return {
      LBType: null,
      LBName: null,
    };
  }
  const regex = /\/(app|net)\/(.*?\/[^/]+)$/;
  const match = arn.match(regex);
  if (!match)
    return {
      LBType: null,
      LBName: null,
    };
  // The CloudWatch AWS/ApplicationELB LoadBalancer dimension requires the
  // type prefix (e.g. 'app/my-alb/1234567890abcdef'), so keep it in the name.
  return {
    LBType: match[1] as 'app' | 'net',
    LBName: `${match[1]}/${match[2]}`,
  };
}

// TODO Fix the use of any
export async function parseALBEventAndCreateAlarms(event: any): Promise<{
  loadBalancerArn: string;
  eventType: string;
  tags: Record<string, string>;
} | void> {
  let loadBalancerArn: string = '';
  let eventType: string = '';
  let tags: Record<string, string> = {};

  switch (event['detail-type']) {
    case 'Tag Change on Resource':
      loadBalancerArn = event.resources[0];
      eventType = 'TagChange';
      tags = event.detail.tags || {};
      log.info('Processing Tag Change event', {
        function: 'parseALBEventAndCreateAlarms',
        eventType: 'TagChange',
        loadBalancerArn,
        changedTags: JSON.stringify(event.detail['changed-tag-keys']),
      });
      break;

    case 'AWS API Call via CloudTrail':
      switch (event.detail.eventName) {
        case 'CreateLoadBalancer':
          loadBalancerArn =
            event.detail.responseElements?.loadBalancers?.[0]?.loadBalancerArn;
          eventType = 'Create';
          log.info('Processing CreateLoadBalancer event', {
            function: 'parseALBEventAndCreateAlarms',
            eventType: 'Create',
            loadBalancerArn,
            requestId: event.detail.requestID,
          });
          if (!loadBalancerArn) {
            log.warn('LoadBalancerArn not found in CreateLoadBalancer event', {
              function: 'parseALBEventAndCreateAlarms',
              eventType: 'Create',
            });
          }
          break;

        case 'DeleteLoadBalancer':
          loadBalancerArn = event.detail.requestParameters?.loadBalancerArn;
          eventType = 'Delete';
          log.info('Processing DeleteLoadBalancer event', {
            function: 'parseALBEventAndCreateAlarms',
            eventType: 'Delete',
            loadBalancerArn,
            requestId: event.detail.requestID,
          });
          break;

        default:
          log.warn('Unexpected CloudTrail event type', {
            function: 'parseALBEventAndCreateAlarms',
            eventName: event.detail.eventName,
            requestId: event.detail.requestID,
          });
      }
      break;

    default:
      log.warn('Unexpected event type', {
        function: 'parseALBEventAndCreateAlarms',
        'detail-type': event['detail-type'],
      });
  }

  const loadBalancer = extractAlbNameFromArn(loadBalancerArn);
  if (loadBalancer.LBType === null || loadBalancer.LBName === null) {
    log.warn(
      'Unable to extract an application or network load balancer name from the event. ' +
        'This is likely a Classic or Gateway load balancer which AutoAlarm does not support. Skipping processing.',
      {
        function: 'parseALBEventAndCreateAlarms',
        loadBalancerArn,
        'Load Balancer Identifiers': loadBalancer,
      },
    );
    // return early to avoid processing unsupported load balancers
    return;
  }

  // TODO: we can use this conditional as an entry point to manage nlbs in the future as we build this out.
  /*
   *
   * gracefully logging a warning for now if a network load balancer has been tagged.
   */
  if (loadBalancer.LBType.includes('net')) {
    log.warn(
      'Network Load Balancer detected. Skipping processing. Network Load Balancer support is not yet available.',
      {
        function: 'parseALBEventAndCreateAlarms',
        loadBalancerArn,
        'Load Balancer Identifiers': loadBalancer,
      },
    );
    // return early to avoid processing network load balancers
    return;
  }

  // Looked up only now so a failed lookup cannot fail the record for a load
  // balancer type that is skipped above.
  if (eventType === 'Create') {
    tags = await fetchALBTags(loadBalancerArn);
  }

  log.info('starting to process ALB tags and alarm management', {
    function: 'parseALBEventAndCreateAlarms',
    loadBalancerArn,
    eventType,
  });

  if (
    loadBalancerArn &&
    (eventType === 'Create' || eventType === 'TagChange')
  ) {
    log.info('Starting to manage ALB alarms', {
      function: 'parseALBEventAndCreateAlarms',
      loadBalancerArn,
    });
    await manageALBAlarms(loadBalancer.LBName, tags);
  } else if (eventType === 'Delete') {
    log.info('Starting to manage inactive ALB alarms', {
      function: 'parseALBEventAndCreateAlarms',
      loadBalancerArn,
    });
    await manageInactiveALBAlarms(loadBalancer.LBName);
  }

  return {loadBalancerArn, eventType, tags};
}
