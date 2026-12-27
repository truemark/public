import {runInNewContext} from 'node:vm';
import {Template} from 'aws-cdk-lib/assertions';
import {expect, test} from 'vitest';
import {HelperTest} from '../../helper.test';
import {
  RedirectFunction,
  type RedirectFunctionProps,
} from './redirect-function';

const querystring = {
  x: {value: '1', multiValue: [{value: '1'}, {value: '2'}]},
  y: {value: '3'},
};

function location(
  props: RedirectFunctionProps,
  host: string,
  uri: string,
  query: object,
) {
  const stack = HelperTest.stack();
  new RedirectFunction(stack, 'Redirect', props);
  const [fn] = Object.values(
    Template.fromStack(stack).findResources('AWS::CloudFront::Function'),
  );
  // Node runs this, but the CloudFront runtime has no for...of.
  expect(fn.Properties.FunctionCode).not.toMatch(/for \([^;)]* of /);
  const request = {uri, headers: {host: {value: host}}, querystring: query};
  return runInNewContext(
    `${fn.Properties.FunctionCode}; handler({request: request})`,
    {request},
  ).headers.location.value;
}

test.each([
  [
    {wwwRedirectBehavior: 'RedirectToApex'},
    'www.example.com',
    '/a',
    'https://example.com/a',
  ],
  [
    {wwwRedirectBehavior: 'RedirectToWww'},
    'example.com',
    '/a',
    'https://www.example.com/a',
  ],
  [{apexDomain: 'example.com'}, 'example.net', '/a', 'https://example.com/a'],
  [{noFileExtensionBehavior: 'RedirectToSlash'}, 'example.com', '/a', '/a/'],
  [{trailingSlashBehavior: 'RedirectNoSlash'}, 'example.com', '/a/', '/a'],
] as [
  RedirectFunctionProps,
  string,
  string,
  string,
][])('redirect with %j keeps the query string', (props, host, uri, expected) => {
  expect(location(props, host, uri, querystring)).toBe(
    `${expected}?x=1&x=2&y=3`,
  );
  expect(location(props, host, uri, {})).toBe(expected);
});
