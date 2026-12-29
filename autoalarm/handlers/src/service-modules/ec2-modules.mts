import {
  CloudWatchClient,
  ComparisonOperator,
  ListMetricsCommand,
  PutMetricAlarmCommand,
} from '@aws-sdk/client-cloudwatch';
import {
  DescribeInstancesCommand,
  DescribeTagsCommand,
  EC2Client,
} from '@aws-sdk/client-ec2';
import {getLogger} from '@nr1e/logging';
import {ConfiguredRetryStrategy} from '@smithy/util-retry';
import {EC2_CONFIGS} from '../alarm-configs/_index.mjs';
import {
  batchPromRulesDeletion,
  batchUpdatePromRules,
  deleteAlarm,
  doesAlarmExist,
  fetchResourceTags,
  getCWAlarmsForInstance,
  handleAnomalyAlarms,
  handleStaticAlarms,
  massDeleteAlarms,
  parseMetricAlarmOptions,
  queryPrometheusForService,
} from '../alarm-configs/utils/index.mjs';
import {
  type EC2AlarmManagerArray,
  type MetricAlarmConfig,
  type MetricAlarmOptions,
  type PathMetrics,
  type Tag,
  ValidInstanceState,
} from '../types/index.mjs';

const log = getLogger(['AutoAlarm', 'ec2-modules']);
export const prometheusWorkspaceId: string =
  process.env.PROMETHEUS_WORKSPACE_ID || '';
const region = process.env.AWS_REGION;
const retryStrategy = new ConfiguredRetryStrategy(20);
const ec2Client: EC2Client = new EC2Client({
  region: region,
  retryStrategy: retryStrategy,
});
const cloudWatchClient: CloudWatchClient = new CloudWatchClient({
  region: region,
  retryStrategy: retryStrategy,
});

// This function is used to confirm that memory metrics are being reported for an instance
async function getMemoryMetricsFromCloudWatch(
  instanceId: string,
  metricName: string,
): Promise<boolean> {
  const params = {
    Namespace: 'CWAgent',
    MetricName: metricName,
    Dimensions: [
      {
        Name: 'InstanceId',
        Value: instanceId,
      },
    ],
  };

  const command = new ListMetricsCommand(params);
  const response = await cloudWatchClient.send(command);
  const metrics = response.Metrics || [];
  log.info('Fetched CloudWatch metrics', {
    function: 'getMemoryMetricsFromCloudWatch',
    instanceId,
    metricName,
    metrics: JSON.stringify(metrics),
  });

  if (metrics.length >= 1) {
    log.info('Memory metrics found for instance', {
      function: 'getMemoryMetricsFromCloudWatch',
      instanceId,
      metricName,
    });
    return true;
  } else {
    return false;
  }
}

// This function is used to get the storage paths and their associated dimensions from CloudWatch for our ManageStorageAlarmForInstance function
async function getStoragePathsFromCloudWatch(
  instanceId: string,
  metricName: string,
  isWindows: boolean,
): Promise<PathMetrics> {
  // Set required dimensions based on the operating system
  const requiredDimensions = isWindows
    ? [
        'InstanceId',
        'ImageId',
        'InstanceType',
        'instance', // Adjusted for Windows
        'objectname', // Adjusted for Windows
      ]
    : ['InstanceId', 'ImageId', 'InstanceType', 'device', 'path', 'fstype'];

  const params = {
    Namespace: 'CWAgent',
    MetricName: metricName,
    Dimensions: [
      {
        Name: 'InstanceId',
        Value: instanceId,
      },
    ],
  };

  const command = new ListMetricsCommand(params);
  const response = await cloudWatchClient.send(command);
  const metrics = response.Metrics || [];
  log.info('Fetched CloudWatch metrics', {
    function: 'getStoragePathsFromCloudWatch',
    instanceId,
    metricName,
    metrics: JSON.stringify(metrics),
  });

  // Initialize a result object to store dimensions grouped by path
  const paths: PathMetrics = {};

  for (const metric of metrics) {
    // Initialize a map to hold dimension values for this metric
    const dimensionMap: Record<string, string> = {};
    requiredDimensions.forEach((dim) => {
      dimensionMap[dim] = ''; // Initialize all required dimensions with empty strings
    });
    dimensionMap['InstanceId'] = instanceId; // Always set InstanceId

    // Populate the dimension map with metric's values
    metric.Dimensions?.forEach((dim) => {
      if (dim.Name && dim.Value && requiredDimensions.includes(dim.Name)) {
        dimensionMap[dim.Name] = dim.Value;
      }
    });

    // Extract the path dimension based on the OS and ensure it's defined
    const pathKey = isWindows ? 'instance' : 'path';
    const path = dimensionMap[pathKey];
    if (
      path &&
      !path.startsWith('/snap') &&
      !path.startsWith('/run') &&
      !path.startsWith('/dev/shm') &&
      !path.startsWith('/boot')
    ) {
      // Build an array of dimensions
      // Adds this array to the path object using the path as the key
      paths[path] = requiredDimensions.map((name) => ({
        Name: name,
        Value: dimensionMap[name],
      }));
    }
  }

  return paths;
}

