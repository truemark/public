import type {UnwrappedLogEvent} from '../cloudwatch-log-envelope.mjs';
import type {OcsfEventClass} from './ocsf-event-classes.mjs';

// OCSF schema version this mapper targets. Security Lake custom sources
// support OCSF 1.3 and earlier (schema.ocsf.io/api/1.3.0).
const OCSF_SCHEMA_VERSION = '1.3.0';

export interface OcsfMapperContext {
  readonly accountId: string;
  readonly region: string;
  readonly vendorName: string;
  readonly productName: string;
}

interface OcsfMetadata {
  readonly version: string;
  readonly product: {readonly vendor_name: string; readonly name: string};
}

interface OcsfCloud {
  readonly provider: string;
  readonly region: string;
  readonly account: {readonly uid: string};
}

interface OcsfUnmapped {
  readonly log_group: string;
  readonly log_stream: string;
  readonly log_group_arn: string;
}

function buildMetadata(ctx: OcsfMapperContext): OcsfMetadata {
  return {
    version: OCSF_SCHEMA_VERSION,
    product: {vendor_name: ctx.vendorName, name: ctx.productName},
  };
}

function buildCloud(ctx: OcsfMapperContext): OcsfCloud {
  return {
    provider: 'AWS',
    region: ctx.region,
    account: {uid: ctx.accountId},
  };
}

function buildUnmapped(logEvent: UnwrappedLogEvent): OcsfUnmapped {
  return {
    log_group: logEvent.logGroup,
    log_stream: logEvent.logStream,
    log_group_arn: logEvent.logGroupArn,
  };
}

// Base OCSF-wide severity/status enums (same values across every class).
const SEVERITY_INFORMATIONAL = {
  severity_id: 1,
  severity: 'Informational',
} as const;

export interface ApplicationLifecycleOcsfEvent {
  readonly activity_id: number;
  readonly activity_name: string;
  readonly category_uid: 6;
  readonly category_name: 'Application Activity';
  readonly class_uid: 6002;
  readonly class_name: 'Application Lifecycle';
  readonly type_uid: number;
  readonly type_name: string;
  readonly severity_id: number;
  readonly severity: string;
  readonly time: number;
  readonly message: string;
  readonly status_id: number;
  readonly status: string;
  readonly cloud: OcsfCloud;
  readonly app: {readonly vendor_name: string; readonly name: string};
  readonly osint: readonly unknown[];
  readonly metadata: OcsfMetadata;
  readonly unmapped: OcsfUnmapped;
}

const APPLICATION_LIFECYCLE_CLASS_UID = 6002;
// activity_id 99 ("Other") per OCSF: arbitrary application log lines don't
// correspond to a specific lifecycle activity (install/start/stop/etc) —
// activity_name carries the data-source-specific value instead, which is
// exactly what OCSF documents this code for.
const APPLICATION_LIFECYCLE_ACTIVITY_ID = 99;

function mapApplicationLifecycle(
  logEvent: UnwrappedLogEvent,
  ctx: OcsfMapperContext,
): ApplicationLifecycleOcsfEvent {
  return {
    activity_id: APPLICATION_LIFECYCLE_ACTIVITY_ID,
    activity_name: 'Other',
    category_uid: 6,
    category_name: 'Application Activity',
    class_uid: APPLICATION_LIFECYCLE_CLASS_UID,
    class_name: 'Application Lifecycle',
    type_uid:
      APPLICATION_LIFECYCLE_CLASS_UID * 100 + APPLICATION_LIFECYCLE_ACTIVITY_ID,
    type_name: 'Application Lifecycle: Other',
    ...SEVERITY_INFORMATIONAL,
    time: logEvent.timestamp,
    message: logEvent.message,
    status_id: 0,
    status: 'Unknown',
    cloud: buildCloud(ctx),
    app: {vendor_name: ctx.vendorName, name: ctx.productName},
    osint: [],
    metadata: buildMetadata(ctx),
    unmapped: buildUnmapped(logEvent),
  };
}

export function mapToOcsf(
  eventClass: OcsfEventClass,
  logEvent: UnwrappedLogEvent,
  ctx: OcsfMapperContext,
): ApplicationLifecycleOcsfEvent {
  switch (eventClass) {
    case 'APPLICATION_LIFECYCLE':
      return mapApplicationLifecycle(logEvent, ctx);
  }
}
