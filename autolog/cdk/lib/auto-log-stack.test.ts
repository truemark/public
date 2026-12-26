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

  test('creates the OCSF Glue database and the class table', () => {
    template.resourceCountIs('AWS::Glue::Database', 1);
    template.hasResourceProperties('AWS::Glue::Database', {
      DatabaseInput: Match.objectLike({Name: 'autolog_security_lake'}),
    });
    template.resourceCountIs('AWS::Glue::Table', 1);
    template.hasResourceProperties('AWS::Glue::Table', {
      TableInput: Match.objectLike({Name: 'application_lifecycle'}),
    });
  });

  test('creates one staging bucket for the Security Lake pipeline', () => {
    template.resourceCountIs('AWS::S3::Bucket', 1);
  });

  test('outputs the staging bucket and Glue database names', () => {
    template.hasOutput('SecurityLakeStagingBucketName', {});
    template.hasOutput('SecurityLakeGlueDatabaseName', {});
  });

  test('owns the shared delivery stream and wires it to stack resources', () => {
    const [bucketId] = Object.keys(template.findResources('AWS::S3::Bucket'));
    template.resourceCountIs('AWS::KinesisFirehose::DeliveryStream', 1);
    template.hasResourceProperties('AWS::KinesisFirehose::DeliveryStream', {
      DeliveryStreamName: 'AutoLogSL-application_lifecycle',
      ExtendedS3DestinationConfiguration: Match.objectLike({
        BucketARN: {'Fn::GetAtt': [bucketId, 'Arn']},
        CompressionFormat: Match.absent(),
        ProcessingConfiguration: {
          Enabled: true,
          // A Decompression processor would make Firehose reject re-ingestion.
          Processors: [Match.objectLike({Type: 'Lambda'})],
        },
        DataFormatConversionConfiguration: Match.objectLike({
          SchemaConfiguration: Match.objectLike({
            TableName: 'application_lifecycle',
          }),
        }),
      }),
    });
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

  test('lets the Security Lake processor re-ingest into its own streams', () => {
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'firehose:PutRecord',
            Resource: {
              'Fn::Join': [
                '',
                Match.arrayWith([
                  Match.stringLikeRegexp('deliverystream/AutoLogSL-\\*'),
                ]),
              ],
            },
          }),
        ]),
      }),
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
