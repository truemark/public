import {
  glueTableNameFor,
  isSupportedOcsfEventClass,
  type OcsfEventClass,
} from './ocsf/ocsf-event-classes.mjs';

const PREFIX = 'AutoLogSL';

// One shared Lambda processes every Security Lake delivery stream, and
// Firehose's invocation event carries no custom metadata, so the class is
// encoded in the stream name. Log groups of the same class share a stream:
// each record already identifies its log group, and a stream per log group
// would exhaust the account quota and produce many small Parquet files.
export function buildSecurityLakeDeliveryStreamName(
  eventClass: OcsfEventClass,
): string {
  return `${PREFIX}-${glueTableNameFor(eventClass)}`;
}

export function parseEventClassFromDeliveryStreamName(
  name: string,
): OcsfEventClass {
  const candidate = name.match(/^AutoLogSL-([a-z_]+)$/)?.[1].toUpperCase();
  if (candidate === undefined || !isSupportedOcsfEventClass(candidate)) {
    throw new Error(
      `Cannot determine OCSF event class from delivery stream name "${name}"`,
    );
  }
  return candidate;
}
