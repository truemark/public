import {describe, expect, test} from 'vitest';
import {mapToOcsf} from './ocsf-mapper.mjs';
import type {UnwrappedLogEvent} from '../cloudwatch-log-envelope.mjs';

const ctx = {
  accountId: '123456789012',
  region: 'us-east-2',
  vendorName: 'TrueMark',
  productName: 'AutoLog',
};

const logEvent: UnwrappedLogEvent = {
  id: 'event-1',
  timestamp: 1700000000000,
  message: 'something happened',
  logGroup: '/aws/lambda/my-app',
  logStream: '2026/01/01/[$LATEST]abcdef',
  logGroupArn:
    'arn:aws:logs:us-east-2:123456789012:log-group:/aws/lambda/my-app',
};

describe('mapToOcsf APPLICATION_LIFECYCLE', () => {
  const event = mapToOcsf('APPLICATION_LIFECYCLE', logEvent, ctx);

  test('sets the required OCSF base fields for class 6002', () => {
    expect(event.class_uid).toBe(6002);
    expect(event.category_uid).toBe(6);
    expect(event.activity_id).toBe(99);
    expect(event.type_uid).toBe(6002 * 100 + 99);
    expect(event.time).toBe(logEvent.timestamp);
    expect(event.message).toBe(logEvent.message);
  });

  test('populates the required cloud/app/osint/metadata objects', () => {
    expect(event.cloud).toEqual({
      provider: 'AWS',
      region: ctx.region,
      account: {uid: ctx.accountId},
    });
    expect(event.app).toEqual({
      vendor_name: ctx.vendorName,
      name: ctx.productName,
    });
    expect(event.osint).toEqual([]);
    expect(event.metadata.product.vendor_name).toBe(ctx.vendorName);
  });

  test('carries the log group identity in unmapped', () => {
    expect(event.unmapped).toEqual({
      log_group: logEvent.logGroup,
      log_stream: logEvent.logStream,
      log_group_arn: logEvent.logGroupArn,
    });
  });
});

describe('mapToOcsf API_ACTIVITY', () => {
  const event = mapToOcsf('API_ACTIVITY', logEvent, ctx);

  test('sets the required OCSF base fields for class 6003', () => {
    expect(event.class_uid).toBe(6003);
    expect(event.category_uid).toBe(6);
    expect(event.type_uid).toBe(6003 * 100 + 99);
  });

  test('populates actor/src_endpoint/api with empty-but-schema-valid shapes', () => {
    expect(event.actor).toEqual({});
    expect(event.src_endpoint).toEqual({});
    expect(event.api).toEqual({operation: 'unknown'});
  });
});
