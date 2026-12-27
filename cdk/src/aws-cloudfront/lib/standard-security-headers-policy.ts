import {Duration} from 'aws-cdk-lib';
import {
  ResponseHeadersPolicy,
  type ResponseHeadersPolicyProps,
} from 'aws-cdk-lib/aws-cloudfront';
import type {Construct} from 'constructs';

/**
 * Response headers policy that sends `X-Content-Type-Options: nosniff` and a
 * one year `Strict-Transport-Security` covering subdomains. Anything passed in
 * `props` is added to the policy; `securityHeadersBehavior` replaces the default.
 */
export class StandardSecurityHeadersPolicy extends ResponseHeadersPolicy {
  constructor(
    scope: Construct,
    id: string,
    props?: ResponseHeadersPolicyProps,
  ) {
    super(scope, id, {
      securityHeadersBehavior: {
        contentTypeOptions: {
          override: true,
        },
        strictTransportSecurity: {
          accessControlMaxAge: Duration.days(365),
          includeSubdomains: true,
          override: true,
        },
      },
      ...props,
    });
  }
}