//this function is used to get the instance OS platform type for CW metrics specific to mem and storage and private IP
// address for promQL queries
// Resolves to undefined when EC2 does not find the instance. Any other failure is thrown: guessing the platform makes
// the caller look for Linux metrics on a Windows instance and delete its memory and storage alarms as unneeded.
async function getInstanceDetails(
  instanceId: string,
): Promise<{platform: string; privateIP: string} | undefined> {
  try {
    const describeInstancesCommand = new DescribeInstancesCommand({
      InstanceIds: [instanceId],
    });
    const describeInstancesResponse = await ec2Client.send(
      describeInstancesCommand,
    );

    if (
      describeInstancesResponse.Reservations &&
      describeInstancesResponse.Reservations.length > 0 &&
      describeInstancesResponse.Reservations[0].Instances &&
      describeInstancesResponse.Reservations[0].Instances.length > 0
    ) {
      const instance = describeInstancesResponse.Reservations[0].Instances[0];
      const platform = instance.PlatformDetails ?? null;
      const privateIP = instance.PrivateIpAddress ?? '';

      if (!platform) {
        log.info('No platform details found', {
          function: 'getInstanceDetails',
          err: 'No platform details found',
          instanceId,
        });
        throw new Error('No platform details found');
      }
      log.info('Fetched instance details', {
        function: 'getInstanceDetails',
        instanceId,
        platform,
        privateIP,
      });
      return {platform, privateIP};
    } else {
      log.info('No reservations found or no instances in reservation', {
        function: 'getInstanceDetails',
        instanceId,
      });
      return undefined;
    }
  } catch (error) {
    if (error instanceof Error && error.name === 'InvalidInstanceID.NotFound') {
      log.info('Instance not found', {
        function: 'getInstanceDetails',
        instanceId,
      });
      return undefined;
    }
    log.error('Failed to fetch instance details', {
      function: 'getInstanceDetails',
      err: error,
      instanceId,
    });
    throw error;
  }
}

// EC2 is eventually consistent, so DescribeInstances can report a just-launched
// instance as not found. No later event covers an instance skipped for that, so
// wait up to 31 seconds before treating it as gone.
const NOT_FOUND_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 16000];

async function getActiveInstanceDetails(instanceId: string) {
  let details = await getInstanceDetails(instanceId);
  for (const delayMs of NOT_FOUND_RETRY_DELAYS_MS) {
    if (details) break;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    details = await getInstanceDetails(instanceId);
  }
  return details;
}

