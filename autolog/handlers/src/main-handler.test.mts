import {beforeEach, describe, expect, test, vi} from 'vitest';

const cloudwatchHelper = vi.hoisted(() => ({
  parseLogGroupName: vi.fn((arn: string) => arn.split(':log-group:')[1]),
  getLogGroupTags: vi.fn(),
  getSubscriptionFilter: vi.fn(),
  deleteSubscriptionFilter: vi.fn(),
  createOrUpdateSubscriptionFilter: vi.fn(),
}));

const firehoseHelper = vi.hoisted(() => ({
  getDeliveryStream: vi.fn(),
  resolveDeliveryStreamName: vi.fn(),
  deliversTo: vi.fn(),
  waitForDeliveryStreamActivation: vi.fn(),
  createDeliveryStream: vi.fn(),
  createSecurityLakeDeliveryStream: vi.fn(),
}));

vi.mock('./cloudwatch-helper.mjs', () => cloudwatchHelper);
vi.mock('./firehose-helper.mjs', () => firehoseHelper);

const {handler} = await import('./main-handler.mjs');

const RESOURCE_ARN =
  'arn:aws:logs:us-east-2:123456789012:log-group:/aws/lambda/my-app';

function tagEvent() {
  return {source: 'aws.tag', resources: [RESOURCE_ARN]};
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.DELIVERY_STREAM_ROLE_ARN = 'arn:aws:iam::123456789012:role/dsr';
  process.env.SUBSCRIPTION_FILTER_ROLE_ARN =
    'arn:aws:iam::123456789012:role/sfr';
  process.env.DELIVERY_STREAM_LOG_GROUP_NAME = '/autolog/delivery-stream';
  process.env.SECURITYLAKE_DELIVERY_STREAM_ROLE_ARN =
    'arn:aws:iam::123456789012:role/dsr';
  process.env.SECURITYLAKE_STAGING_BUCKET_NAME = 'staging-bucket';
  process.env.SECURITYLAKE_GLUE_DATABASE_NAME = 'autolog_security_lake';

  firehoseHelper.getDeliveryStream.mockResolvedValue(null);
  firehoseHelper.resolveDeliveryStreamName.mockResolvedValue(
    'AutoLog-my-bucket-my-index',
  );
  firehoseHelper.deliversTo.mockResolvedValue(true);
  firehoseHelper.waitForDeliveryStreamActivation.mockResolvedValue({
    arn: 'arn:aws:firehose:us-east-2:123456789012:deliverystream/some-stream',
    status: 'ACTIVE',
  });
  cloudwatchHelper.getSubscriptionFilter.mockResolvedValue(null);
});

