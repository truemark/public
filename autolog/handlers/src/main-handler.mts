import type {Level} from '@nr1e/logging';
import * as logging from '@nr1e/logging';
import {
  createOrUpdateSubscriptionFilter,
  deleteSubscriptionFilter,
  getLogGroupTags,
  getSubscriptionFilter,
  type LogGroupTags,
  parseLogGroupName,
  untagResource,
} from './cloudwatch-helper.mjs';
import {
  createDeliveryStream,
  deliversTo,
  getDeliveryStream,
  resolveDeliveryStreamName,
  waitForDeliveryStreamActivation,
} from './firehose-helper.mjs';

const log = logging.getRootLogger();

interface TagEvent {
  source: string;
  resources: string[];
}

function isTagEvent(event: unknown): event is TagEvent {
  return (
    (event as TagEvent).source === 'aws.tag' &&
    Array.isArray((event as TagEvent).resources)
  );
}

interface LogGroupEvent {
  source: string;
  detail: LogGroupEventDetail;
}

interface LogGroupEventDetail {
  requestParameters: LogGroupEventRequestParameters;
  eventName: string;
}

interface LogGroupEventRequestParameters {
  logGroupName: string;
}

function isLogGroupEvent(event: unknown): event is LogGroupEvent {
  return (
    (event as LogGroupEvent).source === 'aws.logs' &&
    ((event as LogGroupEvent).detail.eventName === 'CreateLogGroup' ||
      (event as LogGroupEvent).detail.eventName === 'DeleteLogGroup')
  );
}

async function handleDeleteTagEvent(logGroupName: string) {
  // If no tags exists, delete subscription filter
  const details = await getSubscriptionFilter({
    logGroupName,
    filterName: 'AutoLog',
  });
  if (details !== null) {
    // Only delete if the destination exists
    await deleteSubscriptionFilter({
      logGroupName,
      filterName: 'AutoLog',
    });
  }
  // TODO We need to check if we can delete the delivery stream which may be shared
}

interface HandleUpdateTagEventProps {
  logGroupName: string;
  tags: LogGroupTags;
  deliveryStreamRoleArn: string;
  deliveryStreamLogGroupName: string;
  subscriptionFilterStreamRoleArn: string;
  resourceArn: string;
}

async function handleUpdateTagEvent(props: HandleUpdateTagEventProps) {
  // Check if the log group is explicitly disabled
  const isDisabled = props.tags.disabled;

  if (isDisabled?.toLowerCase() === 'true') {
    await handleDeleteTagEvent(props.logGroupName);

    log
      .info()
      .str('arn', props.resourceArn)
      .msg('AutoLog subscription filter is removed');
    return;
  }

  const parts = props.tags.dest.split('/');
  if (parts.length !== 2) {
    log.error().str('dest', props.tags.dest).msg('Invalid destination');
    return;
  }
  const bucketName = parts[0];
  const indexName = parts[1];
  const name = await resolveDeliveryStreamName(bucketName, indexName);
  let details = await getDeliveryStream(name);
  if (details === null) {
    try {
      await createDeliveryStream({
        name,
        bucketName,
        indexName,
        roleArn: props.deliveryStreamRoleArn,
        logGroupName: props.deliveryStreamLogGroupName,
      });
    } catch (e) {
      // Another invocation created the stream between our describe and
      // create calls. Fall through and wait for it to become active.
      if ((e as Error).name !== 'ResourceInUseException') {
        throw e;
      }
      log
        .debug()
        .str('name', name)
        .msg('Delivery stream is being created by another invocation');
    }
  }
  details = await waitForDeliveryStreamActivation(name);
  // The hashed name can still equal another destination's legacy name, and a
  // concurrent creation may not have been ours.
  if (!(await deliversTo(details, bucketName, indexName))) {
    throw new Error(
      `Delivery stream ${name} does not deliver to ${props.tags.dest}`,
    );
  }
  await createOrUpdateSubscriptionFilter({
    logGroupName: props.logGroupName,
    deliveryStreamArn: details.arn,
    roleArn: props.subscriptionFilterStreamRoleArn,
  });
}

export async function handler(event: unknown): Promise<void> {
  await logging.initialize({
    svc: 'AutoLog',
    name: 'main-handler',
    level: (process.env['LOG_LEVEL'] as Level) || 'warn',
  });

  const deliveryStreamRoleArn = process.env.DELIVERY_STREAM_ROLE_ARN;
  if (deliveryStreamRoleArn === undefined) {
    throw new Error('DELIVERY_STREAM_ROLE_ARN is required');
  }
  const subscriptionFilterStreamRoleArn =
    process.env.SUBSCRIPTION_FILTER_ROLE_ARN;
  if (subscriptionFilterStreamRoleArn === undefined) {
    throw new Error('SUBSCRIPTION_FILTER_ROLE_ARN is required');
  }
  const deliveryStreamLogGroupName = process.env.DELIVERY_STREAM_LOG_GROUP_NAME;
  if (deliveryStreamLogGroupName === undefined) {
    throw new Error('DELIVERY_STREAM_LOG_GROUP_NAME is required');
  }

  if (isTagEvent(event)) {
    log.trace().obj('event', event).msg('Received tag event');
    const failed: string[] = [];
    for (const resource of event.resources) {
      try {
        const logGroupName = parseLogGroupName(resource);
        const tags = await getLogGroupTags(resource);
        if (tags === null) {
          await handleDeleteTagEvent(logGroupName);
        } else {
          await handleUpdateTagEvent({
            logGroupName,
            tags,
            deliveryStreamRoleArn,
            deliveryStreamLogGroupName,
            subscriptionFilterStreamRoleArn,
            resourceArn: resource,
          });
        }
      } catch (e) {
        log
          .error()
          .err(e)
          .obj('event', event)
          .msg('Error occurred processing event');
        failed.push(resource);
      }
    }
    // Fail the invocation after every resource has been attempted so Lambda's
    // asynchronous retries can recover from transient errors.
    if (failed.length > 0) {
      throw new Error(`Failed to process resources: ${failed.join(', ')}`);
    }
  } else if (isLogGroupEvent(event)) {
    log.trace().obj('event', event).msg('Received log group event');
  } else {
    log.error().unknown('event', event).msg('Unknown event');
  }
}
