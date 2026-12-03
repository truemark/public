import {afterEach, beforeAll, beforeEach, describe, expect, test} from 'vitest';
import {mockClient} from 'aws-sdk-client-mock';
import * as logging from '@nr1e/logging';
import {
  CloudWatchLogsClient,
  ListTagsForResourceCommand,
} from '@aws-sdk/client-cloudwatch-logs';
import {getLogGroupTags} from './cloudwatch-helper.mjs';

const cwLogsMock = mockClient(CloudWatchLogsClient);

// In production this module is only ever invoked from main-handler.mts,
// which initializes the logger first — replicate that here so getLogger()
// doesn't throw on first use.
beforeAll(async () => {
  await logging.initialize({svc: 'AutoLog', name: 'test'});
});

beforeEach(() => {
  cwLogsMock.reset();
});

afterEach(() => {
  cwLogsMock.restore();
});

describe('getLogGroupTags', () => {
  test('returns null when the resource has no autolog tags at all', async () => {
    cwLogsMock.on(ListTagsForResourceCommand).resolves({
      tags: {'some:other:tag': 'value'},
    });
    expect(await getLogGroupTags('arn:...')).toBeNull();
  });

  test('returns null when tags is undefined', async () => {
    cwLogsMock.on(ListTagsForResourceCommand).resolves({});
    expect(await getLogGroupTags('arn:...')).toBeNull();
  });

  test('surfaces autolog:dest alone', async () => {
    cwLogsMock.on(ListTagsForResourceCommand).resolves({
      tags: {'autolog:dest': 'my-bucket/my-index'},
    });
    expect(await getLogGroupTags('arn:...')).toEqual({
      dest: 'my-bucket/my-index',
      disabled: undefined,
      securitylake: undefined,
      securitylakeclass: undefined,
    });
  });

  test('surfaces autolog:securitylake alone, independent of dest', async () => {
    cwLogsMock.on(ListTagsForResourceCommand).resolves({
      tags: {'autolog:securitylake': 'true'},
    });
    expect(await getLogGroupTags('arn:...')).toEqual({
      dest: undefined,
      disabled: undefined,
      securitylake: 'true',
      securitylakeclass: undefined,
    });
  });

  test('surfaces all four tags together', async () => {
    cwLogsMock.on(ListTagsForResourceCommand).resolves({
      tags: {
        'autolog:dest': 'my-bucket/my-index',
        'autolog:disabled': 'false',
        'autolog:securitylake': 'true',
        'autolog:securitylakeclass': 'API_ACTIVITY',
      },
    });
    expect(await getLogGroupTags('arn:...')).toEqual({
      dest: 'my-bucket/my-index',
      disabled: 'false',
      securitylake: 'true',
      securitylakeclass: 'API_ACTIVITY',
    });
  });
});
