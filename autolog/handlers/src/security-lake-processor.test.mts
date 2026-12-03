import {describe, expect, test} from 'vitest';
import type {FirehoseTransformationEvent} from 'aws-lambda';
import {handler} from './security-lake-processor.mjs';
import {buildSecurityLakeDeliveryStreamName} from './security-lake-delivery-stream-name.mjs';

const deliveryStreamName = buildSecurityLakeDeliveryStreamName(
  '/aws/lambda/my-app',
  'APPLICATION_LIFECYCLE',
);
const deliveryStreamArn = `arn:aws:firehose:us-east-2:123456789012:deliverystream/${deliveryStreamName}`;

function encode(payload: unknown): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
}

function baseEvent(
  records: FirehoseTransformationEvent['records'],
): FirehoseTransformationEvent {
  return {
    invocationId: 'invocation-1',
    deliveryStreamArn,
    region: 'us-east-2',
    records,
  };
}

describe('security-lake-processor handler', () => {
  test('drops CONTROL_MESSAGE records', async () => {
    const result = await handler(
      baseEvent([
        {
          recordId: 'r1',
          approximateArrivalTimestamp: 0,
          data: encode({messageType: 'CONTROL_MESSAGE', logEvents: []}),
        },
      ]),
    );
    expect(result.records[0].result).toBe('Dropped');
  });

  test('maps a real log event to OCSF JSON', async () => {
    const result = await handler(
      baseEvent([
        {
          recordId: 'r1',
          approximateArrivalTimestamp: 0,
          data: encode({
            messageType: 'DATA_MESSAGE',
            owner: '123456789012',
            logGroup: '/aws/lambda/my-app',
            logStream: 'stream-1',
            subscriptionFilters: ['AutoLogSecurityLake'],
            logEvents: [{id: '1', timestamp: 1700000000000, message: 'hello'}],
          }),
        },
      ]),
    );
    expect(result.records[0].result).toBe('Ok');
    const decoded = Buffer.from(
      result.records[0].data ?? '',
      'base64',
    ).toString('utf8');
    const ocsfEvent = JSON.parse(decoded.trim());
    expect(ocsfEvent.class_uid).toBe(6002);
    expect(ocsfEvent.message).toBe('hello');
    expect(ocsfEvent.unmapped.log_group).toBe('/aws/lambda/my-app');
  });

  test('marks unparseable records as ProcessingFailed', async () => {
    const result = await handler(
      baseEvent([
        {
          recordId: 'r1',
          approximateArrivalTimestamp: 0,
          data: Buffer.from('not json', 'utf8').toString('base64'),
        },
      ]),
    );
    expect(result.records[0].result).toBe('ProcessingFailed');
  });

  test('marks non-CloudWatch-Logs payloads as ProcessingFailed', async () => {
    const result = await handler(
      baseEvent([
        {
          recordId: 'r1',
          approximateArrivalTimestamp: 0,
          data: encode({hello: 'world'}),
        },
      ]),
    );
    expect(result.records[0].result).toBe('ProcessingFailed');
  });

  test('marks a literal JSON null as ProcessingFailed without crashing the batch', async () => {
    // JSON.parse('null') succeeds (unlike actually-invalid JSON), so this
    // exercises a path distinct from the "unparseable" test above.
    const result = await handler(
      baseEvent([
        {
          recordId: 'r1',
          approximateArrivalTimestamp: 0,
          data: encode(null),
        },
        {
          recordId: 'r2',
          approximateArrivalTimestamp: 0,
          data: encode({
            messageType: 'DATA_MESSAGE',
            owner: '123456789012',
            logGroup: '/aws/lambda/my-app',
            logStream: 'stream-1',
            subscriptionFilters: ['AutoLogSecurityLake'],
            logEvents: [{id: '1', timestamp: 1700000000000, message: 'hello'}],
          }),
        },
      ]),
    );
    expect(result.records[0].result).toBe('ProcessingFailed');
    expect(result.records[1].result).toBe('Ok');
  });
});
