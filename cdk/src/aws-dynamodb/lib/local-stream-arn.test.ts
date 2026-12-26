import {Template} from 'aws-cdk-lib/assertions';
import {TableV2} from 'aws-cdk-lib/aws-dynamodb';
import {expect, test} from 'vitest';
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
