import {
  AmpClient,
  CreateRuleGroupsNamespaceCommand,
  DeleteRuleGroupsNamespaceCommand,
  DescribeRuleGroupsNamespaceCommand,
  DescribeWorkspaceCommand,
  type DescribeWorkspaceCommandInput,
  ListRuleGroupsNamespacesCommand,
  PutRuleGroupsNamespaceCommand,
  RuleGroupsNamespaceStatusCode,
  type RuleGroupsNamespaceSummary,
} from '@aws-sdk/client-amp';
import {defaultProvider} from '@aws-sdk/credential-provider-node';
import {getLogger} from '@nr1e/logging';
import {ConfiguredRetryStrategy} from '@smithy/util-retry';
import * as aws4 from 'aws4'; // TODO: This package is deprecated. Refactor.
import * as https from 'https';
import * as yaml from 'js-yaml';
import type {
  AlarmClassification,
  AMPRule,
  EC2AlarmManagerArray,
  NamespaceDetails,
  PrometheusAlarmConfigArray,
  RuleGroup,
} from '../../types/index.mjs';
import * as AlarmConfigs from '../_index.mjs';
import {
  buildAlarmName,
  EC2getCpuQuery,
  EC2getMemoryQuery,
  EC2getStorageQuery,
  parseMetricAlarmOptions,
} from './index.mjs';

const log = getLogger(['AutoAlarm', 'ec2-modules']);
// Keep the SDK-level retries modest: these calls are also wrapped in
// retryWithExponentialBackoff, so a large SDK retry count multiplies the
// total retry time.
const retryStrategy = new ConfiguredRetryStrategy(
  5,
  (attempt: number) => 100 + attempt * 1000,
);
//the following environment variables are used to get the prometheus workspace id and the region
const region = process.env.AWS_REGION;
const client = new AmpClient({
  region,
  credentials: defaultProvider(),
  retryStrategy: retryStrategy,
});

/*
 * Exponential backoff retry helper function. This is used because the built-in aws retry strategy doesn't work in this
 * context as failed calls during update.
 * first delay starts at 5 seconds and then increments by 5 seconds for each iteration.
 */
