import {readFileSync, statSync} from 'node:fs';
import {Match, Template} from 'aws-cdk-lib/assertions';
import {expect, test} from 'vitest';
import {HelperTest} from '../../helper.test';
import {ConformancePack, type ConformancePackProps} from './conformance-pack';
import {
  CONFORMANCE_PACK_TEMPLATES,
  getConformancePackTemplatePath,
} from './conformance-pack-templates';
import {OrganizationConformancePack} from './organization-conformance-pack';

const TEMPLATE_BODY = 'Resources: {}';

test.each(
  Object.keys(CONFORMANCE_PACK_TEMPLATES),
)('Test bundled pack %s deploys from an S3 asset', (packName) => {
  const path = getConformancePackTemplatePath(packName);
  expect(statSync(path).size).toBeLessThanOrEqual(300 * 1024);
  expect(readFileSync(path, 'utf8')).toContain('AWS::Config::ConfigRule');

  const stack = HelperTest.stack();
  new ConformancePack(stack, 'Pack', {packName});
  const template = Template.fromStack(stack);
  template.hasResourceProperties('AWS::Config::ConformancePack', {
    ConformancePackName: packName,
    TemplateS3Uri: Match.stringLikeRegexp('^s3://.+/[0-9a-f]{64}\\.ya?ml$'),
    TemplateBody: Match.absent(),
    DeliveryS3Bucket: Match.absent(),
    DeliveryS3KeyPrefix: Match.absent(),
  });
  template.resourceCountIs('AWS::Lambda::Function', 0);
});

test('Test ConformancePack passes through custom settings', () => {
  const stack = HelperTest.stack();
  const pack = new ConformancePack(stack, 'Pack', {
    packName: 'custom',
    packNamePrefix: 'prod-',
    templateBody: TEMPLATE_BODY,
    inputParameters: {MaxAge: '45'},
    deliveryBucketName: 'my-bucket',
  });
  expect(pack.conformancePackName).toBe('prod-custom');
  Template.fromStack(stack).hasResourceProperties(
    'AWS::Config::ConformancePack',
    {
      ConformancePackName: 'prod-custom',
      TemplateBody: TEMPLATE_BODY,
      ConformancePackInputParameters: [
        {ParameterName: 'MaxAge', ParameterValue: '45'},
      ],
      DeliveryS3Bucket: 'my-bucket',
      DeliveryS3KeyPrefix: 'config',
    },
  );
});

test('Test OrganizationConformancePack passes the S3 URI and exclusions', () => {
  const stack = HelperTest.stack();
  new OrganizationConformancePack(stack, 'Pack', {
    packName: 'custom',
    templateS3Uri: 's3://my-bucket/pack.yaml',
    deliveryBucketName: 'awsconfigconforms-org',
    excludedAccounts: ['123456789012'],
  });
  Template.fromStack(stack).hasResourceProperties(
    'AWS::Config::OrganizationConformancePack',
    {
      OrganizationConformancePackName: 'custom',
      TemplateS3Uri: 's3://my-bucket/pack.yaml',
      DeliveryS3Bucket: 'awsconfigconforms-org',
      ExcludedAccounts: ['123456789012'],
    },
  );
});

test.each<[string, ConformancePackProps, RegExp]>([
  ['unknown pack', {packName: 'sox'}, /Unknown conformance pack: sox/],
  ['inherited key', {packName: 'constructor'}, /Unknown conformance pack/],
  [
    'invalid name',
    {packName: 'cis-v1.4', templateBody: TEMPLATE_BODY},
    /Invalid conformance pack name/,
  ],
  [
    'two template sources',
    {
      packName: 'custom',
      templateBody: TEMPLATE_BODY,
      templateS3Uri: 's3://my-bucket/pack.yaml',
    },
    /Only one of/,
  ],
  [
    'oversized body',
    {packName: 'custom', templateBody: 'a'.repeat(51_201)},
    /exceeds 51200 bytes/,
  ],
  [
    'non-S3 URI',
    {packName: 'custom', templateS3Uri: 'https://example.com/pack.yaml'},
    /must start with s3:/,
  ],
])('Test ConformancePack rejects %s', (_name, props, message) => {
  expect(() => new ConformancePack(HelperTest.stack(), 'Pack', props)).toThrow(
    message,
  );
});

test('Test OrganizationConformancePack rejects an unprefixed delivery bucket', () => {
  expect(
    () =>
      new OrganizationConformancePack(HelperTest.stack(), 'Pack', {
        packName: 'hipaa',
        deliveryBucketName: 'my-bucket',
      }),
  ).toThrow(/must start with awsconfigconforms/);
});
