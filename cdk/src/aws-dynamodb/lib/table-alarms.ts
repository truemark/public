import {createHash} from 'node:crypto';
import {type Duration, Stack, Token} from 'aws-cdk-lib';
import type {TreatMissingData} from 'aws-cdk-lib/aws-cloudwatch';
import type {ITable} from 'aws-cdk-lib/aws-dynamodb';
import {
  type CustomAlarmThreshold,
  MonitoringNamingStrategy,
} from 'cdk-monitoring-constructs';
import type {
  AlarmFactoryDefaults,
  ConsumedCapacityThreshold,
  ErrorCountThreshold,
  LatencyThreshold,
  ThrottledEventsThreshold,
} from 'cdk-monitoring-constructs/lib/common';
import type {Construct} from 'constructs';
import {
  AlarmsBase,
  type AlarmsCategoryOptions,
  type AlarmsOptions,
  toAlarmRecord,
} from '../../aws-monitoring/index';

const ALARM_NAME_MAX_LENGTH = 255;

// The longest ending cdk-monitoring-constructs puts after an index alarm's
// friendly name.
const INDEX_ALARM_NAME_ENDING = '-Write-Throttled-Events-Critical';

/**
 * Category options for CloudWatch alarms for DynamoDB Tables.
 */
export interface TableAlarmsCategoryOptions extends AlarmsCategoryOptions {
  readonly maxConsumedReadCapacity?: number;
  readonly maxConsumedWriteCapacity?: number;
  readonly maxReadThrottledEventsCount?: number;
  readonly maxWriteThrottledEventsCount?: number;
  readonly maxSystemErrorCount?: number;
  readonly averageSuccessfulGetRecordsLatency?: Duration;
  readonly averageSuccessfulQueryLatency?: Duration;
  readonly averageSuccessfulScanLatency?: Duration;
  readonly averageSuccessfulPutItemLatency?: Duration;
  readonly averageSuccessfulGetItemLatency?: Duration;
  readonly averageSuccessfulUpdateItemLatency?: Duration;
  readonly averageSuccessfulDeleteItemLatency?: Duration;
  readonly averageSuccessfulBatchGetItemLatency?: Duration;
  readonly averageSuccessfulBatchWriteItemLatency?: Duration;
}

/**
 * Options for TableAlarms
 */
export interface TableAlarmsOptions extends AlarmsOptions {
  /**
   * Alarm thresholds for critical alarms.
   *
   * If no properties are provided, a set of default alarms are created.
   */
  readonly criticalAlarmOptions?: TableAlarmsCategoryOptions;

  /**
   * Alarm thresholds for warning alarms.
   *
   * If no properties are provided, a set of default alarms are created.
   */
  readonly warningAlarmOptions?: TableAlarmsCategoryOptions;

  /**
   * Flag to create alarms.
   *
   * @default true
   */
  readonly createAlarms?: boolean;

  /**
   * Flag to add each global secondary index to the dashboards. Every index adds
   * four widgets to each dashboard it is on, and CloudWatch rejects a dashboard
   * with more than 500 widgets, so indexes are left off unless asked for. Their
   * throttle alarms are created either way.
   *
   * @default false
   */
  readonly addGlobalSecondaryIndexesToDashboards?: boolean;
}

/**
 * Properties for TableAlarms
 */
export interface TableAlarmsProps extends TableAlarmsOptions {
  /**
   * The table to create alarms for.
   */
  readonly table: ITable;
}

/**
 * Creates CloudWatch alarms for DynamoDB Tables.
 */
export class TableAlarms extends AlarmsBase {
  private readonly props: TableAlarmsProps;

  private toRecord<T extends CustomAlarmThreshold>(
    oprop: keyof TableAlarmsCategoryOptions,
    tprop: keyof T,
    defaultCriticalThreshold?: number | Duration,
    defaultWarningThreshold?: number | Duration,
    treatMissingDataOverride?: TreatMissingData,
  ) {
    return toAlarmRecord<TableAlarmsCategoryOptions, T>(
      this.props,
      oprop,
      tprop,
      defaultCriticalThreshold,
      defaultWarningThreshold,
      treatMissingDataOverride,
    );
  }

