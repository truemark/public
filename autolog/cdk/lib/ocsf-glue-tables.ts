import {CfnDatabase, CfnTable} from 'aws-cdk-lib/aws-glue';
import {Construct} from 'constructs';
import {Stack} from 'aws-cdk-lib';

const PARQUET_SERDE = {
  inputFormat: 'org.apache.hadoop.hive.ql.io.parquet.MapredParquetInputFormat',
  outputFormat:
    'org.apache.hadoop.hive.ql.io.parquet.MapredParquetOutputFormat',
  serializationLibrary:
    'org.apache.hadoop.hive.ql.io.parquet.serde.ParquetHiveSerDe',
};

// Mirrors the partition layout Security Lake custom sources expect
// (region=/accountId=/eventDay= in the actual S3 path, written that way by
// Firehose's Prefix config). The partition *column names* here are
// lowercase because Glue folds top-level column/partition names to
// lowercase regardless of what case you declare (unlike nested struct
// fields, which keep their case) — projection properties and the
// storage.location.template below must reference these lowercase names to
// actually bind, even though the literal S3 path segments stay mixed-case.
const PARTITION_KEYS = [
  {name: 'region', type: 'string'},
  {name: 'accountid', type: 'string'},
  {name: 'eventday', type: 'string'},
];

const OCSF_BASE_COLUMNS = [
  {name: 'activity_id', type: 'int'},
  {name: 'activity_name', type: 'string'},
  {name: 'category_uid', type: 'int'},
  {name: 'category_name', type: 'string'},
  {name: 'class_uid', type: 'int'},
  {name: 'class_name', type: 'string'},
  {name: 'type_uid', type: 'bigint'},
  {name: 'type_name', type: 'string'},
  {name: 'severity_id', type: 'int'},
  {name: 'severity', type: 'string'},
  {name: 'time', type: 'bigint'},
  {name: 'message', type: 'string'},
  {
    name: 'cloud',
    type: 'struct<provider:string,region:string,account:struct<uid:string>>',
  },
  {name: 'osint', type: 'array<string>'},
  {
    name: 'metadata',
    type: 'struct<version:string,product:struct<vendor_name:string,name:string>>',
  },
  {
    name: 'unmapped',
    type: 'struct<log_group:string,log_stream:string,log_group_arn:string>',
  },
];

// Table name 'application_lifecycle' must match
// glueTableNameFor('APPLICATION_LIFECYCLE') in
// handlers/src/ocsf/ocsf-event-classes.mts — duplicated here rather than
// imported across the cdk/handlers package boundary, since handlers has no
// library entry point to import from.
const APPLICATION_LIFECYCLE_TABLE_NAME = 'application_lifecycle';
const APPLICATION_LIFECYCLE_COLUMNS = [
  ...OCSF_BASE_COLUMNS,
  {name: 'status_id', type: 'int'},
  {name: 'status', type: 'string'},
  {name: 'app', type: 'struct<vendor_name:string,name:string>'},
];

const API_ACTIVITY_TABLE_NAME = 'api_activity';
const API_ACTIVITY_COLUMNS = [
  ...OCSF_BASE_COLUMNS,
  {name: 'actor', type: 'struct<user:struct<name:string>>'},
  {name: 'src_endpoint', type: 'struct<ip:string>'},
  {name: 'api', type: 'struct<operation:string>'},
];

export interface OcsfGlueTablesProps {
  readonly stagingBucketName: string;
}

export class OcsfGlueTables extends Construct {
  readonly databaseName: string;
  readonly applicationLifecycleTableName = APPLICATION_LIFECYCLE_TABLE_NAME;
  readonly apiActivityTableName = API_ACTIVITY_TABLE_NAME;

  constructor(scope: Construct, id: string, props: OcsfGlueTablesProps) {
    super(scope, id);

    const accountId = Stack.of(this).account;
    const database = new CfnDatabase(this, 'Database', {
      catalogId: accountId,
      databaseInput: {name: 'autolog_security_lake'},
    });
    this.databaseName = database.ref;

    this.addOcsfTable(
      database,
      accountId,
      APPLICATION_LIFECYCLE_TABLE_NAME,
      APPLICATION_LIFECYCLE_COLUMNS,
      props.stagingBucketName,
    );
    this.addOcsfTable(
      database,
      accountId,
      API_ACTIVITY_TABLE_NAME,
      API_ACTIVITY_COLUMNS,
      props.stagingBucketName,
    );
  }

  private addOcsfTable(
    database: CfnDatabase,
    accountId: string,
    tableName: string,
    columns: {name: string; type: string}[],
    stagingBucketName: string,
  ): void {
    const location = `s3://${stagingBucketName}/ext/${tableName}/`;
    const table = new CfnTable(this, `Table-${tableName}`, {
      catalogId: accountId,
      databaseName: database.ref,
      tableInput: {
        name: tableName,
        partitionKeys: PARTITION_KEYS,
        storageDescriptor: {
          columns,
          location,
          inputFormat: PARQUET_SERDE.inputFormat,
          outputFormat: PARQUET_SERDE.outputFormat,
          serdeInfo: {
            serializationLibrary: PARQUET_SERDE.serializationLibrary,
          },
        },
        tableType: 'EXTERNAL_TABLE',
        // Declaring PartitionKeys alone doesn't register any partitions —
        // nothing in this pipeline runs a crawler or BatchCreatePartition,
        // so without projection Athena would see zero rows even once
        // Parquet objects exist. Partition projection computes candidate
        // S3 locations from the query's own filters instead, needing no
        // separate registration step. See
        // https://docs.aws.amazon.com/athena/latest/ug/partition-projection-supported-types.html
        parameters: {
          'projection.enabled': 'true',
          // This stack (and therefore every object its Firehose streams
          // write) only ever lives in one region.
          'projection.region.type': 'enum',
          'projection.region.values': Stack.of(this).region,
          // accountid values aren't a procedurally-generable range — the
          // query must filter on an exact value (see README).
          'projection.accountid.type': 'injected',
          'projection.eventday.type': 'date',
          'projection.eventday.format': 'yyyyMMdd',
          // Mirrors the staging bucket's 30-day lifecycle expiration —
          // older partitions wouldn't have any objects left anyway.
          'projection.eventday.range': 'NOW-30DAYS,NOW',
          // Placeholders are lowercase to match the folded column names
          // above; the literal "accountId="/"eventDay=" path segments stay
          // mixed-case to match what Firehose actually writes.
          'storage.location.template': `${location}region=\${region}/accountId=\${accountid}/eventDay=\${eventday}/`,
        },
      },
    });
    table.addDependency(database);
  }
}
