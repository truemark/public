import {Stack} from 'aws-cdk-lib';
import {
  CfnConfigurationRecorder,
  CfnDeliveryChannel,
} from 'aws-cdk-lib/aws-config';
import {
  Grant,
  type IRole,
  ManagedPolicy,
  Role,
  ServicePrincipal,
} from 'aws-cdk-lib/aws-iam';
import {Bucket, type IBucket} from 'aws-cdk-lib/aws-s3';
import {Construct} from 'constructs';

/**
 * Properties for ConfigRecorder construct.
 */
export interface ConfigRecorderProps {
  /**
   * The name for the AWS Config configuration recorder.
   * @default 'default'
   */
  readonly recorderName?: string;

  /**
   * IAM role AWS Config assumes to record configuration changes.
   *
   * @default - A role with the AWS_ConfigRole managed policy is created
   */
  readonly role?: IRole;

  /**
   * Whether to include global resource types.
   * @default true
   */
  readonly includeGlobalResourceTypes?: boolean;
}

/**
 * Records configuration changes for all resource types AWS Config supports.
 *
 * Deploy it in the same stack as a DeliveryChannel and do not add a dependency
 * between the two: CloudFormation starts the recorder only once the channel
 * exists, and the channel needs the recorder to exist.
 */
export class ConfigRecorder extends Construct {
  /**
   * The underlying CfnConfigurationRecorder resource.
   */
  public readonly recorder: CfnConfigurationRecorder;

  /**
   * The name of the configuration recorder.
   */
  public readonly recorderName: string;

  /**
   * The role AWS Config assumes. Pass it to DeliveryChannel to grant it access
   * to the delivery bucket.
   */
  readonly role: IRole;

  constructor(scope: Construct, id: string, props: ConfigRecorderProps = {}) {
    super(scope, id);

    this.recorderName = props.recorderName ?? 'default';
    this.role =
      props.role ??
      new Role(this, 'Role', {
        assumedBy: new ServicePrincipal('config.amazonaws.com'),
        managedPolicies: [
          ManagedPolicy.fromAwsManagedPolicyName('service-role/AWS_ConfigRole'),
        ],
      });

    this.recorder = new CfnConfigurationRecorder(this, 'Resource', {
      name: this.recorderName,
      roleArn: this.role.roleArn,
      recordingGroup: {
        allSupported: true,
        includeGlobalResourceTypes: props.includeGlobalResourceTypes ?? true,
      },
    });
  }
}

/**
 * Properties for DeliveryChannel construct.
 */
export interface DeliveryChannelProps {
  /**
   * The name for the AWS Config delivery channel.
   * @default 'default'
   */
  readonly channelName?: string;

  /**
   * S3 bucket for AWS Config delivery channel.
   * Either bucket or bucketName must be provided.
   */
  readonly bucket?: IBucket;

  /**
   * Name of the S3 bucket for AWS Config delivery channel.
   * Either bucket or bucketName must be provided.
   */
  readonly bucketName?: string;

  /**
   * S3 key prefix for AWS Config delivery channel.
   * @default 'config'
   */
  readonly s3KeyPrefix?: string;

  /**
   * The SNS topic ARN to send notifications to.
   * @default - No SNS notifications
   */
  readonly snsTopicArn?: string;

  /**
   * The recorder's role, which is granted permission to write to the bucket and
   * publish to the SNS topic. A bucket in another account also needs a bucket
   * policy that allows the role.
   *
   * @default - No permissions are granted
   */
  readonly role?: IRole;
}

/**
 * AWS Config Delivery Channel.
 *
 * This construct creates an AWS Config delivery channel that delivers
 * configuration snapshots and configuration history files to an S3 bucket.
 */
export class DeliveryChannel extends Construct {
  /**
   * The underlying CfnDeliveryChannel resource.
   */
  public readonly channel: CfnDeliveryChannel;

  /**
   * The name of the delivery channel.
   */
  public readonly channelName: string;

  constructor(scope: Construct, id: string, props: DeliveryChannelProps) {
    super(scope, id);

    if (!props.bucket && !props.bucketName) {
      throw new Error('Either bucket or bucketName must be provided');
    }

    this.channelName = props.channelName ?? 'default';
    const bucket =
      props.bucket ?? Bucket.fromBucketName(this, 'Bucket', props.bucketName!);
    const s3KeyPrefix = props.s3KeyPrefix ?? 'config';

    this.channel = new CfnDeliveryChannel(this, 'Resource', {
      name: this.channelName,
      s3BucketName: bucket.bucketName,
      s3KeyPrefix,
      snsTopicArn: props.snsTopicArn,
    });

    if (props.role) {
      const keyPrefix = s3KeyPrefix === '' ? '' : `${s3KeyPrefix}/`;
      const grants = [
        bucket.grantPut(
          props.role,
          `${keyPrefix}AWSLogs/${Stack.of(this).account}/Config/*`,
        ),
        Grant.addToPrincipal({
          grantee: props.role,
          actions: ['s3:GetBucketAcl', 's3:ListBucket'],
          resourceArns: [bucket.bucketArn],
        }),
      ];
      if (props.snsTopicArn !== undefined) {
        grants.push(
          Grant.addToPrincipal({
            grantee: props.role,
            actions: ['sns:Publish'],
            resourceArns: [props.snsTopicArn],
          }),
        );
      }
      // AWS Config checks that it can write to the bucket when the channel is
      // created.
      for (const grant of grants) {
        grant.applyBefore(this.channel);
      }
    }
  }
}
