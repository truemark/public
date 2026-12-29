import {ListQueueTagsCommand, SQSClient} from '@aws-sdk/client-sqs';
import {getLogger} from '@nr1e/logging';
import {ConfiguredRetryStrategy} from '@smithy/util-retry';
import {SQS_CONFIGS} from '../alarm-configs/_index.mjs';
import {
  deleteExistingAlarms,
  fetchResourceTags,
  manageServiceAlarms,
} from '../alarm-configs/utils/index.mjs';
import type {Tag} from '../types/index.mjs';

const log = getLogger(['AutoAlarm', 'sqs-modules']);
const region = process.env.AWS_REGION;
const retryStrategy = new ConfiguredRetryStrategy(20);
const sqsClient: SQSClient = new SQSClient({
  region,
  retryStrategy,
});

const metricConfigs = SQS_CONFIGS;

export async function fetchSQSTags(queueUrl: string): Promise<Tag> {
  return fetchResourceTags('SQS', queueUrl, async () => {
    const command = new ListQueueTagsCommand({QueueUrl: queueUrl});
    const response = await sqsClient.send(command);
    return response.Tags || {};
  });
}

export async function manageSQSAlarms(
  queueName: string,
  tags: Tag,
): Promise<void> {
  await manageServiceAlarms({
    service: 'SQS',
    identifier: queueName,
    tags,
    configs: metricConfigs,
    dimensions: [{Name: 'QueueName', Value: queueName}],
  });
}

export async function manageInactiveSQSAlarms(queueUrl: string) {
  const queueName = extractQueueName(queueUrl);
  try {
    await deleteExistingAlarms('SQS', queueName, metricConfigs);
  } catch (e) {
    log.error('Error deleting SQS alarms', {
      function: 'manageInactiveSQSAlarms',
      err: e,
    });
    throw new Error(`Error deleting SQS alarms: ${e}`);
  }
}

function extractQueueName(queueUrl: string): string {
  if (!queueUrl) {
    log.error('Invalid queue URL: Queue name not found', {
      function: 'extractQueueName',
      queueUrl: queueUrl ? queueUrl : 'undefined',
    });
    throw new Error('Invalid queue URL: Queue name not found');
  }
  const parts = queueUrl.split('/');
  log.debug('Extracted queue name', {
    function: 'extractQueueName',
    queueUrl,
    parts: JSON.stringify(parts),
    queueName: parts.at(-1)!,
  });
  return parts.at(-1)!;
}