async function retryWithExponentialBackoff(
  fn: () => Promise<void>,
  maxRetries = 3,
  initialDelay = 5000, // Initial delay in milliseconds (5 seconds)
  delayIncrement = 5000, // Incremental delay in milliseconds (5 seconds)
) {
  let attempt = 0;

  while (attempt <= maxRetries) {
    try {
      await fn();
      return; // Exit if the function succeeds
    } catch (error) {
      attempt++;
      if (attempt > maxRetries) {
        log.error('Exceeded maximum retries', {
          function: 'retryWithExponentialBackoff',
          err: error,
        });
        throw error; // Rethrow after exceeding retries
      }

      const delay = initialDelay + delayIncrement * (attempt - 1);
      log.warn('Retrying after error.', {
        function: 'retryWithExponentialBackoff',
        attempt,
        delay,
        err: error,
      });

      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

/**
 * This function is used to delete all prom rules in batch for instances that have been marked for Prom rule deletion.
 * @param prometheusWorkspaceId - The prometheus workspace id.
 * @param ec2AlarmManagerArray - Array of EC2 instances with state and tags.
 * @param service - The service name.
 */

export async function batchPromRulesDeletion(
  prometheusWorkspaceId: string,
  ec2AlarmManagerArray: EC2AlarmManagerArray,
  service: string,
) {
  log.info(
    'Prometheus rules have been marked for deletion. Fetching instances.',
    {function: 'batchPromRulesDeletion'},
  );

  try {
    // Using the passed EC2AlarmManagerArray instead of fetching instances
    const instancesToDelete = ec2AlarmManagerArray
      .filter((details) => {
        const baseCondition =
          details.tags['autoalarm:target'] === 'cloudwatch' ||
          details.tags['autoalarm:enabled'] === 'false';
        const isTerminating = ['terminated'].includes(details.state);

        return (
          baseCondition || (details.tags['autoalarm:enabled'] && isTerminating)
        );
      })
      .map((details) => details.instanceID);

    log.info('Instances to delete Prometheus rules for', {
      function: 'batchPromRulesDeletion',
      instancesToDelete: JSON.stringify(instancesToDelete),
    });

    if (instancesToDelete.length > 0) {
      // Delete Prometheus rules for all relevant instances at once
      await retryWithExponentialBackoff(async () =>
        deletePromRulesForService(
          prometheusWorkspaceId,
          service,
          instancesToDelete,
        ),
      );
      log.info(
        'Prometheus rules deleted successfully in batch or no rules to delete',
        {function: 'batchPromRulesDeletion'},
      );
    } else {
      log.info('No instances found to delete Prometheus rules for', {
        function: 'batchPromRulesDeletion',
      });
    }
  } catch (error) {
    log.error('Error deleting Prometheus rules.', {
      function: 'batchPromRulesDeletion',
      err: error,
    });
    // Rethrow so callers don't treat failed deletions as success and leave
    // stale Prometheus rules behind (e.g. for terminated instances).
    throw error;
  }
}

/**
 * Get alarm configurations for Prometheus alarms for EC2 instances based on their tags and metric configurations.
 * @param ec2AlarmManagerArray - Array of EC2 instances with state and tags.
 * @param service - The service name: 'EC2', 'ECS', 'EKS', 'RDS', etc. These correspond with service names in the AlarmConfigs object from alarm-config.mts.
 * @returns Array of Prometheus alarm configurations.
 */
//TODO: Update this to use the correct service configs as more services are added to Prometheus
async function getPromAlarmConfigs(
  ec2AlarmManagerArray: EC2AlarmManagerArray,
  service: string,
): Promise<PrometheusAlarmConfigArray> {
  const configs: PrometheusAlarmConfigArray = [];
  // Loop through each instance in the ec2AlarmManagerArray
  for (const {instanceID, tags, ec2Metadata} of ec2AlarmManagerArray) {
    const platform = ec2Metadata?.platform ?? '';
    const privateIP = ec2Metadata?.privateIP ?? '';

    if (!privateIP) {
      log.error('Private IP address not found for instance', {
        function: 'getPromAlarmConfigs',
        instanceId: instanceID,
      });
      continue; // Skip this instance if no private IP
    }

    const escapedPrivateIp = privateIP.replace(/\./g, '\\\\.');

    // Loop through each metric configuration
    for (const config of AlarmConfigs.EC2_CONFIGS) {
      log.info('Processing metric configuration', {
        function: 'getPromAlarmConfigs',
        service,
        config: JSON.stringify(config),
      });
      const tagValue = tags[`autoalarm:${config.tagKey}`];
      const updatedDefaults = parseMetricAlarmOptions(
        tagValue || '',
        config.defaults,
      );
      log.info('Updated defaults for metric configuration', {
        function: 'getPromAlarmConfigs',
        service,
        updatedDefaults: JSON.stringify(updatedDefaults),
      });

      // Determine if the alarm should be created based on defaultCreate or tag presence
      if (config.defaultCreate || tagValue !== undefined) {
        const classifications = ['Warning', 'Critical'];
        for (const classification of classifications) {
          const threshold =
            classification === 'Warning'
              ? updatedDefaults.warningThreshold
              : updatedDefaults.criticalThreshold;

          if (threshold === null || threshold === undefined) {
            // Skip if threshold is not set
            continue;
          }

          // Determine the duration
          const durationTime =
            updatedDefaults.period * updatedDefaults.evaluationPeriods;

          // Build the Prometheus query
          let alarmQuery = '';

          switch (config.tagKey) {
            case 'cpu':
              alarmQuery = EC2getCpuQuery(
                platform,
                escapedPrivateIp,
                instanceID,
                threshold,
              );
              break;
            case 'memory':
              alarmQuery = EC2getMemoryQuery(
                platform,
                escapedPrivateIp,
                instanceID,
                threshold,
              );
              break;
            case 'storage':
              alarmQuery = EC2getStorageQuery(
                platform,
                escapedPrivateIp,
                instanceID,
                threshold,
              );
              break;
            // Add more cases for additional metrics as needed
            default:
              break;
          }

          if (!alarmQuery) {
            // Skip if alarmQuery couldn't be constructed
            continue;
          }

          /**
           * The shared EC2 memory/storage configs ship with an empty
           * metricName (it is platform-resolved for CloudWatch alarms in
           * ec2-modules). Resolve a distinct, non-empty metric name on a local
           * copy here so Prometheus rule names are unique and never contain an
           * empty segment. The Prometheus path is node_exporter/Linux based,
           * so use the Linux CloudWatch agent metric names. Never mutate the
           * shared config objects.
           */
          const resolvedConfig =
            config.metricName === ''
              ? {
                  ...config,
                  metricName: config.tagKey.includes('memory')
                    ? 'mem_used_percent'
                    : 'disk_used_percent',
                }
              : config;

          // Build the alarm name based on the convention
          const alarmName = buildAlarmName(
            resolvedConfig,
            service,
            instanceID,
            classification as AlarmClassification,
            'static',
          );

          // Push the alarm configuration into the array
          configs.push({
            instanceId: instanceID,
            type: classification,
            alarmName, // Include the alarm name
            alarmQuery,
            duration: `${Math.floor(durationTime / 60)}m`, // Convert duration to minutes
            severityType: classification.toLowerCase(),
          });
        }
      }
    }
  }
  log.info('Prometheus alarm configurations generated', {
    function: 'getPromAlarmConfigs',
    service,
    configs: JSON.stringify(configs),
  });
  return configs;
}

// TODO: Need to add back retry logic to batchUpdatePromRules wait 30 seconds for 5 tries.

/**
 * Batch update Prometheus rules for all EC2 instances with the necessary tags and metrics reporting.
 * @param prometheusWorkspaceId - The Prometheus workspace ID.
 * @param service - The service name.
 * @param ec2AlarmManagerArray - Array of EC2 instances with state and tags.
 */
export async function batchUpdatePromRules(
  prometheusWorkspaceId: string,
  service: string,
  ec2AlarmManagerArray: EC2AlarmManagerArray,
) {
  log.info('Fetching instance details and tags', {
    function: 'batchUpdatePromRules',
  });

  try {
    const alarmConfigs: PrometheusAlarmConfigArray = [];
    const configs: PrometheusAlarmConfigArray = await getPromAlarmConfigs(
      ec2AlarmManagerArray,
      service,
    );
    alarmConfigs.push(...configs);

    log.info('Consolidated alarm configurations', {
      function: 'batchUpdatePromRules',
      alarmConfigs: JSON.stringify(alarmConfigs),
    });

    const namespace = `AutoAlarm-${service.toUpperCase()}`;
    const ruleGroupName = 'AutoAlarm';

    log.info(
      'Updating Prometheus rules for all instances in batch under namespace: {namespace}',
      {function: 'batchUpdatePromRules', namespace},
    );

    await retryWithExponentialBackoff(async () =>
      managePromNamespaceAlarms(
        prometheusWorkspaceId,
        namespace,
        ruleGroupName,
        alarmConfigs,
      ),
    );

    log.info('Batch update of Prometheus rules completed.', {
      function: 'batchUpdatePromRules',
    });
  } catch (error) {
    log.error('Error during batch update of Prometheus rules', {
      function: 'batchUpdatePromRules',
      err: error,
    });
    throw new Error(`Error during batch update of Prometheus rules: ${error}`);
  }
}

// We use the following const to make a signed http request for the prom APIs following patterns found in this example:
// https://github.com/aws-samples/sigv4-signing-examples/blob/main/sdk/nodejs/main.js. We use defaultProvider to get the
// credentials needed to sign the request. We then sign the request using aws4 and make the request using https.request.
export const makeSignedRequest = async (
  path: string,
  region: string,
  // TODO Fix the use of any
): Promise<any> => {
  const hostname = `aps-workspaces.${region}.amazonaws.com`;

  // Fetch credentials using the default provider
  const credentials = await defaultProvider()();

  // Define the request options
  const options = {
    hostname,
    path,
    method: 'GET',
    headers: {
      host: hostname,
      'Content-Type': 'application/json',
    },
  };

  // Sign the request using aws4
  const signer = aws4.sign(
    {
      service: 'aps',
      region: region,
      path: path,
      headers: options.headers,
      method: options.method,
      body: '',
    },
    {
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
      sessionToken: credentials.sessionToken,
    },
  );

  // Add signed headers to the request options
  Object.assign(options.headers, signer.headers);
  return new Promise((resolve, reject) => {
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        log.info('Response received', {
          function: 'makeSignedRequest',
          statusCode: res.statusCode || 0,
        });

        try {
          const parsedData = JSON.parse(data);
          log.info('Parsed response data', {
            function: 'makeSignedRequest',
            statusCode: res.statusCode || 0,
            parsedData: JSON.stringify(parsedData, null, 2),
          });
          resolve(parsedData);
        } catch (error) {
          log.error('Failed to parse response data', {
            function: 'makeSignedRequest',
            statusCode: res.statusCode || 0,
            err: error,
            rawData: data,
          });
          reject(error);
        }
      });
    });

    req.on('error', (error) => {
      log.error('Request error', {function: 'makeSignedRequest', err: error});
      reject(error);
    });

    req.end();
  });
};

