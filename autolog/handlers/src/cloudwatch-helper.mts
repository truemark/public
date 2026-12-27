import {
  CloudWatchLogsClient,
  DeleteSubscriptionFilterCommand,
  DescribeSubscriptionFiltersCommand,
  ListTagsForResourceCommand,
  PutSubscriptionFilterCommand,
  UntagResourceCommand,
} from '@aws-sdk/client-cloudwatch-logs';
import * as arnp from '@aws-sdk/util-arn-parser';
import * as logging from '@nr1e/logging';

const log = logging.getLogger('cloudwatch-helper');
const client = new CloudWatchLogsClient({});

export function parseLogGroupName(arn: string): string {
  return arnp.parse(arn).resource.replace('log-group:', '');
}

export interface LogGroupTags {
  readonly dest?: string;
  readonly disabled?: string;
  readonly securitylake?: string;
  readonly securitylakeclass?: string;
}

export async function getLogGroupTags(
  arn: string,
): Promise<LogGroupTags | null> {
  const response = await client.send(
    new ListTagsForResourceCommand({
      resourceArn: arn,
    }),
  );
  const responseTags = response.tags;
  if (responseTags === undefined) {
    return null;
  }
  const dest = responseTags['autolog:dest'];
  const disabled = responseTags['autolog:disabled'];
  const securitylake = responseTags['autolog:securitylake'];
  const securitylakeclass = responseTags['autolog:securitylakeclass'];
  if (
    dest === undefined &&
    disabled === undefined &&
    securitylake === undefined &&
    securitylakeclass === undefined
  ) {
    return null;
  }
  const tags: LogGroupTags = {dest, disabled, securitylake, securitylakeclass};
  log.trace().unknown('tags', tags).str('arn', arn).msg('Retrieved tags');
  return tags;
}

export interface GetSubscriptionFilterProps {
  readonly logGroupName: string;
  readonly filterName: string;
}

export interface SubscriptionFilterDetails {
  readonly name: string;
  readonly destination: string;
}

export async function getSubscriptionFilter(
  props: GetSubscriptionFilterProps,
): Promise<SubscriptionFilterDetails | null> {
  const command = new DescribeSubscriptionFiltersCommand({
    logGroupName: props.logGroupName,
    filterNamePrefix: 'AutoLog',
  });
  const response = await client.send(command);
  const filter = (response.subscriptionFilters ?? []).find(
    (filter) => filter.filterName === props.filterName,
  );
  if (filter) {
    log
      .trace()
      .obj('subscriptionFilter', filter)
      .msg('Retrieved subscription filter');
    return {
      name: filter.filterName!,
      destination: filter.destinationArn!,
    };
  } else {
    log
      .trace()
      .obj('response', response)
      .str('filterName', props.filterName)
      .msg('Subscription filter not found');
    return null;
  }
}

const MAX_CONFLICT_ATTEMPTS = 6;

// CloudWatch Logs aborts concurrent filter changes to one log group, and the
// SDK does not retry that error. The jitter separates the callers, which would
// otherwise collide again.
async function retryOnConflict<T>(update: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await update();
    } catch (e) {
      if (
        (e as Error).name !== 'OperationAbortedException' ||
        attempt === MAX_CONFLICT_ATTEMPTS
      ) {
        throw e;
      }
      const delay = 200 * 2 ** (attempt - 1) * (0.5 + Math.random());
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

export interface CreateSubscriptionFilterProps {
  readonly logGroupName: string;
  readonly filterName: string;
  readonly deliveryStreamArn: string;
  readonly roleArn: string;
}

export async function createOrUpdateSubscriptionFilter(
  props: CreateSubscriptionFilterProps,
): Promise<string> {
  const command = new PutSubscriptionFilterCommand({
    logGroupName: props.logGroupName,
    filterName: props.filterName,
    filterPattern: '',
    // filterPattern: '{$.all = *}',
    destinationArn: props.deliveryStreamArn,
    roleArn: props.roleArn,
    distribution: 'ByLogStream',
  });
  const response = await retryOnConflict(() => client.send(command));
  log.trace().unknown('response', response).msg('Created subscription filter');
  return command.input.filterName!;
}

export interface DeleteSubscriptionFilterProps {
  readonly logGroupName: string;
  readonly filterName: string;
}

export async function deleteSubscriptionFilter(
  props: DeleteSubscriptionFilterProps,
): Promise<void> {
  const command = new DeleteSubscriptionFilterCommand({
    logGroupName: props.logGroupName,
    filterName: props.filterName,
  });
  const response = await retryOnConflict(() => client.send(command));
  log.trace().unknown('response', response).msg('Deleted subscription filter');
}

export async function untagResource(
  arn: string,
  tagKeys: string[],
): Promise<void> {
  try {
    const response = await client.send(
      new UntagResourceCommand({
        resourceArn: arn,
        tagKeys,
      }),
    );

    log
      .trace()
      .str('arn', arn)
      .obj('removedTagKeys', tagKeys)
      .unknown('response', response)
      .msg('Successfully untagged resource');
  } catch (error) {
    log
      .error()
      .str('arn', arn)
      .obj('tagKeys', tagKeys)
      .err(error as Error)
      .msg('Failed to untag resource');
    throw error;
  }
}
