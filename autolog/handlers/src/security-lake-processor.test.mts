import {gunzipSync, gzipSync} from 'node:zlib';
import {FirehoseClient, type PutRecordCommand} from '@aws-sdk/client-firehose';
import type {FirehoseTransformationEvent} from 'aws-lambda';
import {beforeEach, describe, expect, test, vi} from 'vitest';
import {handler, MAX_OUTPUT_BYTES} from './security-lake-processor.mjs';

const LAMBDA_RESPONSE_LIMIT = 6 * 1024 * 1024;
const STREAM_NAME = 'AutoLogSL-application_lifecycle';
const send = vi.spyOn(FirehoseClient.prototype, 'send');

function encode(payload: unknown): string {
  return gzipSync(JSON.stringify(payload)).toString('base64');
}

function envelope(messages: string[]) {
  return {
    messageType: 'DATA_MESSAGE',
    owner: '123456789012',
    logGroup: '/aws/lambda/my-app',
    logStream: 'stream-1',
    subscriptionFilters: ['AutoLogSecurityLake'],
    logEvents: messages.map((message, i) => ({
      id: String(i),
      timestamp: 1700000000000 + i,
      message,
    })),
  };
}

function transform(data: string[]) {
  const event: FirehoseTransformationEvent = {
    invocationId: 'invocation-1',
    deliveryStreamArn: `arn:aws:firehose:us-east-2:123456789012:deliverystream/${STREAM_NAME}`,
    region: 'us-east-2',
    records: data.map((d, i) => ({
      recordId: `r${i}`,
      approximateArrivalTimestamp: 0,
      data: d,
    })),
  };
  return handler(event);
}

function decodeLines(data: string | undefined) {
  return Buffer.from(data ?? '', 'base64')
    .toString('utf8')
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line));
}

function reingested(): string[] {
  return send.mock.calls.map(([command]) => {
    const {input} = command as PutRecordCommand;
    expect(input.DeliveryStreamName).toBe(STREAM_NAME);
    return Buffer.from(input.Record?.Data ?? []).toString('base64');
  });
}

beforeEach(() => {
  send.mockReset();
  send.mockImplementation(async () => ({}));
});

describe('security-lake-processor handler', () => {
  test('drops CONTROL_MESSAGE records', async () => {
    const result = await transform([
      encode({messageType: 'CONTROL_MESSAGE', logEvents: []}),
    ]);
    expect(result.records[0].result).toBe('Dropped');
  });

  test('maps each log event to a line of OCSF JSON', async () => {
    const result = await transform([encode(envelope(['hello', 'world']))]);
    expect(result.records[0].result).toBe('Ok');
    const events = decodeLines(result.records[0].data);
    expect(events.map((e) => e.message)).toEqual(['hello', 'world']);
    expect(events[0].class_uid).toBe(6002);
    expect(events[0].unmapped.log_group).toBe('/aws/lambda/my-app');
    expect(send).not.toHaveBeenCalled();
  });

  test('fails bad records without failing the batch', async () => {
    const result = await transform([
      Buffer.from('not gzip').toString('base64'),
      gzipSync('not json').toString('base64'),
      encode({hello: 'world'}),
      encode(null),
      encode(envelope(['hello'])),
    ]);
    expect(result.records.map((r) => r.result)).toEqual([
      'ProcessingFailed',
      'ProcessingFailed',
      'ProcessingFailed',
      'ProcessingFailed',
      'Ok',
    ]);
  });

  test('splits and re-ingests an envelope that would exceed the response limit', async () => {
    const messages = Array.from({length: 8000}, (_, i) => `m${i}`);
    const result = await transform([encode(envelope(messages))]);
    expect(result.records[0].result).toBe('Dropped');

    const chunks = reingested();
    expect(chunks.length).toBeGreaterThan(1);
    const delivered: string[] = [];
    for (const chunk of chunks) {
      const chunkResult = await transform([chunk]);
      expect(chunkResult.records[0].result).toBe('Ok');
      delivered.push(
        ...decodeLines(chunkResult.records[0].data).map((e) => e.message),
      );
    }
    expect(delivered).toEqual(messages);
    expect(reingested()).toHaveLength(chunks.length);
  });

  test('bounds the response across records and re-ingests the overflow', async () => {
    const data = encode(envelope(Array.from({length: 3000}, () => 'hello')));
    const result = await transform([data, data, data, data]);
    expect(result.records.map((r) => r.result)).toEqual([
      'Ok',
      'Dropped',
      'Dropped',
      'Dropped',
    ]);
    expect(JSON.stringify(result).length).toBeLessThan(LAMBDA_RESPONSE_LIMIT);
    const events = reingested().flatMap(
      (d) =>
        JSON.parse(gunzipSync(Buffer.from(d, 'base64')).toString()).logEvents,
    );
    expect(events).toHaveLength(9000);
  });

  test('fails an event that can never fit instead of re-ingesting it', async () => {
    const result = await transform([
      encode(envelope(['x'.repeat(MAX_OUTPUT_BYTES)])),
    ]);
    expect(result.records[0].result).toBe('ProcessingFailed');
    expect(send).not.toHaveBeenCalled();
  });

  test('marks the record failed when re-ingestion fails', async () => {
    send.mockImplementation(async () => {
      throw new Error('unavailable');
    });
    const result = await transform([
      encode(envelope(Array.from({length: 8000}, () => 'hello'))),
    ]);
    expect(result.records[0].result).toBe('ProcessingFailed');
  });
});
