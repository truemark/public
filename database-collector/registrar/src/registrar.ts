import type {EventBridgeEvent} from 'aws-lambda';
import {AwsScheduleStore, AwsTargetSource} from './aws.js';
import {
  applyTagChange,
  type Log,
  reconcile,
  type ScheduleSettings,
} from './schedules.js';
import type {TargetConfig} from './targets.js';

interface TagChangeDetail {
  readonly service?: string;
  readonly 'resource-type'?: string;
  readonly tags?: Record<string, string>;
}

function env(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(`Missing environment variable ${name}`);
  }
  return value;
}

const config: TargetConfig = {
  tagPrefix: env('TAG_PREFIX'),
  databaseUser: env('DATABASE_USER'),
};
const settings: ScheduleSettings = {
  groupName: env('SCHEDULE_GROUP_NAME'),
  roleArn: env('SCHEDULER_ROLE_ARN'),
  collectorArn: env('COLLECTOR_FUNCTION_ARN'),
  deadLetterQueueArn: env('DEAD_LETTER_QUEUE_ARN'),
};
const source = new AwsTargetSource(config.tagPrefix);
const store = new AwsScheduleStore(settings.groupName);

const log: Log = (message, fields) =>
  console.log(JSON.stringify({message, ...fields}));

/**
 * Keeps one EventBridge Scheduler schedule per tagged database. A tag change
 * event updates the schedule of the resource it names; the hourly scheduled
 * event reconciles every schedule with the tags.
 */
export async function handler(
  event: EventBridgeEvent<string, unknown>,
): Promise<void> {
  if (
    event.source === 'aws.events' &&
    event['detail-type'] === 'Scheduled Event'
  ) {
    const summary = await reconcile(source, store, config, settings, log);
    log('Reconciled schedules', {...summary});
    return;
  }

  if (
    event.source === 'aws.tag' &&
    event['detail-type'] === 'Tag Change on Resource'
  ) {
    const detail = (event.detail ?? {}) as TagChangeDetail;
    const [arn] = event.resources;
    const kind =
      detail.service === 'rds' && detail['resource-type'] === 'db'
        ? 'rds'
        : detail.service === 'secretsmanager' &&
            detail['resource-type'] === 'secret'
          ? 'secret'
          : undefined;
    if (kind === undefined || arn === undefined) {
      log('Ignored tag change', {
        service: detail.service,
        resourceType: detail['resource-type'],
        resources: event.resources,
      });
      return;
    }
    await applyTagChange(
      kind,
      arn,
      detail.tags ?? {},
      source,
      store,
      config,
      settings,
      log,
    );
    return;
  }

  log('Ignored event', {
    source: event.source,
    detailType: event['detail-type'],
  });
}
