import {Template} from 'aws-cdk-lib/assertions';
import {AttributeType, StreamViewType, TableV2} from 'aws-cdk-lib/aws-dynamodb';
import {expect, test} from 'vitest';
import {ExtendedStack} from '../../aws-cdk/index';
import {HelperTest} from '../../helper.test';
import {LocalStreamArn} from './local-stream-arn';

test('LocalStreamArn may describe the table in its own region only', () => {
  const stack = HelperTest.stack();
  const table = TableV2.fromTableArn(
    stack,
    'Table',
    `arn:aws:dynamodb:us-west-2:${HelperTest.DEFAULT_ACCOUNT}:table/Orders`,
  );
  new LocalStreamArn(stack, 'Stream', {table});
  const policies = JSON.stringify(
    Template.fromStack(stack).findResources('AWS::IAM::Policy'),
  );
  expect(policies).toContain('dynamodb:DescribeTable');
  expect(policies).toContain(`:${HelperTest.DEFAULT_REGION}:`);
  expect(policies).not.toContain('us-west-2');
});

test('LocalStreamArn waits for a table whose stack is in another region', () => {
  const app = HelperTest.app();
  const primary = HelperTest.stack(app, 'Primary');
  const table = new TableV2(primary, 'Table', {
    tableName: 'Orders',
    partitionKey: {name: 'Pk', type: AttributeType.STRING},
    dynamoStream: StreamViewType.NEW_IMAGE,
    replicas: [{region: 'us-west-2'}],
  });
  const replica = new ExtendedStack(app, 'Replica', {
    env: {account: HelperTest.DEFAULT_ACCOUNT, region: 'us-west-2'},
  });
  new LocalStreamArn(replica, 'Stream', {table});
  app.synth();
  expect(replica.dependencies).toContain(primary);
});
