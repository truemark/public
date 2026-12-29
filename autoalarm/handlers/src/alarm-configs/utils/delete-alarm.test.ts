import {CloudWatchClient, ResourceNotFound} from '@aws-sdk/client-cloudwatch';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {deleteAlarm} from './alarm-tools.mjs';

describe('deleteAlarm', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test('rejects when the alarm cannot be deleted', async () => {
    vi.spyOn(CloudWatchClient.prototype, 'send').mockRejectedValue(
      new Error('AccessDenied') as never,
    );

    await expect(deleteAlarm('AutoAlarm-test')).rejects.toThrow('AccessDenied');
  });

  test('treats an alarm that no longer exists as deleted', async () => {
    vi.spyOn(CloudWatchClient.prototype, 'send').mockRejectedValue(
      new ResourceNotFound({message: 'gone', $metadata: {}}) as never,
    );

    await expect(deleteAlarm('AutoAlarm-test')).resolves.toBeUndefined();
  });
});
