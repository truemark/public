import type {CronOptions} from 'aws-cdk-lib/aws-events';
import type {Construct} from 'constructs';
import {ExtendedStack, type ExtendedStackProps} from 'truemark-cdk-lib/aws-cdk';
import {version} from '../package.json';
import {AutoAlarmConstruct} from './auto-alarm-construct';

export interface ExtendedAutoAlarmProps extends ExtendedStackProps {
  readonly prometheusWorkspaceId?: string;
  readonly enableReAlarm?: boolean;
  readonly reAlarmSchedule?: CronOptions;
}

export class AutoAlarmStack extends ExtendedStack {
  constructor(scope: Construct, id: string, props: ExtendedAutoAlarmProps) {
    // Use the extended interface here
    super(scope, id, props);
    new AutoAlarmConstruct(this, 'AutoAlarmConstruct', {
      prometheusWorkspaceId: props.prometheusWorkspaceId,
      enableReAlarm: props.enableReAlarm,
      reAlarmSchedule: props.reAlarmSchedule,
    });
    this.outputParameter('Name', 'AutoAlarm');
    this.outputParameter('Version', version);
    if (props.prometheusWorkspaceId) {
      this.outputParameter(
        'prometheusWorkspaceId',
        props.prometheusWorkspaceId,
      );
    }
    if (props.enableReAlarm) {
      this.outputParameter(
        'useReAlarm',
        props.enableReAlarm ? 'true' : 'false',
      );
    }
    if (props.reAlarmSchedule) {
      this.outputParameter(
        'reAlarmSchedule',
        JSON.stringify(props.reAlarmSchedule),
      );
    }
  }
}
