import type {Duration} from 'aws-cdk-lib';
import type {IAlarmAction, TreatMissingData} from 'aws-cdk-lib/aws-cloudwatch';
import type {ITopic} from 'aws-cdk-lib/aws-sns';
import type {CustomAlarmThreshold} from 'cdk-monitoring-constructs';
import {AlarmHelper} from './alarm-helper';
import {AlarmCategory, type AlarmsCategoryOptions} from './alarms-base';
import {StandardAlarmActionsStrategy} from './standard-alarm-actions-strategy';

/**
 * Properties for AlarmFacade
 */
export interface AlarmFacadeProps {
  /**
   * Name of the threshold property on the CustomAlarmThreshold to set.
   */
  readonly prop: string;

  /**
   * Threshold for the alarm.
   */
  readonly threshold?: number | Duration;

  /**
   * Threshold to use if threshold is not set.
   */
  readonly defaultThreshold?: number | Duration;

  /**
   * Topics to send alarm notifications.
   */
  readonly topics?: ITopic[];

  /**
   * Actions to send alarm notifications.
   */
  readonly actions?: IAlarmAction[];

  /**
   * Optional override for the treat missing data setting.
   */
  readonly treatMissingDataOverride?: TreatMissingData;
}

/**
 * Facade to assist in generating a CustomAlarmThreshold instance.
 */
export class AlarmFacade {
  readonly actions: IAlarmAction[];

  private props: AlarmFacadeProps;

  constructor(props: AlarmFacadeProps) {
    this.props = props;
    this.actions = AlarmHelper.combineActions(props.actions, props.topics);
  }

  /**
   * Converts this AlarmFacade into a CustomAlarmThreshold instance
   */
  toCustomAlarmThreshold(): CustomAlarmThreshold | undefined {
    const threshold: undefined | number | Duration =
      this.props.threshold ?? this.props.defaultThreshold;
    if (threshold !== undefined) {
      if (
        (typeof threshold === 'number' && threshold > -1) ||
        (typeof threshold === 'object' &&
          (threshold as Duration).toSeconds() > 0)
      ) {
        return {
          [this.props.prop]:
            this.props.threshold ?? this.props.defaultThreshold,
          actionsEnabled: true,
          actionOverride: new StandardAlarmActionsStrategy({
            actions: this.actions,
          }),
          treatMissingDataOverride: this.props.treatMissingDataOverride,
        };
      }
    }
    return undefined;
  }
}

/**
 * The critical and warning options alarms are generated from.
 */
export type CategorizedAlarmsOptions<O extends AlarmsCategoryOptions> = {
  /**
   * Alarm thresholds for critical alarms.
   */
  readonly criticalAlarmOptions?: O;

  /**
   * Alarm thresholds for warning alarms.
   */
  readonly warningAlarmOptions?: O;
};

/**
 * Facade to assist in creating Record instances containing alarms.
 *
 * This class relies on generics and is only available to TypeScript and
 * JavaScript users.
 *
 * @internal
 */
export class AlarmFacadeSet<
  O extends AlarmsCategoryOptions,
  T extends CustomAlarmThreshold,
