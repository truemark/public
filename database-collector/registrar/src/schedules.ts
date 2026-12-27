import type {
  CreateScheduleInput,
  GetScheduleOutput,
} from '@aws-sdk/client-scheduler';
import {
  type DbInstance,
  type Resolution,
  type ResourceKind,
  scheduleName,
  type Target,
  type TargetConfig,
  targetFromInstance,
  targetFromSecret,
} from './targets.js';

export interface ScheduleSettings {
  readonly groupName: string;
  readonly roleArn: string;
  readonly collectorArn: string;
  readonly deadLetterQueueArn: string;
}

export interface ScheduleStore {
  /** Names of every schedule in the group. */
  list(): Promise<string[]>;
  get(name: string): Promise<GetScheduleOutput | undefined>;
  /** Returns false when a schedule with the name already exists. */
  create(request: CreateScheduleInput): Promise<boolean>;
  update(request: CreateScheduleInput): Promise<void>;
  /** Does nothing when the schedule does not exist. */
  delete(name: string): Promise<void>;
}

export interface TargetSource {
  instances(): Promise<DbInstance[]>;
  instance(arn: string): Promise<DbInstance | undefined>;
  /** ARNs and tags of the secrets tagged enabled. */
  enabledSecrets(): Promise<{arn: string; tags: Record<string, string>}[]>;
}

export type PutResult = 'created' | 'updated' | 'unchanged';

export interface ReconcileSummary {
  readonly created: number;
  readonly updated: number;
  readonly unchanged: number;
  readonly deleted: number;
}

export type Log = (message: string, fields: Record<string, unknown>) => void;

export function scheduleRequest(
  target: Target,
  settings: ScheduleSettings,
): CreateScheduleInput {
  return {
    Name: target.scheduleName,
    GroupName: settings.groupName,
    Description: target.resourceArn,
    // cron keeps the scheduled times on whole minutes, which decide the
    // queries that are due; rate(1 minute) counts from the creation time.
    ScheduleExpression: 'cron(* * * * ? *)',
    State: 'ENABLED',
    FlexibleTimeWindow: {Mode: 'OFF'},
    Target: {
      Arn: settings.collectorArn,
      RoleArn: settings.roleArn,
      // Scheduler fills in the scheduled time. It may invoke at any second of
      // that minute, so the collector cannot rely on its own clock.
      Input: JSON.stringify({
        ...target.input,
        scheduledTime: '<aws.scheduler.scheduled-time>',
      }),
      // A late or repeated collection would duplicate the next minute's
      // metrics, so an invocation that cannot be delivered in time is dropped.
      RetryPolicy: {MaximumRetryAttempts: 0, MaximumEventAgeInSeconds: 60},
      DeadLetterConfig: {Arn: settings.deadLetterQueueArn},
    },
  };
}

export function isUpToDate(
  existing: GetScheduleOutput,
  desired: CreateScheduleInput,
): boolean {
  const a = existing.Target;
  const b = desired.Target;
  return (
    existing.Description === desired.Description &&
    existing.ScheduleExpression === desired.ScheduleExpression &&
    (existing.ScheduleExpressionTimezone ?? 'UTC') === 'UTC' &&
    existing.State === desired.State &&
    existing.FlexibleTimeWindow?.Mode === desired.FlexibleTimeWindow?.Mode &&
    a?.Arn === b?.Arn &&
    a?.RoleArn === b?.RoleArn &&
    a?.Input === b?.Input &&
    a?.RetryPolicy?.MaximumRetryAttempts ===
      b?.RetryPolicy?.MaximumRetryAttempts &&
    a?.RetryPolicy?.MaximumEventAgeInSeconds ===
      b?.RetryPolicy?.MaximumEventAgeInSeconds &&
    a?.DeadLetterConfig?.Arn === b?.DeadLetterConfig?.Arn
  );
}