  protected readonly createAlarms: boolean;

  constructor(scope: Construct, id: string, props: TableAlarmsProps) {
    super(scope, id, props);
    this.props = props;
    this.createAlarms = props.createAlarms ?? true;
    if (this.createAlarms) {
      if (this.monitoringFacade === undefined) {
        throw new Error('monitoringFacade is undefined');
      }
      this.monitoringFacade.monitorDynamoTable({
        table: props.table,
        addToSummaryDashboard: props.addToSummaryDashboard ?? true,
        addToDetailDashboard: props.addToDetailDashboard ?? true,
        addToAlarmDashboard: props.addToAlarmDashboard ?? true,
        addConsumedReadCapacityAlarm: this.toRecord<ConsumedCapacityThreshold>(
          'maxConsumedReadCapacity',
          'maxConsumedCapacityUnits',
        ),
        addConsumedWriteCapacityAlarm: this.toRecord<ConsumedCapacityThreshold>(
          'maxConsumedWriteCapacity',
          'maxConsumedCapacityUnits',
        ),
        addReadThrottledEventsCountAlarm:
          this.toRecord<ThrottledEventsThreshold>(
            'maxReadThrottledEventsCount',
            'maxThrottledEventsThreshold',
            0,
          ),
        addWriteThrottledEventsCountAlarm:
          this.toRecord<ThrottledEventsThreshold>(
            'maxWriteThrottledEventsCount',
            'maxThrottledEventsThreshold',
            0,
          ),
        addSystemErrorCountAlarm: this.toRecord<ErrorCountThreshold>(
          'maxSystemErrorCount',
          'maxErrorCount',
          0,
        ),
        addAverageSuccessfulGetRecordsLatencyAlarm:
          this.toRecord<LatencyThreshold>(
            'averageSuccessfulGetRecordsLatency',
            'maxLatency',
          ),
        addAverageSuccessfulQueryLatencyAlarm: this.toRecord<LatencyThreshold>(
          'averageSuccessfulQueryLatency',
          'maxLatency',
        ),
        addAverageSuccessfulScanLatencyAlarm: this.toRecord<LatencyThreshold>(
          'averageSuccessfulScanLatency',
          'maxLatency',
        ),
        addAverageSuccessfulPutItemLatencyAlarm:
          this.toRecord<LatencyThreshold>(
            'averageSuccessfulPutItemLatency',
            'maxLatency',
          ),
        addAverageSuccessfulGetItemLatencyAlarm:
          this.toRecord<LatencyThreshold>(
            'averageSuccessfulGetItemLatency',
            'maxLatency',
          ),
        addAverageSuccessfulUpdateItemLatencyAlarm:
          this.toRecord<LatencyThreshold>(
            'averageSuccessfulUpdateItemLatency',
            'maxLatency',
          ),
        addAverageSuccessfulDeleteItemLatencyAlarm:
          this.toRecord<LatencyThreshold>(
            'averageSuccessfulDeleteItemLatency',
            'maxLatency',
          ),
        addAverageSuccessfulBatchGetItemLatencyAlarm:
          this.toRecord<LatencyThreshold>(
            'averageSuccessfulBatchGetItemLatency',
            'maxLatency',
          ),
        addAverageSuccessfulBatchWriteItemLatencyAlarm:
          this.toRecord<LatencyThreshold>(
            'averageSuccessfulBatchWriteItemLatency',
            'maxLatency',
          ),
      });
    }
  }

