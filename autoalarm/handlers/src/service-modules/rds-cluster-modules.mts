import {DescribeDBClustersCommand, RDSClient} from '@aws-sdk/client-rds';
import {getLogger} from '@nr1e/logging';
import {ConfiguredRetryStrategy} from '@smithy/util-retry';
import {RDS_CLUSTER_CONFIGS} from '../alarm-configs/_index.mjs';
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

const metricConfigs = RDS_CLUSTER_CONFIGS;

export async function fetchRDSClusterTags(
  dbClusterId: string,
): Promise<{[key: string]: string}> {
  return fetchResourceTags('RDSCluster', dbClusterId, async () => {
    const command = new DescribeDBClustersCommand({
      DBClusterIdentifier: dbClusterId,
    });
    const response = await rdsClient.send(command);

    const tags: {[key: string]: string} = {};
    response.DBClusters?.[0]?.TagList?.forEach((tag) => {
      if (tag.Key && tag.Value) {
        tags[tag.Key] = tag.Value;
      }
    });

    return tags;
  });
}

async function checkAndManageRDSClusterStatusAlarms(
  dbClusterId: string,
  tags: Tag,
): Promise<void> {
  // Cluster alarms are created under the 'RDSCluster' service name, so fetch
  // with that prefix and restrict deletion to this cluster's exact expected
  // alarm names. Fetching with 'RDS' previously matched member DB instance
  // alarms (the cluster id is a prefix of default instance ids like
  // 'mydb-instance-1') and deleted them.
  await manageServiceAlarms({
    service: 'RDSCluster',
    identifier: dbClusterId,
    tags,
    configs: metricConfigs,
    dimensions: [{Name: 'DBClusterIdentifier', Value: dbClusterId}],
  });
}

export async function manageInactiveRDSClusterAlarms(
  dbClusterId: string,
): Promise<void> {
  try {
    await deleteExistingAlarms('RDSCluster', dbClusterId, metricConfigs);
  } catch (e) {
    log.error('Error deleting RDS alarms', {
      function: 'manageInactiveRDSClusterAlarms',
      err: e,
    });
    // Rethrow so the caller fails the record and SQS retries the deletion.
    // Returning here acknowledges the event and leaves the alarms behind.
    throw new Error(`Error deleting RDS alarms: ${e}`);
  }
}

// Function to extract dbClusterId from ARN
function extractRDSClusterIdFromArn(arn: string): string {
  const regex = /cluster[:/]([^:/]+)$/;
  const match = arn.match(regex);

  // log the arn and the extracted dbClusterId
  log.info('Extracted dbClusterId from ARN', {
    function: 'extractRDSClusterIdFromArn',
    arn,
    dbClusterId: match ? match[1] : 'not found',
  });

  return match ? match[1] : '';
}

/**
 * Searches the provided object for the first occurrence of an RDS ARN.
 * Logs an error and returns an empty string if no valid RDS ARN can be found.
 */
function findRDSClusterArn(eventObj: Record<string, any>): string {
  return findArnInEvent(eventObj, 'arn:aws:rds');
}

// On occasion AWS will splice the arn with the resource ID. If this happens, we need to remap the arn from the resource ID.
async function getARNFromResourceId(arn: string) {
  // Only treat the ARN as a DBCluster resource-ID form when the final segment
  // looks like a real resource ID (e.g. 'cluster-ABCDE12345FGHIJ67890KLMNO1').
  // A cluster literally named 'cluster-prod' must be treated as a normal name ARN.
  if (!/:cluster:cluster-[A-Z0-9]{10,}$/.test(arn)) return arn;

  const resourceId = arn.split(':').at(-1); // grab the last index which is the resource ID

  log.warn(
    'ARN is malformed and uses resource ID. Attempting to map ARN from resource ID',
    {function: 'getARNFromResourceId', 'Received ARN': arn},
  );

  const command = new DescribeDBClustersCommand({
    Filters: [
      {
        Name: 'db-cluster-resource-id', // grab the last index which is the resource ID
        Values: [`${resourceId}`],
      },
    ],
  });

  try {
    const response = await rdsClient.send(command);
    // Check if any clusters were found
    if (response.DBClusters && response.DBClusters.length > 0) {
      // Return the ARN from the first matching cluster
      return response.DBClusters[0].DBClusterArn!;
    } else {
      log.info('No DB cluster found with the provided resource ID', {
        function: 'getARNFromResourceId',
        resourceId: arn,
        resourceID: arn.split(':').at(-1),
      });
      throw new Error(`No DB cluster found with resource ID: ${resourceId}`);
    }
  } catch (error) {
    log.error('Error fetching DB cluster ARN from resource ID', {
      function: 'getARNFromResourceId',
      err: error,
      resourceId,
    });
    throw error;
  }
}