/**
 * This function uses case switching to dynamically check that aws managed prometheus is receiving data from a service.
 * cases are ec2, ecs, eks, rds, etc <--- add more cases as needed and make note here in this comment. All Lower case.
 * ec2 service identifier is the instance private IP address.
 * ecs service identifier is...
 * eks service identifier is...
 * rds service identifier is...
 * QueryMetrics API documentation can be found here: https://docs.aws.amazon.com/prometheus/latest/userguide/AMP-APIReference-QueryMetrics.html
 * @param serviceType - The type of service (e.g., 'ec2').
 * @param promWorkspaceID - The Prometheus workspace ID.
 * @param region - The AWS region.
 * @returns Promise resolving to Prometheus query result.
 */
export async function queryPrometheusForService(
  serviceType: string,
  promWorkspaceID: string,
  region: string,
): Promise<string[]> {
  const queryPath = `/workspaces/${promWorkspaceID}/api/v1/query?query=`;

  try {
    let query = '';
    switch (serviceType) {
      case 'ec2': {
        // Log the initial function call details
        log.info('Querying Prometheus for EC2 instances', {
          function: 'queryPrometheusForService',
          serviceType,
          promWorkspaceID,
          region,
        });

        // TODO: DevOps to potentially add job label back but we may need to use go_info for the query
        // query = 'up{job="ec2"}';
        // Define the query to use go_info metric
        query = 'go_info';
        const response = await makeSignedRequest(
          queryPath + encodeURIComponent(query),
          region,
        );

        // Log the raw Prometheus query result
        log.info('Raw Prometheus query result', {
          function: 'queryPrometheusForService',
          serviceType,
          'Prometheus Workspace ID': promWorkspaceID,
          region,
          response: JSON.stringify(response, null, 2),
        });

        // Check for a successful response structure
        if (
          !response ||
          response.status !== 'success' ||
          !response.data ||
          !response.data.result
        ) {
          // Log a warning if the query failed or returned an unexpected structure
          log.warn(
            'Prometheus query failed or returned unexpected structure.',
            {
              function: 'queryPrometheusForService',
              serviceType,
              'Prometheus Workspace ID': promWorkspaceID,
              response: JSON.stringify(response, null, 2),
            },
          );
          return [];
        }

        const instances: string[] = [];

        /*
         * Regex for matching IP address:port
         * this may be unnecessary as the instance ID is also returned in the query and a single query can have multiple IPs
         * we may need to rework the logic here to deliver an object that has the instanceID associated with the private IP: {instanceID: privateIP}
         */
        const ipPortRegex = /(\d{1,3}\.){3}\d{1,3}:\d+$/;
        // Regex for matching AWS EC2 instance ID
        const ec2InstanceIdRegex = /^i-[a-zA-Z0-9]+$/;

        // Extract unique instances private IPs or instance IDs from query results
        // TODO Fix the use of any
        response.data.result.forEach((item: any) => {
          const instanceID = item.metric.instance;

          // Log the instance being processed
          log.info('Processing instance from Prometheus response', {
            function: 'queryPrometheusForService',
            instance: instanceID,
          });

          if (ipPortRegex.test(instanceID)) {
            const ip = instanceID.split(':')[0];
            instances.push(ip);
            // Log the matched IP address
            log.info('Matched IP address', {
              function: 'queryPrometheusForService',
              ip,
            });
          } else if (ec2InstanceIdRegex.test(instanceID)) {
            instances.push(instanceID);
            // Log the matched EC2 instance ID
            log.info('Matched EC2 instance ID', {
              function: 'queryPrometheusForService',
              instanceId: instanceID,
              'Prometheus Workspace ID': promWorkspaceID,
              response,
            });
          } else {
            // Log a warning if the instance did not match any regex patterns
            log.warn('Instance did not match any regex patterns', {
              function: 'queryPrometheusForService',
              instance: instanceID,
            });
          }
        });

        // Log the unique instances extracted from the Prometheus response
        log.info('Unique instances extracted from Prometheus response', {
          function: 'queryPrometheusForService',
          serviceType,
          'Prometheus Workspace ID': promWorkspaceID,
          instances,
        });

        return instances;
      }
      default: {
        // Log a warning if an unsupported service type is provided
        log.warn('Unsupported service type.', {
          function: 'queryPrometheusForService',
          serviceType,
        });
        return [];
      }
    }
  } catch (error) {
    // Log an error if there was an issue querying Prometheus
    log.error('Error querying Prometheus', {
      err: error,
      function: 'queryPrometheusForService',
      serviceType,
      'Prometheus Workspace ID': promWorkspaceID,
      region,
    });
    return [];
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Errors that will never succeed on retry and should be rethrown immediately.
const nonRetryableListErrors = ['AccessDeniedException', 'ValidationException'];

// Function to list namespaces. Paginates via nextToken so all namespaces are
// returned (the 2000-rule guard depends on a complete count) and retries
// transient errors a bounded number of times instead of recursing forever.
const listNamespaces = async (
  workspaceId: string,
): Promise<RuleGroupsNamespaceSummary[]> => {
  log.info('Listing namespaces', {workspaceId});
  const maxAttempts = 3;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const namespaces: RuleGroupsNamespaceSummary[] = [];
      let nextToken: string | undefined;
      do {
        const response = await client.send(
          new ListRuleGroupsNamespacesCommand({workspaceId, nextToken}),
        );
        namespaces.push(...(response.ruleGroupsNamespaces ?? []));
        nextToken = response.nextToken;
      } while (nextToken);

      log.info('Successfully listed namespaces', {
        namespaceCount: namespaces.length,
      });
      return namespaces;
    } catch (error) {
      const errorName = error instanceof Error ? error.name : '';
      if (nonRetryableListErrors.includes(errorName)) {
        log.error('Non-retryable error listing namespaces. Not retrying.', {
          err: error,
        });
        throw error;
      }
      if (attempt >= maxAttempts) {
        log.error('Error listing namespaces. Exceeded maximum retries.', {
          err: error,
          attempt,
        });
        throw error;
      }
      log.warn('Error listing namespaces. Retrying.', {err: error, attempt});
      await wait(5000); // Wait for 5 seconds before retrying
    }
  }

  // Unreachable: the loop either returns or throws.
  return [];
};

