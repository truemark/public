import * as logging from '@nr1e/logging';
import {
  CreateDeliveryStreamCommand,
  DeliveryStreamStatus,
  DescribeDeliveryStreamCommand,
  FirehoseClient,
  ProcessorType,
} from '@aws-sdk/client-firehose';
import {getAccountId} from './sts-helper.mjs';
import {
  CloudWatchLogsClient,
  CreateLogStreamCommand,
} from '@aws-sdk/client-cloudwatch-logs';
import type {OcsfEventClass} from './ocsf/ocsf-event-classes.mjs';
import {glueTableNameFor} from './ocsf/ocsf-event-classes.mjs';

const log = logging.getLogger('firehose-helper');
const client = new FirehoseClient({});
const logClient = new CloudWatchLogsClient({});

export interface DeliveryStreamDetails {
  readonly arn: string;
  readonly status: DeliveryStreamStatus;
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
      const details: DeliveryStreamDetails = {
        arn: response.DeliveryStreamDescription.DeliveryStreamARN!,
        status: response.DeliveryStreamDescription.DeliveryStreamStatus!,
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
      BucketARN: `arn:aws:s3:::${props.bucketName}`,
      Prefix: `autolog/${props.indexName}/${await getAccountId()}/${
        process.env['AWS_REGION']
      }/`,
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
          // CloudWatch Logs subscription records arrive gzip-compressed —
          // without this, the processor Lambda gets raw gzip bytes instead
          // of JSON and every record fails. Matches createDeliveryStream's
          // pipeline above.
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
                ParameterValue: process.env['SECURITYLAKE_PROCESSOR_ARN'],
              },
              {
                ParameterName: 'NumberOfRetries',
                ParameterValue: '3',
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
