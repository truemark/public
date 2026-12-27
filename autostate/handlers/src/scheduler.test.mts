import {EC2Client} from '@aws-sdk/client-ec2';
import {
  DBClusterNotFoundFault,
  DBInstanceNotFoundFault,
  RDSClient,
} from '@aws-sdk/client-rds';
import {SFNClient, type StartExecutionCommand} from '@aws-sdk/client-sfn';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {
  handleCloudWatchEvent,
  optionalCron,
  processStateAction,
} from './scheduler.mjs';

const STATE_MACHINE_ARN =
  'arn:aws:states:us-west-2:123456789012:stateMachine:AutoState';

function rdsAction(resourceType: 'rds-instance' | 'rds-cluster') {
  return {
    resourceType,
    resourceId: 'my-db',
    tagHash: 'V1',
    when: '2026-01-01T00:00:00.000Z',
    action: 'stop' as const,
  };
}

function throttlingError(): Error {
  const error = new Error('Rate exceeded');
  error.name = 'Throttling';
  return error;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('processStateAction RDS lookup errors', () => {
  test('treats a missing RDS instance as no longer existing', async () => {
    vi.spyOn(RDSClient.prototype, 'send').mockRejectedValue(
      new DBInstanceNotFoundFault({message: 'not found', $metadata: {}}),
    );
    const result = await processStateAction(
      STATE_MACHINE_ARN,
      rdsAction('rds-instance'),
    );
    expect(result).toMatchObject({
      execute: false,
      reason: 'Instance no longer exists',
    });
  });

  test('rethrows other RDS instance errors', async () => {
    vi.spyOn(RDSClient.prototype, 'send').mockRejectedValue(throttlingError());
    await expect(
      processStateAction(STATE_MACHINE_ARN, rdsAction('rds-instance')),
    ).rejects.toThrow('Rate exceeded');
  });

  test('treats a missing RDS cluster as no longer existing', async () => {
    vi.spyOn(RDSClient.prototype, 'send').mockRejectedValue(
      new DBClusterNotFoundFault({message: 'not found', $metadata: {}}),
    );
    const result = await processStateAction(
      STATE_MACHINE_ARN,
      rdsAction('rds-cluster'),
    );
    expect(result).toMatchObject({
      execute: false,
      reason: 'Instance no longer exists',
    });
  });

  test('rethrows other RDS cluster errors', async () => {
    vi.spyOn(RDSClient.prototype, 'send').mockRejectedValue(throttlingError());
    await expect(
      processStateAction(STATE_MACHINE_ARN, rdsAction('rds-cluster')),
    ).rejects.toThrow('Rate exceeded');
  });
});

describe('optionalCron', () => {
  // 2026-01-01 is a Thursday
  function nextRuns(schedule: string, tz = 'UTC', now = '2026-01-01T00:00Z') {
    vi.useFakeTimers({now: new Date(now)});
    const expression = optionalCron(schedule, tz);
    return [1, 2, 3].map(() =>
      expression?.next().toDate().toISOString().slice(0, 16),
    );
  }

  test.each([
    ['0 8 * * 1-5', ['01-01T08:00', '01-02T08:00', '01-05T08:00']],
    ['0 18 * * 0,6', ['01-03T18:00', '01-04T18:00', '01-10T18:00']],
    ['0:30 - - - 1-5', ['01-01T00:30', '01-01T01:00', '01-01T01:30']],
    ['0 8 L * *', ['01-31T08:00', '02-28T08:00', '03-31T08:00']],
    ['0 8 * * 5L', ['01-30T08:00', '02-27T08:00', '03-27T08:00']],
    ['0 8 1 * 1', ['01-01T08:00', '01-05T08:00', '01-12T08:00']],
  ])('schedules %s', (schedule, expected) => {
    expect(nextRuns(schedule)).toEqual(expected.map((run) => `2026-${run}`));
  });

  test.each([
    ['0 8 * * 0,7', '0 8 * * 0'],
    ['0 8 * * 1-5,5', '0 8 * * 1-5'],
    ['0 8 * * 1-5,mon', '0 8 * * 1-5'],
    ['0 8 * * 0,6-7', '0 8 * * 0,6'],
    ['0 8 * * 1,6-7', '0 8 * * 0,1,6'],
    ['0 8 1 * 1-5,6,7', '0 8 1 * 0-6'],
    ['*/15,30 8 * * *', '*/15 8 * * *'],
    ['0 8,8 * * *', '0 8 * * *'],
    ['0 8 L,L * *', '0 8 L * *'],
  ])('accepts repeated values in %s', (schedule, equivalent) => {
    expect(nextRuns(schedule)).toEqual(nextRuns(equivalent));
  });

  test.each([
    ['0 8 1-31 * 1-5', '0 8 * * 1-5'],
    ['0 8 */1 * 1-5', '0 8 * * 1-5'],
    ['0 8 1 * 0-7', '0 8 1 * *'],
    ['0 8 1 * 1-7', '0 8 1 * *'],
  ])('treats the full range in %s as unrestricted', (schedule, equivalent) => {
    expect(nextRuns(schedule)).toEqual(nextRuns(equivalent));
  });

  test.each([
    '* 8 * * *',
    '- 8 * * *',
    '? 8 * * *',
    '?/5 8 * * *',
    '0 ? * * *',
    '0 8 * ? *',
    'H 8 * * *',
    '0 8 * * H',
    '0 25 * * *',
    '0 8 * *',
  ])('rejects %s', (schedule) => {
    expect(() => optionalCron(schedule, 'UTC')).toThrow();
  });

  test('keeps local time across daylight saving changes', () => {
    expect(
      nextRuns('0 8 * * *', 'America/Denver', '2026-03-07T00:00Z'),
    ).toEqual(['2026-03-07T15:00', '2026-03-08T14:00', '2026-03-09T14:00']);
  });
});

test('starts an execution for the earliest scheduled action', async () => {
  vi.useFakeTimers({now: new Date('2026-01-01T12:00:00Z')});
  vi.spyOn(EC2Client.prototype, 'send').mockImplementation(async () => ({
    Reservations: [
      {
        Instances: [
          {
            InstanceId: 'i-123',
            State: {Name: 'running'},
            LaunchTime: new Date('2026-01-01T08:00:00Z'),
            Tags: [
              {Key: 'autostate:timezone', Value: 'America/Denver'},
              {Key: 'autostate:start-schedule', Value: '0 8 * * 1-5'},
              {Key: 'autostate:stop-schedule', Value: '0 18 * * 1-5'},
            ],
          },
        ],
      },
    ],
  }));
  const sfn = vi
    .spyOn(SFNClient.prototype, 'send')
    .mockImplementation(async () => ({}));

  await handleCloudWatchEvent(STATE_MACHINE_ARN, {
    'detail-type': 'EC2 Instance State-change Notification',
    resources: ['arn:aws:ec2:us-west-2:123456789012:instance/i-123'],
    detail: {},
  });

  expect(sfn).toHaveBeenCalledOnce();
  const command = sfn.mock.calls[0][0] as StartExecutionCommand;
  expect(JSON.parse(command.input.input ?? '')).toMatchObject({
    resourceId: 'i-123',
    action: 'start',
    when: '2026-01-01T15:00:00.000Z',
  });
});
