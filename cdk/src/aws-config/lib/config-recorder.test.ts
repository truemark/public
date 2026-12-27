import {Template} from 'aws-cdk-lib/assertions';
import {Role} from 'aws-cdk-lib/aws-iam';
import {expect, test} from 'vitest';
import {HelperTest} from '../../helper.test';
import {ConfigRecorder, DeliveryChannel} from './config-recorder';

test('Test ConfigRecorder creates a role the DeliveryChannel grants access to', () => {
  const stack = HelperTest.stack();
  const recorder = new ConfigRecorder(stack, 'Recorder');
  new DeliveryChannel(stack, 'Channel', {
    bucketName: 'my-bucket',
    snsTopicArn: 'arn:aws:sns:us-east-2:100000000000:config',
    role: recorder.role,
  });
  const template = Template.fromStack(stack);
  template.hasResourceProperties('AWS::Config::ConfigurationRecorder', {
    Name: 'default',
    RoleARN: stack.resolve(recorder.role.roleArn),
    RecordingGroup: {AllSupported: true, IncludeGlobalResourceTypes: true},
  });
  template.hasResourceProperties('AWS::IAM::Role', {
    AssumeRolePolicyDocument: {
      Statement: [{Principal: {Service: 'config.amazonaws.com'}}],
    },
  });
  expect(JSON.stringify(template.findResources('AWS::IAM::Role'))).toContain(
    ':iam::aws:policy/service-role/AWS_ConfigRole',
  );
  const policies = template.findResources('AWS::IAM::Policy');
  expect(Object.keys(policies)).toHaveLength(1);
  const policy = JSON.stringify(policies);
  expect(policy).toContain(
    ':s3:::my-bucket/config/AWSLogs/100000000000/Config/*',
  );
  expect(policy).toContain('s3:GetBucketAcl');
  expect(policy).toContain('sns:Publish');
  template.hasResource('AWS::Config::DeliveryChannel', {
    Properties: {
      Name: 'default',
      S3BucketName: 'my-bucket',
      S3KeyPrefix: 'config',
    },
    DependsOn: Object.keys(policies),
  });
});

test('Test ConfigRecorder uses a provided role', () => {
  const stack = HelperTest.stack();
  const roleArn = 'arn:aws:iam::100000000000:role/config';
  new ConfigRecorder(stack, 'Recorder', {
    role: Role.fromRoleArn(stack, 'Role', roleArn),
  });
  new DeliveryChannel(stack, 'Channel', {bucketName: 'my-bucket'});
  const template = Template.fromStack(stack);
  template.hasResourceProperties('AWS::Config::ConfigurationRecorder', {
    RoleARN: roleArn,
  });
  template.resourceCountIs('AWS::IAM::Role', 0);
  template.resourceCountIs('AWS::IAM::Policy', 0);
});

test('Test DeliveryChannel requires a bucket', () => {
  expect(() => new DeliveryChannel(HelperTest.stack(), 'Channel', {})).toThrow(
    /Either bucket or bucketName/,
  );
});