export async function putSchedule(
  store: ScheduleStore,
  request: CreateScheduleInput,
): Promise<PutResult> {
  const name = request.Name as string;
  const existing = await store.get(name);
  if (existing === undefined) {
    if (await store.create(request)) {
      return 'created';
    }
    // Created by a concurrent run since the get; make sure it matches.
    await store.update(request);
    return 'updated';
  }
  if (isUpToDate(existing, request)) {
    return 'unchanged';
  }
  await store.update(request);
  return 'updated';
}

/**
 * Makes the schedule group hold exactly one schedule per enabled database.
 * Failures for one database do not stop the others; they are thrown
 * together at the end so the invocation is retried.
 */
export async function reconcile(
  source: TargetSource,
  store: ScheduleStore,
  config: TargetConfig,
  settings: ScheduleSettings,
  log: Log,
): Promise<ReconcileSummary> {
  // Listed before the tags are read: a schedule that a tag event creates
  // while this runs is then never in the list, so it cannot be deleted here
  // on the strength of tags read before the event.
  const existing = await store.list();

  const resolutions: [string, Resolution][] = [];
  for (const instance of await source.instances()) {
    resolutions.push([instance.arn, targetFromInstance(instance, config)]);
  }
  for (const secret of await source.enabledSecrets()) {
    resolutions.push([
      secret.arn,
      targetFromSecret(secret.arn, secret.tags, config),
    ]);
  }

  const counts = {created: 0, updated: 0, unchanged: 0, deleted: 0};
  const errors: unknown[] = [];
  const desired = new Set<string>();
  for (const [arn, resolution] of resolutions) {
    if ('skipped' in resolution) {
      if (resolution.skipped !== 'not enabled') {
        log('Skipped database', {resourceArn: arn, reason: resolution.skipped});
      }
      continue;
    }
    const {target} = resolution;
    desired.add(target.scheduleName);
    try {
      const result = await putSchedule(
        store,
        scheduleRequest(target, settings),
      );
      counts[result]++;
      if (result !== 'unchanged') {
        log(`Schedule ${result}`, {
          resourceArn: arn,
          schedule: target.scheduleName,
        });
      }
    } catch (error) {
      errors.push(error);
      log('Failed to put schedule', {
        resourceArn: arn,
        schedule: target.scheduleName,
        error: String(error),
      });
    }
  }

  for (const name of existing) {
    if (desired.has(name)) {
      continue;
    }
    try {
      await store.delete(name);
      counts.deleted++;
      log('Schedule deleted', {schedule: name});
    } catch (error) {
      errors.push(error);
      log('Failed to delete schedule', {
        schedule: name,
        error: String(error),
      });
    }
  }

  if (errors.length > 0) {
    throw new AggregateError(
      errors,
      `${errors.length} schedule changes failed`,
    );
  }
  return counts;
}

/**
 * Brings one resource's schedule in line with its tags. An RDS instance is
 * read back for its endpoint and current tags; a secret's tags come from the
 * event, since the registrar may not read secrets.
 */
export async function applyTagChange(
  kind: ResourceKind,
  arn: string,
  eventTags: Record<string, string>,
  source: TargetSource,
  store: ScheduleStore,
  config: TargetConfig,
  settings: ScheduleSettings,
  log: Log,
): Promise<void> {
  let resolution: Resolution;
  if (kind === 'rds') {
    const instance = await source.instance(arn);
    resolution =
      instance === undefined
        ? {skipped: 'not found'}
        : targetFromInstance(instance, config);
  } else {
    resolution = targetFromSecret(arn, eventTags, config);
  }

  if ('skipped' in resolution) {
    const name = scheduleName(kind, arn);
    await store.delete(name);
    log('No schedule for database', {
      resourceArn: arn,
      schedule: name,
      reason: resolution.skipped,
    });
    return;
  }
  const {target} = resolution;
  const result = await putSchedule(store, scheduleRequest(target, settings));
  log(`Schedule ${result}`, {resourceArn: arn, schedule: target.scheduleName});
}
