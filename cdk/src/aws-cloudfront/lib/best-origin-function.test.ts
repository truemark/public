import {runInNewContext} from 'node:vm';
import {Template} from 'aws-cdk-lib/assertions';
import {expect, test} from 'vitest';
import {HelperTest} from '../../helper.test';
import {BestOriginFunction} from './best-origin-function';

function handler(resolveCname: (host: string, cb: any) => void) {
  const stack = HelperTest.stack();
  new BestOriginFunction(stack, 'BestOrigin');
  const [fn] = Object.values(
    Template.fromStack(stack).findResources('AWS::Lambda::Function'),
  );
  const exports: any = {};
  runInNewContext(fn.Properties.Code.ZipFile, {
    exports,
    require: () => ({resolveCname}),
    console: {error: () => {}},
  });
  return exports.handler;
}

const event = () => ({
  Records: [
    {
      cf: {
        request: {
          headers: {} as Record<string, unknown>,
          origin: {custom: {domainName: 'origin.example.com'}},
        },
      },
    },
  ],
});

test('sends the request to the resolved origin and caches the lookup', async () => {
  let lookups = 0;
  const handle = handler((_host, cb) => {
    lookups++;
    cb(null, ['west.example.com']);
  });
  await handle(event());
  const request = await handle(event());
  expect(request.origin.custom.domainName).toBe('west.example.com');
  expect(request.headers.host[0].value).toBe('west.example.com');
  expect(request.headers['original-origin'][0].value).toBe(
    'origin.example.com',
  );
  expect(lookups).toBe(1);
});

test('answers 500 when the origin does not resolve', async () => {
  const handle = handler((_host, cb) => cb(new Error('ENOTFOUND')));
  expect((await handle(event())).status).toBe('500');
});

test('retains versions, which CloudFront may still hold replicas of', () => {
  const stack = HelperTest.stack();
  // Reading currentVersion is what creates the version.
  expect(
    new BestOriginFunction(stack, 'BestOrigin').currentVersion,
  ).toBeDefined();
  Template.fromStack(stack).hasResource('AWS::Lambda::Version', {
    DeletionPolicy: 'Retain',
    UpdateReplacePolicy: 'Retain',
  });
});