// Function to describe a namespace
export const describeNamespace = async (
  workspaceId: string,
  namespace: string,
): Promise<NamespaceDetails | null> => {
  const command = new DescribeRuleGroupsNamespaceCommand({
    workspaceId,
    name: namespace,
  });
  log.info('Describing namespace', {
    function: 'describeNamespace',
    workspaceId,
    namespace,
  });

  try {
    const response = await client.send(command);
    if (response.ruleGroupsNamespace) {
      const dataStr = new TextDecoder().decode(
        response.ruleGroupsNamespace.data,
      );
      log.info('Raw data from API', {
        function: 'describeNamespace',
        rawData: dataStr,
      });
      try {
        const nsDetails = yaml.load(dataStr) as NamespaceDetails;
        if (!isNamespaceDetails(nsDetails)) {
          throw new Error('Invalid namespace details structure');
        }
        log.info('Namespace described', {
          function: 'describeNamespace',
          namespace,
          details: JSON.stringify(nsDetails),
        });
        return nsDetails;
      } catch (parseError) {
        log.error('Failed to parse namespace data', {
          function: 'describeNamespace',
          err: parseError,
          rawData: dataStr,
        });
        throw parseError;
      }
    }
    log.warn('No data returned for namespace', {
      function: 'describeNamespace',
      namespace,
    });
    return null;
  } catch (error) {
    log.error('Error describing namespace', {
      function: 'describeNamespace',
      err: error,
    });
    return null; // Ensure that the function always returns a value
  }
};

