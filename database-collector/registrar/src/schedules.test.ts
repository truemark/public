import type {
  CreateScheduleInput,
  GetScheduleOutput,
} from '@aws-sdk/client-scheduler';
import {beforeEach, describe, expect, test} from 'vitest';
import {
  applyTagChange,
  reconcile,
  type ScheduleStore,
  scheduleRequest,
  type TargetSource,
} from './schedules.js';
import {type DbInstance, scheduleName} from './targets.js';

const config = {
  tagPrefix: 'database-collector:',
  databaseUser: 'database_collector',
};
const settings = {
  groupName: 'DatabaseCollector-us-east-2',
  roleArn: 'arn:aws:iam::100000000000:role/scheduler',
  collectorArn: 'arn:aws:lambda:us-east-2:100000000000:function:collector:live',
  deadLetterQueueArn: 'arn:aws:sqs:us-east-2:100000000000:dlq',
};
const ENABLED = {'database-collector:enabled': 'true'};
const ORDERS_ARN = 'arn:aws:rds:us-east-2:100000000000:db:orders';
const BILLING_ARN = 'arn:aws:rds:us-east-2:100000000000:db:billing';
const SECRET_ARN =
  'arn:aws:secretsmanager:us-east-2:100000000000:secret:reports-AbC123';

function instance(arn: string, tags: Record<string, string>): DbInstance {
  const identifier = arn.split(':').pop() as string;
  return {
    arn,
    identifier,
    engine: 'postgres',
    address: `${identifier}.abc123.us-east-2.rds.amazonaws.com`,
    port: 5432,
    tags,
  };
}

class FakeStore implements ScheduleStore {
  readonly schedules = new Map<string, CreateScheduleInput>();
  readonly calls: string[] = [];
  failOn?: string;

  async list(): Promise<string[]> {
    return [...this.schedules.keys()];
  }

  async get(name: string): Promise<GetScheduleOutput | undefined> {
    const schedule = this.schedules.get(name);
    return schedule === undefined
      ? undefined
      : {...schedule, Arn: `arn:schedule/${name}`};
  }

  async create(request: CreateScheduleInput): Promise<boolean> {
    this.check(request.Name as string);
    this.calls.push(`create ${request.Name}`);
    if (this.schedules.has(request.Name as string)) {
      return false;
    }
    this.schedules.set(request.Name as string, request);
    return true;
  }

  async update(request: CreateScheduleInput): Promise<void> {
    this.check(request.Name as string);
    this.calls.push(`update ${request.Name}`);
    this.schedules.set(request.Name as string, request);
  }

  async delete(name: string): Promise<void> {
    this.check(name);
    this.calls.push(`delete ${name}`);
    this.schedules.delete(name);
  }

  private check(name: string): void {
    if (name === this.failOn) {
      throw new Error(`failed ${name}`);
    }
  }
}

class FakeSource implements TargetSource {
  dbInstances: DbInstance[] = [];
  secrets: {arn: string; tags: Record<string, string>}[] = [];

  async instances(): Promise<DbInstance[]> {
    return this.dbInstances;
  }

  async instance(arn: string): Promise<DbInstance | undefined> {
    return this.dbInstances.find((i) => i.arn === arn);
  }

  async enabledSecrets(): Promise<
    {arn: string; tags: Record<string, string>}[]
  > {
    return this.secrets;
  }
}

const noLog = () => {};

let store: FakeStore;
let source: FakeSource;

beforeEach(() => {
  store = new FakeStore();
  source = new FakeSource();
});

test('scheduleRequest runs every minute and never retries', () => {
  const request = scheduleRequest(
    {
      resourceArn: ORDERS_ARN,
      scheduleName: 'rds-orders-0',
      input: {id: 'orders'},
    },
    settings,
  );
  expect(request).toMatchObject({
    GroupName: settings.groupName,
    ScheduleExpression: 'cron(* * * * ? *)',
    FlexibleTimeWindow: {Mode: 'OFF'},
    Target: {
      Arn: settings.collectorArn,
      RoleArn: settings.roleArn,
      Input: '{"id":"orders","scheduledTime":"<aws.scheduler.scheduled-time>"}',
      RetryPolicy: {MaximumRetryAttempts: 0, MaximumEventAgeInSeconds: 60},
      DeadLetterConfig: {Arn: settings.deadLetterQueueArn},
    },
  });
});

