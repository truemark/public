import * as logging from '@nr1e/logging';
import type {Level} from '@nr1e/logging';
import type {
  FirehoseRecordTransformationStatus,
  FirehoseTransformationEvent,
  FirehoseTransformationResult,
} from 'aws-lambda';
import {
  decodeFirehoseRecordPayload,
  isCloudWatchLogsEnvelope,
  unwrapLogEvents,
} from './cloudwatch-log-envelope.mjs';
import {mapToOcsf, type OcsfMapperContext} from './ocsf/ocsf-mapper.mjs';
import {parseEventClassFromDeliveryStreamName} from './security-lake-delivery-stream-name.mjs';

export const handler = async (
  event: FirehoseTransformationEvent,
): Promise<FirehoseTransformationResult> => {
  // This Lambda isn't invoked through main-handler.mts, so unlike
  // cloudwatch-helper.mts/firehose-helper.mts it can't rely on another
  // handler having already initialized the logger first.
  await logging.initialize({
    svc: 'AutoLog',
    name: 'security-lake-processor',
    level: (process.env['LOG_LEVEL'] as Level) || 'warn',
  });
  const log = logging.getLogger('security-lake-processor');

  const eventClass = parseEventClassFromDeliveryStreamName(
    event.deliveryStreamArn,
  );
  const vendorName = process.env['AUTOMATION_VENDOR_NAME'] ?? 'TrueMark';
  const productName = process.env['AUTOMATION_NAME'] ?? 'AutoLog';
  const ctx: OcsfMapperContext = {
    accountId: event.deliveryStreamArn.split(':')[4] ?? '',
    region: event.region,
    vendorName,
    productName,
  };

  const output = event.records.map((record) => {
    const payload = decodeFirehoseRecordPayload(record.data);

    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch (err) {
      log
        .error()
        .err(err as Error)
        .str('payload', payload)
        .msg('Failed to parse record');
      return {
        recordId: record.recordId,
        result: 'ProcessingFailed' as FirehoseRecordTransformationStatus,
        data: record.data,
      };
    }

    if (!isCloudWatchLogsEnvelope(parsed)) {
      log
        .error()
        .unknown('parsed', parsed)
        .msg('Record is not a CloudWatch Logs envelope');
      return {
        recordId: record.recordId,
        result: 'ProcessingFailed' as FirehoseRecordTransformationStatus,
        data: record.data,
      };
    }

    if (parsed.messageType === 'CONTROL_MESSAGE') {
      return {
        recordId: record.recordId,
        result: 'Dropped' as FirehoseRecordTransformationStatus,
        data: record.data,
      };
    }

    const ocsfLines = unwrapLogEvents(parsed, event.region).map((logEvent) =>
      JSON.stringify(mapToOcsf(eventClass, logEvent, ctx)),
    );

    return {
      recordId: record.recordId,
      result: 'Ok' as FirehoseRecordTransformationStatus,
      data: Buffer.from(ocsfLines.join('\n') + '\n').toString('base64'),
    };
  });

  return {records: output};
};
