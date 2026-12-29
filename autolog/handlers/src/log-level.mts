// .mts because this package is not "type": "module", so a .ts file would
// compile to CommonJS.
import type {LogLevel} from '@nr1e/logging';

const LOG_LEVELS: Record<string, LogLevel> = {
  trace: 'trace',
  debug: 'debug',
  info: 'info',
  // The CDK app and deployed functions set LOG_LEVEL to warn.
  warn: 'warning',
  warning: 'warning',
  error: 'error',
  fatal: 'fatal',
};

export function parseLogLevel(value: string): LogLevel {
  if (!Object.hasOwn(LOG_LEVELS, value)) {
    throw new Error(`Invalid log level: ${value}`);
  }
  return LOG_LEVELS[value];
}
