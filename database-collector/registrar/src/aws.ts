import {
  type DBInstance,
  DescribeDBInstancesCommand,
  paginateDescribeDBInstances,
  RDSClient,
} from '@aws-sdk/client-rds';
import {
  paginateGetResources,
  ResourceGroupsTaggingAPIClient,
} from '@aws-sdk/client-resource-groups-tagging-api';
import {
  CreateScheduleCommand,
  type CreateScheduleInput,
  DeleteScheduleCommand,
  GetScheduleCommand,
  type GetScheduleOutput,
  paginateListSchedules,
  SchedulerClient,
  UpdateScheduleCommand,
} from '@aws-sdk/client-scheduler';
import type {ScheduleStore, TargetSource} from './schedules.js';
import type {DbInstance} from './targets.js';

function errorName(error: unknown): string | undefined {
  return error instanceof Error ? error.name : undefined;
}

function toDbInstance(instance: DBInstance): DbInstance | undefined {
  if (
    instance.DBInstanceArn === undefined ||
    instance.DBInstanceIdentifier === undefined ||
    instance.Engine === undefined
  ) {
    return undefined;
  }
  const tags: Record<string, string> = {};
  for (const {Key, Value} of instance.TagList ?? []) {
    if (Key !== undefined) {
      tags[Key] = Value ?? '';
    }
  }
  return {
    arn: instance.DBInstanceArn,
    identifier: instance.DBInstanceIdentifier,
    engine: instance.Engine,
    address: instance.Endpoint?.Address,
    port: instance.Endpoint?.Port,
    tags,
  };
}

export class AwsTargetSource implements TargetSource {
  private readonly rds = new RDSClient({});
  private readonly tagging = new ResourceGroupsTaggingAPIClient({});

  constructor(private readonly tagPrefix: string) {}

  // RDS cannot filter instances by tag, but its responses carry the tags,
  // which are current where the tagging API can lag behind.
  async instances(): Promise<DbInstance[]> {
    const instances: DbInstance[] = [];
    for await (const page of paginateDescribeDBInstances(
      {client: this.rds},
      {},
    )) {
      for (const instance of page.DBInstances ?? []) {
        const converted = toDbInstance(instance);
        if (converted !== undefined) {
          instances.push(converted);
        }
      }
    }
    return instances;
  }

  async instance(arn: string): Promise<DbInstance | undefined> {
    try {
      const response = await this.rds.send(
        new DescribeDBInstancesCommand({
          Filters: [{Name: 'db-instance-id', Values: [arn]}],
        }),
      );
      const [instance] = response.DBInstances ?? [];
      return instance === undefined ? undefined : toDbInstance(instance);
    } catch (error) {
      if (errorName(error) === 'DBInstanceNotFoundFault') {
        return undefined;
      }
      throw error;
    }
  }

  async enabledSecrets(): Promise<
    {arn: string; tags: Record<string, string>}[]
  > {
    const secrets: {arn: string; tags: Record<string, string>}[] = [];
    const pages = paginateGetResources(
      {client: this.tagging},
      {
        ResourceTypeFilters: ['secretsmanager:secret'],
        TagFilters: [{Key: `${this.tagPrefix}enabled`, Values: ['true']}],
      },
    );
    for await (const page of pages) {
      for (const mapping of page.ResourceTagMappingList ?? []) {
        if (mapping.ResourceARN === undefined) {
          continue;
        }
        const tags: Record<string, string> = {};
        for (const {Key, Value} of mapping.Tags ?? []) {
          if (Key !== undefined) {
            tags[Key] = Value ?? '';
          }
        }
        secrets.push({arn: mapping.ResourceARN, tags});
      }
    }
    return secrets;
  }
}

export class AwsScheduleStore implements ScheduleStore {
  private readonly scheduler = new SchedulerClient({});

  constructor(private readonly groupName: string) {}

  async list(): Promise<string[]> {
    const names: string[] = [];
    const pages = paginateListSchedules(
      {client: this.scheduler},
      {GroupName: this.groupName},
    );
    for await (const page of pages) {
      for (const schedule of page.Schedules ?? []) {
        if (schedule.Name !== undefined) {
          names.push(schedule.Name);
        }
      }
    }
    return names;
  }

  async get(name: string): Promise<GetScheduleOutput | undefined> {
    try {
      return await this.scheduler.send(
        new GetScheduleCommand({Name: name, GroupName: this.groupName}),
      );
    } catch (error) {
      if (errorName(error) === 'ResourceNotFoundException') {
        return undefined;
      }
      throw error;
    }
  }

  async create(request: CreateScheduleInput): Promise<boolean> {
    try {
      await this.scheduler.send(new CreateScheduleCommand(request));
      return true;
    } catch (error) {
      if (errorName(error) === 'ConflictException') {
        return false;
      }
      throw error;
    }
  }

  async update(request: CreateScheduleInput): Promise<void> {
    await this.scheduler.send(new UpdateScheduleCommand(request));
  }

  async delete(name: string): Promise<void> {
    try {
      await this.scheduler.send(
        new DeleteScheduleCommand({Name: name, GroupName: this.groupName}),
      );
    } catch (error) {
      if (errorName(error) !== 'ResourceNotFoundException') {
        throw error;
      }
    }
  }
}
