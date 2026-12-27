import type {FirehoseTransformationEvent} from 'aws-lambda';
import {describe, expect, test} from 'vitest';
import {handler} from './firehose-processor.mjs';

function transform(messages: string[]) {
  const data = Buffer.from(
    JSON.stringify({
      messageType: 'DATA_MESSAGE',
      owner: '123456789012',
      logGroup: '/test/group',
      logStream: 'stream',
      subscriptionFilters: ['AutoLog'],
      logEvents: messages.map((message, i) => ({
        id: `${i}`,
        timestamp: i,
        message,
      })),
    }),
  ).toString('base64');
  return handler({
    invocationId: 'invocation',
    deliveryStreamArn: 'arn',
    region: 'us-west-2',
    records: [{recordId: '1', approximateArrivalTimestamp: 0, data}],
  } as FirehoseTransformationEvent);
}

async function lines(messages: string[]) {
  const result = await transform(messages);
  expect(result.records[0].result).toBe('Ok');
  return Buffer.from(result.records[0].data!, 'base64')
    .toString('utf8')
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line));
}

describe('firehose-processor', () => {
  test('spreads JSON object messages', async () => {
    expect(await lines(['{"level":"info","msg":"hi"}'])).toEqual([
      {
        level: 'info',
        msg: 'hi',
        logGroup: '/test/group',
        logStream: 'stream',
        logGroupArn:
          'arn:aws:logs:us-west-2:123456789012:log-group:/test/group',
      },
    ]);
  });

  test('preserves messages that are not JSON objects', async () => {
    const messages = ['plain text', '42', 'true', 'null', '"quoted"', '[1,2]'];
    const output = await lines(messages);
    expect(output.map((line) => line.message)).toEqual(messages);
    for (const line of output) {
      expect(Object.keys(line).sort()).toEqual([
        'logGroup',
        'logGroupArn',
        'logStream',
        'message',
      ]);
    }
  });
});
