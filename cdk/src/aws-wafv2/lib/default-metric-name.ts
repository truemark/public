import {createHash} from 'node:crypto';

const SUFFIX = 'Metric';
const MAX_LENGTH = 128;

/**
 * Derives a CloudWatch metric name from a WebACL, rule or rule group name.
 */
export function defaultMetricName(name: string): string {
  // The suffix keeps rules named 'All' or 'Default_Action' off the metric names
  // that AWS WAF reserves.
  if (name.length + SUFFIX.length <= MAX_LENGTH) {
    return `${name}${SUFFIX}`;
  }
  // The hash keeps long names that share a prefix from sharing a metric.
  const hash = createHash('sha256').update(name).digest('hex').slice(0, 8);
  const prefix = name.slice(0, MAX_LENGTH - SUFFIX.length - hash.length - 1);
  return `${prefix}-${hash}${SUFFIX}`;
}
