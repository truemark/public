import {Duration} from 'aws-cdk-lib';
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
  }
}
