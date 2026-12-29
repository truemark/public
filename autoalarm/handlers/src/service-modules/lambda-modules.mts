import {LambdaClient, ListTagsCommand} from '@aws-sdk/client-lambda';
import {getLogger} from '@nr1e/logging';
import {ConfiguredRetryStrategy} from '@smithy/util-retry';
import {LAMBDA_CONFIGS} from '../alarm-configs/_index.mjs';
import {
  deleteExistingAlarms,
  fetchResourceTags,
  manageServiceAlarms,
} from '../alarm-configs/utils/index.mjs';
import type {Tag} from '../types/index.mjs';

const log = getLogger(['AutoAlarm', 'lambda-modules']);
const region = process.env.AWS_REGION;
const retryStrategy = new ConfiguredRetryStrategy(20);
const lambdaClient: LambdaClient = new LambdaClient({
  region: region,
  retryStrategy: retryStrategy,
});

const metricConfigs = LAMBDA_CONFIGS;

export async function fetchLambdaTags(functionArn: string): Promise<Tag> {
  return fetchResourceTags('Lambda', functionArn, async () => {
    const command = new ListTagsCommand({Resource: functionArn});
    const response = await lambdaClient.send(command);
    // Lambda returns tags as a flat key/value map already.
    return response.Tags ?? {};
  });
}

async function checkAndManageLambdaAlarms(
  functionName: string,
  tags: Tag,
): Promise<void> {
  await manageServiceAlarms({
    service: 'Lambda',
    identifier: functionName,
    tags,
    configs: metricConfigs,
    dimensions: [{Name: 'FunctionName', Value: functionName}],
  });
}

export async function manageInactiveLambdaAlarms(
  functionName: string,
): Promise<void> {
  try {
    await deleteExistingAlarms('Lambda', functionName, metricConfigs);
  } catch (e) {
    log.error('Error deleting Lambda alarms', {
      function: 'manageInactiveLambdaAlarms',
      err: e,
    });
    throw new Error(`Error deleting Lambda alarms: ${e}`);
  }
}

/**
 * Extracts the Lambda function name from a function ARN or returns a bare
 * function name unchanged. The CloudWatch `FunctionName` dimension uses the
 * name, not the ARN, so a trailing version/alias qualifier is intentionally
 * dropped: AutoAlarm monitors function-level errors.
 *
 * arn:aws:lambda:<region>:<account>:function:<name>[:<qualifier>]
 *
 * This does not cause prod/staging alias alarms to collide: Lambda tags can
 * only be attached to the function resource itself (you cannot tag a version
 * or alias), so every tag-change event — and every CloudTrail Create/Delete
 * — carries the unqualified function ARN. There is no per-alias tag flow that
 * could produce two identifiers to merge.
 */
function extractFunctionName(functionArnOrName: string): string {
  if (!functionArnOrName) {
    log.error('Invalid Lambda identifier: function name not found', {
      function: 'extractFunctionName',
      functionArnOrName: functionArnOrName ? functionArnOrName : 'undefined',
    });
    throw new Error('Invalid Lambda identifier: function name not found');
  }
  // Bare name (no ARN) — return as-is.
  if (!functionArnOrName.startsWith('arn:')) {
    return functionArnOrName;
  }
  // arn:aws:lambda:region:account:function:<name>[:<qualifier>]
  const parts = functionArnOrName.split(':');
  const functionSegmentIndex = parts.indexOf('function');
  const name =
    functionSegmentIndex >= 0 ? parts[functionSegmentIndex + 1] : undefined;
  if (!name) {
    log.error('Could not extract function name from Lambda ARN', {
      function: 'extractFunctionName',
      functionArnOrName,
    });
    throw new Error('Could not extract function name from Lambda ARN');
  }
  log.debug('Extracted Lambda function name', {
    function: 'extractFunctionName',
    functionArnOrName,
    functionName: name,
  });
  return name;
}