export async function createStatusAlarmForInstance(
  instanceId: string,
): Promise<void> {
  const alarmName = `AutoAlarm-EC2-${instanceId}-StatusCheckFailed`;
  let alarmExists: boolean;
  try {
    alarmExists = await doesAlarmExist(alarmName);
  } catch (error) {
    log.error('Error checking for alarm', {
      function: 'createStatusAlarmForInstance',
      err: error,
      alarmName,
      instanceId,
    });
    throw error;
  }
  if (!alarmExists) {
    await cloudWatchClient.send(
      new PutMetricAlarmCommand({
        AlarmName: alarmName,
        ComparisonOperator: 'GreaterThanThreshold',
        EvaluationPeriods: 1,
        MetricName: 'StatusCheckFailed',
        Namespace: 'AWS/EC2',
        Period: 60,
        Statistic: 'Average',
        Threshold: 0,
        ActionsEnabled: false,
        Dimensions: [{Name: 'InstanceId', Value: instanceId}],
        Tags: [{Key: 'severity', Value: 'critical'}],
        TreatMissingData: 'breaching',
      }),
    );
    log.info('Created alarm', {
      function: 'createStatusAlarmForInstance',
      alarmName,
      instanceId,
    });
  } else {
    log.info('Alarm already exists for instance', {
      function: 'createStatusAlarmForInstance',
      alarmName,
      instanceId,
    });
  }
}

async function checkAndManageStatusAlarm(instanceId: string, tags: Tag) {
  if (tags['autoalarm:enabled'] === 'false') {
    await deleteAlarm(`AutoAlarm-EC2-${instanceId}-StatusCheckFailed`);
    log.info('Status check alarm creation skipped due to tag settings.');
  } else if (tags['autoalarm:enabled'] === 'true') {
    // Create status check alarm if not disabled
    await createStatusAlarmForInstance(instanceId);
  } else if (tags['autoalarm:enabled'] in tags) {
    log.warn(
      'autoalarm:enabled tag exists but has unexpected value. checking for alarm and creating if it does not exist',
      {function: 'checkAndManageStatusAlarm'},
    );
    await createStatusAlarmForInstance(instanceId);
  }
}

const metricConfigs = EC2_CONFIGS;

export async function fetchInstanceTags(
  instanceId: string,
): Promise<{[key: string]: string}> {
  return fetchResourceTags('EC2', instanceId, async () => {
    const response = await ec2Client.send(
      new DescribeTagsCommand({
        Filters: [{Name: 'resource-id', Values: [instanceId]}],
      }),
    );

    const tags: {[key: string]: string} = {};
    response.Tags?.forEach((tag) => {
      if (tag.Key && tag.Value) {
        tags[tag.Key] = tag.Value;
      }
    });

    return tags;
  });
}

