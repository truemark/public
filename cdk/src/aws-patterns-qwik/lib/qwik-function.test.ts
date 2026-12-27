import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {Match, Template} from 'aws-cdk-lib/assertions';
import {HttpOrigin} from 'aws-cdk-lib/aws-cloudfront-origins';
import {afterAll, beforeAll, expect, test} from 'vitest';
import {HelperTest} from '../../helper.test';
import {QwikFunction, type QwikFunctionProps} from './qwik-function';
import {
  QwikFunctionEdge,
  type QwikFunctionEdgeProps,
} from './qwik-function-edge';

let entry: string;

beforeAll(() => {
  entry = mkdtempSync(join(tmpdir(), 'qwik-'));
  for (const dir of ['server', 'dist/build', 'dist/assets', 'public/media']) {
    mkdirSync(join(entry, dir), {recursive: true});
    writeFileSync(join(entry, dir, 'file.js'), dir);
  }
});

afterAll(() => rmSync(entry, {recursive: true}));

function functionTemplate(props?: Partial<QwikFunctionProps>) {
  const stack = HelperTest.stack();
  new QwikFunction(stack, 'App', {
    entry,
    logGroupName: '/test/app',
    domainConfig: {
      contentPrefix: 'content-origin',
      functionPrefix: 'app-origin',
      zone: 'example.com',
    },
    ...props,
  });
  return Template.fromStack(stack);
}

function edgeTemplate(props?: Partial<QwikFunctionEdgeProps>) {
  const stack = HelperTest.stack();
  new QwikFunctionEdge(stack, 'Edge', {
    entry,
    originZone: 'example.com',
    originFunctionPrefix: 'app-origin',
    originContentPrefix: 'content-origin',
    domainNames: [{zone: 'example.com'}],
    ...props,
  });
  return Template.fromStack(stack);
}

function distributionConfig(template: Template) {
  const [distribution] = Object.values(
    template.findResources('AWS::CloudFront::Distribution'),
  );
  return distribution.Properties.DistributionConfig;
}

function contentPaths(template: Template): string[] {
  return distributionConfig(template)
    .CacheBehaviors.filter(
      (b: {TargetOriginId: string}) => b.TargetOriginId === 'content-origin',
    )
    .map((b: {PathPattern: string}) => b.PathPattern);
}

function viewerRequest(template: Template, request: object) {
  const [fn] = Object.values(
    template.findResources('AWS::CloudFront::Function'),
  );
  // Node runs this, but the CloudFront runtime has no for...of.
  expect(fn.Properties.FunctionCode).not.toMatch(/for \([^;)]* of /);
  return runInNewContext(
    `${fn.Properties.FunctionCode}; handler({request: request})`,
    {request},
  );
}

test('QwikFunction never prunes its content, including additional content', () => {
  const template = functionTemplate({
    additionalContent: [{source: join(entry, 'public')}],
  });
  const deployments = Object.values(
    template.findResources('Custom::CDKBucketDeployment'),
  );
  expect(deployments).toHaveLength(4);
  for (const deployment of deployments) {
    expect(deployment.Properties.Prune).toBe(false);
  }
});

test('QwikFunction shifts traffic only after its content is uploaded', () => {
  const template = functionTemplate();
  const deployments = Object.keys(
    template.findResources('Custom::CDKBucketDeployment'),
  );
  const [alias] = Object.values(template.findResources('AWS::Lambda::Alias'));
  expect(deployments).toHaveLength(3);
  expect(alias.DependsOn).toEqual(expect.arrayContaining(deployments));
});

test("QwikFunction finds the handler named as in Qwik's starter", () => {
  const starter = mkdtempSync(join(tmpdir(), 'qwik-'));
  for (const dir of ['server', 'dist/build']) {
    mkdirSync(join(starter, dir), {recursive: true});
    writeFileSync(join(starter, dir, 'entry_aws-lambda.mjs'), dir);
  }
  const handler = (props: Partial<QwikFunctionProps>) =>
    functionTemplate({entry: starter, ...props});
  handler({}).hasResourceProperties('AWS::Lambda::Function', {
    Handler: 'entry_aws-lambda.qwikApp',
  });
  handler({handler: 'app.run'}).hasResourceProperties('AWS::Lambda::Function', {
    Handler: 'app.run',
  });
  rmSync(starter, {recursive: true});
});