export async function parseLambdaEventAndCreateAlarms(
  event: Record<string, any>,
): Promise<{
  functionArn: string;
  eventType: string;
  tags: Record<string, string>;
} | void> {
  let functionArn: string = '';
  let eventType: string = '';
  let tags: Record<string, string> = {};

  switch (event['detail-type']) {
    case 'Tag Change on Resource':
      functionArn = event.resources?.[0] ?? '';
      if (!functionArn) {
        log.error('No Lambda ARN found in event for tag change event', {
          function: 'parseLambdaEventAndCreateAlarms',
          event,
        });
        throw new Error('No Lambda ARN found in event');
      }
      eventType = 'TagChange';
      log.info('Processing Tag Change event', {
        function: 'parseLambdaEventAndCreateAlarms',
        eventType: 'TagChange',
        functionArn,
        changedTags: JSON.stringify(event.detail['changed-tag-keys']),
      });
      tags = await fetchLambdaTags(functionArn);
      log.info('Fetched tags for Lambda TagChange event', {
        function: 'parseLambdaEventAndCreateAlarms',
        functionArn,
        tags: JSON.stringify(tags),
      });
      break;

    case 'AWS API Call via CloudTrail':
      switch (event.detail.eventName) {
        // Lambda records the create API with a version suffix; both the legacy
        // and current (v2) names are matched so the rule fires regardless of
        // which the account emits.
        case 'CreateFunction20150331':
        case 'CreateFunction20150331v2':
          // Failed events (AccessDenied, etc.) have no responseElements — skip.
          if (event.detail.errorCode) {
            log.info('Skipping failed CreateFunction event', {
              function: 'parseLambdaEventAndCreateAlarms',
              errorCode: event.detail.errorCode,
            });
            return;
          }
          functionArn = event.detail.responseElements?.functionArn ?? '';
          if (!functionArn) {
            log.error('No Lambda ARN found in event for CreateFunction event', {
              function: 'parseLambdaEventAndCreateAlarms',
              event,
            });
            throw new Error(
              'No Lambda ARN found in event for AWS API Call via CloudTrail event',
            );
          }
          eventType = 'Create';
          log.info('Processing CreateFunction event', {
            function: 'parseLambdaEventAndCreateAlarms',
            eventType: 'Create',
            functionArn,
            requestId: event.detail.requestID,
          });
          tags = await fetchLambdaTags(functionArn);
          log.info('Fetched tags for new CreateFunction event', {
            function: 'parseLambdaEventAndCreateAlarms',
            functionArn,
            tags: JSON.stringify(tags),
          });
          break;

        case 'DeleteFunction20150331':
        case 'DeleteFunction20150331v2':
          // Failed events have no requestParameters — skip.
          if (event.detail.errorCode) {
            log.info('Skipping failed DeleteFunction event', {
              function: 'parseLambdaEventAndCreateAlarms',
              errorCode: event.detail.errorCode,
            });
            return;
          }
          // DeleteFunction carries the function name (or ARN) in
          // requestParameters.functionName, not in responseElements.
          functionArn = event.detail.requestParameters?.functionName ?? '';
          if (!functionArn) {
            log.error('No Lambda function name found in DeleteFunction event', {
              function: 'parseLambdaEventAndCreateAlarms',
              event,
            });
            throw new Error(
              'No Lambda function name found in DeleteFunction event',
            );
          }
          eventType = 'Delete';
          log.info('Processing DeleteFunction event', {
            function: 'parseLambdaEventAndCreateAlarms',
            eventType: 'Delete',
            functionArn,
            requestId: event.detail.requestID,
          });
          break;

        default:
          log.error('Unexpected CloudTrail event type', {
            function: 'parseLambdaEventAndCreateAlarms',
            eventName: event.detail.eventName,
            requestId: event.detail.requestID,
          });
          throw new Error('Unexpected CloudTrail event type');
      }
      break;

    default:
      log.error('Unexpected event type', {
        function: 'parseLambdaEventAndCreateAlarms',
        'detail-type': event['detail-type'],
      });
      throw new Error('Unexpected event type');
  }

  const functionName = extractFunctionName(functionArn);

  log.info('Finished processing Lambda event', {
    function: 'parseLambdaEventAndCreateAlarms',
    functionArn,
    functionName,
    eventType,
  });

  if (eventType === 'Create' || eventType === 'TagChange') {
    log.info('Starting to manage Lambda alarms', {
      function: 'parseLambdaEventAndCreateAlarms',
      functionName,
      'autoalarm:enabled': tags['autoalarm:enabled']
        ? tags['autoalarm:enabled']
        : 'autoalarm tag does not exist',
    });
    await checkAndManageLambdaAlarms(functionName, tags);
  } else if (eventType === 'Delete') {
    log.info('Starting to manage inactive Lambda alarms', {
      function: 'parseLambdaEventAndCreateAlarms',
      functionName,
    });
    await manageInactiveLambdaAlarms(functionName);
  }

  return {functionArn, eventType, tags};
}
