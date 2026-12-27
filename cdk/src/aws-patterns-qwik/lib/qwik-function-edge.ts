import {existsSync, readdirSync} from 'node:fs';
import {join} from 'node:path';
import {Duration} from 'aws-cdk-lib';
import {
  Function as CloudFrontFunction,
  type Distribution,
  type EdgeLambda,
  type FunctionAssociation,
  FunctionCode,
  FunctionEventType,
  FunctionRuntime,
  type IResponseHeadersPolicy,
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
  type RobotsBehavior,
  StandardSecurityHeadersPolicy,
} from '../../aws-cloudfront/index';
import {SEARCH_FUNCTION} from '../../aws-cloudfront/lib/search-function';
import {DomainName} from '../../aws-route53/index';

/**
 * Domain name served by a QwikFunctionEdge.
 */
export interface QwikFunctionEdgeDomainName {
  /** @default - the zone apex */
  readonly prefix?: string;
  readonly zone: string;
}

/**
 * An application route that needs request headers the default behavior drops.
 */
export interface QwikFunctionEdgeApiBehavior {
  /** CloudFront path pattern. */
  readonly path: string;
  /**
   * Headers to forward to the application and add to the cache key. There is
   * room for two. Include X-Qrl if the route has pages, because `server$` calls
   * need it; it is left out to keep both free for routes such as webhooks.
   */
  readonly headers: string[];
}

/**
 * What QwikFunctionEdgeProps.configureBehaviors is given to work with.
 */
export interface QwikFunctionEdgeContext {
  readonly builder: DistributionBuilder;
  readonly responseHeadersPolicy: IResponseHeadersPolicy;
  /**
   * An origin behind a latency CNAME needs these to reach its nearest region.
   * Empty when disassociateFunctions is set.
   */
  readonly originRequestEdgeLambdas: EdgeLambda[];
  /**
   * The www redirect, robots.txt and x-forwarded-host function. Empty when
   * disassociateFunctions is set.
   */
  readonly viewerRequestFunctions: FunctionAssociation[];
}

/**
 * Adds behaviors to the distribution of a QwikFunctionEdge.
 */
export interface IQwikFunctionEdgeBehaviors {
  /**
   * Called after the application and content behaviors are added.
   */
  configureBehaviors(context: QwikFunctionEdgeContext): void;
}

/**
 * Properties for QwikFunctionEdge.
 */
export interface QwikFunctionEdgeProps {
  /**
   * Path to the Qwik application. Each directory in its `public` directory is
   * served from the content origin.
   */
  readonly entry: string;
  /**
   * Route53 zone holding the origin records (QwikFunctionDomainConfig.zone).
   */
  readonly originZone: string;
  /**
   * QwikFunctionDomainConfig.functionPrefix
   */
  readonly originFunctionPrefix: string;
  /**
   * QwikFunctionDomainConfig.contentPrefix
   */
  readonly originContentPrefix: string;
  /**
   * Domain names to serve. Each also gets a `www` name whose pages redirect to
   * it. Static content is served on both, to spare it the edge function.
   */
  readonly domainNames: QwikFunctionEdgeDomainName[];
  /**
   * How to answer /robots.txt. With 'None' the request goes to the application.
   *
   * @default 'Allow'
   */
  readonly robotsBehavior?: RobotsBehavior;
  /**
   * Invalidate the whole distribution on deploy.
   *
   * @default false
   */
  readonly invalidate?: boolean;
  readonly comment?: string;
  /**
   * Leaves the edge functions off every behavior. Lambda@Edge replicas can only
   * be deleted after the function is disassociated, so deploy with this set
   * before removing the construct.
   *
   * @default false
   */
  readonly disassociateFunctions?: boolean;
  /**
   * More path patterns to serve from the content origin.
   */
  readonly additionalContentPaths?: string[];
  /**
   * ARN of the WAFv2 web ACL to attach.
   */
  readonly webAclId?: string;
  /**
   * Send /sitemap.xml to the application instead of the content origin.
   *
   * @default false
   */
  readonly dynamicSitemap?: boolean;
  /**
   * Routes that need more request headers. They get their own behaviors because
   * an origin request policy allows 10 headers and the default one is full.
   */
  readonly additionalApiBehaviors?: QwikFunctionEdgeApiBehavior[];
  /**
   * Adds behaviors for paths served by other origins, such as a graph.
   */
  readonly additionalBehaviors?: IQwikFunctionEdgeBehaviors;
  /**
   * Headers CloudFront adds to every request to the application, such as a
   * shared secret that lets it refuse requests that bypass the distribution.
   */
  readonly originCustomHeaders?: Record<string, string>;
  /**
   * Headers sent to the application without joining the cache key, such as
   * CloudFront-Viewer-Address. They take the place of Sec-Fetch-Dest, because
   * the default behavior's origin request policy is otherwise full.
   */
  readonly originOnlyHeaders?: string[];
}

/**
 * CloudFront distribution for a Qwik application deployed with QwikFunction to
 * one or more regions. The stack must be in us-east-1.
 */
