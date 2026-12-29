import {ListTagsForResourceCommand, SFNClient} from '@aws-sdk/client-sfn';
import {getLogger} from '@nr1e/logging';
import {ConfiguredRetryStrategy} from '@smithy/util-retry';
import {STEP_FUNCTION_CONFIGS} from '../alarm-configs/_index.mjs';
import {
  deleteExistingAlarms,
  fetchResourceTags,
  manageServiceAlarms,
} from '../alarm-configs/utils/index.mjs';
import type {Tag} from '../types/index.mjs';

const log = getLogger(['AutoAlarm', 'step-function-modules']);
const region = process.env.AWS_REGION;
const retryStrategy = new ConfiguredRetryStrategy(20);
const sfnClient: SFNClient = new SFNClient({
  region: region,
  retryStrategy: retryStrategy,
});

const metricConfigs = STEP_FUNCTION_CONFIGS;

export async function fetchSFNTags(sfnArn: string): Promise<Tag> {
  return fetchResourceTags('SFN', sfnArn, async () => {
    const command = new ListTagsForResourceCommand({
      resourceArn: sfnArn,
    });
    const response = await sfnClient.send(command);
    const tags: Tag = {};

    response.tags?.forEach((tag) => {
      if (tag.key && tag.value) {
        tags[tag.key] = tag.value;
      }
    });

    return tags;
  });
}

async function checkAndManageSFNStatusAlarms(
  sfnArn: string,
  tags: Tag,
): Promise<void> {
  await manageServiceAlarms({
    service: 'SFN',
    identifier: sfnArn,
    tags,
    configs: metricConfigs,
    dimensions: [{Name: 'StateMachineArn', Value: sfnArn}],
  });
}

export async function manageInactiveSFNAlarms(sfnArn: string): Promise<void> {
  try {
    await deleteExistingAlarms('SFN', sfnArn, metricConfigs);
  } catch (e) {
    log.error('Error deleting SFN alarms', {
      function: 'manageInactiveSFNAlarms',
      err: e,
    });
    // Rethrow so the caller fails the record and SQS retries the deletion.
    // Returning here acknowledges the event and leaves the alarms behind.
    throw new Error(`Error deleting SFN alarms: ${e}`);
  }
}

export async function parseSFNEventAndCreateAlarms(
  event: Record<string, any>,
): Promise<{
  sfnArn: string;
  eventType: string;
  tags: Record<string, string>;
} | void> {
  let sfnArn: string = '';
  let eventType: string = '';
  let tags: Record<string, string> = {};

  switch (event['detail-type']) {
    case 'Tag Change on Resource':
      sfnArn = event.resources?.[0] ?? '';
      if (!sfnArn) {
        log.error('No SFN ARN found in event for tag change event', {
          function: 'parseSFNEventAndCreateAlarms',
          event,
        });
        throw new Error('No SFN ARN found in event');
      }
      eventType = 'TagChange';
      tags = event.detail.tags || {};
      log.info('Processing Tag Change event', {
        function: 'parseSFNEventAndCreateAlarms',
        eventType: 'TagChange',
        sfnArn,
        changedTags: JSON.stringify(event.detail['changed-tag-keys']),
      });

      if (sfnArn) {
        tags = await fetchSFNTags(sfnArn);
        log.info('Fetched tags for new TagChange event', {
          function: 'parseSFNEventAndCreateAlarms',
          sfnArn,
          tags: JSON.stringify(tags),
        });
      } else {
        log.error('SFN ARN not found in Tag Change event', {
          function: 'parseSFNEventAndCreateAlarms',
          eventType: 'TagChance',
        });
        throw new Error('SFN ARN not found in Tag Change event');
      }
      break;

    case 'AWS API Call via CloudTrail':
      switch (event.detail.eventName) {
        case 'CreateStateMachine':
          // Failed events (AccessDenied, etc.) have no responseElements — skip.
          if (event.detail.errorCode) {
            log.info('Skipping failed CreateStateMachine event', {
              function: 'parseSFNEventAndCreateAlarms',
              errorCode: event.detail.errorCode,
            });
            return;
          }
          // Read the ARN from the structured response rather than string-mining
          // the event, which can match service-integration ARNs (e.g.
          // 'arn:aws:states:::lambda:invoke') inside the state machine definition.
          sfnArn = event.detail.responseElements?.stateMachineArn ?? '';
          if (!sfnArn) {
            log.error(
              'No SFN ARN found in event for CreateStateMachine event',
              {function: 'parseSFNEventAndCreateAlarms', event},
            );
            throw new Error(
              'No SFN ARN found in event for AWS API Call via CloudTrail event',
            );
          }
          eventType = 'Create';
          log.info('Processing CreateStateMachine event', {
            function: 'parseSFNEventAndCreateAlarms',
            eventType: 'Create',
            sfnArn,
            requestId: event.detail.requestID,
          });
          tags = await fetchSFNTags(sfnArn);
          log.info('Fetched tags for new CreateStateMachine event', {
            function: 'parseSFNEventAndCreateAlarms',
            sfnArn,
            tags: JSON.stringify(tags),
          });
          break;

        case 'DeleteStateMachine':
          // Failed events have no requestParameters — skip.
          if (event.detail.errorCode) {
            log.info('Skipping failed DeleteStateMachine event', {
              function: 'parseSFNEventAndCreateAlarms',
              errorCode: event.detail.errorCode,
            });
            return;
          }
          sfnArn = event.detail.requestParameters?.stateMachineArn ?? '';
          if (!sfnArn) {
            log.error(
              'No SFN ARN found in event for DeleteStateMachine event',
              {function: 'parseSFNEventAndCreateAlarms', event},
            );
            throw new Error(
              'No SFN ARN found in event for AWS API Call via CloudTrail event',
            );
          }
          eventType = 'Delete';
          log.info('Processing DeleteStateMachine event', {
            function: 'parseSFNEventAndCreateAlarms',
            eventType: 'Delete',
            sfnArn,
            requestId: event.detail.requestID,
          });
          break;

        default:
          log.error('Unexpected CloudTrail event type', {
            function: 'parseSFNEventAndCreateAlarms',
            eventName: event.detail.eventName,
            requestId: event.detail.requestID,
          });
          throw new Error('Unexpected CloudTrail event type');
      }
      break;

    default:
      log.error('Unexpected event type', {
        function: 'parseSFNEventAndCreateAlarms',
        'detail-type': event['detail-type'],
      });
      throw new Error('Unexpected event type');
  }

  if (!sfnArn) {
    log.error('sfnArn is empty', {
      function: 'parseSFNEventAndCreateAlarms',
      sfnArn,
    });
    throw new Error('sfnArn is empty');
  }

  log.info('Finished processing SFN event', {
    function: 'parseSFNEventAndCreateAlarms',
    sfnArn,
    eventType,
  });

  if (sfnArn && (eventType === 'Create' || eventType === 'TagChange')) {
    log.info('Starting to manage SFN alarms', {
      function: 'parseSFNEventAndCreateAlarms',
      sfnArn,
      tags: JSON.stringify(tags),
      'autoalarm:enabled': tags['autoalarm:enabled']
        ? tags['autoalarm:enabled']
        : 'autoalarm tag does not exist',
    });
    await checkAndManageSFNStatusAlarms(sfnArn, tags);
  } else if (eventType === 'Delete') {
    log.info('Starting to manage inactive SFN alarms', {
      function: 'parseSFNEventAndCreateAlarms',
      sfnArn,
    });
    await manageInactiveSFNAlarms(sfnArn);
  }

  return {sfnArn, eventType, tags};
}
