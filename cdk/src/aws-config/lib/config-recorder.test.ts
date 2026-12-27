import {Template} from 'aws-cdk-lib/assertions';
import {expect, test} from 'vitest';
import {HelperTest} from '../../helper.test';
import {ConfigRecorder, DeliveryChannel} from './config-recorder';

test('Test ConfigRecorder and DeliveryChannel defaults', () => {
  const stack = HelperTest.stack();
  new ConfigRecorder(stack, 'Recorder', {
    roleArn: 'arn:aws:iam::123456789012:role/config',
  });
  new DeliveryChannel(stack, 'Channel', {bucketName: 'my-bucket'});
  const template = Template.fromStack(stack);
  template.hasResourceProperties('AWS::Config::ConfigurationRecorder', {
    Name: 'default',
    RoleARN: 'arn:aws:iam::123456789012:role/config',
    RecordingGroup: {AllSupported: true, IncludeGlobalResourceTypes: true},
  });
  template.hasResourceProperties('AWS::Config::DeliveryChannel', {
    Name: 'default',
    S3BucketName: 'my-bucket',
    S3KeyPrefix: 'config',
  });
});

test('Test DeliveryChannel requires a bucket', () => {
  expect(() => new DeliveryChannel(HelperTest.stack(), 'Channel', {})).toThrow(
    /Either bucket or bucketName/,
  );
});
