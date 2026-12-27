import {Duration} from 'aws-cdk-lib';
import {
  type Distribution,
  LambdaEdgeEventType,
  OriginProtocolPolicy,
  OriginSslPolicy,
} from 'aws-cdk-lib/aws-cloudfront';
import {HttpOrigin} from 'aws-cdk-lib/aws-cloudfront-origins';
import {RecordTarget} from 'aws-cdk-lib/aws-route53';
import {CloudFrontTarget} from 'aws-cdk-lib/aws-route53-targets';
import {Construct} from 'constructs';
import {
  BestOriginFunction,
  DistributionBuilder,
  Invalidation,
  StandardSecurityHeadersPolicy,
} from '../../aws-cloudfront/index';
import {DomainName, type DomainNameProps} from '../../aws-route53/index';

/** A path served by a different origin on the same distribution. */
export interface GraphEdgeExtraBehavior {
  /** CloudFront path pattern, without a leading slash. */
  readonly path: string;
  /** Origin DNS prefix; resolved through the same best-origin function. */
  readonly originPrefix: string;
  /**
   * Viewer headers forwarded to this origin. The default API policy forwards a
   * short allowlist, so a vendor signature header is dropped unless named here.
   */
  readonly additionalHeaders?: string[];
}

/**
 * Properties for GraphEdge.
 */
export interface GraphEdgeProps {
  /** Route53 zone holding the origin records. */
  readonly originZone: string;
  /** Route53 zones to serve the graph from, as `prefix.zone`. */
  readonly zones: string[];
  /**
   * Leaves the best-origin function off every behavior. Lambda@Edge replicas
   * can only be deleted after the function is disassociated, so deploy with
   * this set before removing the construct.
   *
   * @default false
   */
  readonly disassociateFunctions?: boolean;
  /**
   * Invalidate the whole distribution on deploy.
   *
   * @default false
   */
  readonly invalidate?: boolean;
  /** DNS prefix of the public graph domain. */
  readonly prefix: string;
  /** DNS prefix of the default origin. */
  readonly originPrefix: string;
  /** ARN of the WAFv2 web ACL to attach. */
  readonly webAclId?: string;
  /** @default 'Graph' */
  readonly comment?: string;
  readonly extraBehaviors?: GraphEdgeExtraBehavior[];
  /**
   * Viewer headers forwarded to the default origin, on top of the default API
   * policy's short allowlist.
   */
  readonly additionalHeaders?: string[];
  /**
   * Headers sent to the default origin that are not part of the cache key.
   * Use this for the headers CloudFront adds itself, such as
   * `CloudFront-Viewer-Address`, which differ on every request.
   */
  readonly originRequestHeaders?: string[];
  /**
   * Custom headers CloudFront adds to every origin request, including those of
   * `extraBehaviors`. Use this to inject a shared secret the origin validates,
   * so a caller that reaches the origin directly (bypassing this distribution
   * and its WAF) is rejected.
   */
  readonly originCustomHeaders?: Record<string, string>;
  /**
   * Extra domains to add to the ACM certificate as subject alternative names
   * only. These are not attached to the distribution as aliases and get no
   * Route53 records. Use this to pre-stage a domain on the certificate while
   * migrating it from another distribution, so it can be cut over without a
   * CNAMEAlreadyExists conflict.
   */
  readonly additionalCertificateDomains?: DomainNameProps[];
  /**
   * Extra domains served by this distribution. Added as aliases and
   * certificate subject alternative names, but no Route53 records are
   * created; the caller owns the records. Use this for domains migrated from
   * another distribution whose records must keep their existing logical IDs.
   */
  readonly additionalDomains?: DomainNameProps[];
}

// The origin answers CORS for the Origin it is sent, so a cached response must
// not be reused for another one.
function cacheKeyHeaders(additionalHeaders?: string[]): string[] {
  return ['Origin', ...(additionalHeaders ?? [])];
}

/**
 * CloudFront distribution in front of a GraphQL API deployed to one or more
 * regions. The origin records are latency CNAMEs, which a best-origin function
 * resolves so each request reaches its nearest region. CORS is left to the
 * origin. The stack must be in us-east-1.
 */
export class GraphEdge extends Construct {
  readonly urls: string[];
  readonly distribution: Distribution;
  constructor(scope: Construct, id: string, props: GraphEdgeProps) {
    super(scope, id);

    if (props.zones.length < 1) {
      throw new Error('At least one zone is required');
    }

    const domainNames = props.zones.map((zone) => {
      return new DomainName({
        prefix: props.prefix,
        zone,
      });
    });

    this.urls = domainNames.map(
      (domainName) => `https://${domainName.toString()}/`,
    );

    const additionalDomainNames = DomainName.fromProps(props.additionalDomains);

    // The primary domains stay first so they remain the certificate's common
    // name; the additional domains are appended as subject alternative names.
    const certificate = DomainName.createCertificateForDomains(
      this,
      'Certificate',
      [
        ...domainNames,
        ...additionalDomainNames,
        ...DomainName.fromProps(props.additionalCertificateDomains),
      ],
    );

    const bestOriginFunction = new BestOriginFunction(
      this,
      'BestOriginFunction',
      {
        description: `${props.comment ?? 'Graph'} best origin function`,
      },
    );

    const appOrigin = new HttpOrigin(
      `${props.originPrefix}.${props.originZone}`,
      {
        originId: props.originPrefix,
        protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY,
        originSslProtocols: [OriginSslPolicy.TLS_V1_2],
        customHeaders: props.originCustomHeaders,
        readTimeout: Duration.seconds(59),
        keepaliveTimeout: Duration.seconds(60),
      },
    );

    const responseHeadersPolicy = new StandardSecurityHeadersPolicy(
      this,
      'ResponseHeadersPolicy',
    );

    // No CORS edge function: CloudFront skips viewer-response functions when
    // the origin returns a status of 400 or more, so the origin must handle it.
    const edgeLambdas = props.disassociateFunctions
      ? []
      : [
          {
            eventType: LambdaEdgeEventType.ORIGIN_REQUEST,
            functionVersion: bestOriginFunction.currentVersion,
          },
        ];
    let builder = new DistributionBuilder(this, 'Default')
      .comment(props.comment ?? 'Graph')
      .domainNames(...domainNames, ...additionalDomainNames)
      .certificate(certificate)
      .webAclId(props.webAclId)
      .behavior(appOrigin)
      .apiDefaults(
        cacheKeyHeaders(props.additionalHeaders),
        props.originRequestHeaders,
      )
      .responseHeadersPolicy(responseHeadersPolicy)
      .edgeLambdas(edgeLambdas);
    // CDK rejects a second origin with the same id, so paths share theirs.
    const origins = new Map([[props.originPrefix, appOrigin]]);
    for (const extra of props.extraBehaviors ?? []) {
      const origin =
        origins.get(extra.originPrefix) ??
        new HttpOrigin(`${extra.originPrefix}.${props.originZone}`, {
          originId: extra.originPrefix,
          protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY,
          originSslProtocols: [OriginSslPolicy.TLS_V1_2],
          customHeaders: props.originCustomHeaders,
          readTimeout: Duration.seconds(59),
          keepaliveTimeout: Duration.seconds(60),
        });
      origins.set(extra.originPrefix, origin);
      builder = builder
        .behavior(origin, extra.path)
        .apiDefaults(cacheKeyHeaders(extra.additionalHeaders))
        .responseHeadersPolicy(responseHeadersPolicy)
        .edgeLambdas(edgeLambdas);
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
