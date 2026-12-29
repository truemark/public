import type {LogLevel} from '@nr1e/logging';

const LOG_LEVELS: Record<string, LogLevel> = {
  trace: 'trace',
  debug: 'debug',
  info: 'info',
  // Functions already deployed with LOG_LEVEL=warn must keep starting.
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
