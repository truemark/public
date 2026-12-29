import {DescribeDBInstancesCommand, RDSClient} from '@aws-sdk/client-rds';
import {getLogger} from '@nr1e/logging';
import {ConfiguredRetryStrategy} from '@smithy/util-retry';
import {RDS_CONFIGS} from '../alarm-configs/_index.mjs';
import {
  deleteExistingAlarms,
  fetchResourceTags,
  findArnInEvent,
  manageServiceAlarms,
} from '../alarm-configs/utils/index.mjs';
import type {Tag} from '../types/index.mjs';

const log = getLogger(['AutoAlarm', 'rds-modules']);
const region = process.env.AWS_REGION;
const retryStrategy = new ConfiguredRetryStrategy(20);
const rdsClient: RDSClient = new RDSClient({
  region: region,
  retryStrategy: retryStrategy,
});

const metricConfigs = RDS_CONFIGS;

export async function fetchRDSTags(
  dbInstanceId: string,
): Promise<{[key: string]: string}> {
  return fetchResourceTags('RDS', dbInstanceId, async () => {
    const command = new DescribeDBInstancesCommand({
      DBInstanceIdentifier: dbInstanceId,
    });
    const response = await rdsClient.send(command);

    const tags: {[key: string]: string} = {};
    response.DBInstances?.[0]?.TagList?.forEach((tag) => {
      if (tag.Key && tag.Value) {
        tags[tag.Key] = tag.Value;
      }
    });

    return tags;
  });
}

async function checkAndManageRDSStatusAlarms(
  dbInstanceId: string,
  tags: Tag,
): Promise<void> {
  await manageServiceAlarms({
    service: 'RDS',
    identifier: dbInstanceId,
    tags,
    configs: metricConfigs,
    dimensions: [{Name: 'DBInstanceIdentifier', Value: dbInstanceId}],
  });
}

export async function manageInactiveRDSAlarms(
  dbInstanceId: string,
): Promise<void> {
  try {
    await deleteExistingAlarms('RDS', dbInstanceId, metricConfigs);
  } catch (e) {
    log.error('Error deleting RDS alarms', {
      function: 'manageInactiveRDSAlarms',
      err: e,
    });
    // Rethrow so the caller fails the record and SQS retries the deletion.
    // Returning here acknowledges the event and leaves the alarms behind.
    throw new Error(`Error deleting RDS alarms: ${e}`);
  }
}

// Function to extract dbInstanceId from ARN
function extractRDSInstanceIdFromArn(arn: string | null | undefined): string {
  log.debug('Attempting to extract dbInstanceId from ARN', {
    function: 'extractRDSInstanceIdFromArn',
    arn: arn ?? 'No ARN provided',
  });

  // Validate ARN input
  if (!arn) {
    log.error('No ARN provided', {function: 'extractRDSInstanceIdFromArn'});
    throw new Error('No ARN provided');
  }

  // Define regex to match dbInstanceId from ARN string
  const regex = /db[:/]([^:/]+)$/;

  // Nullish check to ensure that if match is null we don't throw type errors and gracefully fail over to an empty array
  const match = arn.match(regex) ?? [];

  // If match is found, return the extracted dbInstanceId
  if (match && match[1]) {
    const dbInstanceId = match[1];
    log.info('Extracted dbInstanceId from ARN', {
      function: 'extractRDSInstanceIdFromArn',
      arn,
      dbInstanceId,
    });
    return dbInstanceId;
  }

  log.debug(
    'No dbInstanceId found in ARN via regex matching. Attempting fallback logic',
    {function: 'extractRDSInstanceIdFromArn', arn},
  );

  /**
   * Fallback logic to extract dbInstanceId from ARN string
   */
  // Find the index of the db: substring in the ARN
  const startIndex = arn.indexOf('db:');

  // If the db: substring is not found, log an error and throw an exception
  if (startIndex === -1) {
    log.error('No dbInstanceId found in ARN', {
      function: 'extractRDSInstanceIdFromArn',
      arn,
    });
    throw new Error('ExtractRDSInstanceIdFromArn failed');
  }

  // Split the ARN string from the db: substring to the end of the string to get the instance id. Throw error with logging if it doesn't exist.
  const arnParts = arn.substring(startIndex).split(':');
  if (arnParts.length < 2) {
    log.error('Invalid ARN format', {
      function: 'extractRDSInstanceIdFromArn',
      arn,
    });
    throw new Error('Invalid ARN format');
  }

  const instanceIdFromArn = arnParts[1];

  // Make sure our isntance id is not empty or undefined. If it is, log an error and throw an exception.
  if (!instanceIdFromArn) {
    log.error('No dbInstanceId found in ARN using fallback logic', {
      function: 'extractRDSInstanceIdFromArn',
      arn,
    });
    throw new Error('ExtractRDSInstanceIdFromArn using fallback logic failed');
  }

  // log success with details and return the instance id
  log.info('Extracted dbInstanceId from ARN using fallback logic', {
    function: 'extractRDSInstanceIdFromArn',
    arn,
    dbInstanceId: instanceIdFromArn,
  });
  return instanceIdFromArn;
}

/**
 * Searches the provided object for the first occurrence of an RDS ARN.
 * Logs an error and returns an empty string if no valid RDS ARN can be found.
 */
function findRDSArn(eventObj: Record<string, any>): string {
  return findArnInEvent(eventObj, 'arn:aws:rds');
}