export async function parseSQSEventAndCreateAlarms(event: any): Promise<{
  queueUrl: string;
  eventType: string;
  tags: Record<string, string>;
} | void> {
  let queueUrl: string = '';
  let eventType: string = '';
  let tags: Record<string, string> = {};

  switch (event['detail-type']) {
    case 'AWS API Call via CloudTrail':
      switch (event.detail.eventName) {
        case 'CreateQueue': {
          queueUrl = event.detail.responseElements?.queueUrl;
          eventType = 'Create';
          log.info('Processing CreateQueue event', {
            function: 'parseSQSEventAndCreateAlarms',
            eventType: 'Create',
            queueUrl,
            requestId: event.detail.requestID,
          });

          /**
           * TODO: Hot fix to prevent work when a queue is created without autoalarm:enabled, true
           *  will be addressed in a more elegant way in future refactors.
           */
          const eventTags = event.detail.requestParameters?.tags;
          if (
            !eventTags ||
            !eventTags['autoalarm:enabled'] ||
            eventTags['autoalarm:enabled'] !== 'true'
          ) {
            log.warn(
              'sqs queue created without autoalarm:enabled tag, skipping alarm management',
              {
                function: 'parseSQSEventAndCreateAlarms',
                tags: event.detail.requestParameters,
              },
            );
            return; // Skip alarm management if tag is not present
          }
          if (queueUrl) {
            tags = await fetchSQSTags(queueUrl);
            log.info('Fetched tags for new SQS queue', {
              function: 'parseSQSEventAndCreateAlarms',
              queueUrl,
              tags: JSON.stringify(tags),
            });
          } else {
            log.error('QueueUrl not found in CreateQueue event', {
              function: 'parseSQSEventAndCreateAlarms',
              eventType: 'Create',
            });
            throw new Error('QueueUrl not found in CreateQueue event');
          }
          break;
        }

        case 'DeleteQueue':
          queueUrl = event.detail.requestParameters?.queueUrl;
          eventType = 'Delete';
          log.info('Processing DeleteQueue event', {
            function: 'parseSQSEventAndCreateAlarms',
            eventType: 'Delete',
            queueUrl,
            requestId: event.detail.requestID,
          });
          break;

        case 'TagQueue':
          eventType = 'TagChange';
          queueUrl = event.detail.requestParameters?.queueUrl;
          log.info('Processing TagQueue event', {
            function: 'parseSQSEventAndCreateAlarms',
            eventType: 'TagQueue',
            queueUrl,
            requestId: event.detail.requestID,
          });
          if (queueUrl) {
            tags = await fetchSQSTags(queueUrl);
            log.info('Fetched tags for new SQS queue', {
              function: 'parseSQSEventAndCreateAlarms',
              queueUrl,
              tags: JSON.stringify(tags),
            });
          } else {
            log.error('QueueUrl not found in TagQueue event', {
              function: 'parseSQSEventAndCreateAlarms',
              eventType: 'TagQueue',
            });
            throw new Error('Queue not found in TagQueue event');
          }
          break;

        case 'UntagQueue':
          eventType = 'TagChange';
          queueUrl = event.detail.requestParameters?.queueUrl;
          log.info('Processing UntagQueue event', {
            function: 'parseSQSEventAndCreateAlarms',
            eventType: 'UntagQueue',
            queueUrl,
          });
          if (queueUrl) {
            tags = await fetchSQSTags(queueUrl);
            log.info('Fetched tags for new SQS queue', {
              function: 'parseSQSEventAndCreateAlarms',
              queueUrl,
              tags: JSON.stringify(tags),
            });
          } else {
            log.error('QueueUrl not found in TagQueue event', {
              function: 'parseSQSEventAndCreateAlarms',
              eventType: 'UnTagQueue',
            });
            throw new Error('Queue not found in TagQueue event');
          }
          break;

        default:
          log.error('Unexpected CloudTrail event type', {
            function: 'parseSQSEventAndCreateAlarms',
            eventName: event.detail.eventName,
            requestId: event.detail.requestID,
          });
          throw new Error('Unexpected CloudTrail event type');
      }
      break;

    default:
      log.error('Unexpected event type', {
        function: 'parseSQSEventAndCreateAlarms',
        'detail-type': event['detail-type'],
      });
      throw new Error('Unexpected event type');
  }

  const queueName = extractQueueName(queueUrl);
  if (!queueName) {
    log.error('Extracted queue name is empty', {
      function: 'parseSQSEventAndCreateAlarms',
      queueUrl,
    });
    throw new Error('Extracted queue name is empty');
  }

  log.info('Finished processing SQS event', {
    function: 'parseSQSEventAndCreateAlarms',
    queueUrl,
    eventType,
  });

  if (queueUrl && (eventType === 'Create' || eventType === 'TagChange')) {
    log.info('Starting to manage SQS alarms', {
      function: 'parseSQSEventAndCreateAlarms',
      queueUrl,
    });
    await manageSQSAlarms(queueName, tags);
  } else if (eventType === 'Delete') {
    log.info('Starting to manage inactive SQS alarms', {
      function: 'parseSQSEventAndCreateAlarms',
      queueUrl,
    });
    await manageInactiveSQSAlarms(queueUrl);
  }

  return {queueUrl, eventType, tags};
}
