import {Match, Template} from 'aws-cdk-lib/assertions';
import {test} from 'vitest';
import {HelperTest} from '../../helper.test';
import {UploadBucket} from './upload-bucket';
import {UploadEdge} from './upload-edge';

test('UploadBucket accepts browser uploads and is retained by default', () => {
  const stack = HelperTest.stack();
  new UploadBucket(stack, 'Uploads', {
    allowedOrigins: ['https://example.com'],
  });
  Template.fromStack(stack).hasResource('AWS::S3::Bucket', {
    DeletionPolicy: 'Retain',
    Properties: {
      CorsConfiguration: {
        CorsRules: [
          Match.objectLike({
            AllowedOrigins: ['https://example.com'],
            AllowedMethods: ['POST', 'PUT', 'GET', 'HEAD'],
          }),
        ],
      },
      PublicAccessBlockConfiguration: Match.objectLike({
        BlockPublicPolicy: true,
      }),
    },
  });
});

test('UploadEdge serves the bucket with security and CORS headers', () => {
  const stack = HelperTest.stack();
  const uploads = new UploadBucket(stack, 'Uploads');
  new UploadEdge(stack, 'Edge', {
    zones: ['example.com'],
    bucket: uploads.bucket,
    oacId: uploads.originAccessControlId,
  });
  const template = Template.fromStack(stack);
  template.hasResourceProperties('AWS::CloudFront::Distribution', {
    DistributionConfig: {Aliases: ['uploads.example.com']},
  });
  template.hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
    ResponseHeadersPolicyConfig: {
      CorsConfig: Match.anyValue(),
      SecurityHeadersConfig: {
        ContentTypeOptions: {Override: true},
        StrictTransportSecurity: Match.objectLike({
          AccessControlMaxAgeSec: 31536000,
        }),
      },
    },
  });
});

test('UploadEdge takes a bucket from another stack', () => {
  const app = HelperTest.app();
  const uploads = new UploadBucket(HelperTest.stack(app, 'Data'), 'Uploads');
  new UploadEdge(HelperTest.stack(app, 'Edge'), 'Edge', {
    zones: ['example.com'],
    bucket: uploads.bucket,
    oacId: uploads.originAccessControlId,
  });
  app.synth();
});

test('UploadEdge does not cache preflights, which S3 answers per Origin', () => {
  const stack = HelperTest.stack();
  const uploads = new UploadBucket(stack, 'Uploads');
  new UploadEdge(stack, 'Edge', {
    zones: ['example.com'],
    bucket: uploads.bucket,
    oacId: uploads.originAccessControlId,
  });
  Template.fromStack(stack).hasResourceProperties(
    'AWS::CloudFront::Distribution',
    {
      DistributionConfig: {
        DefaultCacheBehavior: {
          AllowedMethods: ['GET', 'HEAD', 'OPTIONS'],
          CachedMethods: ['GET', 'HEAD'],
        },
      },
    },
  );
});