test('QwikFunction accepts a build with no assets directory', () => {
  const bare = mkdtempSync(join(tmpdir(), 'qwik-'));
  for (const dir of ['server', 'dist/build']) {
    mkdirSync(join(bare, dir), {recursive: true});
    writeFileSync(join(bare, dir, 'file.js'), dir);
  }
  functionTemplate({entry: bare}).resourceCountIs(
    'Custom::CDKBucketDeployment',
    3,
  );
  rmSync(bare, {recursive: true});
});

test('QwikFunction merges environment over its defaults', () => {
  functionTemplate({
    environment: {APP_ENV: 'test', HOST_HEADER: 'host'},
  }).hasResourceProperties('AWS::Lambda::Function', {
    Handler: 'entry-aws-lambda.qwikApp',
    MemorySize: 1792,
    Environment: {
      Variables: Match.objectLike({
        APP_ENV: 'test',
        HOST_HEADER: 'host',
        PROTOCOL_HEADER: 'x-forwarded-proto',
      }),
    },
  });
});

test('QwikFunctionEdge serves static paths from the content origin', () => {
  const paths = contentPaths(
    edgeTemplate({additionalContentPaths: ['media/*', 'extra.txt']}),
  );
  expect(paths).toEqual(
    expect.arrayContaining(['build/*', 'media/*', 'extra.txt', 'sitemap.xml']),
  );
  expect(new Set(paths).size).toBe(paths.length);
  expect(contentPaths(edgeTemplate({dynamicSitemap: true}))).not.toContain(
    'sitemap.xml',
  );
});

test('QwikFunctionEdge accepts an application with no public directory', () => {
  expect(
    contentPaths(edgeTemplate({entry: join(entry, 'server')})),
  ).not.toContain('media/*');
});

test('QwikFunctionEdge redirects www and keeps the whole query string', () => {
  const response = viewerRequest(edgeTemplate(), {
    uri: '/a',
    headers: {host: {value: 'www.example.com'}},
    querystring: {
      x: {value: '1', multiValue: [{value: '1'}, {value: '2'}]},
      y: {value: '3'},
    },
  });
  expect(response.statusCode).toBe(301);
  expect(response.headers.location.value).toBe(
    'https://example.com/a?x=1&x=2&y=3',
  );
});

test('QwikFunctionEdge forwards the viewer host', () => {
  const request = viewerRequest(edgeTemplate(), {
    uri: '/a',
    headers: {host: {value: 'example.com'}},
    querystring: {},
  });
  expect(request.headers['x-forwarded-host'].value).toBe('example.com');
});

test('QwikFunctionEdge answers robots.txt as robotsBehavior says', () => {
  const robots = (robotsBehavior?: 'None' | 'Allow' | 'Disallow') =>
    viewerRequest(edgeTemplate({robotsBehavior}), {
      uri: '/robots.txt',
      headers: {host: {value: 'example.com'}},
      querystring: {},
    });
  expect(robots().body).toBe('User-agent: *\nAllow: /');
  expect(robots('Disallow').body).toBe('User-agent: *\nDisallow: /');
  expect(robots('None').uri).toBe('/robots.txt');
});

test('QwikFunctionEdge disassociates every edge function', () => {
  const associated = JSON.stringify(distributionConfig(edgeTemplate()));
  expect(associated).toContain('LambdaFunctionARN');
  expect(associated).toContain('FunctionARN');
  const config = JSON.stringify(
    distributionConfig(
      edgeTemplate({
        disassociateFunctions: true,
        additionalApiBehaviors: [{path: 'api/*', headers: ['Signature']}],
      }),
    ),
  );
  expect(config).not.toContain('FunctionARN');
});

test('QwikFunctionEdge lets the caller add behaviors', () => {
  const config = distributionConfig(
    edgeTemplate({
      additionalBehaviors: {
        configureBehaviors: ({builder, originRequestEdgeLambdas}) => {
          builder
            .behavior(new HttpOrigin('graph.example.com'), 'graph')
            .apiDefaults()
            .edgeLambdas(originRequestEdgeLambdas);
        },
      },
    }),
  );
  expect(config.CacheBehaviors.at(-1).PathPattern).toBe('graph');
});

test('QwikFunctionEdge rejects a www domain name', () => {
  expect(() =>
    edgeTemplate({domainNames: [{prefix: 'www', zone: 'example.com'}]}),
  ).toThrow('Pass the name without www');
});
