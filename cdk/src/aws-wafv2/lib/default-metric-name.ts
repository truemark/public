import {createHash} from 'node:crypto';
import {Names, Token} from 'aws-cdk-lib';
import type {IConstruct} from 'constructs';

const SUFFIX = 'Metric';
const MAX_LENGTH = 128;

/**
 * Derives a CloudWatch metric name from a WebACL, rule or rule group name, or
 * from the construct's path when there is no name.
 */
export function defaultMetricName(scope: IConstruct, name?: string): string {
  // The length of a token is unknown until deployment, and truncating one
  // corrupts it.
  if (name === undefined || Token.isUnresolved(name)) {
    const maxLength = MAX_LENGTH - SUFFIX.length;
    return `${Names.uniqueResourceName(scope, {maxLength})}${SUFFIX}`;
  }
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
