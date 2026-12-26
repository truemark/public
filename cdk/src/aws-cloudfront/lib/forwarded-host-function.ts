import {
  Function as CloudFrontFunction,
  FunctionCode,
  FunctionRuntime,
} from 'aws-cdk-lib/aws-cloudfront';
import {Construct} from 'constructs';

/**
 * CloudFront viewer-request function that copies the viewer `Host` into
 * `x-forwarded-host`. An origin behind the distribution, such as a Lambda
 * function URL, receives its own host name, so without this it cannot tell
 * which domain the browser used. Add `x-forwarded-host` to the behavior's
 * origin request headers too, or CloudFront drops it.
 */
export class ForwardedHostFunction extends Construct {
  readonly function: CloudFrontFunction;

  constructor(scope: Construct, id: string) {
    super(scope, id);

    this.function = new CloudFrontFunction(this, 'Function', {
      runtime: FunctionRuntime.JS_2_0,
      comment: 'Sets x-forwarded-host from the viewer Host header',
      code: FunctionCode.fromInline(`
function handler(event) {
  var request = event.request;
  var host = request.headers.host;
  if (host && host.value) {
    request.headers['x-forwarded-host'] = { value: host.value };
  }
  return request;
}
`),
    });
  }
}
