import {Construct} from 'constructs';
import {MainFunction} from './main-function';
import {FirehoseProcessorFunction} from './firehose-processor-function';
import {StandardQueue} from 'truemark-cdk-lib/aws-sqs';
import {LambdaFunction} from 'aws-cdk-lib/aws-events-targets';
import {Rule} from 'aws-cdk-lib/aws-events';
import {
  Effect,
  PolicyStatement,
  Role,
  ServicePrincipal,
} from 'aws-cdk-lib/aws-iam';
import {LogGroup, RetentionDays} from 'aws-cdk-lib/aws-logs';
import {RemovalPolicy, Stack} from 'aws-cdk-lib';

export class AutoLogConstruct extends Construct {
  constructor(scope: Construct, id: string) {
    super(scope, id);

    const deliveryStreamRole = new Role(this, 'DeliveryStreamRole', {
      assumedBy: new ServicePrincipal('firehose.amazonaws.com'),
    });
    deliveryStreamRole.addToPolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        // Full action set Firehose requires for S3 delivery. See
        // https://docs.aws.amazon.com/firehose/latest/dev/controlling-access.html#using-iam-s3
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
          'service': ['logs'],
          'resource-type': ['log-group'],
          'changed-tag-keys': ['autolog:dest', 'autolog:disabled'],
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
