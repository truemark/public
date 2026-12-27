import {CloudWatchClient} from '@aws-sdk/client-cloudwatch';
import {EC2Client} from '@aws-sdk/client-ec2';
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {
  getCWAlarmsForInstance,
  handleStaticAlarms,
  massDeleteAlarms,
} from '../alarm-configs/utils/index.mjs';
import {ValidInstanceState} from '../types/index.mjs';
import {
  manageActiveEC2InstanceAlarms,
  manageInactiveInstanceAlarms,
} from './ec2-modules.mjs';

vi.mock('../alarm-configs/utils/index.mjs', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  doesAlarmExist: vi.fn(async () => true),
  getCWAlarmsForInstance: vi.fn(async () => [EXISTING_ALARM]),
  handleAnomalyAlarms: vi.fn(async () => []),
  handleStaticAlarms: vi.fn(async () => []),
  massDeleteAlarms: vi.fn(),
}));

const EXISTING_ALARM = 'AutoAlarm-EC2-i-1-existing';
const INSTANCE = {
  instanceID: 'i-1',
  tags: {'autoalarm:enabled': 'true'},
  state: ValidInstanceState.Running,
};

let describeInstances: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  describeInstances = vi.spyOn(EC2Client.prototype, 'send');
  // Every metric exists, on a path valid for either platform.
  vi.spyOn(CloudWatchClient.prototype, 'send').mockResolvedValue({
    Metrics: [
      {
        Dimensions: [
          {Name: 'path', Value: '/'},
          {Name: 'instance', Value: 'C:'},
        ],
      },
    ],
  } as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function notFound() {
  return Object.assign(new Error('gone'), {name: 'InvalidInstanceID.NotFound'});
}

describe('manageActiveEC2InstanceAlarms', () => {
  test('fails and deletes nothing when the platform lookup fails', async () => {
    describeInstances.mockRejectedValue(new Error('Throttling') as never);

    await expect(manageActiveEC2InstanceAlarms([INSTANCE])).rejects.toThrow(
      'Throttling',
    );
    expect(handleStaticAlarms).not.toHaveBeenCalled();
    expect(massDeleteAlarms).not.toHaveBeenCalled();
  });

  test.each([
    ['Windows', 'LogicalDisk % Free Space', 'C:'],
    ['Linux/UNIX', 'disk_used_percent', '/'],
  ])('uses the %s storage metric and paths', async (platform, metric, path) => {
    describeInstances.mockResolvedValue({
      Reservations: [{Instances: [{PlatformDetails: platform}]}],
    } as never);

    await manageActiveEC2InstanceAlarms([INSTANCE]);

    const storageCalls = vi
      .mocked(handleStaticAlarms)
      .mock.calls.filter(([config]) => config.tagKey.includes('storage'));
    expect(storageCalls.length).toBeGreaterThan(0);
    for (const call of storageCalls) {
      expect(call[0].metricName).toBe(metric);
      expect(call[5]).toBe(path);
    }
  });

  test('skips an instance that no longer exists and still handles the rest', async () => {
    describeInstances
      .mockRejectedValueOnce(notFound() as never)
      .mockResolvedValue({
        Reservations: [{Instances: [{PlatformDetails: 'Linux/UNIX'}]}],
      } as never);

    await manageActiveEC2InstanceAlarms([
      {...INSTANCE, instanceID: 'i-gone'},
      INSTANCE,
    ]);

    const instanceIds = vi
      .mocked(handleStaticAlarms)
      .mock.calls.map((call) => call[2]);
    expect(new Set(instanceIds)).toEqual(new Set(['i-1']));
  });
});

describe('manageInactiveInstanceAlarms', () => {
  test('deletes the alarms of an instance that no longer exists', async () => {
    describeInstances.mockRejectedValue(notFound() as never);

    await manageInactiveInstanceAlarms([INSTANCE]);

    expect(getCWAlarmsForInstance).toHaveBeenCalledWith('EC2', 'i-1');
    expect(massDeleteAlarms).toHaveBeenCalledWith([EXISTING_ALARM]);
  });

  test('fails when the instance lookup fails', async () => {
    describeInstances.mockRejectedValue(new Error('Throttling') as never);

    await expect(manageInactiveInstanceAlarms([INSTANCE])).rejects.toThrow(
      'Throttling',
    );
  });
});