// Function to create a new namespace
async function createNamespace(
  promWorkspaceId: string,
  namespace: string,
  // TODO Fix the use of any
  alarmConfigs: any[],
) {
  log.info('Creating new Prometheus namespace with rules', {
    function: 'createNamespace',
    promWorkspaceId,
    namespace,
  });

  const nsDetails = {
    groups: [
      {
        name: 'AutoAlarm',
        rules: alarmConfigs.map((config) => ({
          alert: config.alarmName,
          expr: config.alarmQuery,
          for: config.duration,
          labels: {severity: config.severityType},
          annotations: {
            summary: `${config.alarmName} alert triggered`,
            description: 'The alert was triggered based on the specified query',
          },
        })),
      },
    ],
  };

  const updatedYaml = yaml.dump(nsDetails);
  const updatedData = new TextEncoder().encode(updatedYaml);

  const input = {
    workspaceId: promWorkspaceId,
    name: namespace,
    data: updatedData,
  };

  try {
    const command = new CreateRuleGroupsNamespaceCommand(input);
    await client.send(command);
    log.info('Created new namespace and added rules', {
      function: 'createNamespace',
      namespace,
    });
  } catch (error) {
    log.error('Failed to create namespace', {
      function: 'createNamespace',
      err: error,
    });
    // Rethrow so callers don't treat a failed create as success and silently
    // drop every rule (e.g. ConflictException on a concurrent create).
    throw error;
  }
}

/**
 * Polls DescribeRuleGroupsNamespace until the namespace reaches ACTIVE status.
 * Replaces fixed sleeps after namespace creation so we only wait as long as
 * AMP actually needs.
 * @param promWorkspaceId - The Prometheus workspace ID.
 * @param namespace - The namespace name.
 * @param pollIntervalMs - How often to poll (default 5 seconds).
 * @param timeoutMs - Maximum time to wait before failing (default 120 seconds).
 */
