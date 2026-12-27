import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Match, Template} from 'aws-cdk-lib/assertions';
import {expect, test} from 'vitest';
import {HelperTest} from '../../helper.test';
import {SpaBucket} from './spa-bucket';
import {SpaEdge, type SpaEdgeProps} from './spa-edge';

function edgeTemplate(props?: Partial<SpaEdgeProps>) {
  const path = mkdtempSync(join(tmpdir(), 'spa-'));
  writeFileSync(join(path, 'index.html'), '');
  const stack = HelperTest.stack();
  const content = new SpaBucket(stack, 'Content', {path});
  new SpaEdge(stack, 'Edge', {
    domainNames: [{prefix: 'portal', zone: 'example.com'}],
    primaryBucket: {
      bucket: content.bucket,
      oacId: content.originAccessControlId,
    },
    ...props,
  });
  const template = Template.fromStack(stack);
  rmSync(path, {recursive: true});
  return template;
}

test('SpaBucket uploads the index after the assets and prunes neither', () => {
  const deployments = Object.entries(
    edgeTemplate().findResources('Custom::CDKBucketDeployment'),
  );
  const [assetsId, assets] = deployments.find(
    ([, d]) => d.Properties.Include === undefined,
  )!;
  const [, index] = deployments.find(
    ([, d]) => d.Properties.Include !== undefined,
  )!;
  expect(index.Properties).toMatchObject({
    Include: ['index.html'],
    Exclude: ['*'],
    Prune: false,
  });
  expect(assets.Properties.Prune).toBe(false);
  expect(index.DependsOn).toContain(assetsId);
});

test('SpaEdge falls back to the index file for client routes', () => {
  edgeTemplate({indexFile: 'shell.html'}).hasResourceProperties(
    'AWS::CloudFront::Distribution',
    {
      DistributionConfig: {
        Aliases: ['portal.example.com', 'www.portal.example.com'],
        CustomErrorResponses: [403, 404].map((ErrorCode) =>
          Match.objectLike({
            ErrorCode,
            ResponseCode: 200,
            ResponsePagePath: '/shell.html',
          }),
        ),
      },
    },
  );
});

test('SpaEdge adds the auth behavior only when it has an auth origin', () => {
  const without = edgeTemplate();
  without.hasResourceProperties('AWS::CloudFront::Distribution', {
    DistributionConfig: {CacheBehaviors: Match.absent()},
  });
  edgeTemplate({authOrigin: 'auth-origin.example.com'}).hasResourceProperties(
    'AWS::CloudFront::Distribution',
    {
      DistributionConfig: {
        CacheBehaviors: [
          Match.objectLike({
            PathPattern: '/auth/*',
            TargetOriginId: 'auth-origin',
          }),
        ],
      },
    },
  );
});

test('SpaEdge takes buckets from other stacks without changing them', () => {
  const path = mkdtempSync(join(tmpdir(), 'spa-'));
  writeFileSync(join(path, 'index.html'), '');
  const app = HelperTest.app();
  const buckets = ['A', 'B'].map((id) => {
    const content = new SpaBucket(HelperTest.stack(app, id), 'Content', {path});
    return {bucket: content.bucket, oacId: content.originAccessControlId};
  });
  const stack = HelperTest.stack(app, 'Edge');
  new SpaEdge(stack, 'Edge', {
    domainNames: [{zone: 'example.com'}],
    primaryBucket: buckets[0],
    secondaryBucket: buckets[1],
  });
  app.synth();
  rmSync(path, {recursive: true});
  Template.fromStack(stack).resourceCountIs('AWS::S3::BucketPolicy', 0);
});

test('SpaEdge can disassociate its edge functions and keep them', () => {
  const template = edgeTemplate({
    authOrigin: 'auth-origin.example.com',
    disassociateFunctions: true,
  });
  template.hasResourceProperties('AWS::CloudFront::Distribution', {
    DistributionConfig: {
      CacheBehaviors: [
        Match.objectLike({
          PathPattern: '/auth/*',
          LambdaFunctionAssociations: [],
          FunctionAssociations: [],
        }),
      ],
    },
  });
  template.hasResourceProperties('AWS::Lambda::Function', {
    Handler: 'index.handler',
    MemorySize: 128,
    Runtime: 'nodejs24.x',
  });
});

test('SpaEdge rejects a www domain name', () => {
  expect(() =>
    edgeTemplate({domainNames: [{prefix: 'www', zone: 'example.com'}]}),
  ).toThrow('Pass the name without www');
});
