import {runInNewContext} from 'node:vm';
import {Template} from 'aws-cdk-lib/assertions';
import {expect, test} from 'vitest';
import {HelperTest} from '../../helper.test';
import {
  ForwardedHostFunction,
  type ForwardedHostFunctionProps,
} from './forwarded-host-function';

function run(host: string, props?: ForwardedHostFunctionProps) {
  const stack = HelperTest.stack();
  new ForwardedHostFunction(stack, 'ForwardedHost', props);
  const [fn] = Object.values(
    Template.fromStack(stack).findResources('AWS::CloudFront::Function'),
  );
  // Node runs this, but the CloudFront runtime has no for...of.
  expect(fn.Properties.FunctionCode).not.toMatch(/for \([^;)]* of /);
  const request = {
    uri: '/auth/callback',
    headers: {host: {value: host}},
    querystring: {
      code: {value: 'a'},
      x: {value: '1', multiValue: [{value: '1'}, {value: '2'}]},
    },
  };
  return runInNewContext(
    `${fn.Properties.FunctionCode}; handler({request: request})`,
    {request},
  );
}

test('forwards the viewer host', () => {
  for (const [host, props] of [
    ['www.example.com', undefined],
    ['example.com', {redirectWww: true}],
  ] as const) {
    expect(run(host, props).headers['x-forwarded-host'].value).toBe(host);
  }
});

test('redirectWww redirects a www host and keeps the query string', () => {
  const response = run('www.example.com', {redirectWww: true});
  expect(response.statusCode).toBe(301);
  expect(response.headers.location.value).toBe(
    'https://example.com/auth/callback?code=a&x=1&x=2',
  );
});
