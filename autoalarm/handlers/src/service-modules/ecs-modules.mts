import {ECSClient, ListTagsForResourceCommand} from '@aws-sdk/client-ecs';
import {getLogger} from '@nr1e/logging';
import {ConfiguredRetryStrategy} from '@smithy/util-retry';
import type {SQSRecord} from 'aws-lambda';
import {ECS_CONFIGS} from '../alarm-configs/_index.mjs';
import {
  deleteExistingAlarms,
  fetchResourceTags,
  findArnInEvent,
  manageServiceAlarms,
} from '../alarm-configs/utils/index.mjs';
import type {Tag} from '../types/index.mjs';
import type {Dimension} from '../types/module-types.mjs';

const log = getLogger(['AutoAlarm', 'ecs-modules']);
const region = process.env.AWS_REGION;
const retryStrategy = new ConfiguredRetryStrategy(20);

const ecsClient = new ECSClient({
  region,
  retryStrategy,
});

const metricConfigs = ECS_CONFIGS;

interface ECSServiceInfo {
  serviceArn: string;
  serviceName: string;
  clusterName: string;
}

function extractECSServiceInfo(
  eventBody: string,
  accountId: string,
): ECSServiceInfo | undefined {
  const region: string = process.env.AWS_REGION!;

  // A missing service ARN is normal: ECS forwards TagResource/cluster/
  // task-definition events too, and only service events are actionable. Log
  // the miss at debug (here and in findArnInEvent) so non-service events don't
  // flood ERROR; the caller logs a single warn-level skip explanation.
  const arn = findArnInEvent(
    eventBody,
    `arn:aws:ecs:${region}:${accountId}:service`,
    {notFoundLogLevel: 'debug'},
  ).trim();
  if (!arn) {
    log.debug('No ECS Service ARN found in event', {
      function: 'extractECSServiceInfo',
    });
    return void 0;
  }

  const arnParts = arn.split('/');

  if (arnParts.length < 3) {
    log.error(
      'Invalid ECS service ARN format - missing cluster or service name',
      {function: 'extractECSServiceInfo', arn},
    );
    // The event does name a service, so returning here would let the caller
    // report it as "not a service event" and acknowledge it. Fail the record
    // so it reaches the dead-letter queue instead of disappearing.
    throw new Error(`Invalid ECS service ARN format: ${arn}`);
  }

  const clusterName = arnParts[1].trim();
  const serviceName = arnParts[2].trim();

  log.info('Extracted ECS service info', {
    function: 'extractECSServiceInfo',
    serviceArn: arn,
    clusterName,
    serviceName,
  });

  return {
    serviceArn: arn,
    serviceName,
    clusterName,
  };
}

export async function fetchEcsTags(ecsArn: string): Promise<Tag> {
  return fetchResourceTags('ECS', ecsArn, async () => {
    const command = new ListTagsForResourceCommand({resourceArn: ecsArn});
    const response = await ecsClient.send(command);

    const tags: Tag = {};
    response.tags?.forEach((tag) => {
      if (tag.key && tag.value && tag.key.startsWith('autoalarm:')) {
        tags[tag.key] = tag.value;
      }
    });

    return tags;
  });
}

async function manageEcsAlarms(
  serviceArn: string,
  clusterName: string,
  serviceName: string,
  tags: Tag,
): Promise<void> {
  const dimensions: Dimension[] = [
    {Name: 'ClusterName', Value: clusterName},
    {Name: 'ServiceName', Value: serviceName},
  ];

  // The event parser performs its own enabled/disabled gating before calling
  // this (any present autoalarm:enabled value other than 'false' proceeds),
  // so skip the generic strict 'true' check to preserve that behavior.
  await manageServiceAlarms({
    service: 'ECS',
    identifier: serviceArn,
    tags,
    configs: metricConfigs,
    dimensions,
    checkEnabled: false,
  });
}

/**
 * Entry point to module to manage ECS service alarms.
 */
export async function parseECSEventAndCreateAlarms(
  record: SQSRecord,
  accountId: string,
): Promise<void> {
  const body = JSON.parse(record.body);
  const eventName = body.detail?.eventName;

  const serviceInfo = extractECSServiceInfo(record.body, accountId);

  if (!serviceInfo) {
    // TagResource/UntagResource events are forwarded for all ECS resource types
    // (clusters, task definitions, etc.) - only service events are actionable
    log.warn('Event does not reference an ECS service - skipping', {
      function: 'parseECSEventAndCreateAlarms',
      eventName,
    });
    return;
  }

  const {serviceArn, serviceName, clusterName} = serviceInfo;

  log.info('Processing ECS service event', {
    function: 'parseECSEventAndCreateAlarms',
    eventName,
    serviceArn,
    serviceName,
    clusterName,
  });

  if (eventName === 'DeleteService') {
    try {
      log.info('Deleting alarms for deleted ECS service', {
        function: 'parseECSEventAndCreateAlarms',
        serviceArn,
      });
      await deleteExistingAlarms('ECS', serviceArn, metricConfigs);
      return;
    } catch (error) {
      log.error('Error deleting ECS alarms for deleted service', {
        function: 'parseECSEventAndCreateAlarms',
        serviceArn,
        err: error,
      });
      throw new Error(
        `Failed to delete alarms for service ${serviceName}: ${error}`,
      );
    }
  }

  const tags = await fetchEcsTags(serviceArn);

  if (Object.keys(tags).length === 0) {
    log.info('No autoalarm tags found - skipping alarm management', {
      function: 'parseECSEventAndCreateAlarms',
      serviceArn,
    });
    await deleteExistingAlarms('ECS', serviceArn, metricConfigs);
    return;
  }

  if (tags['autoalarm:enabled'] === 'false') {
    log.info('AutoAlarm disabled - deleting existing alarms', {
      function: 'parseECSEventAndCreateAlarms',
      serviceArn,
    });
    await deleteExistingAlarms('ECS', serviceArn, metricConfigs);
    return;
  }

  if (!tags['autoalarm:enabled']) {
    log.info(
      'autoalarm:enabled tag not found - skipping alarm management and deleting existing alarms',
      {function: 'parseECSEventAndCreateAlarms', serviceArn},
    );
    await deleteExistingAlarms('ECS', serviceArn, metricConfigs);
    return;
  }

  try {
    log.info('Managing ECS service alarms', {
      function: 'parseECSEventAndCreateAlarms',
      serviceArn,
      autoAlarmTagCount: Object.keys(tags).length,
    });
    await manageEcsAlarms(serviceArn, clusterName, serviceName, tags);
  } catch (error) {
    log.error('Error managing ECS service alarms', {
      function: 'parseECSEventAndCreateAlarms',
      serviceArn,
      err: error,
    });
    throw new Error(
      `Failed to manage alarms for service ${serviceName}: ${error}`,
    );
  }
}