async function waitForNamespaceActive(
  promWorkspaceId: string,
  namespace: string,
  pollIntervalMs = 5000,
  timeoutMs = 120000,
) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    try {
      const response = await client.send(
        new DescribeRuleGroupsNamespaceCommand({
          workspaceId: promWorkspaceId,
          name: namespace,
        }),
      );
      const statusCode = response.ruleGroupsNamespace?.status?.statusCode;

      if (statusCode === RuleGroupsNamespaceStatusCode.ACTIVE) {
        log.info('Namespace is active', {
          function: 'waitForNamespaceActive',
          namespace,
        });
        return;
      }

      if (
        statusCode === RuleGroupsNamespaceStatusCode.CREATION_FAILED ||
        statusCode === RuleGroupsNamespaceStatusCode.UPDATE_FAILED
      ) {
        log.error('Namespace entered a failed state', {
          function: 'waitForNamespaceActive',
          namespace,
          statusCode,
        });
        throw new Error(
          `Namespace ${namespace} entered failed state: ${statusCode}`,
        );
      }

      log.info('Namespace not active yet. Waiting before polling again.', {
        function: 'waitForNamespaceActive',
        namespace,
        statusCode: statusCode ?? 'unknown',
      });
    } catch (error) {
      // The namespace may not be visible immediately after creation. Keep
      // polling on ResourceNotFoundException; rethrow anything else.
      if (
        !(error instanceof Error) ||
        error.name !== 'ResourceNotFoundException'
      ) {
        throw error;
      }
      log.info('Namespace not found yet. Waiting before polling again.', {
        function: 'waitForNamespaceActive',
        namespace,
      });
    }

    await wait(pollIntervalMs);
  }

  throw new Error(
    `Timed out waiting for namespace ${namespace} to become active after ${timeoutMs}ms`,
  );
}

// Helper function to ensure that the object is a NamespaceDetails interface
function isNamespaceDetails(obj: unknown): obj is NamespaceDetails {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    'groups' in obj &&
    Array.isArray((obj as NamespaceDetails).groups)
  );
}

// This function is used to verify that a workspace exists and is active.
async function verifyPromWorkspace(promWorkspaceId: string) {
  // we have to cast our promWorkspaceId to the DescribeWorkspaceCommandInput type in order to query for the workspace
  const input: DescribeWorkspaceCommandInput = {
    workspaceId: promWorkspaceId,
  };
  const command = new DescribeWorkspaceCommand(input);
  const verifyWorkspace = await client.send(command);
  if (!verifyWorkspace) {
    log.warn('Invalid or empty workspace details. Nothing to delete.', {
      function: 'deletePromRulesForService',
      promWorkspaceId,
    });
    return;
  } else {
    log.info('Workspace exists and is active', {
      function: 'verifyPromWorkspace',
      promWorkspaceId,
      workspace: verifyWorkspace,
    });
    return verifyWorkspace;
  }
}

/**
 * Function to manage Prometheus namespace alarms.
 * @param promWorkspaceId - The Prometheus workspace ID.
 * @param namespace - The namespace name.
 * @param ruleGroupName - The rule group name.
 * @param alarmConfigs - Array of alarm configurations.
 */
