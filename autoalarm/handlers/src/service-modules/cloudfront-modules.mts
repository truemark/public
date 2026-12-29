import {
  CloudFrontClient,
  ListTagsForResourceCommand,
} from '@aws-sdk/client-cloudfront';
import {getLogger} from '@nr1e/logging';
import {ConfiguredRetryStrategy} from '@smithy/util-retry';
import {CLOUDFRONT_CONFIGS} from '../alarm-configs/_index.mjs';
import {
  deleteExistingAlarms,
  fetchResourceTags,
  manageServiceAlarms,
} from '../alarm-configs/utils/index.mjs';
import type {Tag} from '../types/index.mjs';

const log = getLogger(['AutoAlarm', 'cloudfront-modules']);
const region = process.env.AWS_REGION;
const retryStrategy = new ConfiguredRetryStrategy(20);
const cloudFrontClient: CloudFrontClient = new CloudFrontClient({
  region: region,
  retryStrategy: retryStrategy,
});

const metricConfigs = CLOUDFRONT_CONFIGS;

export async function fetchCloudFrontTags(
  distributionArn: string,
): Promise<Tag> {
  return fetchResourceTags('CloudFront', distributionArn, async () => {
    // Use the distributionArn directly as it's already an ARN
    const command = new ListTagsForResourceCommand({
      Resource: distributionArn,
    });
    const response = await cloudFrontClient.send(command);

    const tags: {[key: string]: string} = {};
    response.Tags?.Items?.forEach((tag) => {
      if (tag.Key && tag.Value) {
        tags[tag.Key] = tag.Value;
      }
    });

    return tags;
  });
}

export async function manageCloudFrontAlarms(
  distributionId: string,
  tags: Tag,
): Promise<void> {
  await manageServiceAlarms({
    service: 'CF',
    identifier: distributionId,
    tags,
    configs: metricConfigs,
    dimensions: [
      {Name: 'DistributionId', Value: distributionId},
      {Name: 'Region', Value: 'Global'},
    ],
  });
}

export async function manageInactiveCloudFrontAlarms(
  distributionId: string,
): Promise<void> {
  try {
    await deleteExistingAlarms('CF', distributionId, metricConfigs);
  } catch (e) {
    log.error('Error deleting CloudFront alarms', {
      function: 'manageInactiveCloudFrontAlarms',
      err: e,
    });
    // Rethrow so the caller fails the record and SQS retries the deletion.
    // Returning here acknowledges the event and leaves the alarms behind.
    throw new Error(`Error deleting CloudFront alarms: ${e}`);
  }
}

function extractDistributionIdFromArn(arn: string): string {
  const regex = /distribution\/([^/]+)$/;
  const match = arn.match(regex);
  return match ? match[1] : '';
}

export async function parseCloudFrontEventAndCreateAlarms(event: any): Promise<{
  distributionArn: string;
  eventType: string;
  tags: Record<string, string>;
}> {
  let distributionArn: string = '';
  let distributionId: string = '';
  let eventType: string = '';
  let tags: Record<string, string> = {};

  switch (event['detail-type']) {
    case 'Tag Change on Resource':
      distributionArn = event.resources[0];
      eventType = 'TagChange';
      tags = event.detail.tags || {};
      log.info('Processing Tag Change event', {
        function: 'parseCloudFrontEventAndCreateAlarms',
        eventType: 'TagChange',
        distributionArn,
        changedTags: JSON.stringify(event.detail['changed-tag-keys']),
      });
      break;

    case 'AWS API Call via CloudTrail':
      switch (event.detail.eventName) {
        case 'CreateDistribution':
          distributionArn = event.detail.responseElements?.distribution?.aRN;
          eventType = 'Create';
          log.info('Processing CreateDistribution event', {
            function: 'parseCloudFrontEventAndCreateAlarms',
            eventType: 'Create',
            distributionArn,
            requestId: event.detail.requestID,
          });
          if (distributionArn) {
            tags = await fetchCloudFrontTags(distributionArn);
            log.info('Fetched tags for new CreateDistribution event', {
              function: 'parseCloudFrontEventAndCreateAlarms',
              distributionArn,
              tags: JSON.stringify(tags),
            });
          } else {
            log.warn('Distribution ARN not found in CreateDistribution event', {
              function: 'parseCloudFrontEventAndCreateAlarms',
              eventType: 'Create',
            });
          }
          break;

        case 'DeleteDistribution':
          // DeleteDistribution returns a 204 with no responseElements, so use
          // the distribution ID from the request parameters directly.
          distributionId = event.detail.requestParameters?.id;
          eventType = 'Delete';
          log.info('Processing DeleteDistribution event', {
            function: 'parseCloudFrontEventAndCreateAlarms',
            eventType: 'Delete',
            distributionId,
            requestId: event.detail.requestID,
          });
          break;

        default:
          log.warn('Unexpected CloudTrail event type', {
            function: 'parseCloudFrontEventAndCreateAlarms',
            eventName: event.detail.eventName,
            requestId: event.detail.requestID,
          });
      }
      break;

    default:
      log.warn('Unexpected event type', {
        function: 'parseCloudFrontEventAndCreateAlarms',
        'detail-type': event['detail-type'],
      });
  }

  // Extract the distribution ID from the ARN (Delete events set it directly
  // from the request parameters since the API response carries no ARN)
  if (!distributionId) {
    distributionId = extractDistributionIdFromArn(distributionArn ?? '');
  }
  if (!distributionId) {
    log.error(
      'Resolved CloudFront distribution ID is empty. Aborting alarm management.',
      {
        function: 'parseCloudFrontEventAndCreateAlarms',
        distributionArn,
        eventType,
      },
    );
    throw new Error(
      'Resolved CloudFront distribution ID is empty. Aborting alarm management.',
    );
  }

  log.info('Finished processing CloudFront event', {
    function: 'parseCloudFrontEventAndCreateAlarms',
    distributionArn,
    eventType,
  });

  if (
    distributionArn &&
    (eventType === 'Create' || eventType === 'TagChange')
  ) {
    log.info('Starting to manage CloudFront alarms', {
      function: 'parseCloudFrontEventAndCreateAlarms',
      distributionArn,
    });
    await manageCloudFrontAlarms(distributionId, tags); // Use distributionId
  } else if (eventType === 'Delete') {
    log.info('Starting to manage inactive CloudFront alarms', {
      function: 'parseCloudFrontEventAndCreateAlarms',
      distributionArn,
    });
    await manageInactiveCloudFrontAlarms(distributionId); // Use distributionId
  }

  return {distributionArn, eventType, tags};
}
