import {
  CloudWatchLogsClient,
  DeleteSubscriptionFilterCommand,
  ListTagsForResourceCommand,
  PutSubscriptionFilterCommand,
} from '@aws-sdk/client-cloudwatch-logs';
import * as logging from '@nr1e/logging';
import {mockClient} from 'aws-sdk-client-mock';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest';
import {
  createOrUpdateSubscriptionFilter,
  deleteSubscriptionFilter,
  getLogGroupTags,
} from './cloudwatch-helper.mjs';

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

describe('subscription filter conflicts', () => {
  const conflict = Object.assign(new Error('conflict'), {
    name: 'OperationAbortedException',
  });
  const filter = {logGroupName: '/aws/lambda/my-app', filterName: 'AutoLog'};
  const put = () =>
    createOrUpdateSubscriptionFilter({
      ...filter,
      deliveryStreamArn: 'arn:aws:firehose:...',
      roleArn: 'arn:aws:iam:...',
    });

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('retries a conflicting put', async () => {
    cwLogsMock
      .on(PutSubscriptionFilterCommand)
      .rejectsOnce(conflict)
      .resolves({});
    const result = put();
    await vi.runAllTimersAsync();
    expect(await result).toBe('AutoLog');
    expect(cwLogsMock.commandCalls(PutSubscriptionFilterCommand)).toHaveLength(
      2,
    );
  });

  test('retries a conflicting delete', async () => {
    cwLogsMock
      .on(DeleteSubscriptionFilterCommand)
      .rejectsOnce(conflict)
      .resolves({});
    const result = deleteSubscriptionFilter(filter);
    await vi.runAllTimersAsync();
    await result;
    expect(
      cwLogsMock.commandCalls(DeleteSubscriptionFilterCommand),
    ).toHaveLength(2);
  });

  test('gives up when the conflict persists', async () => {
    cwLogsMock.on(PutSubscriptionFilterCommand).rejects(conflict);
    const assertion = expect(put()).rejects.toThrow('conflict');
    await vi.runAllTimersAsync();
    await assertion;
    expect(cwLogsMock.commandCalls(PutSubscriptionFilterCommand)).toHaveLength(
      6,
    );
  });

  test('does not retry other errors', async () => {
    cwLogsMock.on(PutSubscriptionFilterCommand).rejects(new Error('denied'));
    await expect(put()).rejects.toThrow('denied');
    expect(cwLogsMock.commandCalls(PutSubscriptionFilterCommand)).toHaveLength(
      1,
    );
  });
});