  addGlobalSecondaryIndexMonitoring(indexName: string) {
    if (this.createAlarms) {
      if (this.monitoringFacade === undefined) {
        throw new Error('monitoringFacade is undefined');
      }
      const onDashboards =
        this.props.addGlobalSecondaryIndexesToDashboards ?? false;
      const readThrottles = this.toRecord<ThrottledEventsThreshold>(
        'maxReadThrottledEventsCount',
        'maxThrottledEventsThreshold',
        0,
      );
      const writeThrottles = this.toRecord<ThrottledEventsThreshold>(
        'maxWriteThrottledEventsCount',
        'maxThrottledEventsThreshold',
        0,
      );
      this.monitoringFacade.monitorDynamoTableGlobalSecondaryIndex({
        table: this.props.table,
        globalSecondaryIndexName: indexName,
        // Only an alarm uses the name, and working one out can throw.
        alarmFriendlyName:
          readThrottles === undefined && writeThrottles === undefined
            ? undefined
            : this.indexAlarmName(indexName),
        addToSummaryDashboard:
          onDashboards && (this.props.addToSummaryDashboard ?? true),
        addToDetailDashboard:
          onDashboards && (this.props.addToDetailDashboard ?? true),
        addToAlarmDashboard:
          onDashboards && (this.props.addToAlarmDashboard ?? true),
        addReadThrottledEventsCountAlarm: readThrottles,
        addWriteThrottledEventsCountAlarm: writeThrottles,
      });
    }
  }

  /**
   * The default name is the index name alone, which collides between tables in
   * one stack: every StandardTable has a Gs1. The table's name and the index
   * name alone are still ambiguous, since index Gs1 on table Orders reads the
   * same as a table named Orders-Gs1, so the name ends with a hash of the
   * table's construct path and the index name. Table and index names can each
   * be 255 characters, which is all an alarm name may be, so the readable part
   * is cut to what fits and the hash keeps cut names apart.
   */
  private indexAlarmName(indexName: string): string {
    const table = this.props.table;
    const tableName = this.tableAlarmName();
    // An index name that is a token cannot be part of the name, which becomes
    // a construct id, so only what it resolves to goes into the hash.
    const tokenIndex = Token.isUnresolved(indexName);
    const hash = createHash('sha256')
      .update(
        `${table.node.addr}/${
          tokenIndex
            ? JSON.stringify(Stack.of(table).resolve(indexName))
            : indexName
        }`,
      )
      .digest('hex')
      .slice(0, 8);
    const names = tokenIndex ? [tableName] : [tableName, indexName];
    const prefix = (
      this.monitoringFacade as unknown as {
        alarmFactoryDefaults: AlarmFactoryDefaults;
      }
    ).alarmFactoryDefaults.alarmNamePrefix;
    if (Token.isUnresolved(prefix) || Token.isUnresolved(tableName)) {
      return [...names, hash].join('-');
    }
    // the prefix, the names and the hash with a dash between, then the ending
    const room =
      ALARM_NAME_MAX_LENGTH -
      INDEX_ALARM_NAME_ENDING.length -
      prefix.length -
      hash.length -
      names.length -
      1;
    if (room < 0) {
      throw new Error(
        `The alarm name prefix is ${prefix.length} characters, which leaves no room for the alarms of index ${indexName} within the ${ALARM_NAME_MAX_LENGTH} characters of a CloudWatch alarm name. Shorten the alarmNamePrefix of the MonitoringFacade by at least ${-room} characters.`,
      );
    }
    if (tokenIndex) {
      return `${tableName.slice(0, room)}-${hash}`;
    }
    const indexLength = Math.min(
      indexName.length,
      Math.max(Math.floor(room / 2), room - tableName.length),
    );
    return [
      tableName.slice(0, room - indexLength),
      indexName.slice(0, indexLength),
      hash,
    ].join('-');
  }

  /**
   * The name cdk-monitoring-constructs gives this table's own alarms: its
   * explicit table name when it has one, otherwise its construct id. Index
   * alarms reuse it so tables that are told apart only by name do not collide.
   */
  private tableAlarmName(): string {
    const table = this.props.table;
    const resource = table.node.defaultChild as
      | {tableName?: string}
      | undefined;
    return new MonitoringNamingStrategy({
      namedConstruct: table,
      fallbackConstructName: resource?.tableName,
    }).resolveAlarmFriendlyName();
  }
}