export async function parseRDSClusterEventAndCreateAlarms(
  event: Record<string, any>,
): Promise<{
  dbClusterId: string;
  dbClusterArn: string;
  eventType: string;
  tags: Record<string, string>;
} | void> {
  let dbClusterId: string = '';
  let eventType: string = '';
  let tags: Record<string, string> = {};

  // get arn from event and remap ARN if arn is malformed and contains resource ID
  const eventArn = findRDSClusterArn(event);
  const dbClusterArn = await getARNFromResourceId(eventArn);

  switch (event['detail-type']) {
    case 'Tag Change on Resource':
      if (!dbClusterArn) {
        log.error('No RDS Cluster ARN found in event for tag change event', {
          function: 'parseRDSClusterEventAndCreateAlarms',
          event,
        });
        throw new Error('No RDS Cluster ARN found in event');
      }
      dbClusterId = extractRDSClusterIdFromArn(dbClusterArn);
      eventType = 'TagChange';
      tags = event.detail.tags || {};
      log.info('Processing Tag Change event', {
        function: 'parseRDSClusterEventAndCreateAlarms',
        eventType: 'TagChange',
        dbClusterId,
        changedTags: JSON.stringify(event.detail['changed-tag-keys']),
      });

      if (dbClusterId) {
        tags = await fetchRDSClusterTags(dbClusterId);
        log.info('Fetched tags for new TagChange event', {
          function: 'parseRDSClusterEventAndCreateAlarms',
          'DB Cluster ID': dbClusterId,
          tags: JSON.stringify(tags),
        });
      } else {
        log.error('dbClusterId not found in AddTagsToResource event', {
          function: 'parseRDSClusterEventAndCreateAlarms',
          eventType: 'TagChance',
        });
        throw new Error('dbClusterId not found in AddTagsToResource event');
      }
      break;

    case 'AWS API Call via CloudTrail':
      switch (event.detail.eventName) {
        case 'CreateDBCluster':
          if (!dbClusterArn) {
            log.error(
              'No RDS Cluster ARN found in event for tag change event',
              {function: 'parseRDSClusterEventAndCreateAlarms', event},
            );
            throw new Error(
              'No RDS Cluster ARN found in event for AWS API Call via CloudTrail event',
            );
          }
          dbClusterId = extractRDSClusterIdFromArn(dbClusterArn);
          eventType = 'Create';
          log.info('Processing CreateDBCluster event', {
            function: 'parseRDSClusterEventAndCreateAlarms',
            eventType: 'Create',
            dbClusterId,
            requestId: event.detail.requestID,
          });
          if (dbClusterId) {
            tags = await fetchRDSClusterTags(dbClusterId);
            log.info('Fetched tags for new CreateDBCluster event', {
              function: 'parseRDSClusterEventAndCreateAlarms',
              dbClusterId,
              tags: JSON.stringify(tags),
            });
          } else {
            log.error('dbClusterId not found in CreateDBCluster event', {
              function: 'parseRDSClusterEventAndCreateAlarms',
              eventType: 'Create',
            });
            throw new Error('dbClusterId not found in CreateDBCluster event');
          }
          break;

        case 'DeleteDBCluster':
          if (!dbClusterArn) {
            log.error(
              'No RDS Cluster ARN found in event DeleteDBCluster event',
              {function: 'parseRDSClusterEventAndCreateAlarms', event},
            );
            throw new Error(
              'No RDS Cluster ARN found in event for AWS API Call via CloudTrail event',
            );
          }
          dbClusterId = extractRDSClusterIdFromArn(dbClusterArn);
          eventType = 'Delete';
          log.info('Processing DeleteDBCluster event', {
            function: 'parseRDSClusterEventAndCreateAlarms',
            eventType: 'Delete',
            dbClusterId,
            requestId: event.detail.requestID,
          });
          break;

        default:
          log.error('Unexpected CloudTrail event type', {
            function: 'parseRDSClusterEventAndCreateAlarms',
            eventName: event.detail.eventName,
            requestId: event.detail.requestID,
          });
          throw new Error('Unexpected CloudTrail event type');
      }
      break;

    default:
      log.error('Unexpected event type', {
        function: 'parseRDSClusterEventAndCreateAlarms',
        'detail-type': event['detail-type'],
      });
      throw new Error('Unexpected event type');
  }

  if (!dbClusterId) {
    log.error('dbClusterId is empty', {
      function: 'parseRDSClusterEventAndCreateAlarms',
      dbClusterId,
    });
    throw new Error('dbClusterId is empty');
  }

  log.info('Finished processing RDS Cluster event', {
    function: 'parseRDSClusterEventAndCreateAlarms',
    dbClusterId,
    eventType,
  });

  if (dbClusterId && (eventType === 'Create' || eventType === 'TagChange')) {
    log.info('Starting to manage RDS Cluster alarms', {
      function: 'parseRDSClusterEventAndCreateAlarms',
      dbClusterId,
      tags: JSON.stringify(tags),
      'autoalarm:enabled': tags['autoalarm:enabled']
        ? tags['autoalarm:enabled']
        : 'autoalarm tag does not exist',
    });
    await checkAndManageRDSClusterStatusAlarms(dbClusterId, tags);
  } else if (eventType === 'Delete') {
    log.info('Starting to manage inactive RDS Cluster alarms', {
      function: 'parseRDSClusterEventAndCreateAlarms',
      dbClusterId,
    });
    await manageInactiveRDSClusterAlarms(dbClusterId);
  }

  return {dbClusterArn, dbClusterId, eventType, tags};
}