export async function parseRDSEventAndCreateAlarms(
  event: Record<string, any>,
): Promise<{
  dbInstanceId: string;
  dbInstanceArn: string;
  eventType: string;
  tags: Record<string, string>;
} | void> {
  let dbInstanceId: string = '';
  let dbInstanceArn: string | Error = '';
  let eventType: string = '';
  let tags: Record<string, string> = {};

  switch (event['detail-type']) {
    case 'Tag Change on Resource':
      dbInstanceArn = findRDSArn(event);
      if (!dbInstanceArn) {
        log.error('No RDS ARN found in event for tag change event', {
          function: 'extractRDSInstanceArnFromEvent',
          event,
        });
        throw new Error('No RDS ARN found in event');
      }
      dbInstanceId = extractRDSInstanceIdFromArn(dbInstanceArn);
      eventType = 'TagChange';
      tags = event.detail.tags || {};
      log.info('Processing Tag Change event', {
        function: 'parseRDSEventAndCreateAlarms',
        eventType: 'TagChange',
        dbInstanceId,
        changedTags: JSON.stringify(event.detail['changed-tag-keys']),
      });

      if (dbInstanceId) {
        tags = await fetchRDSTags(dbInstanceId);
        log.info('Fetched tags for new TagChange event', {
          function: 'parseRDSEventAndCreateAlarms',
          'DB Instance ID': dbInstanceId,
          tags: JSON.stringify(tags),
        });
      } else {
        log.error('dbInstanceId not found in AddTagsToResource event', {
          function: 'parseRDSEventAndCreateAlarms',
          eventType: 'TagChance',
        });
        throw new Error('dbInstanceId not found in AddTagsToResource event');
      }
      break;

    case 'AWS API Call via CloudTrail':
      switch (event.detail.eventName) {
        case 'CreateDBInstance':
          dbInstanceArn = findRDSArn(event);
          if (!dbInstanceArn) {
            log.error('No RDS ARN found in event for tag change event', {
              function: 'extractRDSInstanceArnFromEvent',
              event,
            });
            throw new Error(
              'No RDS ARN found in event for AWS API Call via CloudTrail event',
            );
          }
          dbInstanceId = extractRDSInstanceIdFromArn(dbInstanceArn);
          eventType = 'Create';
          log.info('Processing CreateDBInstance event', {
            function: 'parseRDSEventAndCreateAlarms',
            eventType: 'Create',
            dbInstanceId,
            requestId: event.detail.requestID,
          });
          if (dbInstanceId) {
            tags = await fetchRDSTags(dbInstanceId);
            log.info('Fetched tags for new CreateDBInstance event', {
              function: 'parseRDSEventAndCreateAlarms',
              dbInstanceId,
              tags: JSON.stringify(tags),
            });
          } else {
            log.error('dbInstanceId not found in CreateDBInstance event', {
              function: 'parseRDSEventAndCreateAlarms',
              eventType: 'Create',
            });
            throw new Error('dbInstanceId not found in CreateDBInstance event');
          }
          break;

        case 'DeleteDBInstance':
          dbInstanceArn = findRDSArn(event);
          if (!dbInstanceArn) {
            log.error('No RDS ARN found in event for tag change event', {
              function: 'extractRDSInstanceArnFromEvent',
              event,
            });
            throw new Error(
              'No RDS ARN found in event for AWS API Call via CloudTrail event',
            );
          }
          dbInstanceId = extractRDSInstanceIdFromArn(dbInstanceArn);
          eventType = 'Delete';
          log.info('Processing DeleteDBInstance event', {
            function: 'parseRDSEventAndCreateAlarms',
            eventType: 'Delete',
            dbInstanceId,
            requestId: event.detail.requestID,
          });
          break;

        default:
          log.error('Unexpected CloudTrail event type', {
            function: 'parseRDSEventAndCreateAlarms',
            eventName: event.detail.eventName,
            requestId: event.detail.requestID,
          });
          throw new Error('Unexpected CloudTrail event type');
      }
      break;

    default:
      log.error('Unexpected event type', {
        function: 'parseRDSEventAndCreateAlarms',
        'detail-type': event['detail-type'],
      });
      throw new Error('Unexpected event type');
  }

  if (!dbInstanceId) {
    log.error('dbInstanceId is empty', {
      function: 'parseRDSEventAndCreateAlarms',
      dbInstanceId,
    });
    throw new Error('dbInstanceId is empty');
  }

  log.info('Finished processing RDS event', {
    function: 'parseRDSEventAndCreateAlarms',
    dbInstanceId,
    eventType,
  });

  if (dbInstanceId && (eventType === 'Create' || eventType === 'TagChange')) {
    log.info('Starting to manage RDS alarms', {
      function: 'parseRDSEventAndCreateAlarms',
      dbInstanceId,
      tags: JSON.stringify(tags),
      'autoalarm:enabled': tags['autoalarm:enabled']
        ? tags['autoalarm:enabled']
        : 'autoalarm tag does not exist',
    });
    await checkAndManageRDSStatusAlarms(dbInstanceId, tags);
  } else if (eventType === 'Delete') {
    log.info('Starting to manage inactive RDS alarms', {
      function: 'parseRDSEventAndCreateAlarms',
      dbInstanceId,
    });
    await manageInactiveRDSAlarms(dbInstanceId);
  }

  return {dbInstanceArn, dbInstanceId, eventType, tags};
}
