import {CfnOutput, Duration, RemovalPolicy, Stack} from 'aws-cdk-lib';
import {Rule} from 'aws-cdk-lib/aws-events';
import {LambdaFunction} from 'aws-cdk-lib/aws-events-targets';
import {
  Effect,
  PolicyStatement,
  Role,
  ServicePrincipal,
} from 'aws-cdk-lib/aws-iam';
import {LogGroup, RetentionDays} from 'aws-cdk-lib/aws-logs';
import {Construct} from 'constructs';
import {ExtendedBucket} from 'truemark-cdk-lib/aws-s3';
import {StandardQueue} from 'truemark-cdk-lib/aws-sqs';
import {FirehoseProcessorFunction} from './firehose-processor-function';
import {MainFunction} from './main-function';
import {OcsfGlueTables} from './ocsf-glue-tables';
import {SecurityLakeDeliveryStream} from './security-lake-delivery-stream';
import {SecurityLakeProcessorFunction} from './security-lake-processor-function';

export class AutoLogConstruct extends Construct {
  constructor(scope: Construct, id: string) {
    super(scope, id);

    const deliveryStreamRole = new Role(this, 'DeliveryStreamRole', {
      assumedBy: new ServicePrincipal('firehose.amazonaws.com'),
    });
    // Full action list AWS documents as required for a Firehose S3
    // destination (not just PutObject) — delivery with buffering can
    // trigger multipart uploads, and Firehose itself needs bucket-location
    // and list access. See
    // https://docs.aws.amazon.com/firehose/latest/dev/controlling-access.html#using-iam-s3
    deliveryStreamRole.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [
          's3:AbortMultipartUpload',
          's3:GetBucketLocation',
          's3:GetObject',
          's3:ListBucket',
          's3:ListBucketMultipartUploads',
          's3:PutObject',
        ],
        resources: ['*'],
      }),
    );
    deliveryStreamRole.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [
          'logs:CreateLogGroup',
          'logs:CreateLogStream',
          'logs:PutLogEvents',
        ],
        resources: ['*'],
      }),
    );
    deliveryStreamRole.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['lambda:InvokeFunction', 'lambda:GetFunctionConfiguration'],
        resources: [
          `arn:aws:lambda:${Stack.of(this).region}:${Stack.of(this).account}:function:AutoLog-*`,
        ],
      }),
    );
    // Required by DataFormatConversionConfiguration.SchemaConfiguration so
    // Firehose can look up the Glue table schema when converting the
    // Security Lake delivery streams' JSON output to Parquet.
    deliveryStreamRole.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: [
          'glue:GetTable',
          'glue:GetTableVersion',
          'glue:GetTableVersions',
        ],
        resources: ['*'],
      }),
    );

    const subscriptionFilterRole = new Role(this, 'SubscriptionFilterRole', {
      assumedBy: new ServicePrincipal('logs.amazonaws.com'),
    });
    subscriptionFilterRole.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['firehose:PutRecord'],
        resources: ['*'],
      }),
    );

    const deliveryStreamLogGroup = new LogGroup(
      this,
      'DeliveryStreamLogGroup',
      {
        retention: RetentionDays.ONE_WEEK,
        removalPolicy: RemovalPolicy.DESTROY,
      },
    );

    const firehoseProcessor = new FirehoseProcessorFunction(
      this,
      'FirehoseProcessor',
    );

    firehoseProcessor.addPermission('FirehoseInvoke', {
      principal: new ServicePrincipal('firehose.amazonaws.com'),
      action: 'lambda:InvokeFunction',
      sourceArn: `arn:aws:firehose:${Stack.of(this).region}:${Stack.of(this).account}:deliverystream/AutoLog-*`,
    });

    // Staging bucket for the Security Lake OCSF/Parquet pipeline. A v1-only
    // destination — a later cross-account shipper (not yet built) will copy
    // these objects into the real Security Lake custom source. A lifecycle
    // rule expires them so storage doesn't grow unbounded while that
    // shipper doesn't exist yet.
    const securityLakeStagingBucket = new ExtendedBucket(
      this,
      'SecurityLakeStagingBucket',
      {
        enforceSSL: true,
        lifecycleRules: [
          {
            id: 'ExpireUnshippedObjects',
            expiration: Duration.days(30),
          },
        ],
      },
    );

    const ocsfGlueTables = new OcsfGlueTables(this, 'OcsfGlueTables', {
      stagingBucketName: securityLakeStagingBucket.bucketName,
    });

    // Stable logical IDs, so operators can look the outputs up by name.
    new CfnOutput(this, 'SecurityLakeStagingBucketName', {
      value: securityLakeStagingBucket.bucketName,
      description:
        'S3 bucket Security Lake-tagged log groups are converted to OCSF/Parquet into. See autolog/README.md.',
    }).overrideLogicalId('SecurityLakeStagingBucketName');
    new CfnOutput(this, 'SecurityLakeGlueDatabaseName', {
      value: ocsfGlueTables.databaseName,
      description:
        'Glue database for querying the Security Lake staging bucket via Athena.',
    }).overrideLogicalId('SecurityLakeGlueDatabaseName');

    const securityLakeProcessor = new SecurityLakeProcessorFunction(
      this,
      'SecurityLakeProcessor',
    );

    securityLakeProcessor.addPermission('FirehoseInvoke', {
      principal: new ServicePrincipal('firehose.amazonaws.com'),
      action: 'lambda:InvokeFunction',
      sourceArn: `arn:aws:firehose:${Stack.of(this).region}:${Stack.of(this).account}:deliverystream/AutoLogSL-*`,
    });

    new SecurityLakeDeliveryStream(this, 'ApplicationLifecycleStream', {
      role: deliveryStreamRole,
      processor: securityLakeProcessor,
      stagingBucket: securityLakeStagingBucket,
      glueTables: ocsfGlueTables,
      tableName: ocsfGlueTables.applicationLifecycleTableName,
      logGroup: deliveryStreamLogGroup,
    });

    const mainFunction = new MainFunction(this, 'MainFunction', {
      deliveryStreamRole,
      deliveryStreamLogGroupName: deliveryStreamLogGroup.logGroupName,
      subscriptionFilterRole,
      logLevel: 'warn',
      firehoseProcessorArn: firehoseProcessor.functionArn,
    });
    const deadLetterQueue = new StandardQueue(this, 'DeadLetterQueue'); // TODO Add alerting around this
    const mainTarget = new LambdaFunction(mainFunction, {
      deadLetterQueue,
    });

    const tagRule = new Rule(this, 'TagRule', {
      eventPattern: {
        source: ['aws.tag'],
        detailType: ['Tag Change on Resource'],
        detail: {
          service: ['logs'],
          'resource-type': ['log-group'],
          'changed-tag-keys': [
            'autolog:dest',
            'autolog:disabled',
            'autolog:securitylake',
            'autolog:securitylakeclass',
          ],
        },
      },
      description: 'Routes tag events to AutoLog',
    });
    tagRule.addTarget(mainTarget);

    const logGroupRule = new Rule(this, 'LogGroupRule', {
      eventPattern: {
        source: ['aws.logs'],
        detailType: ['AWS API Call via CloudTrail'],
        detail: {
          eventSource: ['logs.amazonaws.com'],
          eventName: ['CreateLogGroup', 'DeleteLogGroup'],
        },
      },
      description: 'Routes log group events to AutoLog',
    });
    logGroupRule.addTarget(mainTarget);
  }
}
