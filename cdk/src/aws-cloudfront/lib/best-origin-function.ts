import {RemovalPolicy} from 'aws-cdk-lib';
import {
  Code,
  Function as LambdaFunction,
  Runtime,
} from 'aws-cdk-lib/aws-lambda';
import type {Construct} from 'constructs';

const HANDLER_CODE = `const dns = require('dns');

const ttl = 1000 * 60 * 2; // 2 minutes
const cache = {};

function getBestOrigin(host) {
  const now = Date.now();
  const entry = cache[host];
  if (entry && now < entry.expires) {
    return Promise.resolve(entry.bestOrigin);
  }
  return new Promise((resolve) => {
    dns.resolveCname(host, (err, addr) => {
      if (!addr) {
        console.error('best-origin: no CNAME for host', host, err);
        resolve(null);
      } else {
        cache[host] = {bestOrigin: addr[0], expires: now + ttl};
        resolve(addr[0]);
      }
    });
  });
}

function internalServerError() {
  return {
    status: '500',
    statusDescription: 'Internal Server Error',
    headers: {
      'content-type': [{key: 'Content-Type', value: 'application/json'}],
    },
    body: JSON.stringify({errorMessage: 'Internal Server Error'}),
  };
}

exports.handler = async (event) => {
  const request = event.Records[0].cf.request;
  const origin = request.origin && request.origin.custom && request.origin.custom.domainName;
  if (!origin) {
    console.error('best-origin: no origin on request');
    return internalServerError();
  }
  const bestOrigin = await getBestOrigin(origin);
  if (!bestOrigin) {
    return internalServerError();
  }
  request.headers['host'] = [{key: 'host', value: bestOrigin}];
  request.headers['original-origin'] = [{key: 'original-origin', value: origin}];
  request.origin.custom.domainName = bestOrigin;
  return request;
};
`;

/**
 * Properties for BestOriginFunction.
 */
export interface BestOriginFunctionProps {
  /**
   * Description of the function.
   */
  readonly description?: string;
}

/**
 * Lambda@Edge function that uses Route 53 latency-based CNAME records to
 * pick the best origin for a request. Resolves the configured origin's CNAME
 * with a 2-minute in-memory cache, rewrites the request's `host` header and
 * origin domain to the resolved target, and preserves the original origin in
 * an `original-origin` header.
 *
 * Associate it with the ORIGIN_REQUEST event. The stack must be in us-east-1,
 * which is where CloudFront requires Lambda@Edge functions to live.
 */
export class BestOriginFunction extends LambdaFunction {
  constructor(
    scope: Construct,
    id: string,
    props: BestOriginFunctionProps = {},
  ) {
    super(scope, id, {
      description: props.description,
      code: Code.fromInline(HANDLER_CODE),
      handler: 'index.handler',
      runtime: Runtime.NODEJS_24_X,
      memorySize: 128,
      // Lambda refuses to delete a version while CloudFront holds replicas of it,
      // which it still does when CloudFormation cleans up after an update.
      currentVersionOptions: {removalPolicy: RemovalPolicy.RETAIN},
    });
  }
}
