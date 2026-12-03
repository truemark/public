import {Match, Template} from 'aws-cdk-lib/assertions';
import {ExtendedApp} from 'truemark-cdk-lib/aws-cdk';
import {beforeEach, describe, test} from 'vitest';
import {AutoLogStack} from './auto-log-stack';

const TEST_ENV = {account: '123456789012', region: 'us-east-2'};

function synth(): Template {
  const app = new ExtendedApp({
    account: TEST_ENV.account,
    region: TEST_ENV.region,
    standardTags: {
      automationTags: {
        id: 'autolog',
        url: 'https://github.com/truemark/public/tree/main/autolog',
      },
    },
  });
  const stack = new AutoLogStack(app, 'AutoLog', {env: TEST_ENV});
  return Template.fromStack(stack);
}

describe('AutoLogStack Security Lake resources', () => {
  let template: Template;

  beforeEach(() => {
    template = synth();
  });

  test('creates the OCSF Glue database and both class tables', () => {
    template.resourceCountIs('AWS::Glue::Database', 1);
    template.hasResourceProperties('AWS::Glue::Database', {
      DatabaseInput: Match.objectLike({Name: 'autolog_security_lake'}),
    });
    template.resourceCountIs('AWS::Glue::Table', 2);
    template.hasResourceProperties('AWS::Glue::Table', {
      TableInput: Match.objectLike({Name: 'application_lifecycle'}),
    });
    template.hasResourceProperties('AWS::Glue::Table', {
      TableInput: Match.objectLike({Name: 'api_activity'}),
    });
  });

  test('creates one staging bucket for the Security Lake pipeline', () => {
    template.resourceCountIs('AWS::S3::Bucket', 1);
  });

  test('outputs the staging bucket and Glue database names', () => {
    const outputs = template.toJSON().Outputs ?? {};
    const keys = Object.keys(outputs);
    const bucketKey = keys.find((key) =>
      key.includes('SecurityLakeStagingBucketName'),
    );
    const databaseKey = keys.find((key) =>
      key.includes('SecurityLakeGlueDatabaseName'),
    );
    if (bucketKey === undefined || databaseKey === undefined) {
      throw new Error(
        `Expected outputs for the staging bucket and Glue database, got: ${keys.join(', ')}`,
      );
    }
  });

  test('creates the Security Lake processor Lambda', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      Handler: 'index.handler',
    });
    // Two Lambdas expected: MainFunction and SecurityLakeProcessor (plus
    // FirehoseProcessor) — assert at least the Security Lake one exists by
    // checking the invoke permission naming it grants to Firehose.
    template.hasResourceProperties('AWS::Lambda::Permission', {
      Principal: 'firehose.amazonaws.com',
      SourceArn: Match.stringLikeRegexp('deliverystream/AutoLogSL-'),
    });
  });

  test("the tag rule's changed-tag-keys includes both Security Lake tags", () => {
    template.hasResourceProperties('AWS::Events::Rule', {
      EventPattern: Match.objectLike({
        detail: Match.objectLike({
          'changed-tag-keys': Match.arrayWith([
            'autolog:securitylake',
            'autolog:securitylakeclass',
          ]),
        }),
      }),
    });
  });
});
