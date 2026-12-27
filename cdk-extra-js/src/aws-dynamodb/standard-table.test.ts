import {Template} from 'aws-cdk-lib/assertions';
import {
  ExtendedApp,
  ExtendedStack,
  type ExtendedStackProps,
} from 'truemark-cdk-lib/aws-cdk';
import {expect, test} from 'vitest';
import {StandardTable} from './standard-table';

const DYNAMODB_TABLE = 'AWS::DynamoDB::Table';
const CLOUDWATCH_ALARM = 'AWS::CloudWatch::Alarm';

function testStack(props?: ExtendedStackProps) {
  const app = new ExtendedApp({account: '100000000000', region: 'us-east-2'});
  return new ExtendedStack(app, 'TestStack', props);
}

test('Create StandardTable', () => {
  const stack = testStack();
  new StandardTable(stack, 'TestTable');
  const template = Template.fromStack(stack);
  template.resourceCountIs(DYNAMODB_TABLE, 1);
  // three for the table, plus read and write throttles for its one index
  template.resourceCountIs(CLOUDWATCH_ALARM, 5);
});

test('StandardTable adds its index to the dashboard only when asked', () => {
  const dashboardFor = (addGlobalSecondaryIndexesToDashboards?: boolean) => {
    const stack = testStack({createDashboard: true});
    new StandardTable(stack, 'TestTable', {
      addGlobalSecondaryIndexesToDashboards,
    });
    return JSON.stringify(
      Template.fromStack(stack).findResources('AWS::CloudWatch::Dashboard'),
    );
  };
  expect(dashboardFor()).toContain('Dynamo Table');
  expect(dashboardFor()).not.toContain('Gs1');
  expect(dashboardFor(true)).toContain('Gs1');
});
