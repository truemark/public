import {describe, expect, test} from 'vitest';
import {
  buildSecurityLakeDeliveryStreamName,
  parseEventClassFromDeliveryStreamName,
} from './security-lake-delivery-stream-name.mjs';

describe('buildSecurityLakeDeliveryStreamName / parseEventClassFromDeliveryStreamName', () => {
  test('round-trips the OCSF class through the generated name', () => {
    const name = buildSecurityLakeDeliveryStreamName('APPLICATION_LIFECYCLE');
    expect(name).toBe('AutoLogSL-application_lifecycle');
    expect(parseEventClassFromDeliveryStreamName(name)).toBe(
      'APPLICATION_LIFECYCLE',
    );
  });

  test.each([
    'AutoLog-some-bucket-index',
    'AutoLogSL-not_a_class',
  ])('throws for %s', (name) => {
    expect(() => parseEventClassFromDeliveryStreamName(name)).toThrow(
      /Cannot determine OCSF event class/,
    );
  });
});
