import {createHash} from 'node:crypto';
import {
  CloudWatchLogsClient,
  CreateLogStreamCommand,
} from '@aws-sdk/client-cloudwatch-logs';
import {
  CreateDeliveryStreamCommand,
  type DeliveryStreamStatus,
  DescribeDeliveryStreamCommand,
  FirehoseClient,
  ProcessorType,
} from '@aws-sdk/client-firehose';
import * as logging from '@nr1e/logging';
import type {OcsfEventClass} from './ocsf/ocsf-event-classes.mjs';
import {glueTableNameFor} from './ocsf/ocsf-event-classes.mjs';
import {getAccountId} from './sts-helper.mjs';

const log = logging.getLogger('firehose-helper');
const client = new FirehoseClient({});
const logClient = new CloudWatchLogsClient({});

export interface DeliveryStreamDetails {
  readonly arn: string;
  readonly status: DeliveryStreamStatus;
  readonly bucketArn?: string;
  readonly prefix?: string;
}

// Firehose limits delivery stream names to 64 characters of [a-zA-Z0-9_.-]
const MAX_NAME_LENGTH = 64;
const NAME_PREFIX = 'AutoLog-';
const HASH_LENGTH = 8;

/**
 * Name used by earlier releases. It is ambiguous, "foo-bar/baz" and
 * "foo/bar-baz" both map to "AutoLog-foo-bar-baz", and it is not bounded.
 */
export function legacyDeliveryStreamName(
  bucketName: string,
  indexName: string,
): string {
  return `${NAME_PREFIX}${bucketName}-${indexName}`;
}

/**
 * Collision resistant, length bounded name for a destination. The readable
 * part is kept for operators and the hash of the unambiguous "bucket/index"
 * pair is what makes the name unique.
 */
export function deliveryStreamName(
  bucketName: string,
  indexName: string,
): string {
  const hash = createHash('sha256')
    .update(`${bucketName}/${indexName}`)
    .digest('hex')
    .slice(0, HASH_LENGTH);
  const readable = `${bucketName}-${indexName}`
    .replace(/[^a-zA-Z0-9_.-]/g, '_')
    .slice(0, MAX_NAME_LENGTH - NAME_PREFIX.length - HASH_LENGTH - 1);
  return `${NAME_PREFIX}${readable}-${hash}`;
}

export function bucketArn(bucketName: string): string {
  return `arn:aws:s3:::${bucketName}`;
}

export async function deliveryStreamPrefix(indexName: string): Promise<string> {
  return `autolog/${indexName}/${await getAccountId()}/${
    process.env['AWS_REGION']
  }/`;
}

export async function deliversTo(
  details: DeliveryStreamDetails,
  bucketName: string,
  indexName: string,
): Promise<boolean> {
  return (
    details.bucketArn === bucketArn(bucketName) &&
    details.prefix === (await deliveryStreamPrefix(indexName))
  );
}

/**
 * Returns the delivery stream name to use for a destination. A stream created
 * under the legacy name is reused only if it really delivers to this
 * destination, otherwise the collision resistant name is used.
 */
export async function resolveDeliveryStreamName(
  bucketName: string,
  indexName: string,
): Promise<string> {
  const legacyName = legacyDeliveryStreamName(bucketName, indexName);
  if (/^[a-zA-Z0-9_.-]{1,64}$/.test(legacyName)) {
    const legacy = await getDeliveryStream(legacyName);
    if (legacy !== null && (await deliversTo(legacy, bucketName, indexName))) {
      return legacyName;
    }
  }
  return deliveryStreamName(bucketName, indexName);
}