export async function managePromNamespaceAlarms(
  promWorkspaceId: string,
  namespace: string,
  ruleGroupName: string,
  // TODO Fix the use of any
  alarmConfigs: any[],
) {
  log.info(
    'Starting managePromNamespaceAlarms and checking if workspace exists...',
    {
      function: 'managePromNamespaceAlarms',
      promWorkspaceId,
      namespace,
      ruleGroupName,
    },
  );

  // TODO Fix the use of any
  const workspaceDescription: any = await verifyPromWorkspace(promWorkspaceId);
  if (!workspaceDescription) {
    log.error('Invalid or empty workspace details. Halting Prometheus logic.', {
      function: 'managePromNamespaceAlarms',
      promWorkspaceId,
    });
    throw new Error(
      'Invalid or empty workspace details. Halting Prometheus logic.',
    );
  }

  // List all existing namespaces and count total rules
  const namespaces = await listNamespaces(promWorkspaceId);
  log.info('Retrieved namespaces', {
    function: 'managePromNamespaceAlarms',
    totalNamespaces: namespaces.length,
    namespace,
  });

  // Describe all namespaces with bounded concurrency to avoid throttling on
  // workspaces that have many namespaces (each DescribeRuleGroupsNamespace call
  // counts against the AMP API rate limit).
  const DESCRIBE_CONCURRENCY = 5;
  const describedNamespaces: Array<{
    name: string;
    details: NamespaceDetails | null;
  }> = [];
  for (let i = 0; i < namespaces.length; i += DESCRIBE_CONCURRENCY) {
    const batch = namespaces.slice(i, i + DESCRIBE_CONCURRENCY);
    const results = await Promise.all(
      batch.map(async (ns) => ({
        name: ns.name as string,
        details: await describeNamespace(promWorkspaceId, ns.name as string),
      })),
    );
    describedNamespaces.push(...results);
  }

  let totalWSRules = 0;
  // Count total rules across all namespaces
  for (const {details} of describedNamespaces) {
    if (details && isNamespaceDetails(details)) {
      // Add the number of rules in the current namespace to the total count
      totalWSRules += details.groups.reduce(
        (count, group) => count + group.rules.length,
        0,
      );
    }
  }
  log.info('Total rules in workspace', {
    function: 'managePromNamespaceAlarms',
    totalWSRules,
  });

  // Check if total rules for workspace has less than 2000 rules
  if (totalWSRules >= 2000) {
    log.error(
      'The workspace has 2000 or more rules. Halting Prometheus logic.',
      {function: 'managePromNamespaceAlarms'},
    );
    throw new Error(
      'The workspace has 2000 or more rules. Halting and falling back to CW Alarms.',
    );
  }

  // Check if the namespace exists
  const specificNamespace = namespaces.find((ns) => ns.name === namespace);

  if (!specificNamespace) {
    log.info('No {namespace} namespace found. Creating a new namespace.', {
      function: 'managePromNamespaceAlarms',
      namespace,
    });
    await createNamespace(promWorkspaceId, namespace, alarmConfigs);
    log.info(
      'Created new namespace and added rules. Waiting for namespace to become active.',
      {function: 'managePromNamespaceAlarms', namespace},
    );
    await waitForNamespaceActive(promWorkspaceId, namespace);
    return;
  }

  // Reuse the namespace details fetched above for the rule count
  const nsDetails =
    describedNamespaces.find((ns) => ns.name === namespace)?.details ?? null;
  if (!nsDetails || !isNamespaceDetails(nsDetails)) {
    log.warn('Invalid or empty namespace details, skipping', {
      function: 'managePromNamespaceAlarms',
      namespace,
    });
    return;
  }

  // Sanity check: if namespace is empty, delete and recreate it
  if (nsDetails.groups.length === 0) {
    log.warn(
      'Namespace is empty. Deleting and recreating it with updated rules.',
      {function: 'managePromNamespaceAlarms', namespace},
    );

    const deleteNamespaceCommand = new DeleteRuleGroupsNamespaceCommand({
      workspaceId: promWorkspaceId,
      name: namespace,
    });

    try {
      await client.send(deleteNamespaceCommand);
      log.info('Deleted empty namespace.', {
        function: 'managePromNamespaceAlarms',
        namespace,
      });

      await createNamespace(promWorkspaceId, namespace, alarmConfigs);
      log.info(
        'Recreated namespace with updated rules. Waiting for namespace to become active.',
        {function: 'managePromNamespaceAlarms', namespace},
      );
      await waitForNamespaceActive(promWorkspaceId, namespace);
      return;
    } catch (error) {
      log.error('Failed to delete empty namespace.', {
        function: 'managePromNamespaceAlarms',
        namespace,
        err: error,
      });
      throw new Error(
        `Failed to delete empty namespace: ${error}. Function will be unable to proceed.`,
      );
    }
  }

  // Find the rule group within the namespace or create a new one. A newly
  // created rule group must be pushed into nsDetails.groups, otherwise the
  // rules added to it are silently dropped when nsDetails is dumped to YAML.
  let ruleGroup = nsDetails.groups.find(
    (rg): rg is RuleGroup => rg.name === ruleGroupName,
  );
  if (!ruleGroup) {
    ruleGroup = {name: ruleGroupName, rules: []};
    nsDetails.groups.push(ruleGroup);
  }

  // Iterate over the alarm configurations and update or add rules
  for (const config of alarmConfigs) {
    // Find the index of the existing rule with the same name
    const existingRuleIndex = ruleGroup.rules.findIndex(
      (rule): rule is AMPRule => rule.alert === config.alarmName,
    );

    if (existingRuleIndex !== -1) {
      // If the rule exists, update its expression if it has changed
      const existingRule = ruleGroup.rules[existingRuleIndex];
      if (
        existingRule.expr !== config.alarmQuery ||
        existingRule.for !== config.duration
      ) {
        log.info(
          'AMPRule exists but expression or duration has changed. Updating the rule.',
          {
            function: 'managePromNamespaceAlarms',
            namespace,
            ruleGroupName,
            alarmName: config.alarmName,
          },
        );

        // Update existing rule's expression and duration
        ruleGroup.rules[existingRuleIndex] = {
          ...existingRule,
          expr: config.alarmQuery,
          for: config.duration,
        };
      } else {
        log.info('AMPRule exists and is identical. No update needed.', {
          function: 'managePromNamespaceAlarms',
          namespace,
          ruleGroupName,
          alarmName: config.alarmName,
        });
      }
    } else {
      // If the rule does not exist, add a new rule to the rule group
      log.info('AMPRule does not exist. Adding new rule to the rule group.', {
        function: 'managePromNamespaceAlarms',
        namespace,
        ruleGroupName,
        alarmName: config.alarmName,
      });
      ruleGroup.rules.push({
        alert: config.alarmName,
        expr: config.alarmQuery,
        for: config.duration,
        labels: {severity: config.severityType},
        annotations: {
          summary: `${config.alarmName} alert triggered`,
          description: 'The alert was triggered based on the specified query',
        },
      });
    }
  }

  // Convert the updated namespace details to YAML and encode it
  const updatedYaml = yaml.dump(nsDetails);
  const updatedData = new TextEncoder().encode(updatedYaml);

  // Create a PutRuleGroupsNamespaceCommand to update the namespace
  const putCommand = new PutRuleGroupsNamespaceCommand({
    workspaceId: promWorkspaceId,
    name: namespace,
    data: updatedData,
  });

  // Send the command to update the namespace
  try {
    await client.send(putCommand);
    log.info('Updated rule group namespace', {
      function: 'managePromNamespaceAlarms',
      namespace,
    });
  } catch (error) {
    log.error('Failed to update rule group namespace', {
      function: 'managePromNamespaceAlarms',
      namespace,
      err: error,
    });
    throw new Error(`Failed to update rule group namespace: ${error}`);
  }
}

