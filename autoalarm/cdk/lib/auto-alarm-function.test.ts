import {App, Stack} from 'aws-cdk-lib';
import {Construct} from 'constructs';
import {describe, expect, test} from 'vitest';
import {ERROR_LOG_PATTERN, functionLogName} from './auto-alarm-function';

const ENV = {account: '111111111111', region: 'us-west-2'};

describe('functionLogName', () => {
  test('names the stack, function, account and region, then a hash', () => {
    const stack = new Stack(new App(), 'Test', {env: ENV});
    expect(functionLogName(stack, 'Handler')).toMatch(
      /^Test-Handler-111111111111-us-west-2-[0-9A-F]{8}$/,
    );
  });

  test('differs for the same function id under different parents', () => {
    const stack = new Stack(new App(), 'Test', {env: ENV});
    const first = functionLogName(new Construct(stack, 'First'), 'Handler');
    const second = functionLogName(new Construct(stack, 'Second'), 'Handler');
    expect(first).not.toBe(second);
  });

  // Log groups are copied into a central account under their own names, so
  // the same stack in two accounts or regions must not share a name.
  test.each([
    ['account', {account: '222222222222', region: ENV.region}],
    ['region', {account: ENV.account, region: 'us-east-1'}],
  ])('differs for the same stack in another %s', (_name, env) => {
    const here = functionLogName(
      new Stack(new App(), 'Test', {env: ENV}),
      'Handler',
    );
    const there = functionLogName(
      new Stack(new App(), 'Test', {env}),
      'Handler',
    );
    expect(here).not.toBe(there);
  });

  test('is stable across synths', () => {
    const name = () =>
      functionLogName(new Stack(new App(), 'Test', {env: ENV}), 'Handler');
    expect(name()).toBe(name());
  });

  test('keeps the hash when the stack name is long', () => {
    const stack = new Stack(new App(), 'Test', {
      env: ENV,
      stackName: 'A'.repeat(128),
    });
    expect(functionLogName(stack, 'Handler')).toMatch(
      /-Handler-.*-[0-9A-F]{8}$/,
    );
  });
});

/**
 * Runs the pattern as a JavaScript regex. CloudWatch has its own engine, so
 * this shows which lines the expression is meant to match and guards against
 * an edit that changes that; it does not prove what CloudWatch does with it.
 */
describe('ERROR_LOG_PATTERN', () => {
  const regex = new RegExp(ERROR_LOG_PATTERN.slice(1, -1));

  test('is a CloudWatch regex pattern made only of supported characters', () => {
    expect(ERROR_LOG_PATTERN).toMatch(/^%.*%$/);
    // Letters, digits, the supported symbols and operators, and \x escapes.
    expect(ERROR_LOG_PATTERN.slice(1, -1)).toMatch(
      /^[A-Za-z0-9:_#=@/;,\-^$?[\]{}|\\*+.]+$/,
    );
  });

  test.each([
    [
      'a handler error',
      '{"time":"2026-01-01T00:00:00.000Z","level":"ERROR","message":"Error deleting RDS alarms","type":"AutoAlarm.main-handler"}',
    ],
    [
      'a handler fatal',
      '{"time":"2026-01-01T00:00:00.000Z","level":"FATAL","message":"Failed to reset alarm","type":"AutoAlarm.realarm-consumer"}',
    ],
    [
      'an uncaught exception reported by the Lambda runtime',
      '{"timestamp":"2026-01-01T00:00:00Z","level":"ERROR","requestId":"r","message":{"errorType":"TypeError"}}',
    ],
    [
      'the word printed through console.log, which Lambda records at INFO',
      '{"timestamp":"2026-01-01T00:00:00Z","level":"INFO","requestId":"r","message":"ERROR: connection reset"}',
    ],
    ['a plain text line', 'ERROR something broke'],
  ])('matches %s', (_name, line) => {
    expect(regex.test(line)).toBe(true);
  });

  test.each([
    [
      'a handler info line that mentions error counts',
      '{"time":"2026-01-01T00:00:00.000Z","level":"INFO","message":"API call metrics summary","type":"AutoAlarm.realarm-producer","throttlingErrors":0,"totalErrors":0}',
    ],
    [
      'a handler warning',
      '{"time":"2026-01-01T00:00:00.000Z","level":"WARN","message":"Error message found in record body","type":"AutoAlarm.main-handler"}',
    ],
    [
      'a platform report',
      '{"time":"2026-01-01T00:00:00Z","type":"platform.report","record":{"status":"success"}}',
    ],
  ])('does not match %s', (_name, line) => {
    expect(regex.test(line)).toBe(false);
  });
});