describe('reconcile', () => {
  test('creates schedules for enabled instances and secrets', async () => {
    source.dbInstances = [
      instance(ORDERS_ARN, ENABLED),
      instance(BILLING_ARN, {}),
    ];
    source.secrets = [{arn: SECRET_ARN, tags: ENABLED}];

    const summary = await reconcile(source, store, config, settings, noLog);

    expect(summary).toEqual({created: 2, updated: 0, unchanged: 0, deleted: 0});
    expect([...store.schedules.keys()].sort()).toEqual(
      [
        scheduleName('rds', ORDERS_ARN),
        scheduleName('secret', SECRET_ARN),
      ].sort(),
    );
  });

  test('changes nothing on a second run', async () => {
    source.dbInstances = [instance(ORDERS_ARN, ENABLED)];
    await reconcile(source, store, config, settings, noLog);
    store.calls.length = 0;

    const summary = await reconcile(source, store, config, settings, noLog);

    expect(summary).toEqual({created: 0, updated: 0, unchanged: 1, deleted: 0});
    expect(store.calls).toEqual([]);
  });

  test('updates a schedule whose database changed', async () => {
    source.dbInstances = [instance(ORDERS_ARN, ENABLED)];
    await reconcile(source, store, config, settings, noLog);
    source.dbInstances = [
      instance(ORDERS_ARN, {
        ...ENABLED,
        'database-collector:database': 'orders',
      }),
    ];

    const summary = await reconcile(source, store, config, settings, noLog);

    expect(summary.updated).toBe(1);
    const input = store.schedules.get(scheduleName('rds', ORDERS_ARN))?.Target
      ?.Input as string;
    expect(JSON.parse(input)).toMatchObject({database: 'orders'});
  });

  test('deletes schedules whose database is no longer enabled', async () => {
    source.dbInstances = [instance(ORDERS_ARN, ENABLED)];
    await reconcile(source, store, config, settings, noLog);
    source.dbInstances = [instance(ORDERS_ARN, {})];

    const summary = await reconcile(source, store, config, settings, noLog);

    expect(summary.deleted).toBe(1);
    expect(store.schedules.size).toBe(0);
  });

  test('keeps going after a failure and then throws', async () => {
    source.dbInstances = [
      instance(ORDERS_ARN, ENABLED),
      instance(BILLING_ARN, ENABLED),
    ];
    store.failOn = scheduleName('rds', ORDERS_ARN);

    await expect(
      reconcile(source, store, config, settings, noLog),
    ).rejects.toThrow('1 schedule changes failed');
    expect(store.schedules.has(scheduleName('rds', BILLING_ARN))).toBe(true);
  });

  test('does not delete a schedule created after it listed the group', async () => {
    const lateName = scheduleName('rds', BILLING_ARN);
    const racingSource: TargetSource = {
      instances: async () => {
        // A tag event creates this schedule while the reconcile reads tags
        // that predate the event.
        await store.create(
          scheduleRequest(
            {
              resourceArn: BILLING_ARN,
              scheduleName: lateName,
              input: {id: 'b'},
            },
            settings,
          ),
        );
        return [];
      },
      instance: async () => undefined,
      enabledSecrets: async () => [],
    };

    await reconcile(racingSource, store, config, settings, noLog);

    expect(store.schedules.has(lateName)).toBe(true);
  });
});

describe('applyTagChange', () => {
  test('creates a schedule when an instance is enabled', async () => {
    source.dbInstances = [instance(ORDERS_ARN, ENABLED)];

    await applyTagChange(
      'rds',
      ORDERS_ARN,
      {},
      source,
      store,
      config,
      settings,
      noLog,
    );

    expect(store.schedules.has(scheduleName('rds', ORDERS_ARN))).toBe(true);
  });

  test('deletes the schedule of an instance that no longer exists', async () => {
    source.dbInstances = [instance(ORDERS_ARN, ENABLED)];
    await reconcile(source, store, config, settings, noLog);
    source.dbInstances = [];

    await applyTagChange(
      'rds',
      ORDERS_ARN,
      ENABLED,
      source,
      store,
      config,
      settings,
      noLog,
    );

    expect(store.schedules.size).toBe(0);
  });

  test('uses the tags in the event for a secret', async () => {
    await applyTagChange(
      'secret',
      SECRET_ARN,
      ENABLED,
      source,
      store,
      config,
      settings,
      noLog,
    );
    expect(store.schedules.has(scheduleName('secret', SECRET_ARN))).toBe(true);

    await applyTagChange(
      'secret',
      SECRET_ARN,
      {},
      source,
      store,
      config,
      settings,
      noLog,
    );
    expect(store.schedules.size).toBe(0);
  });

  test('repairs a schedule a concurrent run created first', async () => {
    source.dbInstances = [instance(ORDERS_ARN, ENABLED)];
    const name = scheduleName('rds', ORDERS_ARN);
    const realGet = store.get.bind(store);
    let first = true;
    store.get = async (n) => {
      if (first) {
        first = false;
        // The other run's schedule appears between the get and the create.
        store.schedules.set(n, {Name: n} as CreateScheduleInput);
        return undefined;
      }
      return realGet(n);
    };

    await applyTagChange(
      'rds',
      ORDERS_ARN,
      {},
      source,
      store,
      config,
      settings,
      noLog,
    );

    expect(store.calls).toEqual([`create ${name}`, `update ${name}`]);
    expect(store.schedules.get(name)?.ScheduleExpression).toBe(
      'cron(* * * * ? *)',
    );
  });
});