/**
 * Function to delete Prometheus rules for a service.
 * @param promWorkspaceId - The Prometheus workspace ID.
 * @param service - The service name.
 * @param serviceIdentifiers - The service identifiers.
 */
export async function deletePromRulesForService(
  promWorkspaceId: string,
  service: string,
  serviceIdentifiers: string[],
): Promise<void> {
  const namespace = `AutoAlarm-${service.toUpperCase()}`;
  const ruleGroupName = 'AutoAlarm';

  try {
    // checking if the workspace exists. If not, we can return early.
    // TODO Fix the use of any
    const workspaceDescription: any =
      await verifyPromWorkspace(promWorkspaceId);
    if (!workspaceDescription) {
      log.info('Invalid or empty workspace details. Nothing to delete.', {
        function: 'deletePromRulesForService',
        promWorkspaceId,
      });
      return;
    }

    const nsDetails = await describeNamespace(promWorkspaceId, namespace);
    if (!nsDetails || !isNamespaceDetails(nsDetails)) {
      log.warn('Invalid or empty namespace details. Nothing to delete.', {
        namespace,
      });
      return;
    }

    const ruleGroup = nsDetails.groups.find(
      (rg): rg is RuleGroup => rg.name === ruleGroupName,
    );

    if (!ruleGroup) {
      log.info('Prometheus AMPRule group not found, nothing to delete', {
        function: 'deletePromRulesForService',
        ruleGroupName,
      });
      return;
    }

    // Filter out rules associated with any of the serviceIdentifiers
    ruleGroup.rules = ruleGroup.rules.filter(
      (rule) => !serviceIdentifiers.some((id) => rule.alert.includes(id)),
    );

    if (ruleGroup.rules.length === 0) {
      // If no rules are left, remove the rule group from the namespace
      nsDetails.groups = nsDetails.groups.filter(
        (rg) => rg.name !== ruleGroupName,
      );
      log.info('No Prometheus rules left, removing the rule group', {
        function: 'deletePromRulesForService',
        ruleGroupName,
      });
    }

    const updatedYaml = yaml.dump(nsDetails);

    if (updatedYaml === 'groups: []\n') {
      // If updated YAML is empty, delete the namespace
      log.info('No rules left in namespace, deleting the namespace', {
        function: 'deletePromRulesForService',
        namespace,
        'config YAML': updatedYaml,
      });
      const deleteNamespaceCommand = new DeleteRuleGroupsNamespaceCommand({
        workspaceId: promWorkspaceId,
        name: namespace,
      });

      try {
        await client.send(deleteNamespaceCommand);
        log.info('Namespace deleted as it has no rule groups left.', {
          function: 'deletePromRulesForService',
          namespace,
        });
        return;
      } catch (error) {
        log.error('Failed to delete namespace', {
          function: 'deletePromRulesForService',
          namespace,
          err: error,
        });
        throw new Error(`Failed to delete namespace: ${error}`);
      }
    } else {
      const updatedData = new TextEncoder().encode(updatedYaml);

      const putCommand = new PutRuleGroupsNamespaceCommand({
        workspaceId: promWorkspaceId,
        name: namespace,
        data: updatedData,
      });

      await client.send(putCommand);
      log.info('Deleted Prometheus rules associated with the service.', {
        function: 'deletePromRulesForService',
        namespace,
        service,
        serviceIdentifiers: JSON.stringify(serviceIdentifiers),
        ruleGroupName,
      });
      return;
    }
  } catch (error) {
    log.error('Error deleting Prometheus rules.', {
      function: 'deletePromRulesForService',
      error: error as object,
    });
    throw new Error(`Failed to delete Prometheus rules: ${error}`);
  }
}
