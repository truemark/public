import {describe, expect, test} from 'vitest';
import {
  isCloudWatchLogsEnvelope,
  unwrapLogEvents,
} from './cloudwatch-log-envelope.mjs';

describe('isCloudWatchLogsEnvelope', () => {
  const valid = {
    messageType: 'DATA_MESSAGE',
    owner: '123456789012',
    logGroup: '/aws/lambda/my-app',
    logStream: 'stream-1',
    subscriptionFilters: ['AutoLogSecurityLake'],
    logEvents: [{id: '1', timestamp: 1700000000000, message: 'hello'}],
  };

  test('recognizes a real envelope', () => {
    expect(isCloudWatchLogsEnvelope(valid)).toBe(true);
  });

  test.each([
    ['owner', {...valid, owner: undefined}],
    ['logGroup', {...valid, logGroup: undefined}],
    ['logStream', {...valid, logStream: undefined}],
    ['event timestamp', {...valid, logEvents: [{id: '1', message: 'hello'}]}],
    ['event message', {...valid, logEvents: [{id: '1', timestamp: 1}]}],
    ['event', {...valid, logEvents: [null]}],
  ])('rejects an envelope with no valid %s', (_, payload) => {
    expect(isCloudWatchLogsEnvelope(payload)).toBe(false);
  });

  test('rejects a payload with no logEvents array', () => {
    expect(isCloudWatchLogsEnvelope({messageType: 'DATA_MESSAGE'})).toBe(false);
  });

  test('rejects a plain JSON payload', () => {
    expect(isCloudWatchLogsEnvelope({hello: 'world'})).toBe(false);
  });

  test('rejects null without throwing (JSON.parse("null") succeeds)', () => {
    expect(isCloudWatchLogsEnvelope(null)).toBe(false);
  });

  test('rejects a bare number without throwing (JSON.parse("42") succeeds)', () => {
    expect(isCloudWatchLogsEnvelope(42)).toBe(false);
  });

  test('rejects a bare string without throwing', () => {
    expect(isCloudWatchLogsEnvelope('not an envelope')).toBe(false);
  });
});

describe('unwrapLogEvents', () => {
  test('enriches each event with log group/stream/arn', () => {
    const events = unwrapLogEvents(
      {
        messageType: 'DATA_MESSAGE',
        owner: '123456789012',
        logGroup: '/aws/lambda/my-app',
        logStream: 'stream-1',
        subscriptionFilters: ['AutoLogSecurityLake'],
        logEvents: [{id: '1', timestamp: 1700000000000, message: 'hello\0\0'}],
      },
      'us-east-2',
    );
    expect(events).toEqual([
      {
        id: '1',
        timestamp: 1700000000000,
        message: 'hello',
        logGroup: '/aws/lambda/my-app',
        logStream: 'stream-1',
        logGroupArn:
          'arn:aws:logs:us-east-2:123456789012:log-group:/aws/lambda/my-app',
      },
    ]);
  });
});
