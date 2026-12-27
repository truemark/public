import * as p from '../package.json';
export const NAME = 'AutoLog';
export const URL = 'https://github.com/truemark/public/tree/main/autolog';
export const VERSION = p.version;
export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error';
