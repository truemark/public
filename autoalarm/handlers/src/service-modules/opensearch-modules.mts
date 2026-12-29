import {ListTagsCommand, OpenSearchClient} from '@aws-sdk/client-opensearch';
import {getLogger} from '@nr1e/logging';
import {ConfiguredRetryStrategy} from '@smithy/util-retry';
import {OPENSEARCH_CONFIGS} from '../alarm-configs/_index.mjs';
import {
  deleteExistingAlarms,
  fetchResourceTags,
  manageServiceAlarms,
} from '../alarm-configs/utils/index.mjs';
import type {Tag} from '../types/index.mjs';

const log = getLogger(['AutoAlarm', 'opensearch-modules']);
const region = process.env.AWS_REGION;
const retryStrategy = new ConfiguredRetryStrategy(20);
const openSearchClient: OpenSearchClient = new OpenSearchClient({
  region,
  retryStrategy,
});

const metricConfigs = OPENSEARCH_CONFIGS;

export async function fetchOpenSearchTags(domainArn: string): Promise<Tag> {
  return fetchResourceTags('OpenSearch', domainArn, async () => {
    const command = new ListTagsCommand({
      ARN: domainArn,
    });
    const response = await openSearchClient.send(command);
    const tags: Tag = {};

    response.TagList?.forEach((tag) => {
      if (tag.Key && tag.Value) {
        tags[tag.Key] = tag.Value;
      }
    });

    return tags;
  });
}

export async function manageOpenSearchAlarms(
  domainName: string,
  accountID: string,
  tags: Tag,
): Promise<void> {
  await manageServiceAlarms({
    service: 'OS',
    identifier: domainName,
    tags,
    configs: metricConfigs,
    dimensions: [
      {Name: 'DomainName', Value: domainName},
      {Name: 'ClientId', Value: accountID},
    ],
  });
}

export async function manageInactiveOpenSearchAlarms(domainName: string) {
  try {
    await deleteExistingAlarms('OS', domainName, metricConfigs);
  } catch (e) {
    log.error('Error deleting OpenSearch alarms', {err: e});
    throw new Error(`Error deleting OpenSearch alarms: ${e}`);
  }
}

function extractOSDomainNameFromArn(arn: string): string {
  const regex = /domain\/([^/]+)$/;
  const match = arn.match(regex);
  return match ? match[1] : '';
}

function extractAccountIdFromArn(arn: string): string {
  const parts = arn.split(':');
  return parts.length > 4 ? parts[4] : '';
}

// TODO Fix the use of any
export async function parseOSEventAndCreateAlarms(event: any): Promise<{
  domainArn: string;
  accountID: string;
  eventType: string;
  tags: Record<string, string>;
}> {
  let domainArn: string = '';
  let domainName: string = '';
  let eventType: string = '';
  let tags: Record<string, string> = {};

  switch (event['detail-type']) {
    case 'Tag Change on Resource':
      domainArn = event.resources[0];
      eventType = 'Domain TagChange';
      tags = event.detail.tags || {};
      log.info('Processing Tag Change event', {
        function: 'parseOSEventAndCreateAlarms',
        eventType,
        domainArn,
        changedTags: JSON.stringify(event.detail['changed-tag-keys']),
      });
      break;

    case 'AWS API Call via CloudTrail':
      switch (event.detail.eventName) {
        case 'CreateDomain':
          // A failed call (AccessDenied, etc.) created nothing and carries no
          // ARN. Skip it so the record is not retried into the failed queue.
          if (event.detail.errorCode) {
            log.info('Skipping failed CreateDomain event', {
              function: 'parseOSEventAndCreateAlarms',
              errorCode: event.detail.errorCode,
            });
            return {domainArn, accountID: '', eventType, tags};
          }
          // CloudTrail records the response's DomainStatus.ARN as
          // domainStatus.aRN. domain.arn is the path this code read before; no
          // observed event uses it, and it is kept only as a fallback.
          domainArn =
            event.detail.responseElements?.domainStatus?.aRN ??
            event.detail.responseElements?.domain?.arn;
          eventType = 'Create';
          log.info('Processing CreateDomain event', {
            function: 'parseOSEventAndCreateAlarms',
            eventType: 'Create',
            domainArn,
            requestId: event.detail.requestID,
          });
          if (domainArn) {
            tags = await fetchOpenSearchTags(domainArn);
            log.info('Fetched tags for new domain', {
              function: 'parseOSEventAndCreateAlarms',
              domainArn,
              tags: JSON.stringify(tags),
            });
          } else {
            log.warn('DomainArn not found in CreateDomain event', {
              function: 'parseOSEventAndCreateAlarms',
              eventType: 'Create',
            });
          }
          break;

        case 'DeleteDomain':
          // DeleteDomain request parameters carry the domain name, not an ARN.
          // The domain name is the alarm key and CloudWatch dimension value.
          domainName = event.detail.requestParameters?.domainName;
          eventType = 'Delete';
          log.info('Processing DeleteDomain event', {
            function: 'parseOSEventAndCreateAlarms',
            eventType: 'Delete',
            domainName,
            requestId: event.detail.requestID,
          });
          break;

        default:
          log.warn('Unexpected CloudTrail event type', {
            function: 'parseOSEventAndCreateAlarms',
            eventName: event.detail.eventName,
            requestId: event.detail.requestID,
          });
      }
      break;

    default:
      log.warn('Unexpected event type', {
        function: 'parseOSEventAndCreateAlarms',
        'detail-type': event['detail-type'],
      });
  }

  // Delete events set the domain name directly from the request parameters;
  // all other events extract it from the domain ARN.
  if (!domainName) {
    domainName = extractOSDomainNameFromArn(domainArn ?? '');
  }
  // The account ID is carried on the event itself, so derive it from there
  // rather than from the ARN (which Delete events do not carry).
  const accountID =
    event.account ||
    event.detail?.recipientAccountId ||
    extractAccountIdFromArn(domainArn ?? '');
  if (!domainName) {
    log.error(
      'Resolved OpenSearch domain name is empty. Aborting alarm management.',
      {function: 'parseOSEventAndCreateAlarms', domainArn, eventType},
    );
    throw new Error(
      'Resolved OpenSearch domain name is empty. Aborting alarm management.',
    );
  }

  log.info('Finished processing domain event', {
    function: 'parseOSEventAndCreateAlarms',
    domainArn,
    eventType,
  });

  if (
    domainArn &&
    (eventType === 'Create' || eventType === 'Domain TagChange')
  ) {
    log.info('Starting to manage domain alarms', {
      function: 'parseOSEventAndCreateAlarms',
      domainArn,
    });
    await manageOpenSearchAlarms(domainName, accountID, tags);
  } else if (eventType === 'Delete') {
    log.info('Starting to manage inactive domain alarms', {
      function: 'parseOSEventAndCreateAlarms',
      domainArn,
    });
    await manageInactiveOpenSearchAlarms(domainName);
  }

  return {domainArn, accountID, eventType, tags};
}