async function handleAlarmCreation(
  config: MetricAlarmConfig,
  instanceId: string,
  isWindows: boolean,
  tagValue: string,
  updatedDefaults: MetricAlarmOptions,
  alarmType: 'anomaly' | 'static',
  alarmsToKeep: Set<string>,
) {
  const alarmMessage =
    alarmType === 'anomaly' ? 'anomaly detection alarm' : 'static alarm';
  const alarmFunction =
    alarmType === 'anomaly' ? handleAnomalyAlarms : handleStaticAlarms;

  switch (true) {
    /**
     * memory case handles both windows and linux instances.
     */
    case config.tagKey.includes('memory'): {
      // Resolve the correct metric name on a local copy of the config before
      // making the CloudWatch call. Never mutate the shared EC2_CONFIGS
      // objects: they are module-level and mutations leak across warm Lambda
      // invocations and into the Prometheus path.
      const resolvedConfig: MetricAlarmConfig = {
        ...config,
        metricName: isWindows
          ? 'Memory % Committed Bytes In Use'
          : 'mem_used_percent',
      };

      const memoryMetricsExist = await getMemoryMetricsFromCloudWatch(
        instanceId,
        resolvedConfig.metricName,
      );

      if (memoryMetricsExist) {
        log.info(
          `Found memory metrics. Proceeding with memory ${alarmMessage} creation`,
          {
            function: 'manageActiveEC2InstanceAlarms',
            'EC2 instance ID': instanceId,
          },
        );

        const alarms = await alarmFunction(
          resolvedConfig,
          'EC2',
          instanceId,
          [{Name: 'InstanceId', Value: instanceId}],
          updatedDefaults,
        );
        alarms.forEach((alarmName) => {
          alarmsToKeep.add(alarmName);
        });
      } else {
        log.warn(
          `No memory metrics found. Skipping memory ${alarmMessage} creation`,
          {
            function: 'manageActiveEC2InstanceAlarms',
            'EC2 instance ID': instanceId,
          },
        );
      }
      break;
    }

    /**
     * storage case handles both windows and linux instances.
     */
    case config.tagKey.includes('storage'): {
      /**
       * Resolve the correct metric name on a local copy of the config before
       * making the CloudWatch call (never mutate the shared EC2_CONFIGS
       * objects). For Windows, the metric measures free space instead of used
       * space, so apply the Windows-specific thresholds and comparison
       * operator to the DEFAULTS and re-parse the tag value, so any user tag
       * overrides still win over the Windows defaults.
       */
      const resolvedConfig: MetricAlarmConfig = {
        ...config,
        metricName: isWindows
          ? 'LogicalDisk % Free Space'
          : 'disk_used_percent',
      };

      let resolvedDefaults = updatedDefaults;
      if (isWindows) {
        const windowsDefaults: MetricAlarmOptions = {
          ...config.defaults,
          warningThreshold: 15,
          criticalThreshold: 10,
          comparisonOperator: ComparisonOperator.LessThanThreshold,
        };
        resolvedDefaults = parseMetricAlarmOptions(tagValue, windowsDefaults);
      }

      const storagePaths = await getStoragePathsFromCloudWatch(
        instanceId,
        resolvedConfig.metricName,
        isWindows,
      );

      if (Object.keys(storagePaths).length > 0) {
        const paths = Object.keys(storagePaths);
        for (const path of paths) {
          const dimensions_props = storagePaths[path].map((dimension) => ({
            Name: dimension.Name,
            Value: dimension.Value,
          }));
          log.info(
            `Found storage metrics. Proceeding with storage ${alarmMessage} creation`,
            {
              function: 'handleAlarmCreation',
              'EC2 instance ID': instanceId,
              dimensions: dimensions_props,
            },
          );

          const alarms = await alarmFunction(
            resolvedConfig,
            'EC2',
            instanceId,
            [...dimensions_props],
            resolvedDefaults,
            path,
          );
          alarms.forEach((alarmName) => {
            alarmsToKeep.add(alarmName);
          });
        }
      } else {
        log.info(
          `No storage metrics found. Skipping storage ${alarmMessage} creation`,
          {function: 'handleAlarmCreation', 'EC2 instance ID': instanceId},
        );
      }
      break;
    }
    default: {
      log.info(
        `Metrics for ${alarmType} alarm are OS agnostic. Proceeding with ${alarmMessage} creation`,
        {function: 'handleAlarmCreation', 'EC2 instance ID': instanceId},
      );

      const alarms = await alarmFunction(
        config,
        'EC2',
        instanceId,
        [{Name: 'InstanceId', Value: instanceId}],
        updatedDefaults,
      );
      alarms.forEach((alarmName) => {
        alarmsToKeep.add(alarmName);
      });
      break;
    }
  }
}

// Helper function to handle CloudWatch alarm logic
async function handleCloudWatchAlarms(
  instanceID: string,
  tags: Tag,
  isWindows: boolean,
) {
  const alarmsToKeep = new Set<string>();

  await checkAndManageStatusAlarm(instanceID, tags);
  alarmsToKeep.add(`AutoAlarm-EC2-${instanceID}-StatusCheckFailed`);

  for (const config of metricConfigs) {
    log.info('Processing metric configuration', {
      function: 'manageActiveEC2InstanceAlarms',
      config,
      'EC2 instance ID': instanceID,
    });

    const tagValue = tags[`autoalarm:${config.tagKey}`];
    const updatedDefaults = parseMetricAlarmOptions(
      tagValue || '',
      config.defaults,
    );

    if (config.defaultCreate || tagValue !== undefined) {
      await handleAlarmCreation(
        config,
        instanceID,
        isWindows,
        tagValue || '',
        updatedDefaults,
        config.tagKey.includes('anomaly') ? 'anomaly' : 'static',
        alarmsToKeep,
      );
    }
  }

  // EC2 intentionally keeps prefix-based reconciliation instead of the
  // exact expected-name filtering used by other service modules: instance ids
  // (i-xxxxxxxx) are fixed-format and cannot prefix-collide with another
  // instance id, and EC2 storage alarms embed dynamic storage paths and
  // platform-resolved metric names that cannot be precomputed from the
  // configs alone.
  const existingAlarms = await getCWAlarmsForInstance('EC2', instanceID);
  const alarmsToDelete = existingAlarms.filter(
    (alarm) => !alarmsToKeep.has(alarm),
  );

  log.info('Deleting unnecessary alarms', {'alarms to delete': alarmsToDelete});

  await massDeleteAlarms(alarmsToDelete);
}

