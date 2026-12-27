import {Stack} from 'aws-cdk-lib';
import type {IRole} from 'aws-cdk-lib/aws-iam';
import {CfnDeliveryStream} from 'aws-cdk-lib/aws-kinesisfirehose';
import type {IFunction} from 'aws-cdk-lib/aws-lambda';
import {type ILogGroup, LogStream} from 'aws-cdk-lib/aws-logs';
import type {IBucket} from 'aws-cdk-lib/aws-s3';
import {Construct} from 'constructs';
import type {OcsfGlueTables} from './ocsf-glue-tables';

export interface SecurityLakeDeliveryStreamProps {
  readonly role: IRole;
  readonly processor: IFunction;
  readonly stagingBucket: IBucket;
  readonly glueTables: OcsfGlueTables;
  readonly tableName: string;
  readonly logGroup: ILogGroup;
}

/**
 * Delivery stream shared by every log group of one OCSF class. Owned by the
 * stack, unlike the per-destination autolog:dest streams, so its bucket, role
 * and processor references stay current when the stack is redeployed.
 */
export class SecurityLakeDeliveryStream extends Construct {
  constructor(
    scope: Construct,
    id: string,
    props: SecurityLakeDeliveryStreamProps,
  ) {
    super(scope, id);

    const {region, account} = Stack.of(this);
    // The handlers find the stream, and its OCSF class, by this name. Must
    // match buildSecurityLakeDeliveryStreamName() in
    // handlers/src/security-lake-delivery-stream-name.mts.
    const name = `AutoLogSL-${props.tableName}`;
    const logStream = new LogStream(this, 'LogStream', {
      logGroup: props.logGroup,
      logStreamName: name,
    });

    const stream = new CfnDeliveryStream(this, 'Default', {
      deliveryStreamName: name,
      deliveryStreamType: 'DirectPut',
      extendedS3DestinationConfiguration: {
        roleArn: props.role.roleArn,
        bucketArn: props.stagingBucket.bucketArn,
        // The partition layout Security Lake custom sources expect. eventDay is
        // the delivery time, so the later shipper must derive the real day from
        // each event's OCSF `time`.
        prefix: `ext/${props.tableName}/region=${region}/accountId=${account}/eventDay=!{timestamp:yyyyMMdd}/`,
        errorOutputPrefix: `ext/${props.tableName}/errors/!{firehose:error-output-type}/`,
        bufferingHints: {sizeInMBs: 128, intervalInSeconds: 60},
        cloudWatchLoggingOptions: {
          enabled: true,
          logGroupName: props.logGroup.logGroupName,
          logStreamName: logStream.logStreamName,
        },
        processingConfiguration: {
          enabled: true,
          // No Decompression processor: Firehose rejects PutRecord on streams
          // that use one, and the Lambda re-ingests oversized envelopes. The
          // Lambda decompresses instead.
          processors: [
            {
              type: 'Lambda',
              parameters: [
                {
                  parameterName: 'LambdaArn',
                  parameterValue: props.processor.functionArn,
                },
                {parameterName: 'NumberOfRetries', parameterValue: '3'},
                // The smallest size allowed. Records are compressed, so the
                // default 1 MB would often expand past the response limit.
                {parameterName: 'BufferSizeInMBs', parameterValue: '0.2'},
                {
                  parameterName: 'BufferIntervalInSeconds',
                  parameterValue: '60',
                },
              ],
            },
          ],
        },
        // compressionFormat must stay unset: Parquet applies its own.
        dataFormatConversionConfiguration: {
          enabled: true,
          schemaConfiguration: {
            roleArn: props.role.roleArn,
            databaseName: props.glueTables.databaseName,
            tableName: props.tableName,
            region,
          },
          inputFormatConfiguration: {deserializer: {openXJsonSerDe: {}}},
          outputFormatConfiguration: {serializer: {parquetSerDe: {}}},
        },
        s3BackupMode: 'Disabled',
      },
    });
    // Firehose checks the role's permissions and the table at creation.
    stream.node.addDependency(props.role, props.glueTables);
  }
}
