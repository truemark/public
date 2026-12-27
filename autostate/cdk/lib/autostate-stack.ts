import type {Construct} from 'constructs';
import {ExtendedStack, type ExtendedStackProps} from 'truemark-cdk-lib/aws-cdk';
import * as p from '../package.json';
import {AutoState} from './autostate-construct';

export class AutoStateStack extends ExtendedStack {
  constructor(scope: Construct, id: string, props: ExtendedStackProps) {
    super(scope, id, props);
    this.outputParameter('Name', 'AutoState');
    this.outputParameter('Version', p.version);
    new AutoState(this, 'AutoState', {});
  }
}
