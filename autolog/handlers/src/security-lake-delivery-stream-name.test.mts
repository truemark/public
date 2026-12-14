import {describe, expect, test} from 'vitest';
import {
  buildSecurityLakeDeliveryStreamName,
  parseEventClassFromDeliveryStreamName,
} from './security-lake-delivery-stream-name.mjs';

describe('buildSecurityLakeDeliveryStreamName / parseEventClassFromDeliveryStreamName', () => {
  test('round-trips the OCSF class through the generated name', () => {
    const name = buildSecurityLakeDeliveryStreamName(
      '/aws/lambda/my-app',
      'APPLICATION_LIFECYCLE',
    );
    expect(name).toMatch(/^AutoLogSL-application_lifecycle-[0-9a-f]{16}$/);
    expect(parseEventClassFromDeliveryStreamName(name)).toBe(
      'APPLICATION_LIFECYCLE',
    );
  });

  test('is deterministic for the same log group and class', () => {
    const first = buildSecurityLakeDeliveryStreamName(
      '/aws/lambda/my-app',
      'API_ACTIVITY',
    );
    const second = buildSecurityLakeDeliveryStreamName(
      '/aws/lambda/my-app',
      'API_ACTIVITY',
    );
    expect(first).toBe(second);
  });

  test('differs for different log groups with the same class', () => {
    const a = buildSecurityLakeDeliveryStreamName(
      '/aws/lambda/app-a',
      'API_ACTIVITY',
    );
    const b = buildSecurityLakeDeliveryStreamName(
      '/aws/lambda/app-b',
      'API_ACTIVITY',
    );
    expect(a).not.toBe(b);
  });

  test('parses the class out of a full delivery stream ARN', () => {
    const name = buildSecurityLakeDeliveryStreamName(
      '/aws/lambda/my-app',
      'API_ACTIVITY',
    );
    const arn = `arn:aws:firehose:us-east-2:123456789012:deliverystream/${name}`;
    expect(parseEventClassFromDeliveryStreamName(arn)).toBe('API_ACTIVITY');
  });

  test('throws for a name that does not match the expected pattern', () => {
    expect(() =>
      parseEventClassFromDeliveryStreamName('AutoLog-some-bucket-index'),
    ).toThrow(/Cannot determine OCSF event class/);
  });
});