export class QwikFunctionEdge extends Construct {
  readonly url: string;
  readonly distribution: Distribution;
  constructor(scope: Construct, id: string, props: QwikFunctionEdgeProps) {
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

    const bestOriginFunction = new BestOriginFunction(
      this,
      'BestOriginFunction',
    );

    const robotsBehavior = props.robotsBehavior ?? 'Allow';
    const robotsHandler =
      robotsBehavior === 'None'
        ? ''
        : `
  if (request.uri === '/robots.txt') {
    return {
      statusCode: 200,
      statusDescription: 'OK',
      headers: { 'content-type': { value: 'text/plain' } },
      body: 'User-agent: *\\n${robotsBehavior}: /',
    };
  }
`;

    const headerProcessingFunction = new CloudFrontFunction(
      this,
      'HeaderProcessingFunction',
      {
        code: FunctionCode.fromInline(`${SEARCH_FUNCTION}
function handler(event) {
  const request = event.request;
  const headers = request.headers;
  const host = headers.host ? headers.host.value : undefined;

  if (host && host.startsWith('www.')) {
    return {
      statusCode: 301,
      statusDescription: 'Moved Permanently',
      headers: {
        location: { value: \`https://\${host.slice(4)}\${request.uri}\${search(request.querystring)}\` }
      }
    };
  }
${robotsHandler}
  if (host) {
    headers['x-forwarded-host'] = { value: host };
  }
  return request;
}`),
        runtime: FunctionRuntime.JS_2_0,
      },
    );

    const originRequestEdgeLambdas: EdgeLambda[] = props.disassociateFunctions
      ? []
      : [
          {
            eventType: LambdaEdgeEventType.ORIGIN_REQUEST,
            functionVersion: bestOriginFunction.currentVersion,
          },
        ];
    const viewerRequestFunctions: FunctionAssociation[] =
      props.disassociateFunctions
        ? []
        : [
            {
              eventType: FunctionEventType.VIEWER_REQUEST,
              function: headerProcessingFunction,
            },
          ];

    const appOrigin = new HttpOrigin(
      `${props.originFunctionPrefix}.${props.originZone}`,
      {
        originId: props.originFunctionPrefix,
        customHeaders: props.originCustomHeaders,
        protocolPolicy: OriginProtocolPolicy.HTTPS_ONLY,
        originSslProtocols: [OriginSslPolicy.TLS_V1_2],
        readTimeout: Duration.seconds(59),
        keepaliveTimeout: Duration.seconds(60),
      },
    );

    // S3 website endpoints only speak HTTP.
    const contentOrigin = new HttpOrigin(
      `${props.originContentPrefix}.${props.originZone}`,
      {
        originId: props.originContentPrefix,
        protocolPolicy: OriginProtocolPolicy.HTTP_ONLY,
      },
    );

    const responseHeadersPolicy = new StandardSecurityHeadersPolicy(
      this,
      'ResponseHeadersPolicy',
    );

    const builder = new DistributionBuilder(this, 'Default')
      .comment(props.comment)
      .domainNames(...domainNames)
      .certificate(certificate)
      .webAclId(props.webAclId);
    builder
      .behavior(appOrigin)
      // Qwik RPC calls carry X-Qrl. Sec-Fetch-Dest lets a route tell an embedded
      // request from a direct navigation.
      .apiDefaults(
        props.originOnlyHeaders
          ? ['X-Qrl', 'x-forwarded-host']
          : ['X-Qrl', 'x-forwarded-host', 'Sec-Fetch-Dest'],
        props.originOnlyHeaders,
      )
      .responseHeadersPolicy(responseHeadersPolicy)
      .edgeLambdas(originRequestEdgeLambdas)
      .functionAssociations(viewerRequestFunctions);

    for (const apiBehavior of props.additionalApiBehaviors ?? []) {
      builder
        .behavior(appOrigin, apiBehavior.path)
        .apiDefaults(['x-forwarded-host', ...apiBehavior.headers])
        .responseHeadersPolicy(responseHeadersPolicy)
        .edgeLambdas(originRequestEdgeLambdas)
        .functionAssociations(viewerRequestFunctions);
    }

    const publicPath = join(props.entry, 'public');
    const publicDirectories = existsSync(publicPath)
      ? readdirSync(publicPath, {withFileTypes: true})
          .filter((entry) => entry.isDirectory())
          .map((entry) => `${entry.name}/*`)
      : [];
    // A Set, because adding a behavior for the same path twice fails synthesis.
    for (const contentPath of new Set([
      'build/*',
      'assets/*',
      'favicon*',
      'logo.svg',
      'android-*',
      'apple-*',
      '404.html',
      'service-worker.js',
      'qwik-prefetch-service-worker.js',
      'q-manifest.json',
      'manifest.json',
      ...(props.dynamicSitemap ? [] : ['sitemap.xml']),
      ...publicDirectories,
      ...(props.additionalContentPaths ?? []),
    ])) {
      builder
        .behavior(contentOrigin, contentPath)
        .edgeLambdas(originRequestEdgeLambdas)
        .s3Defaults();
    }

    props.additionalBehaviors?.configureBehaviors({
      builder,
      responseHeadersPolicy,
      originRequestEdgeLambdas,
      viewerRequestFunctions,
    });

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
