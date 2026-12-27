import {CfnConformancePack} from 'aws-cdk-lib/aws-config';
import type {IBucket} from 'aws-cdk-lib/aws-s3';
import {Construct} from 'constructs';
import {buildConformancePackConfig} from './conformance-pack-config';

/**
 * Properties for ConformancePack.
 */
export interface ConformancePackProps {
  /**
   * The name of the conformance pack. Must be one of the names in
   * CONFORMANCE_PACK_TEMPLATES unless templateBody or templateS3Uri is provided.
   */
  readonly packName: string;

  /**
   * Prefix to add to the conformance pack name.
   *
   * @default - No prefix
   */
  readonly packNamePrefix?: string;

  /**
   * Custom template body, up to 51,200 bytes. Mutually exclusive with
   * templateS3Uri.
   *
   * @default - The bundled template matching packName
   */
  readonly templateBody?: string;

  /**
   * S3 URI (s3://bucket/key) of a custom template, up to 300 KB. The bucket must
   * be in the same region as the conformance pack. Mutually exclusive with
   * templateBody.
   *
   * @default - The bundled template matching packName
   */
  readonly templateS3Uri?: string;

  /**
   * Input parameters for the conformance pack. Names must match the Parameters
   * section at the top of the template, which also lists the defaults. For
   * bundled packs, CONFORMANCE_PACK_TEMPLATES maps each pack to its file in the
   * link below.
   *
   * @see https://github.com/awslabs/aws-config-rules/tree/4ba27e80ed96fc5e94acc298bf2ad888c340826e/aws-config-conformance-packs
   * @default - The template's default values
   */
  readonly inputParameters?: Record<string, string>;

  /**
   * S3 bucket where AWS Config stores conformance pack templates. Takes
   * precedence over deliveryBucketName.
   *
   * @default - No delivery bucket
   */
  readonly deliveryBucket?: IBucket;

  /**
   * Name of the S3 bucket where AWS Config stores conformance pack templates.
   *
   * @default - No delivery bucket
   */
  readonly deliveryBucketName?: string;

  /**
   * Key prefix used in the delivery bucket.
   *
   * @default 'config'
   */
  readonly deliveryS3KeyPrefix?: string;
}

/**
 * Deploys an AWS Config conformance pack to a single account and region.
 *
 * AWS Config recording must be enabled in the account and region first.
 */
export class ConformancePack extends Construct {
  /**
   * The underlying CfnConformancePack resource.
   */
  readonly conformancePack: CfnConformancePack;

  /**
   * The name of the conformance pack, including the prefix.
   */
  readonly conformancePackName: string;

  constructor(scope: Construct, id: string, props: ConformancePackProps) {
    super(scope, id);
    const config = buildConformancePackConfig(this, props, 256);
    this.conformancePackName = config.conformancePackName;
    this.conformancePack = new CfnConformancePack(this, 'Resource', config);
  }
}
