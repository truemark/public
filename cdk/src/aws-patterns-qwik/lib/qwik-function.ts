import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {Duration, Fn, RemovalPolicy} from 'aws-cdk-lib';
import {LambdaDeploymentConfig} from 'aws-cdk-lib/aws-codedeploy';
import {
  Architecture,
  Code,
  type FunctionUrl,
  FunctionUrlAuthType,
  InvokeMode,
  Runtime,
} from 'aws-cdk-lib/aws-lambda';
import {RetentionDays} from 'aws-cdk-lib/aws-logs';
import {CacheControl} from 'aws-cdk-lib/aws-s3-deployment';
import type {Construct} from 'constructs';
import {ExtendedNodejsFunction} from '../../aws-lambda/index';
import {DomainName} from '../../aws-route53/index';
import {type BucketDeploymentConfig, WebsiteBucket} from '../../aws-s3/index';

/**
 * Origin records created for a QwikFunction.
 */
export interface QwikFunctionDomainConfig {
  /**
   * DNS prefix of the record for the content bucket.
   */
  readonly contentPrefix: string;
  /**
   * DNS prefix of the record for the function URL.
   */
  readonly functionPrefix: string;
  /**
   * Route53 zone to create the records in.
   */
  readonly zone: string;
}

/**
 * Properties for QwikFunction.
 */
export interface QwikFunctionProps {
  /**
   * Path to the built Qwik application. Must contain `server` and `dist`.
   */
  readonly entry: string;
  /**
   * Handler exported by the application's AWS Lambda adapter.
   *
   * @default - 'entry_aws-lambda.qwikApp', the name Qwik's starter uses, if the
   * build has that file, otherwise 'entry-aws-lambda.qwikApp'
   */
  readonly handler?: string;
  /**
   * Shift 10% of traffic to a new version for 5 minutes before the rest,
   * instead of all of it at once.
   *
   * @default false
   */
  readonly canaryDeploy?: boolean;
  /**
   * Name of the CloudWatch log group to use for the function.
   */
  readonly logGroupName: string;
  /**
   * @default RetentionDays.ONE_WEEK
   */
  readonly logRetentionDays?: RetentionDays;
  /**
   * Environment variables to add to, or replace, the defaults.
   */
  readonly environment?: Record<string, string>;
  /**
   * Origin records to create. Pass the same values to QwikFunctionEdge.
   */
  readonly domainConfig: QwikFunctionDomainConfig;
  /**
   * Additional content to deploy to the content bucket. Unlike other bucket
   * deployments these do not prune unless told to, because pruning would delete
   * the application's own files.
   */
  readonly additionalContent?: BucketDeploymentConfig[];
  /**
   * Memory size of the function in MiB. The default is one full vCPU.
   *
   * @default 1792
   */
  readonly memorySize?: number;
}

function defaultHandler(entry: string): string {
  const hasStarterName = ['js', 'mjs', 'cjs'].some((extension) =>
    existsSync(join(entry, 'server', `entry_aws-lambda.${extension}`)),
  );
  return hasStarterName
    ? 'entry_aws-lambda.qwikApp'
    : 'entry-aws-lambda.qwikApp';
}

/**
 * Lambda function running a Qwik application, with a bucket for its static
 * content. Both get latency CNAMEs, so the construct can be deployed to several
 * regions behind one QwikFunctionEdge.
 */
export class QwikFunction extends ExtendedNodejsFunction {
  readonly functionUrl: FunctionUrl;
  readonly contentBucket: WebsiteBucket;
  constructor(scope: Construct, id: string, props: QwikFunctionProps) {
    super(scope, id, {
      code: Code.fromAsset(join(props.entry, 'server')),
      handler: props.handler ?? defaultHandler(props.entry),
      memorySize: props.memorySize ?? 1792,
      timeout: Duration.seconds(29),
      runtime: Runtime.NODEJS_24_X,
      architecture: Architecture.ARM_64,
      logConfig: {
        logGroupName: props.logGroupName,
        retention: props.logRetentionDays ?? RetentionDays.ONE_WEEK,
      },
      environment: {
        NODE_OPTIONS:
          '--enable-source-maps --experimental-sqlite --no-warnings',
        HOST_HEADER: 'x-forwarded-host',
        PROTOCOL_HEADER: 'x-forwarded-proto',
        ...props.environment,
      },
      createAlarms: false,
      criticalAlarmOptions: {
        maxLogCount: 0,
      },
      warningAlarmOptions: {
        maxLogCount: 0,
      },
      deploymentOptions: {
        createDeployment: true,
        includeCriticalAlarms: false,
        deploymentConfig: props.canaryDeploy
          ? LambdaDeploymentConfig.CANARY_10PERCENT_5MINUTES
          : LambdaDeploymentConfig.ALL_AT_ONCE,
      },
    });

    if (!this.deployment) {
      throw new Error('deployment was not created');
    }
    this.functionUrl = this.deployment.alias.addFunctionUrl({
      authType: FunctionUrlAuthType.NONE,
      invokeMode: InvokeMode.BUFFERED,
    });

    new DomainName({
      prefix: props.domainConfig.functionPrefix,
      zone: props.domainConfig.zone,
    }).createLatencyCnameRecord(
      this,
      Fn.select(
        0,
        Fn.split('/', Fn.select(1, Fn.split('//', this.functionUrl.url))),
      ),
    );

    this.contentBucket = new WebsiteBucket(this, 'Content', {
      removalPolicy: RemovalPolicy.DESTROY,
    });

    new DomainName({
      prefix: props.domainConfig.contentPrefix,
      zone: props.domainConfig.zone,
    }).createLatencyCnameRecord(
      this,
      this.contentBucket.bucketWebsiteDomainName,
    );

    const immutable = [
      CacheControl.setPublic(),
      CacheControl.maxAge(Duration.days(365)),
      CacheControl.immutable(),
    ];
    // Never prune. A browser session that is already open still loads the
    // previous build's hashed chunks, and deleting them would break it until
    // the page is reloaded.
    this.contentBucket.deploy([
      {
        source: join(props.entry, 'dist'),
        // Globs, because `build` alone matches only a file of that name and the
        // hashed chunks would be uploaded here with the short cache header.
        exclude: ['build/*', 'assets/*'],
        prune: false,
        cacheControl: [
          CacheControl.maxAge(Duration.minutes(1)),
          CacheControl.sMaxAge(Duration.minutes(2)),
          CacheControl.mustRevalidate(),
        ],
      },
      {
        // Filtered from `dist`, because a build without assets has no `assets`
        // directory to use as the source.
        source: join(props.entry, 'dist'),
        exclude: ['*'],
        include: ['assets/*'],
        prune: false,
        cacheControl: immutable,
      },
      {
        source: join(props.entry, 'dist', 'build'),
        prefix: 'build',
        prune: false,
        cacheControl: immutable,
      },
      ...(props.additionalContent ?? []).map((content) => ({
        ...content,
        prune: content.prune ?? false,
      })),
    ]);

    // Without this CloudFormation can shift traffic before the upload is done,
    // and the new version serves HTML naming chunks that do not exist yet.
    this.deployment.alias.node.addDependency(this.contentBucket);
  }
}
