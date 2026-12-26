import {Duration, Stack} from 'aws-cdk-lib';
import {Effect, PolicyStatement} from 'aws-cdk-lib/aws-iam';
import {Architecture} from 'aws-cdk-lib/aws-lambda';
import type {Construct} from 'constructs';
import * as path from 'path';
import {ExtendedNodejsFunction} from 'truemark-cdk-lib/aws-lambda';

export class SecurityLakeProcessorFunction extends ExtendedNodejsFunction {
  constructor(scope: Construct, id: string) {
    super(scope, id, {
      entry: path.join(
        __dirname,
        '..',
        '..',
        'handlers',
        'src',
        'security-lake-processor.mts',
      ),
      handler: 'handler',
      architecture: Architecture.ARM_64,
      timeout: Duration.seconds(300),
      deploymentOptions: {
        createDeployment: false,
      },
      memorySize: 768,
    });
    // Oversized envelopes are split and put back on their own stream.
    this.addToRolePolicy(
      new PolicyStatement({
        effect: Effect.ALLOW,
        actions: ['firehose:PutRecord'],
        resources: [
          Stack.of(this).formatArn({
            service: 'firehose',
            resource: 'deliverystream',
            resourceName: 'AutoLogSL-*',
          }),
        ],
      }),
    );
  }
}
