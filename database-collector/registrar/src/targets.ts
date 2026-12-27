import {createHash} from 'node:crypto';

/** Event the collector function is invoked with. */
export interface CollectorInput {
  readonly id: string;
  readonly engine?: string;
  readonly host?: string;
  readonly port?: number;
  readonly database?: string;
  readonly username?: string;
  readonly secretId?: string;
}

/** A database to collect from, and the schedule that collects from it. */
export interface Target {
  readonly resourceArn: string;
  readonly scheduleName: string;
  readonly input: CollectorInput;
}

export type Resolution = {target: Target} | {skipped: string};

export interface DbInstance {
  readonly arn: string;
  readonly identifier: string;
  readonly engine: string;
  readonly address?: string;
  readonly port?: number;
  readonly tags: Readonly<Record<string, string>>;
}

export interface TargetConfig {
  readonly tagPrefix: string;
  /** User for IAM authentication when no username tag is set. */
  readonly databaseUser: string;
}

export type ResourceKind = 'rds' | 'secret';

const SCHEDULE_NAME_MAX = 64;
const HASH_LENGTH = 12;

/** Engines the collector supports, matched the way the collector parses them. */
export function isSupportedEngine(engine: string): boolean {
  const value = engine.toLowerCase();
  return (
    value === 'aurora' || /postgres|oracle|sqlserver|mysql|mariadb/.test(value)
  );
}

function tag(
  tags: Readonly<Record<string, string>>,
  config: TargetConfig,
  name: string,
): string | undefined {
  const value = tags[`${config.tagPrefix}${name}`]?.trim();
  return value === undefined || value === '' ? undefined : value;
}

// Exact match, because the collector role may only read secrets whose tag
// value is exactly "true".
function isEnabled(
  tags: Readonly<Record<string, string>>,
  config: TargetConfig,
): boolean {
  return tags[`${config.tagPrefix}enabled`] === 'true';
}

export function targetFromInstance(
  instance: DbInstance,
  config: TargetConfig,
): Resolution {
  const {tags} = instance;
  if (!isEnabled(tags, config)) {
    return {skipped: 'not enabled'};
  }
  if (!isSupportedEngine(instance.engine)) {
    return {skipped: `unsupported engine ${instance.engine}`};
  }
  // An instance that is still being created has no endpoint yet; the hourly
  // reconcile picks it up once it has one.
  if (instance.address === undefined || instance.port == null) {
    return {skipped: 'no endpoint'};
  }
  const secretId = tag(tags, config, 'secret');
  return {
    target: {
      resourceArn: instance.arn,
      scheduleName: scheduleName('rds', instance.arn),
      input: {
        id: instance.identifier,
        engine: instance.engine,
        host: instance.address,
        // Oracle on RDS serves TLS, which the collector uses, on a port of its
        // own that the endpoint does not show, so it has to come from the secret.
        port: /oracle/i.test(instance.engine) ? undefined : instance.port,
        database: tag(tags, config, 'database'),
        username:
          tag(tags, config, 'username') ??
          (secretId === undefined ? config.databaseUser : undefined),
        secretId,
      },
    },
  };
}

/** A secret tagged enabled holds the engine and host itself. */
export function targetFromSecret(
  arn: string,
  tags: Readonly<Record<string, string>>,
  config: TargetConfig,
): Resolution {
  if (!isEnabled(tags, config)) {
    return {skipped: 'not enabled'};
  }
  return {
    target: {
      resourceArn: arn,
      scheduleName: scheduleName('secret', arn),
      input: {id: secretName(arn), secretId: arn},
    },
  };
}

/** The secret's name: its ARN ends in the name, a dash and six random characters. */
export function secretName(arn: string): string {
  const resource = arn.split(':').slice(6).join(':');
  return resource.replace(/-[A-Za-z0-9]{6}$/, '');
}

function resourceId(kind: ResourceKind, arn: string): string {
  return kind === 'rds' ? arn.split(':').slice(6).join(':') : secretName(arn);
}

/**
 * Derived from the ARN alone, so a schedule can be found from a tag event
 * for a resource that no longer exists. Schedule names allow 64 characters
 * from [0-9A-Za-z_.-]; the hash keeps names unique once the readable part
 * is cleaned up or shortened.
 */
export function scheduleName(kind: ResourceKind, arn: string): string {
  const hash = createHash('sha256')
    .update(arn)
    .digest('hex')
    .slice(0, HASH_LENGTH);
  const room = SCHEDULE_NAME_MAX - kind.length - HASH_LENGTH - 2;
  const readable = resourceId(kind, arn)
    .replace(/[^0-9A-Za-z_.-]/g, '-')
    .slice(0, room);
  return `${kind}-${readable}-${hash}`;
}
