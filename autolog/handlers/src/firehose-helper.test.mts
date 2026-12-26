import {describe, expect, test} from 'vitest';
import {
  deliveryStreamName,
  legacyDeliveryStreamName,
} from './firehose-helper.mjs';

describe('deliveryStreamName', () => {
  test('differs for destinations that share a legacy name', () => {
    expect(legacyDeliveryStreamName('foo-bar', 'baz')).toBe(
      legacyDeliveryStreamName('foo', 'bar-baz'),
    );
    expect(deliveryStreamName('foo-bar', 'baz')).not.toBe(
      deliveryStreamName('foo', 'bar-baz'),
    );
  });

  test('is stable and readable', () => {
    const name = deliveryStreamName('bucket', 'index');
    expect(name).toBe(deliveryStreamName('bucket', 'index'));
    expect(name).toMatch(/^AutoLog-bucket-index-[0-9a-f]{8}$/);
  });

  test('is a valid Firehose name for long or unusual input', () => {
    const name = deliveryStreamName('b'.repeat(63), 'index with spaces/x');
    expect(name).toMatch(/^[a-zA-Z0-9_.-]{1,64}$/);
  });
});
