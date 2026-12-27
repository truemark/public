import {gunzipSync, gzipSync} from 'node:zlib';
import {FirehoseClient, PutRecordCommand} from '@aws-sdk/client-firehose';
import type {Level} from '@nr1e/logging';
import * as logging from '@nr1e/logging';
import type {
  FirehoseTransformationEvent,
  FirehoseTransformationResult,
  FirehoseTransformationResultRecord,
} from 'aws-lambda';
import {
  type CloudWatchLogEvent,
  type CloudWatchLogsEnvelope,
  isCloudWatchLogsEnvelope,
  isControlMessage,
  unwrapLogEvents,
} from './cloudwatch-log-envelope.mjs';
import {mapToOcsf, type OcsfMapperContext} from './ocsf/ocsf-mapper.mjs';
import {parseEventClassFromDeliveryStreamName} from './security-lake-delivery-stream-name.mjs';

const client = new FirehoseClient({});

// Lambda rejects responses over 6 MB, which would fail the whole batch. The
// headroom covers the original data echoed back for records that are not Ok.
export const MAX_OUTPUT_BYTES = 4_000_000;
// Half the limit so re-ingested chunks can still share an invocation.
const CHUNK_BYTES = MAX_OUTPUT_BYTES / 2;

function base64Length(line: string): number {
  return Math.ceil(((Buffer.byteLength(line) + 1) * 4) / 3);
}

function splitLogEvents(
  logEvents: CloudWatchLogEvent[],
  sizes: number[],
): CloudWatchLogEvent[][] {
  const chunks: CloudWatchLogEvent[][] = [];
  let chunk: CloudWatchLogEvent[] = [];
  let chunkSize = 0;
  logEvents.forEach((logEvent, i) => {
    if (chunk.length > 0 && chunkSize + sizes[i] > CHUNK_BYTES) {
      chunks.push(chunk);
      chunk = [];
      chunkSize = 0;
    }
    chunk.push(logEvent);
    chunkSize += sizes[i];
  });
  chunks.push(chunk);
  return chunks;
}

async function reingest(
  deliveryStreamName: string,
  envelope: CloudWatchLogsEnvelope,
  sizes: number[],
): Promise<void> {
  for (const logEvents of splitLogEvents(envelope.logEvents, sizes)) {
    await client.send(
      new PutRecordCommand({
        DeliveryStreamName: deliveryStreamName,
        Record: {Data: gzipSync(JSON.stringify({...envelope, logEvents}))},
      }),
    );
  }
}

export const handler = async (
  event: FirehoseTransformationEvent,
): Promise<FirehoseTransformationResult> => {
  // This Lambda isn't invoked through main-handler.mts, so unlike
  // cloudwatch-helper.mts/firehose-helper.mts it can't rely on another
  // handler having already initialized the logger first.
  await logging.initialize({
    svc: 'AutoLog',
    name: 'security-lake-processor',
    level: (process.env.LOG_LEVEL as Level) || 'warn',
  });
  const log = logging.getLogger('security-lake-processor');

  const deliveryStreamName = event.deliveryStreamArn.split('/').pop() ?? '';
  const eventClass = parseEventClassFromDeliveryStreamName(deliveryStreamName);
  const ctx: OcsfMapperContext = {
    accountId: event.deliveryStreamArn.split(':')[4] ?? '',
    region: event.region,
    vendorName: process.env.AUTOMATION_VENDOR_NAME ?? 'TrueMark',
    productName: process.env.AUTOMATION_NAME ?? 'AutoLog',
  };

  const records: FirehoseTransformationResultRecord[] = [];
  let outputBytes = 0;
  for (const {recordId, data} of event.records) {
    try {
      const envelope: unknown = JSON.parse(
        gunzipSync(Buffer.from(data, 'base64')).toString('utf8'),
      );
      if (isControlMessage(envelope)) {
        records.push({recordId, result: 'Dropped', data});
        continue;
      }
      if (!isCloudWatchLogsEnvelope(envelope)) {
        throw new Error('Record is not a CloudWatch Logs envelope');
      }

      const lines = unwrapLogEvents(envelope, event.region).map((logEvent) =>
        JSON.stringify(mapToOcsf(eventClass, logEvent, ctx)),
      );
      const sizes = lines.map(base64Length);
      const size = sizes.reduce((total, s) => total + s, 0);
      if (outputBytes + size > MAX_OUTPUT_BYTES) {
        // Re-ingesting an event that can never fit would loop forever.
        if (sizes.some((s) => s > MAX_OUTPUT_BYTES)) {
          throw new Error('Log event is too large to transform');
        }
        await reingest(deliveryStreamName, envelope, sizes);
        records.push({recordId, result: 'Dropped', data});
        continue;
      }

      outputBytes += size;
      records.push({
        recordId,
        result: 'Ok',
        data: Buffer.from(`${lines.join('\n')}\n`).toString('base64'),
      });
    } catch (e) {
      log
        .error()
        .err(e)
        .str('recordId', recordId)
        .msg('Failed to process record');
      records.push({recordId, result: 'ProcessingFailed', data});
    }
  }

  return {records};
};
