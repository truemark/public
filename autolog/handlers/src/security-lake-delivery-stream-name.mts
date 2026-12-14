import {createHash} from 'node:crypto';
import {
  glueTableNameFor,
  isSupportedOcsfEventClass,
  type OcsfEventClass,
} from './ocsf/ocsf-event-classes.mjs';

const PREFIX = 'AutoLogSL';

// One shared Lambda processes every Security Lake delivery stream, so the
// OCSF class a given stream maps into has to travel in-band. Firehose's
// Lambda-processor invocation event carries deliveryStreamArn but not
// arbitrary custom metadata, so the class is encoded in the stream name
// itself and decoded back out at processing time.
export function buildSecurityLakeDeliveryStreamName(
  logGroupName: string,
  eventClass: OcsfEventClass,
): string {
  const logGroupHash = createHash('sha256')
    .update(logGroupName)
    .digest('hex')
    .slice(0, 16);
  return `${PREFIX}-${glueTableNameFor(eventClass)}-${logGroupHash}`;
}

export function parseEventClassFromDeliveryStreamName(
  deliveryStreamArnOrName: string,
): OcsfEventClass {
  const name = deliveryStreamArnOrName.split('/').pop() ?? '';
  const match = name.match(new RegExp(`^${PREFIX}-([a-z_]+)-[0-9a-f]{16}$`));
  if (match === null) {
    throw new Error(
      `Cannot determine OCSF event class from delivery stream name "${name}"`,
    );
  }
  const candidate = match[1].toUpperCase();
  if (!isSupportedOcsfEventClass(candidate)) {
    throw new Error(
      `Delivery stream name "${name}" encodes unsupported OCSF event class "${candidate}"`,
    );
  }
  return candidate;
}
