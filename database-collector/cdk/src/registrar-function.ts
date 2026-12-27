import {join} from 'node:path';
import {Duration} from 'aws-cdk-lib';
import {Runtime} from 'aws-cdk-lib/aws-lambda';
import type {Construct} from 'constructs';
import {ExtendedNodejsFunction} from 'truemark-cdk-lib/aws-lambda';

export interface RegistrarFunctionProps {
  readonly environment: Record<string, string>;
}

/**
 * Function that keeps one collection schedule per tagged database. It only
 * calls AWS APIs, so it runs outside the VPC.
 */
export class RegistrarFunction extends ExtendedNodejsFunction {
  constructor(scope: Construct, id: string, props: RegistrarFunctionProps) {
    super(scope, id, {
      runtime: Runtime.NODEJS_24_X,
      entry: join(
        import.meta.dirname,
        '..',
        '..',
        'registrar',
        'src',
        'registrar.ts',
      ),
      handler: 'handler',
      esm: true,
      memorySize: 512,
      // A reconcile makes several API calls per tagged database.
      timeout: Duration.minutes(5),
      // One at a time: a reconcile acts on tags it read earlier, and could
      // otherwise delete a schedule that a tag event has just restored.
      reservedConcurrentExecutions: 1,
      environment: props.environment,
    });
  }
}
