import {getLogger, initialize} from '@nr1e/logging';
import {
  createOrUpdateSubscriptionFilter,
  deleteSubscriptionFilter,
  getLogGroupTags,
  getSubscriptionFilter,
  type LogGroupTags,
  parseLogGroupName,
} from './cloudwatch-helper.mjs';
import {
  createDeliveryStream,
  deliversTo,
  getDeliveryStream,
  resolveDeliveryStreamName,
  waitForDeliveryStreamActivation,
} from './firehose-helper.mjs';
import {parseLogLevel} from './log-level.mjs';
import {
  DEFAULT_OCSF_EVENT_CLASS,
  isSupportedOcsfEventClass,
  SUPPORTED_OCSF_EVENT_CLASSES,
} from './ocsf/ocsf-event-classes.mjs';
import {buildSecurityLakeDeliveryStreamName} from './security-lake-delivery-stream-name.mjs';

const loggingInit = initialize({
  level: parseLogLevel(process.env.LOG_LEVEL || 'warn'),
});
const log = getLogger(['AutoLog', 'main-handler']);

const DEST_FILTER_NAME = 'AutoLog';
const SECURITY_LAKE_FILTER_NAME = 'AutoLogSecurityLake';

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

async function teardownSubscriptionFilter(
  logGroupName: string,
  filterName: string,
): Promise<void> {
  const details = await getSubscriptionFilter({logGroupName, filterName});
  if (details !== null) {
    await deleteSubscriptionFilter({logGroupName, filterName});
  }
}

interface HandleDestTagEventProps {
  logGroupName: string;
  tags: LogGroupTags;
  deliveryStreamRoleArn: string;
  deliveryStreamLogGroupName: string;
  subscriptionFilterStreamRoleArn: string;
  resourceArn: string;
}

// Ships a log group's events to the overwatch-managed S3 bucket named by
// the autolog:dest tag. Independent of handleSecurityLakeTagEvent — a log
// group can have either, both, or neither configured.
async function handleDestTagEvent(props: HandleDestTagEventProps) {
  const isDisabled = props.tags.disabled?.toLowerCase() === 'true';
  if (isDisabled) {
    await teardownSubscriptionFilter(props.logGroupName, DEST_FILTER_NAME);
    log.info('AutoLog subscription filter is removed', {
      arn: props.resourceArn,
    });
    return;
  }

  const dest = props.tags.dest;
  if (dest === undefined) {
    await teardownSubscriptionFilter(props.logGroupName, DEST_FILTER_NAME);
    return;
  }

  const parts = dest.split('/');
  if (parts.length !== 2) {
    log.error('Invalid destination', {dest});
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
      log.debug('Delivery stream is being created by another invocation', {
        name,
      });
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
    filterName: DEST_FILTER_NAME,
    deliveryStreamArn: details.arn,
    roleArn: props.subscriptionFilterStreamRoleArn,
  });
}

interface HandleSecurityLakeTagEventProps {
  logGroupName: string;
  tags: LogGroupTags;
  subscriptionFilterStreamRoleArn: string;
  resourceArn: string;
}

// Ships a log group's events, mapped to OCSF, to the staging bucket that
// will later feed a Security Lake custom source. Independent of
// handleDestTagEvent — see its comment.
async function handleSecurityLakeTagEvent(
  props: HandleSecurityLakeTagEventProps,
) {
  const enabled = props.tags.securitylake?.toLowerCase() === 'true';
  if (!enabled) {
    await teardownSubscriptionFilter(
      props.logGroupName,
      SECURITY_LAKE_FILTER_NAME,
    );
    return;
  }

  const rawClass = props.tags.securitylakeclass?.toUpperCase();
  const eventClass =
    rawClass !== undefined && isSupportedOcsfEventClass(rawClass)
      ? rawClass
      : DEFAULT_OCSF_EVENT_CLASS;
  if (rawClass !== undefined && !isSupportedOcsfEventClass(rawClass)) {
    log.error(
      'Unsupported autolog:securitylakeclass value, falling back to default',
      {
        arn: props.resourceArn,
        securitylakeclass: rawClass,
        supportedClasses: SUPPORTED_OCSF_EVENT_CLASSES,
      },
    );
  }

  const name = buildSecurityLakeDeliveryStreamName(eventClass);
  const details = await waitForDeliveryStreamActivation(name);
  await createOrUpdateSubscriptionFilter({
    logGroupName: props.logGroupName,
    filterName: SECURITY_LAKE_FILTER_NAME,
    deliveryStreamArn: details.arn,
    roleArn: props.subscriptionFilterStreamRoleArn,
  });
}

export async function handler(event: unknown): Promise<void> {
  await loggingInit;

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
    log.trace('Received tag event', {event});
    const failed: string[] = [];
    for (const resource of event.resources) {
      let logGroupName: string;
      let tags: LogGroupTags;
      try {
        logGroupName = parseLogGroupName(resource);
        tags = (await getLogGroupTags(resource)) ?? {};
      } catch (e) {
        log.error('Error occurred processing event', {err: e, event});
        failed.push(resource);
        continue;
      }

      // Reconciled concurrently and settled independently: waiting for one
      // stream to activate can use up the whole Lambda timeout, and a failure
      // in one destination must not stop the other from being torn down.
      const destinations = {
        'autolog:dest': handleDestTagEvent({
          logGroupName,
          tags,
          deliveryStreamRoleArn,
          deliveryStreamLogGroupName,
          subscriptionFilterStreamRoleArn,
          resourceArn: resource,
        }),
        'autolog:securitylake': handleSecurityLakeTagEvent({
          logGroupName,
          tags,
          subscriptionFilterStreamRoleArn,
          resourceArn: resource,
        }),
      };
      const results = await Promise.allSettled(Object.values(destinations));
      for (const [i, tag] of Object.keys(destinations).entries()) {
        const result = results[i];
        if (result.status === 'rejected') {
          log.error('Error occurred processing destination', {
            err: result.reason,
            arn: resource,
            tag,
          });
          failed.push(`${resource} (${tag})`);
        }
      }
    }
    // Fail the invocation after every resource has been attempted so Lambda's
    // asynchronous retries can recover from transient errors.
    if (failed.length > 0) {
      throw new Error(`Failed to process resources: ${failed.join(', ')}`);
    }
  } else if (isLogGroupEvent(event)) {
    log.trace('Received log group event', {event});
  } else {
    log.error('Unknown event', {event});
  }
}
