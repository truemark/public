import {Duration} from 'aws-cdk-lib';
import {
  type Distribution,
  FunctionEventType,
  LambdaEdgeEventType,
  OriginProtocolPolicy,
  OriginSslPolicy,
} from 'aws-cdk-lib/aws-cloudfront';
import {HttpOrigin} from 'aws-cdk-lib/aws-cloudfront-origins';
import {RecordTarget} from 'aws-cdk-lib/aws-route53';
import {CloudFrontTarget} from 'aws-cdk-lib/aws-route53-targets';
import type {IBucket} from 'aws-cdk-lib/aws-s3';
import {Construct} from 'constructs';
import {
  BestOriginFunction,
  DistributionBuilder,
  ForwardedHostFunction,
  Invalidation,
  type RobotsBehavior,
  StandardSecurityHeadersPolicy,
} from '../../aws-cloudfront/index';
import {oacBucketOrigin} from '../../aws-cloudfront/lib/oac-bucket-origin';
import {DomainName} from '../../aws-route53/index';

/**
 * Domain name served by a SpaEdge.
 */
export interface SpaEdgeDomainNameProps {
  /** @default - the zone apex */
  readonly prefix?: string;
  readonly zone: string;
}

/**
 * Bucket served by a SpaEdge.
 */
export interface SpaEdgeBucketProps {
  /** Must already let CloudFront read it, as SpaBucket does. */
  readonly bucket: IBucket;
  /** Origin Access Control id of the bucket (SpaBucket.originAccessControlId). */
  readonly oacId: string;
}

/**
 * Properties for SpaEdge.
 */
export interface SpaEdgeProps {
  readonly comment?: string;
  /** Domain names to serve. Each also gets a `www` name that redirects to it. */
  readonly domainNames: SpaEdgeDomainNameProps[];
  /** ARN of the WAFv2 web ACL to attach. */
  readonly webAclId?: string;
  readonly primaryBucket: SpaEdgeBucketProps;
  /** Bucket in another region to use when the primary returns a 5xx. */
  readonly secondaryBucket?: SpaEdgeBucketProps;
  /**
   * Host name of a latency CNAME for an auth function to serve at `/auth/*`.
   * The fallback to the index file covers the whole distribution, so a 403 or
   * 404 from this origin reaches the browser as a 200 with the index file.
   *
   * @default - no `/auth/*` behavior
   */
  readonly authOrigin?: string;
  /**
   * The index file of the application (SpaBucketProps.indexFile).
   *
   * @default 'index.html'
   */
  readonly indexFile?: string;
  /**
   * Leaves the edge functions off the `/auth/*` behavior. Lambda@Edge replicas
   * can only be deleted after the function is disassociated, so deploy with this
   * set before removing authOrigin or the construct.
   *
   * @default false
   */
  readonly disassociateFunctions?: boolean;
  /** @default 'Disallow' */
  readonly robotsBehavior?: RobotsBehavior;
  /**
   * Invalidate the whole distribution on deploy.
   *
   * @default false
   */
  readonly invalidate?: boolean;
}

/**
 * CloudFront distribution for a single page application held in one or two
 * SpaBuckets. Paths that are not files get the index file, so the client router
 * can handle them. The stack must be in us-east-1.
 */
export class SpaEdge extends Construct {
  readonly url: string;
  readonly distribution: Distribution;
  constructor(scope: Construct, id: string, props: SpaEdgeProps) {
    super(scope, id);

    if (props.domainNames.length < 1) {
      throw new Error('At least one domain name is required');
    }

    const domainNames = props.domainNames.map((domainName) => {
      return new DomainName({
        prefix: domainName.prefix ?? '',
        zone: domainName.zone,
      });
    });
    for (const domainName of domainNames) {
      if (domainName.toString().startsWith('www.')) {
        throw new Error(
          `${domainName} would redirect to a domain that is not served. Pass the name without www; the www name is added for you.`,
        );
      }
    }
    this.url = `https://${domainNames[0].toString()}/`;
    const wwwDomainNames = props.domainNames.map((domainName) => {
      return new DomainName({
        prefix: domainName.prefix ? `www.${domainName.prefix}` : 'www',
        zone: domainName.zone,
      });
    });
    domainNames.push(...wwwDomainNames);

    const certificate = DomainName.createCertificateForDomains(
      this,
      'Certificate',
      domainNames,
    );

    const responseHeadersPolicy = new StandardSecurityHeadersPolicy(
      this,
      'ResponseHeadersPolicy',
    );

    const primaryOrigin = oacBucketOrigin(
      this,
      'Primary',
      props.primaryBucket.bucket,
      props.primaryBucket.oacId,
    );
    const secondaryOrigin = props.secondaryBucket
      ? oacBucketOrigin(
          this,
          'Secondary',
          props.secondaryBucket.bucket,
          props.secondaryBucket.oacId,
        )
      : undefined;

    const indexFile = props.indexFile ?? 'index.html';
    const builder = new DistributionBuilder(this, 'Default')
      .comment(props.comment)
      .domainNames(...domainNames)
      .certificate(certificate)
      .webAclId(props.webAclId)
      // S3 returns 403 for a path that isn't an object, such as a client route.
      // The ttl is 0 so a cached error page can't outlive the next deploy.
      .errorResponse({
        httpStatus: 403,
        responseHttpStatus: 200,
        responsePagePath: `/${indexFile}`,
        ttl: Duration.seconds(0),
      })
      .errorResponse({
        httpStatus: 404,
        responseHttpStatus: 200,
        responsePagePath: `/${indexFile}`,
        ttl: Duration.seconds(0),
      })
      .behavior(primaryOrigin)
      .fallbackOrigin(secondaryOrigin)
      .s3Defaults()
      .responseHeadersPolicy(responseHeadersPolicy)
      .redirectFunction({
        indexFile,
        robotsBehavior: props.robotsBehavior ?? 'Disallow',
        wwwRedirectBehavior: 'RedirectToApex',
      });

    if (props.authOrigin !== undefined) {
      const bestOriginFunction = new BestOriginFunction(
        this,
        'BestOriginFunction',
      );
      // Lets the auth function scope its session cookie to the domain the
      // browser used.
      const forwardedHostFunction = new ForwardedHostFunction(
        this,
        'ForwardedHostFunction',
        // Signing in on the www name could set a cookie the application, which
        // is only served without www, never receives.
        {redirectWww: true},
      );
      builder
        .behavior(
          new HttpOrigin(props.authOrigin, {
            originId: 'auth-origin',
            protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY,
            originSslProtocols: [OriginSslPolicy.TLS_V1_2],
            readTimeout: Duration.seconds(59),
            keepaliveTimeout: Duration.seconds(60),
          }),
          '/auth/*',
        )
        .apiDefaults(['X-Qrl', 'x-forwarded-host'])
        .responseHeadersPolicy(responseHeadersPolicy)
        .functionAssociations(
          props.disassociateFunctions
            ? []
            : [
                {
                  eventType: FunctionEventType.VIEWER_REQUEST,
                  function: forwardedHostFunction.function,
                },
              ],
        )
        .edgeLambdas(
          props.disassociateFunctions
            ? []
            : [
                {
                  eventType: LambdaEdgeEventType.ORIGIN_REQUEST,
                  functionVersion: bestOriginFunction.currentVersion,
                },
              ],
        );
    }

    this.distribution = builder.toDistribution();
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
