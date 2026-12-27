import {
  DescribeTagsCommand,
  DescribeTargetGroupsCommand,
  ElasticLoadBalancingV2Client,
  LoadBalancerNotFoundException,
  TargetGroupNotFoundException,
} from '@aws-sdk/client-elastic-load-balancing-v2';
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {manageServiceAlarms} from '../alarm-configs/utils/index.mjs';
import {parseALBEventAndCreateAlarms} from './alb-modules.mjs';
import {parseTGEventAndCreateAlarms} from './targetgroup-modules.mjs';

vi.mock('../alarm-configs/utils/index.mjs', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  manageServiceAlarms: vi.fn(),
}));

const ARN_PREFIX = 'arn:aws:elasticloadbalancing:us-west-2:123456789012';
const ALB_ARN = `${ARN_PREFIX}:loadbalancer/app/orders/1234567890abcdef`;
const NLB_ARN = `${ARN_PREFIX}:loadbalancer/net/orders/1234567890abcdef`;
const TG_ARN = `${ARN_PREFIX}:targetgroup/orders/1234567890abcdef`;
const ENABLED = {'autoalarm:enabled': 'true'};
const TAG_RESPONSE = {
  TagDescriptions: [{Tags: [{Key: 'autoalarm:enabled', Value: 'true'}]}],
};

function createEvent(eventName: string, responseElements: unknown) {
  return {
    'detail-type': 'AWS API Call via CloudTrail',
    detail: {eventName, responseElements},
  };
}

const createLoadBalancer = (loadBalancerArn: string) =>
  createEvent('CreateLoadBalancer', {loadBalancers: [{loadBalancerArn}]});
const createTargetGroup = () =>
  createEvent('CreateTargetGroup', {targetGroups: [{targetGroupArn: TG_ARN}]});

let send: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  send = vi.spyOn(ElasticLoadBalancingV2Client.prototype, 'send');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(manageServiceAlarms).mockClear();
});

/** Fails or answers each target group call separately. */
function stubTargetGroupCalls(calls: {describe?: Error; tags?: Error}) {
  send.mockImplementation((async (command: unknown) => {
    if (command instanceof DescribeTargetGroupsCommand) {
      if (calls.describe) throw calls.describe;
      return {TargetGroups: [{LoadBalancerArns: [ALB_ARN]}]};
    }
    if (command instanceof DescribeTagsCommand) {
      if (calls.tags) throw calls.tags;
      return TAG_RESPONSE;
    }
    throw new Error('Unexpected ELB command');
  }) as never);
}

describe('CreateLoadBalancer events', () => {
  test('manages alarms with the fetched tags', async () => {
    send.mockResolvedValue(TAG_RESPONSE as never);

    await parseALBEventAndCreateAlarms(createLoadBalancer(ALB_ARN));

    expect(manageServiceAlarms).toHaveBeenCalledWith(
      expect.objectContaining({tags: ENABLED}),
    );
  });

  test('a load balancer that was already deleted does not fail the record', async () => {
    send.mockRejectedValue(
      new LoadBalancerNotFoundException({
        message: 'gone',
        $metadata: {},
      }) as never,
    );

    await expect(
      parseALBEventAndCreateAlarms(createLoadBalancer(ALB_ARN)),
    ).resolves.toMatchObject({tags: {}});
  });

  test('any other tag lookup failure fails the record', async () => {
    send.mockRejectedValue(new Error('Throttling') as never);

    await expect(
      parseALBEventAndCreateAlarms(createLoadBalancer(ALB_ARN)),
    ).rejects.toThrow('Throttling');
    expect(manageServiceAlarms).not.toHaveBeenCalled();
  });

  test('a network load balancer is skipped without a tag lookup', async () => {
    send.mockRejectedValue(new Error('Throttling') as never);

    await expect(
      parseALBEventAndCreateAlarms(createLoadBalancer(NLB_ARN)),
    ).resolves.toBeUndefined();
    expect(send).not.toHaveBeenCalled();
  });
});

describe('CreateTargetGroup events', () => {
  test('manages alarms with the fetched tags', async () => {
    stubTargetGroupCalls({});

    await parseTGEventAndCreateAlarms(createTargetGroup());

    expect(manageServiceAlarms).toHaveBeenCalledWith(
      expect.objectContaining({tags: ENABLED}),
    );
  });

  test('a target group that was already deleted is skipped', async () => {
    const notFound = new TargetGroupNotFoundException({
      message: 'gone',
      $metadata: {},
    });
    stubTargetGroupCalls({describe: notFound, tags: notFound});

    await expect(
      parseTGEventAndCreateAlarms(createTargetGroup()),
    ).resolves.toMatchObject({targetGroupArn: TG_ARN});
    expect(manageServiceAlarms).not.toHaveBeenCalled();
  });

  test.each([
    ['target group', {describe: new Error('Throttling')}],
    ['tag', {tags: new Error('Throttling')}],
  ])('a failed %s lookup fails the record', async (_name, calls) => {
    stubTargetGroupCalls(calls);

    await expect(
      parseTGEventAndCreateAlarms(createTargetGroup()),
    ).rejects.toThrow('Throttling');
    expect(manageServiceAlarms).not.toHaveBeenCalled();
  });
});