export async function getDeliveryStream(
  name: string,
): Promise<DeliveryStreamDetails | null> {
  try {
    const response = await client.send(
      new DescribeDeliveryStreamCommand({
        DeliveryStreamName: name,
      }),
    );
    if (response.DeliveryStreamDescription !== undefined) {
      const s3 =
        response.DeliveryStreamDescription.Destinations?.[0]
          ?.ExtendedS3DestinationDescription;
      const details: DeliveryStreamDetails = {
        arn: response.DeliveryStreamDescription.DeliveryStreamARN!,
        status: response.DeliveryStreamDescription.DeliveryStreamStatus!,
        bucketArn: s3?.BucketARN,
        prefix: s3?.Prefix,
      };
      log
        .trace()
        .unknown('details', details)
        .str('name', name)
        .msg('Retrieved delivery stream');
      return details;
    }
  } catch (e) {
    if ((e as Error).name !== 'ResourceNotFoundException') {
      throw e;
    }
  }
  return null;
}

export async function waitForDeliveryStreamActivation(
  name: string,
): Promise<DeliveryStreamDetails> {
  let attempts = 0;
  while (attempts < 60) {
    const details = await getDeliveryStream(name);
    if (details === null) {
      throw new Error('Delivery stream does not exist');
    }
    if (details.status === 'ACTIVE') {
      return details;
    }
    if (details.status !== 'CREATING') {
      throw new Error(
        `Delivery stream cannot go active in status ${details.status}`,
      );
    }
    attempts++;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  throw new Error('Delivery stream did not activate');
}

export interface CreateDeliveryStreamProps {
  readonly name: string;
  readonly bucketName: string;
  readonly indexName: string;
  readonly roleArn: string;
  readonly logGroupName: string;
}

async function createLogStream(logGroupName: string, logStreamName: string) {
  const command = new CreateLogStreamCommand({
    logGroupName: logGroupName,
    logStreamName: logStreamName,
  });
  try {
    const response = await logClient.send(command);
    log.trace().obj('response', response).msg('Created log stream');
  } catch (e) {
    if ((e as Error).name === 'ResourceAlreadyExistsException') {
      log
        .trace()
        .str('logStreamName', logStreamName)
        .msg('Log stream already exists, skipping creation.');
    } else {
      throw e;
    }
  }
}
export async function createDeliveryStream(
  props: CreateDeliveryStreamProps,
): Promise<string> {
  log.debug().obj('props', props).msg('Creating delivery stream');
  await createLogStream(props.logGroupName, props.name);
  const command = new CreateDeliveryStreamCommand({
    DeliveryStreamName: props.name,
    DeliveryStreamType: 'DirectPut',
    ExtendedS3DestinationConfiguration: {
      RoleARN: props.roleArn,
      BucketARN: bucketArn(props.bucketName),
      Prefix: await deliveryStreamPrefix(props.indexName),
      BufferingHints: {
        SizeInMBs: 128,
        IntervalInSeconds: 60,
      },
      CompressionFormat: 'GZIP',
      CloudWatchLoggingOptions: {
        Enabled: true,
        LogGroupName: props.logGroupName,
        LogStreamName: props.name,
      },
      ProcessingConfiguration: {
        Enabled: true,
        Processors: [
          {
            Type: ProcessorType.Decompression,
            Parameters: [
              {
                ParameterName: 'NumberOfRetries',
                ParameterValue: '3',
              },
            ],
          },
          {
            Type: ProcessorType.Lambda,
            Parameters: [
              {
                ParameterName: 'LambdaArn',
                ParameterValue: process.env['FIREHOSE_PROCESSOR_ARN'],
              },
              {
                ParameterName: 'NumberOfRetries',
                ParameterValue: '3',
              },
            ],
          },
        ],
      },
      S3BackupMode: 'Disabled',
    },
    Tags: [
      {
        Key: 'automation:id',
        Value: process.env['AUTOMATION_ID'] ?? '',
      },
      {
        Key: 'automation:url',
        Value: process.env['AUTOMATION_URL'] ?? '',
      },
    ],
  });
  const response = await client.send(command);
  log.trace().obj('response', response).msg('Created delivery stream');
  if (response.DeliveryStreamARN === undefined) {
    throw new Error('Delivery stream ARN is undefined');
  }
  return response.DeliveryStreamARN;
}

export interface CreateSecurityLakeDeliveryStreamProps {
  readonly name: string;
  readonly logGroupName: string;
  readonly roleArn: string;
  readonly stagingBucketName: string;
  readonly glueDatabaseName: string;
  readonly eventClass: OcsfEventClass;
}

export async function createSecurityLakeDeliveryStream(
  props: CreateSecurityLakeDeliveryStreamProps,
): Promise<string> {
  log.debug().obj('props', props).msg('Creating Security Lake delivery stream');
  await createLogStream(props.logGroupName, props.name);
  const region = process.env['AWS_REGION'];
  const accountId = await getAccountId();
  const glueTableName = glueTableNameFor(props.eventClass);
  const command = new CreateDeliveryStreamCommand({
    DeliveryStreamName: props.name,
    DeliveryStreamType: 'DirectPut',
    ExtendedS3DestinationConfiguration: {
      RoleARN: props.roleArn,
      BucketARN: `arn:aws:s3:::${props.stagingBucketName}`,
      // region=/accountId=/eventDay= matches the partition layout Security
      // Lake custom sources expect, so the later cross-account shipper can
      // copy these objects with minimal rework. eventDay here is Firehose's
      // own delivery-time prefix expression, an approximation of the actual
      // event time — acceptable for this staging copy; the shipper will
      // need to derive the true eventDay from each object's OCSF `time`
      // field when writing into the real Security Lake custom source.
      Prefix: `ext/${glueTableName}/region=${region}/accountId=${accountId}/eventDay=!{timestamp:yyyyMMdd}/`,
      ErrorOutputPrefix: `ext/${glueTableName}/errors/!{firehose:error-output-type}/`,
      BufferingHints: {
        SizeInMBs: 128,
        IntervalInSeconds: 60,
      },
      CloudWatchLoggingOptions: {
        Enabled: true,
        LogGroupName: props.logGroupName,
        LogStreamName: props.name,
      },
      ProcessingConfiguration: {
        Enabled: true,
        Processors: [
          // No Decompression processor: Firehose rejects PutRecord on streams
          // that use one, and the Lambda re-ingests oversized envelopes. The
          // Lambda decompresses instead.
          {
            Type: ProcessorType.Lambda,
            Parameters: [
              {
                ParameterName: 'LambdaArn',
                ParameterValue: process.env['SECURITYLAKE_PROCESSOR_ARN'],
              },
              {
                ParameterName: 'NumberOfRetries',
                ParameterValue: '3',
              },
              // The smallest size allowed. Records are compressed, so the
              // default 1 MB would often expand past the response limit.
              {
                ParameterName: 'BufferSizeInMBs',
                ParameterValue: '0.2',
              },
              {
                ParameterName: 'BufferIntervalInSeconds',
                ParameterValue: '60',
              },
            ],
          },
        ],
      },
      // Parquet conversion requires CompressionFormat to stay UNCOMPRESSED
      // (the default) — ParquetSerDe applies its own SNAPPY compression,
      // and Firehose rejects a top-level CompressionFormat alongside
      // DataFormatConversionConfiguration.
      DataFormatConversionConfiguration: {
        Enabled: true,
        SchemaConfiguration: {
          RoleARN: props.roleArn,
          DatabaseName: props.glueDatabaseName,
          TableName: glueTableName,
          Region: region,
        },
        InputFormatConfiguration: {
          Deserializer: {OpenXJsonSerDe: {}},
        },
        OutputFormatConfiguration: {
          Serializer: {ParquetSerDe: {}},
        },
      },
      S3BackupMode: 'Disabled',
    },
    Tags: [
      {
        Key: 'automation:id',
        Value: process.env['AUTOMATION_ID'] ?? '',
      },
      {
        Key: 'automation:url',
        Value: process.env['AUTOMATION_URL'] ?? '',
      },
    ],
  });
  const response = await client.send(command);
  log
    .trace()
    .obj('response', response)
    .msg('Created Security Lake delivery stream');
  if (response.DeliveryStreamARN === undefined) {
    throw new Error('Delivery stream ARN is undefined');
  }
  return response.DeliveryStreamARN;
}
