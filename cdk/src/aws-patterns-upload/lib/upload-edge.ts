import {Duration} from 'aws-cdk-lib';
import {CachedMethods, type Distribution} from 'aws-cdk-lib/aws-cloudfront';
import {RecordTarget} from 'aws-cdk-lib/aws-route53';
import {CloudFrontTarget} from 'aws-cdk-lib/aws-route53-targets';
import type {IBucket} from 'aws-cdk-lib/aws-s3';
import {Construct} from 'constructs';
import {
  DistributionBuilder,
  Invalidation,
  StandardSecurityHeadersPolicy,
} from '../../aws-cloudfront/index';
import {oacBucketOrigin} from '../../aws-cloudfront/lib/oac-bucket-origin';
import {DomainName} from '../../aws-route53/index';

/**
 * Properties for UploadEdge.
 */
export interface UploadEdgeProps {
  readonly comment?: string;
  /**
   * Route53 hosted zones to serve the distribution from. An A record is
   * created in each zone pointing `prefix.zone` at the distribution.
   */
  readonly zones: string[];
  /**
   * Subdomain prefix for the public upload URL. Defaults to 'uploads', e.g.
   * uploads.example.com.
   *
   * @default 'uploads'
   */
  readonly prefix?: string;
  /**
   * The public upload bucket to serve. Must already let CloudFront read it, as
   * UploadBucket does.
   */
  readonly bucket: IBucket;
  /**
   * Origin Access Control id of the bucket (UploadBucket.originAccessControlId)
   * so CloudFront can read from the otherwise-private bucket.
   */
  readonly oacId: string;
  readonly webAclId?: string;
  /**
   * Invalidate the whole distribution on deploy. Object keys are immutable, so
   * this is off by default.
   *
   * @default false
   */
  readonly invalidate?: boolean;
}

/**
 * A CloudFront distribution that serves files from the public upload bucket at
 * a stable, cached URL on a custom domain. Read-only: uploads are written
 * straight to S3 with a presigned POST, never through CloudFront, so only
 * reads are exposed. The bucket stays private and is reached through Origin
 * Access Control. The stack must be in us-east-1.
 */
export class UploadEdge extends Construct {
  readonly urls: string[];
  readonly distribution: Distribution;
  constructor(scope: Construct, id: string, props: UploadEdgeProps) {
    super(scope, id);

    if (props.zones.length < 1) {
      throw new Error('At least one zone is required');
    }

    const prefix = props.prefix ?? 'uploads';
    const domainNames = props.zones.map(
      (zone) => new DomainName({prefix, zone}),
    );

    this.urls = domainNames.map(
      (domainName) => `https://${domainName.toString()}/`,
    );

    const certificate = DomainName.createCertificateForDomains(
      this,
      'Certificate',
      domainNames,
    );

    const origin = oacBucketOrigin(this, 'Uploads', props.bucket, props.oacId);

    const responseHeadersPolicy = new StandardSecurityHeadersPolicy(
      this,
      'ResponseHeadersPolicy',
      {
        // Public files are read cross-origin from the app; only reads are served.
        corsBehavior: {
          accessControlAllowCredentials: false,
          accessControlAllowHeaders: ['*'],
          accessControlAllowMethods: ['GET', 'HEAD'],
          accessControlAllowOrigins: ['*'],
          accessControlExposeHeaders: ['*'],
          accessControlMaxAge: Duration.seconds(600),
          originOverride: true,
        },
      },
    );

    this.distribution = new DistributionBuilder(this, 'Default')
      .comment(props.comment ?? 'Uploads')
      .domainNames(...domainNames)
      .certificate(certificate)
      .webAclId(props.webAclId)
      .behavior(origin)
      .s3Defaults()
      // S3 answers OPTIONS according to the Origin, which is not in the cache
      // key, so a 403 for one site could be served to another.
      .cachedMethods(CachedMethods.CACHE_GET_HEAD)
      .responseHeadersPolicy(responseHeadersPolicy)
      .toDistribution();

    const target = new CloudFrontTarget(this.distribution);
    for (const domainName of domainNames) {
      domainName.createARecord(this, RecordTarget.fromAlias(target));
    }

    if (props.invalidate ?? false) {
      new Invalidation(this, 'Invalidation', {
        distributionId: this.distribution.distributionId,
        paths: ['/*'],
      });
    }
  }
}