> {
  private readonly criticalOptions?: O;
  private readonly warningOptions?: O;
  private readonly record: Record<string, T>;

  constructor(props: CategorizedAlarmsOptions<O>) {
    this.criticalOptions = props.criticalAlarmOptions;
    this.warningOptions = props.warningAlarmOptions;
    this.record = {};
  }

  /**
   * Add an alarm to the record set.
   *
   * @param category category of the alarm
   * @param oprop property from the AlarmsCategoryOptions instance
   * @param tprop property from the CustomAlarmThreshold instance
   * @param defaultThreshold optional default value for the threshold
   * @param treatMissingDataOverride optional override for the treat missing data setting
   */
  addAlarm(
    category: AlarmCategory,
    oprop: keyof O,
    tprop: keyof T,
    defaultThreshold?: number | Duration | undefined,
    treatMissingDataOverride?: TreatMissingData,
  ): AlarmFacadeSet<O, T> {
    const options =
      category === AlarmCategory.CRITICAL
        ? this.criticalOptions
        : this.warningOptions;
    const customAlarmThreshold = new AlarmFacade({
      prop: tprop as string,
      threshold: options?.[oprop] as number | Duration | undefined,
      defaultThreshold,
      topics: options?.notifyTopics,
      actions: options?.notifyActions,
      treatMissingDataOverride,
    }).toCustomAlarmThreshold();
    if (customAlarmThreshold) {
      this.record[category] = customAlarmThreshold as T;
    }
    return this;
  }

  /**
   * Adds a critical alarm to the record set.
   *
   * @param oprop property from the AlarmsCategoryOptions instance
   * @param tprop property from the CustomAlarmThreshold instance
   * @param defaultThreshold optional default value for the threshold
   * @param treatMissingDataOverride optional override for the treat missing data setting
   */
  addCriticalAlarm(
    oprop: keyof O,
    tprop: keyof T,
    defaultThreshold?: number | Duration | undefined,
    treatMissingDataOverride?: TreatMissingData,
  ): AlarmFacadeSet<O, T> {
    return this.addAlarm(
      AlarmCategory.CRITICAL,
      oprop,
      tprop,
      defaultThreshold,
      treatMissingDataOverride,
    );
  }

  /**
   * Adds a warning alarm to the record set.
   *
   * @param oprop property from the AlarmsCategoryOptions instance
   * @param tprop property from the CustomAlarmThreshold instance
   * @param defaultThreshold optional default value for the threshold
   * @param treatMissingDataOverride optional override for the treat missing data setting
   */
  addWarningAlarm(
    oprop: keyof O,
    tprop: keyof T,
    defaultThreshold?: number | Duration | undefined,
    treatMissingDataOverride?: TreatMissingData,
  ): AlarmFacadeSet<O, T> {
    return this.addAlarm(
      AlarmCategory.WARNING,
      oprop,
      tprop,
      defaultThreshold,
      treatMissingDataOverride,
    );
  }

  /**
   * Adds critical and warning alarms to the record set.
   *
   * @param oprop property from the AlarmsCategoryOptions instance
   * @param tprop property from the CustomAlarmThreshold instance
   * @param defaultCriticalThreshold optional default value for the critical threshold
   * @param defaultWarningThreshold optional default value for the warning threshold
   * @param treatMissingDataOverride optional override for the treat missing data setting
   */
  addAlarms(
    oprop: keyof O,
    tprop: keyof T,
    defaultCriticalThreshold?: number | Duration,
    defaultWarningThreshold?: number | Duration,
    treatMissingDataOverride?: TreatMissingData,
  ): AlarmFacadeSet<O, T> {
    this.addCriticalAlarm(
      oprop,
      tprop,
      defaultCriticalThreshold,
      treatMissingDataOverride,
    );
    this.addWarningAlarm(
      oprop,
      tprop,
      defaultWarningThreshold,
      treatMissingDataOverride,
    );
    return this;
  }

  /**
   * Returns the record set if alarms were created and undefined if otherwise.
   */
  toRecord(): Record<string, T> | undefined {
    return Object.keys(this.record).length > 0 ? this.record : undefined;
  }
}

/**
 * Helper function to generate categorized alarms.
 *
 * This function relies on generics and is only available to TypeScript and
 * JavaScript users.
 *
 * @param options the critical and warning alarm options
 * @param oprop property from the AlarmsCategoryOptions instance
 * @param tprop property from the CustomAlarmThreshold instance
 * @param defaultCriticalThreshold optional default value for the critical threshold
 * @param defaultWarningThreshold optional default value for the warning threshold
 * @param treatMissingDataOverride optional override for the treat missing data setting
 */
export function toAlarmRecord<
  O extends AlarmsCategoryOptions,
  T extends CustomAlarmThreshold,
>(
  options: CategorizedAlarmsOptions<O>,
  oprop: keyof O,
  tprop: keyof T,
  defaultCriticalThreshold?: number | Duration,
  defaultWarningThreshold?: number | Duration,
  treatMissingDataOverride?: TreatMissingData,
): Record<string, T> | undefined {
  return new AlarmFacadeSet<O, T>(options)
    .addAlarms(
      oprop,
      tprop,
      defaultCriticalThreshold,
      defaultWarningThreshold,
      treatMissingDataOverride,
    )
    .toRecord();
}