// Helper function to get disabled alarms
async function getDisabledAlarms(
  deleteInstanceAlarmsArray: EC2AlarmManagerArray,
): Promise<string[]> {
  const disabledAlarmsPromises = deleteInstanceAlarmsArray.flatMap(
    ({instanceID}) => getCWAlarmsForInstance('EC2', instanceID),
  );
  return (await Promise.all(disabledAlarmsPromises)).flat();
}

//TODO: For testing we need to do both alarms. After testing, we need to remove cw alarms if we use prometheus.
export async function manageActiveEC2InstanceAlarms(
  activeInstancesInfoArray: EC2AlarmManagerArray,
) {
  try {
    const prometheusArray: EC2AlarmManagerArray = [];
    const deleteInstanceAlarmsArray: EC2AlarmManagerArray = [];
    const deletePrometheusAlarmsArray: EC2AlarmManagerArray = [];

    const instanceIDsReportingToPrometheus: string[] = prometheusWorkspaceId
      ? await queryPrometheusForService('ec2', prometheusWorkspaceId, region!)
      : [];

    for (const {instanceID, tags, state} of activeInstancesInfoArray) {
      try {
        log.info('Starting alarm management process', {
          function: 'manageActiveEC2InstanceAlarms',
          'EC2 instance ID': instanceID,
        });

        const ec2Metadata = await getActiveInstanceDetails(instanceID);
        if (!ec2Metadata) {
          // Throwing would fail every instance in the batch over one that is
          // gone. Its termination event removes the alarms.
          log.warn('Instance no longer exists. Skipping alarm management', {
            function: 'manageActiveEC2InstanceAlarms',
            'EC2 instance ID': instanceID,
          });
          continue;
        }

        const isWindows = ec2Metadata.platform.includes('Windows');
        const isAlarmEnabled = tags['autoalarm:enabled'] === 'true';

        /*
         * queryPrometheusForService returns a mix of instance IDs and bare
         * private IPs (the 'instance' label is often ip:port, which is
         * stripped to the bare IP), so membership must be checked against
         * BOTH the instance ID and the instance's private IP.
         */
        const reportsToPrometheus =
          instanceIDsReportingToPrometheus.includes(instanceID) ||
          (!!ec2Metadata.privateIP &&
            instanceIDsReportingToPrometheus.includes(ec2Metadata.privateIP));

        if (!isAlarmEnabled) {
          log.info('Alarm creation disabled by tag settings', {
            function: 'manageActiveEC2InstanceAlarms',
            'EC2 instance ID': instanceID,
          });

          deleteInstanceAlarmsArray.push({
            instanceID,
            tags,
            state,
            ec2Metadata,
          });
          continue; // Skip further processing for this instance
        }

        // Check if instance reports to Prometheus and process Prometheus alarms
        if (
          prometheusWorkspaceId &&
          (tags['autoalarm:target'] === 'prometheus' ||
            (!tags['autoalarm:target'] && reportsToPrometheus))
        ) {
          log.info(
            'Instance reports to Prometheus. Processing Prometheus alarms',
            {
              function: 'manageActiveEC2InstanceAlarms',
              'EC2 instance ID': instanceID,
              privateIP: ec2Metadata.privateIP as string,
            },
          );

          try {
            const CWAlarmsToDelete = await getCWAlarmsForInstance(
              'EC2',
              instanceID,
            );
            if (CWAlarmsToDelete.length > 0) {
              log.info('Deleting CloudWatch alarms for instances with auto', {
                function: 'manageActiveEC2InstanceAlarms',
                'EC2 instance ID': instanceID,
                CWAlarmsToDelete,
              });

              await massDeleteAlarms(CWAlarmsToDelete);
            }
          } catch (error) {
            log.error('Failed to delete CloudWatch alarms for instance', {
              function: 'manageActiveEC2InstanceAlarms',
              'EC2 instance ID': instanceID,
              err: error,
            });
            throw new Error(
              `Error deleting CW Alarms for instance ${instanceID}: ${error}`,
            );
          }

          prometheusArray.push({instanceID, tags, state, ec2Metadata});
        } else if (
          tags['autoalarm:target'] === 'cloudwatch' ||
          (!tags['autoalarm:target'] && !reportsToPrometheus) ||
          (tags['autoalarm:target'] === 'prometheus' && !reportsToPrometheus)
        ) {
          log.info(
            'autoalarm target set to cloudwatch. Creating cloudwatch alarms in place of prometheus alarms',
            {
              function: 'manageActiveEC2InstanceAlarms',
              'EC2 instance ID': instanceID,
              tags: JSON.stringify(tags),
            },
          );

          if (reportsToPrometheus) {
            deletePrometheusAlarmsArray.push({
              instanceID,
              tags,
              state,
              ec2Metadata,
            });
          }

          try {
            await handleCloudWatchAlarms(instanceID, tags, isWindows);
          } catch (error) {
            log.error('Error handling CloudWatch alarms for instance', {
              function: 'manageActiveEC2InstanceAlarms',
              'EC2 instance ID': instanceID,
              err: error,
            });
            throw new Error(
              `Error handling CW Alarms for instance ${instanceID}: ${error}`,
            );
          }
        }
      } catch (instanceError) {
        log.error('Error processing EC2 instance', {
          function: 'manageActiveEC2InstanceAlarms',
          'EC2 instance ID': instanceID,
          err: instanceError,
        });
        throw new Error(
          `Error processing instance ${instanceID}: ${instanceError}`,
        );
      }
    }

    // Process Prometheus alarms
    if (prometheusArray.length > 0) {
      try {
        log.info('Processing Prometheus alarms', {
          function: 'manageActiveEC2InstanceAlarms',
          'instances reporting to Prometheus': instanceIDsReportingToPrometheus,
        });

        await batchUpdatePromRules(
          prometheusWorkspaceId,
          'ec2',
          prometheusArray,
        );
      } catch (error) {
        log.error('Failed to batch update Prometheus rules', {
          function: 'manageActiveEC2InstanceAlarms',
          err: error,
        });
        throw new Error(`Error batch updating Prometheus rules: ${error}`);
      }
    }

    // Delete prometheus alarms if autoalarm:target is set to cloudwatch
    if (deletePrometheusAlarmsArray.length > 0) {
      try {
        log.info(
          'Deleting Prometheus alarms for instances with autoalarm:target set to cloudwatch',
          {
            function: 'manageActiveEC2InstanceAlarms',
            prometheusWorkspaceId,
            deletePrometheusAlarmsArray,
          },
        );

        await batchPromRulesDeletion(
          prometheusWorkspaceId,
          deletePrometheusAlarmsArray,
          'ec2',
        );
      } catch (error) {
        log.error('Failed to delete Prometheus alarms', {
          function: 'manageActiveEC2InstanceAlarms',
          err: error,
        });
        throw new Error(`Error deleting Prometheus alarms: ${error}`);
      }
    }

    // Delete CloudWatch Alarms for instances with autoalarm:enabled = false
    try {
      log.info(
        'Deleting CW alarms for instances with autoalarm:enabled set to false',
      );

      const disabledAlarms = await getDisabledAlarms(deleteInstanceAlarmsArray);
      await massDeleteAlarms(disabledAlarms);
    } catch (error) {
      log.error('Failed to delete CW alarms for disabled instances', {
        function: 'manageActiveEC2InstanceAlarms',
        err: error,
      });
      throw new Error(
        `Error deleting CW alarms for disabled instances: ${error}`,
      );
    }

    // Delete Prometheus alarms for instances with autoalarm:enabled = false
    try {
      log.info(
        'Deleting Prometheus alarms for instances with autoalarm:enabled set to false if they exist.',
      );

      if (prometheusWorkspaceId && deleteInstanceAlarmsArray.length > 0) {
        await batchPromRulesDeletion(
          prometheusWorkspaceId,
          deleteInstanceAlarmsArray,
          'ec2',
        );
      }
    } catch (error) {
      log.error('Failed to delete Prometheus alarms for disabled instances', {
        function: 'manageActiveEC2InstanceAlarms',
        err: error,
      });
      throw new Error(
        `Error deleting Prometheus alarms for disabled instances: ${error}`,
      );
    }
  } catch (error) {
    log.error('Unhandled error in manageActiveEC2InstanceAlarms function', {
      function: 'manageActiveEC2InstanceAlarms',
      err: error,
    });
    throw error; // Re-throw the error for higher-level handling
  }
}