describe('main-handler tag event branching', () => {
  test('dest alone creates only the AutoLog filter', async () => {
    cloudwatchHelper.getLogGroupTags.mockResolvedValue({
      dest: 'my-bucket/my-index',
    });

    await handler(tagEvent());

    expect(firehoseHelper.createDeliveryStream).toHaveBeenCalledTimes(1);
    expect(
      firehoseHelper.createSecurityLakeDeliveryStream,
    ).not.toHaveBeenCalled();
    const filterNames =
      cloudwatchHelper.createOrUpdateSubscriptionFilter.mock.calls.map(
        (call) => call[0].filterName,
      );
    expect(filterNames).toEqual(['AutoLog']);
  });

  test('securitylake=true alone creates only the Security Lake filter, defaulting to APPLICATION_LIFECYCLE', async () => {
    cloudwatchHelper.getLogGroupTags.mockResolvedValue({
      securitylake: 'true',
    });

    await handler(tagEvent());

    expect(firehoseHelper.createDeliveryStream).not.toHaveBeenCalled();
    expect(
      firehoseHelper.createSecurityLakeDeliveryStream,
    ).toHaveBeenCalledWith(
      expect.objectContaining({eventClass: 'APPLICATION_LIFECYCLE'}),
    );
    const filterNames =
      cloudwatchHelper.createOrUpdateSubscriptionFilter.mock.calls.map(
        (call) => call[0].filterName,
      );
    expect(filterNames).toEqual(['AutoLogSecurityLake']);
  });

  test('both dest and securitylake are independently honored on the same log group', async () => {
    cloudwatchHelper.getLogGroupTags.mockResolvedValue({
      dest: 'my-bucket/my-index',
      securitylake: 'true',
      securitylakeclass: 'application_lifecycle',
    });

    await handler(tagEvent());

    expect(firehoseHelper.createDeliveryStream).toHaveBeenCalledTimes(1);
    expect(
      firehoseHelper.createSecurityLakeDeliveryStream,
    ).toHaveBeenCalledWith(
      expect.objectContaining({eventClass: 'APPLICATION_LIFECYCLE'}),
    );
    const filterNames =
      cloudwatchHelper.createOrUpdateSubscriptionFilter.mock.calls.map(
        (call) => call[0].filterName,
      );
    expect(filterNames.sort()).toEqual(['AutoLog', 'AutoLogSecurityLake']);
  });

  test('an unsupported securitylakeclass falls back to the default', async () => {
    cloudwatchHelper.getLogGroupTags.mockResolvedValue({
      securitylake: 'true',
      securitylakeclass: 'NOT_A_REAL_CLASS',
    });

    await handler(tagEvent());

    expect(
      firehoseHelper.createSecurityLakeDeliveryStream,
    ).toHaveBeenCalledWith(
      expect.objectContaining({eventClass: 'APPLICATION_LIFECYCLE'}),
    );
  });

  test('removing autolog:securitylake tears down only the Security Lake filter', async () => {
    cloudwatchHelper.getLogGroupTags.mockResolvedValue({
      dest: 'my-bucket/my-index',
    });
    cloudwatchHelper.getSubscriptionFilter.mockResolvedValue({
      name: 'AutoLogSecurityLake',
      destination: 'arn:aws:firehose:...',
    });

    await handler(tagEvent());

    expect(cloudwatchHelper.deleteSubscriptionFilter).toHaveBeenCalledWith(
      expect.objectContaining({filterName: 'AutoLogSecurityLake'}),
    );
  });

  test('no autolog tags at all tears down both filters', async () => {
    cloudwatchHelper.getLogGroupTags.mockResolvedValue(null);
    cloudwatchHelper.getSubscriptionFilter.mockResolvedValue({
      name: 'existing',
      destination: 'arn:aws:firehose:...',
    });

    await handler(tagEvent());

    expect(cloudwatchHelper.deleteSubscriptionFilter).toHaveBeenCalledWith(
      expect.objectContaining({filterName: 'AutoLog'}),
    );
    expect(cloudwatchHelper.deleteSubscriptionFilter).toHaveBeenCalledWith(
      expect.objectContaining({filterName: 'AutoLogSecurityLake'}),
    );
    expect(firehoseHelper.createDeliveryStream).not.toHaveBeenCalled();
    expect(
      firehoseHelper.createSecurityLakeDeliveryStream,
    ).not.toHaveBeenCalled();
  });

  test('a dest failure does not prevent Security Lake reconciliation (independent error handling)', async () => {
    cloudwatchHelper.getLogGroupTags.mockResolvedValue({
      dest: 'my-bucket/my-index',
      securitylake: 'true',
    });
    // Simulate the overwatch stream failing to activate — this used to
    // abort the whole resource's processing via one shared try/catch,
    // silently skipping Security Lake reconciliation too.
    firehoseHelper.waitForDeliveryStreamActivation.mockImplementation(
      async (name: string) => {
        if (name === 'AutoLog-my-bucket-my-index') {
          throw new Error('stream never went ACTIVE');
        }
        return {
          arn: 'arn:aws:firehose:us-east-2:123456789012:deliverystream/some-stream',
          status: 'ACTIVE',
        };
      },
    );

    // The invocation still fails so Lambda retries the failed destination.
    await expect(handler(tagEvent())).rejects.toThrow('(autolog:dest)');

    expect(firehoseHelper.createSecurityLakeDeliveryStream).toHaveBeenCalled();
    const filterNames =
      cloudwatchHelper.createOrUpdateSubscriptionFilter.mock.calls.map(
        (call) => call[0].filterName,
      );
    // The dest filter is never reached (activation threw first), but the
    // Security Lake filter still gets created.
    expect(filterNames).toEqual(['AutoLogSecurityLake']);
  });

  test('a slow dest stream does not hold up Security Lake teardown', async () => {
    cloudwatchHelper.getLogGroupTags.mockResolvedValue({
      dest: 'my-bucket/my-index',
    });
    cloudwatchHelper.getSubscriptionFilter.mockResolvedValue({
      name: 'AutoLogSecurityLake',
      destination: 'arn:aws:firehose:...',
    });
    firehoseHelper.waitForDeliveryStreamActivation.mockReturnValue(
      new Promise(() => {}),
    );

    void handler(tagEvent());

    await vi.waitFor(() =>
      expect(cloudwatchHelper.deleteSubscriptionFilter).toHaveBeenCalledWith(
        expect.objectContaining({filterName: 'AutoLogSecurityLake'}),
      ),
    );
  });

  test('tolerates another invocation creating the shared Security Lake stream', async () => {
    cloudwatchHelper.getLogGroupTags.mockResolvedValue({securitylake: 'true'});
    firehoseHelper.createSecurityLakeDeliveryStream.mockRejectedValueOnce(
      Object.assign(new Error('in use'), {name: 'ResourceInUseException'}),
    );

    await handler(tagEvent());

    expect(
      cloudwatchHelper.createOrUpdateSubscriptionFilter,
    ).toHaveBeenCalledWith(
      expect.objectContaining({filterName: 'AutoLogSecurityLake'}),
    );
  });
});