// TODO: add prom logic for this function as well.
export async function manageInactiveInstanceAlarms(
  inactiveInstancesInfoArray: EC2AlarmManagerArray,
) {
  const instanceIPsReportingToPrometheus: string[] = prometheusWorkspaceId
    ? await queryPrometheusForService('ec2', prometheusWorkspaceId, region!)
    : [];

  const CWAlarmsToDelete: string[] = [];
  const prometheusAlarmsToDelete: EC2AlarmManagerArray = [];
  for (const instanceInfo of inactiveInstancesInfoArray) {
    // A terminated instance may already be gone; its alarms still need deleting.
    const ec2MetaData = (await getInstanceDetails(instanceInfo.instanceID)) ?? {
      platform: null,
      privateIP: '',
    };

    /*
     * queryPrometheusForService returns a mix of instance IDs and bare private
     * IPs (the 'instance' label is often ip:port, which is stripped to the
     * bare IP), so membership must be checked against BOTH the instance ID and
     * the instance's private IP.
     */
    const reportsToPrometheus =
      instanceIPsReportingToPrometheus.includes(instanceInfo.instanceID) ||
      (!!ec2MetaData.privateIP &&
        instanceIPsReportingToPrometheus.includes(ec2MetaData.privateIP));

    // Check if instance reports to Prometheus and process Prometheus alarm deletion
    if (reportsToPrometheus) {
      prometheusAlarmsToDelete.push({
        instanceID: instanceInfo.instanceID,
        tags: instanceInfo.tags,
        state: instanceInfo.state,
        ec2Metadata: ec2MetaData,
      });
    }

    const existingAlarms: string[] = await getCWAlarmsForInstance(
      'EC2',
      instanceInfo.instanceID,
    );
    CWAlarmsToDelete.push(...existingAlarms);
  }
  try {
    // Delete all cw alarms for instance. massDeleteAlarms chunks the names to
    // stay within the DeleteAlarms API limit of 100 names per call.
    await massDeleteAlarms(CWAlarmsToDelete);

    // Delete all prometheus alarms for instance if they exist.
    if (prometheusAlarmsToDelete.length > 0) {
      log.info(
        'Deleting Prometheus alarms for inactive instances that are reporting to prometheus if those alarm rules exist.',
        {
          function: 'manageInactiveInstanceAlarms',
          prometheusWorkspaceId,
          prometheusAlarmsToDelete,
        },
      );
      await batchPromRulesDeletion(
        prometheusWorkspaceId,
        prometheusAlarmsToDelete,
        'ec2',
      );
    }
  } catch (e) {
    log.error('Error deleting alarms', {
      function: 'manageInactiveInstanceAlarms',
      err: e,
    });
    throw new Error(`Error deleting alarms: ${e}`);
  }
}

export async function getEC2IdAndState(
  // TODO Fix the use of any
  event: any,
): Promise<{instanceId: string; state: ValidInstanceState}> {
  const instanceId = event.resources[0].split('/').pop();
  log.info('Processing tag event', {resourceId: instanceId});

  const describeInstancesResponse = await ec2Client.send(
    new DescribeInstancesCommand({
      InstanceIds: [instanceId],
    }),
  );
  const instance = describeInstancesResponse.Reservations?.[0]?.Instances?.[0];
  const state = instance?.State?.Name as ValidInstanceState;
  return {instanceId: instanceId, state: state};
}

export const liveStates: Set<ValidInstanceState> = new Set([
  ValidInstanceState.Running,
]);

export const deadStates: Set<ValidInstanceState> = new Set([
  ValidInstanceState.Terminated,
]);
