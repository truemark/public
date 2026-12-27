# Database Collector

An AWS CDK project that collects database metrics Amazon RDS does not publish
on its own. Tag an RDS instance, or a Secrets Manager secret holding
connection details, and the database is queried once per minute. Results are
written as structured logs that carry metric data.

> **Status: in development.** The collector connects to PostgreSQL, MySQL,
> MariaDB, Oracle and SQL Server and writes metrics, including
> [custom queries](#custom-queries). Tagging an RDS instance or a secret
> schedules collection from it (see [Tags](#tags)).

## How it works

```
tag change ──▶ EventBridge rule ──▶ registrar function ──▶ one schedule per database
                                    (also runs hourly                 │ every minute
                                     to reconcile)                    ▼
                                                           collector function ──▶ structured logs
                                                           (Java, JDBC, in your VPC)
```

- **Registrar** (TypeScript) keeps one EventBridge Scheduler schedule per
  tagged database. Removing the tag removes the schedule.
- **Collector** (Java 25, SnapStart) handles one database per invocation. The
  PostgreSQL, MariaDB (also used for MySQL), Oracle and SQL Server JDBC
  drivers are bundled automatically by the Gradle build.

## Project structure

| Path         | What it is                                                                 |
|--------------|----------------------------------------------------------------------------|
| `cdk/`       | CDK app, stack and constructs (TypeScript).                                |
| `registrar/` | Registrar Lambda handler (TypeScript).                                     |
| `collector/` | Collector Lambda function (Java, Gradle). Its `package.json` only maps pnpm scripts to Gradle so the workspace build covers it. |

## Requirements

- Node.js 22 or later and pnpm.
- A JDK. The Gradle wrapper downloads JDK 25 for compilation if it is not
  installed.
- Docker, to run the collector's integration tests against real PostgreSQL,
  MySQL, MariaDB, Oracle and SQL Server servers (the SQL Server image is
  x86-64 only). Without Docker those tests are skipped.

## Build and test

From the repository root:

```bash
pnpm install
pnpm --filter "database-collector-cdk..." build
pnpm --filter "database-collector-*" test
```

## Deploy

The installer chooses the VPC and the subnets the collector function runs in.
The subnets need a route to the monitored databases and to the Secrets Manager
API (through a NAT gateway or a VPC interface endpoint). To use custom
queries they also need a route to the SSM API.

```bash
cd database-collector/cdk
pnpm cdk deploy \
  -c vpcId=vpc-0123456789abcdef0 \
  -c subnetIds=subnet-0123456789abcdef0,subnet-0fedcba9876543210
```

| Context key        | Required | Default                       | Description                                                     |
|--------------------|----------|-------------------------------|-----------------------------------------------------------------|
| `vpcId`            | yes      |                               | VPC the collector function runs in.                             |
| `subnetIds`        | yes      |                               | Comma-separated subnet IDs for the collector function.          |
| `tagPrefix`        | no       | `database-collector:`         | Prefix of the tags read from databases and secrets.             |
| `databaseUser`     | no       | `database_collector`          | Database user for IAM authentication.                           |
| `roleName`         | no       | `database-collector-<region>` | Name of the collector's IAM role.                               |
| `metricsNamespace` | no       | `DatabaseCollector`           | CloudWatch namespace for metrics. Empty: logs only, no metrics. |
| `querySetParameterPath` | no  | `/database-collector/query-sets` | SSM path custom queries are read from.                   |

The registrar function reserves one concurrent execution. In an account whose
Lambda concurrency limit leaves none to reserve, the deployment fails until
the limit is raised.

The stack outputs the collector's role ARN, security group ID and query set
parameter path. Allow the security group in each
monitored database's security group.

## Database user

The collector logs in to every database as a dedicated monitoring user,
`database_collector` by default. Create it before tagging the database. It
only needs to read server state, never table data. On PostgreSQL, MySQL and
MariaDB the collector also makes every session read-only, so a query cannot
change data even if the user could. Oracle and SQL Server have no such session
setting, so there the user must be granted nothing beyond what is listed
here.

| Engine | Privileges | How it logs in |
|---|---|---|
| PostgreSQL | `pg_monitor` | IAM or secret |
| MySQL, MariaDB | `PROCESS`, `SHOW VIEW` on `*.*` | IAM or secret |
| Oracle | `CREATE SESSION`, `SELECT_CATALOG_ROLE` | secret |
| SQL Server | `VIEW SERVER STATE`, `VIEW ANY DEFINITION` | secret |

Run the statements below as the instance's master user. Without these
privileges the user can still log in, but queries either see only its own
session and quietly report zeros, or fail with a `QueryError` of
`PermissionDenied`. So check the grants with the query given for each engine.

### Choosing IAM or a secret

- **IAM authentication** (PostgreSQL, MySQL and MariaDB) needs no password.
  The instance must have IAM database authentication turned on. The
  collector logs in as `database_collector`; deploy with `-c databaseUser=`
  to change that name everywhere, or set the `database-collector:username` tag
  to change it for one instance. A database only accepts the user once it
  exists with the IAM statements below. Leave the `database-collector:secret`
  tag off.

  Because the tag can name any user, the collector's role may connect as any
  database user that has IAM authentication enabled, on any RDS instance in
  the account and region. Whoever can tag an instance chooses the user, so
  limit who can set these tags, and enable IAM authentication only for users
  that need it.
- **A Secrets Manager secret** works on every engine and is required on
  Oracle and SQL Server, where RDS offers no IAM database authentication. See
  [Secrets](#secrets).

### PostgreSQL

With IAM authentication:

```sql
CREATE USER database_collector;
GRANT rds_iam, pg_monitor TO database_collector;
```

With a secret:

```sql
CREATE USER database_collector WITH PASSWORD '<password>';
GRANT pg_monitor TO database_collector;
```

Do not grant `rds_iam` to a user that logs in with a password: once a user
has `rds_iam`, RDS only accepts IAM tokens for it.

`pg_monitor` lets the user see every session in `pg_stat_activity` and read
database sizes. `DeadTuples` and `LiveTuples` cover the database the
collector connects to, `postgres` unless the `database-collector:database`
tag names another; the user needs `CONNECT` on it, which `PUBLIC` has by
default.

To check, log in as `database_collector` and run
`SELECT pg_has_role('pg_monitor', 'MEMBER');`. It should return `t`.

### MySQL and MariaDB

With IAM authentication:

```sql
CREATE USER 'database_collector'@'%' IDENTIFIED WITH AWSAuthenticationPlugin AS 'RDS';
GRANT PROCESS, SHOW VIEW ON *.* TO 'database_collector'@'%';
```

With a secret:

```sql
CREATE USER 'database_collector'@'%' IDENTIFIED BY '<password>';
GRANT PROCESS, SHOW VIEW ON *.* TO 'database_collector'@'%';
```

`PROCESS` lets the user see other users' sessions and transactions and the
InnoDB metrics. `SHOW VIEW` makes every schema's tables visible in
`information_schema`, which `SchemaSizeBytes` needs, without letting the user
read their rows. The user needs no privilege on any schema; it connects to
`information_schema` by default.

To check, log in as `database_collector` and run `SHOW GRANTS;`. It should
list `PROCESS, SHOW VIEW ON *.*`.

### Oracle

Connect to the database the collector logs in to (the PDB, for a
multitenant instance) and run:

```sql
CREATE USER database_collector IDENTIFIED BY "<password>";
GRANT CREATE SESSION, SELECT_CATALOG_ROLE TO database_collector;
```

`SELECT_CATALOG_ROLE` gives read access to the `v$` and `dba_` views the
built-in queries use, and no access to table data. On RDS the master user can
grant it. Set `dbname` in the secret (or the `database-collector:database`
tag) to the service name, `ORCL` by default.

To check, log in as `database_collector` and run
`SELECT count(*) FROM v$session;`. It should return a count, not ORA-00942.

### SQL Server

```sql
CREATE LOGIN database_collector WITH PASSWORD = '<password>';
GRANT VIEW SERVER STATE, VIEW ANY DEFINITION TO database_collector;
```

`VIEW SERVER STATE` lets the login see other sessions, transactions,
requests and log usage. Without it the queries only see the collector's own
session and report zeros. `VIEW ANY DEFINITION` is needed for
`DatabaseSizeBytes`. The login connects to `master` as `guest` and needs no
database user for the built-in queries.

To check, log in as `database_collector` and run
`SELECT HAS_PERMS_BY_NAME(NULL, NULL, 'VIEW SERVER STATE');`. It should
return `1`.

### Privileges for custom queries

[Custom queries](#custom-queries) run as the same user, so it needs `SELECT`
on whatever they read, and nothing more:

| Engine | Example |
|---|---|
| PostgreSQL | `GRANT USAGE ON SCHEMA orders TO database_collector;` then `GRANT SELECT ON orders.orders TO database_collector;`, in the database the collector connects to |
| MySQL, MariaDB | `GRANT SELECT ON orders.orders TO 'database_collector'@'%';` |
| Oracle | `GRANT SELECT ON app.orders TO database_collector;` |
| SQL Server | In the database: `CREATE USER database_collector FOR LOGIN database_collector;` then `GRANT SELECT ON dbo.orders TO database_collector;`. Name the table as `app.dbo.orders` in the query, because the collector connects to `master`. |

A missing privilege shows up as a `QueryError` with `ErrorType`
`PermissionDenied` (see [Query errors](#query-errors)).

### Secrets

A secret holds the user name and password in the JSON format RDS uses:
`username`, `password`, and optionally `engine`, `host`, `port` and `dbname`.
Point a tagged RDS instance at it with the `database-collector:secret` tag,
and tag the secret `database-collector:allow` = `true`. Alternatively, tag the
secret itself `database-collector:enabled` = `true`; it must then also
contain `engine` and `host`.

```json
{"username": "database_collector", "password": "<password>", "engine": "postgres", "host": "orders.abc123.us-east-2.rds.amazonaws.com"}
```

The collector's role can only read secrets tagged `database-collector:enabled`
or `database-collector:allow` with the value `true`. A secret encrypted with
a customer managed KMS key also needs that key to allow the role to decrypt.

### TLS

Connections are encrypted and the server certificate is verified by default.
The Amazon RDS certificate authorities are bundled with the collector.

Oracle on RDS only accepts TLS once the `SSL` option is added to the
instance's option group, and then on a separate port (2484 by default), so
set `port` to that port. For a tagged instance, set it in the secret; the
tags cannot turn TLS off. When invoking the collector by hand without the option, use `tls` = `encrypt`, which on Oracle
means native network encryption instead of TLS (the `NATIVE_NETWORK_ENCRYPTION`
option, or a server that accepts it), or `off`.

## Metrics

Each result is one JSON log line in the collector function's log group, in
the CloudWatch embedded metric format, so CloudWatch also publishes it as a
metric in the `DatabaseCollector` namespace. Every metric has a `Target`
dimension identifying the database; some have one more, shown below. Deploy
with `-c metricsNamespace=` (empty) to keep the logs but publish no metrics.

The built-in metrics cover what RDS does not already publish to CloudWatch.
CPU, memory, storage, IOPS, `DatabaseConnections`, `ReplicaLag`, and on
PostgreSQL `MaximumUsedTransactionIDs` and replication slot lag, come from RDS
itself and are not repeated here. Per-table and per-query metrics are left
out because they would create a metric for every table; add them as
[custom queries](#custom-queries) where needed.

| Metric | Engines | Extra dimension | Every |
|---|---|---|---|
| `Up` (1 when the collector could log in, otherwise 0) | all | | 1 min |
| `ConnectMillis`, `CollectMillis`, `QueryErrors` | all | | 1 min |
| `QueryError` (1 per failed query) | all | `Query`, `ErrorType` | when a query fails |
| `Sessions` | all | `State` | 1 min |
| `ConnectionsUsedPercent` | all | | 1 min |
| `LongestTransactionSeconds` | all | | 1 min |
| `LongestStatementSeconds` | all | | 1 min |
| `LongestIdleInTransactionSeconds` | all | | 1 min |
| `BlockedSessions` | PostgreSQL, Oracle, SQL Server | | 1 min |
| `BlockedTransactions` | MySQL, MariaDB | | 1 min |
| `HistoryListLength` | MySQL, MariaDB | | 1 min |
| `DeadTuples`, `LiveTuples` | PostgreSQL | | 5 min |
| `TablespaceUsedBytes`, `TablespaceUsedPercent` | Oracle | `TablespaceName` | 5 min |
| `LogUsedPercent` | SQL Server | `DatabaseName` | 5 min |
| `DatabaseSizeBytes` | PostgreSQL, SQL Server | `DatabaseName` | 15 min |
| `SchemaSizeBytes` | MySQL, MariaDB | `SchemaName` | 15 min |

`DeadTuples` and `LiveTuples` cover only the database the collector connects
to (`postgres` unless set with the `database` tag or event field).
`SchemaSizeBytes` on MySQL 8 comes from cached table statistics, so it can be
up to `information_schema_stats_expiry` (default 1 day) old.

`LongestStatementSeconds` is how long the oldest running statement has been
running, and `LongestIdleInTransactionSeconds` how long the longest idle
session with an open transaction has been idle. Such a session holds locks
and, on PostgreSQL and MySQL, holds back vacuum or purge. `HistoryListLength`
is the number of InnoDB undo records not yet purged; it grows while a long
transaction holds purge back, and slows queries and grows the undo tablespace
until it is purged. `LogUsedPercent` is how full each database's transaction
log is; at 100% the database accepts no more writes.

The `State` values are `active`, `idle`, `idle in transaction`,
`idle in transaction (aborted)` and `other` on PostgreSQL; `active` and `idle`
on MySQL and MariaDB; `active`, `idle` and `other` on Oracle; and `active`,
`idle`, `idle in transaction` and `other` on SQL Server.

On Oracle, `ConnectionsUsedPercent` is whichever of the `processes` and
`sessions` limits is closer, counting background processes, and
`TablespaceUsedPercent` is measured against the size a tablespace can grow
to with autoextend. On SQL Server, `ConnectionsUsedPercent` is relative to the
`user connections` setting (32767 when unlimited), and `DatabaseSizeBytes` is
the allocated size of the data files, without the log.

A dimension whose value is NULL or blank is reported as `"null"`. Each query keeps at
most 100 rows; when a result is truncated a `WARN` log line says so.

A database that cannot be reached is reported as `Up` = 0 plus an `ERROR`
log line. It does not fail the function, and neither does a query that
fails; see [Query errors](#query-errors).

### Query errors

Each query that produces no metrics, built-in or custom, writes a
`QueryError` metric of 1 with the dimensions `Target`, `Query` and
`ErrorType`, and an `ERROR` log line with the same fields plus `error` (the
message), `sqlState` and `vendorCode` (for SQL errors). `QueryErrors` is the
total for the run. The other queries still run.

| `ErrorType` | Meaning |
|---|---|
| `SyntaxError` | The database rejected the SQL. |
| `PermissionDenied` | The collector's database user lacks a privilege the query needs. |
| `MissingObject` | A table, view, column or function in the SQL does not exist. |
| `MissingColumn` | The query ran, but its result has no column named under `dimensions` or `metrics`. |
| `DataError` | A value could not be converted, for example text in a metric column. |
| `Timeout` | The query ran longer than 10 seconds. |
| `ConnectionError` | The connection failed during the query. |
| `OutOfTime` | The run ran out of time before the query could start. |
| `InvalidDefinition` | The query's YAML is not valid, for example a missing `sql` or a bad `interval`. |
| `ParameterUnavailable` | The parameters could not be read from Parameter Store. `Query` is `query-sets`. |
| `LimitExceeded` | More than 50 parameters or 100 custom queries for one database. `Query` is `query-sets`. |
| `Other` | Anything else; the log line has the details. |

To be told when a custom query breaks, alarm on `QueryError` for that
`Target`, `Query` and `ErrorType`, or on `QueryErrors` > 0 for the target.
Since `QueryError` is only written when a query fails, treat missing data as
not breaching.

## Custom queries

Custom queries are kept in SSM Parameter Store, under a path per database:

```
/database-collector/query-sets/<target id>/<parameter name>
```

`<target id>` is the database's `id` (the `Target` dimension), and the
base path is the stack output `QuerySetParameterPath`. Every parameter under
a database's path, at any depth, runs against that database. Nothing needs
to be tagged or deployed: a parameter is picked up within about 5 minutes of
being created or changed, and stops running within about 5 minutes of being
deleted.

In the path, every character of the target ID other than a letter, digit, `_`
or `-` is written as `.` and its two-digit hex code (`/` is `.2F`, `.` is
`.2E`). The queries of the secret `prod/orders` are therefore kept under
`/database-collector/query-sets/prod.2Forders/`. RDS instance identifiers
never need this.

A parameter holds one query, or a YAML list of them, in the same format as
the built-in queries in
[`collector/src/main/resources/queries`](collector/src/main/resources/queries):

```yaml
# backlog.yaml
interval: 15m
sql: |
  SELECT status AS "Status", count(*) AS orders
  FROM orders.orders
  WHERE status IN ('pending', 'processing')
  GROUP BY status
dimensions: [Status]
metrics:
  - {column: orders, name: OrderBacklog, unit: Count}
```

```bash
aws ssm put-parameter --type String --overwrite \
  --name /database-collector/query-sets/orders-db/backlog \
  --value file://backlog.yaml
```

| Field | Description |
|---|---|
| `name` | Required in a list. Optional for a parameter that holds one query. |
| `sql` | Required. Runs in a read-only session, as the collector's database user, with a 10 second timeout. |
| `interval` | How often the query runs: minutes (`5`), or `15m`, `2h`, `1d`. Default 1 minute. |
| `dimensions` | Result columns whose values become metric dimensions, in addition to `Target`. |
| `metrics` | Result columns to publish: `column`, metric `name` and CloudWatch `unit` (default `None`). |

A query is identified in the `Query` field of its metrics, logs and errors
as `<parameter>/<name>`, where `<parameter>` is the parameter name relative
to the database's path. A parameter holding one query without a `name` is
identified by `<parameter>` alone, so the example above is `backlog`.

The collector still runs every minute. Each run it executes the queries that
are due: a query with interval *N* runs when the minutes since 1970-01-01
UTC are divisible by *N*. So `1h` runs at minute 0 of every hour and `1d` at
00:00 UTC. A run that fails or is skipped is not made up later.

A database runs at most 50 parameters and 100 custom queries; the rest are
reported as `LimitExceeded`. A query can have at most 29 dimensions and 100
metrics, the most CloudWatch accepts. Use `String` or `SecureString` parameters (a
`SecureString` with a customer managed KMS key also needs the key to allow
the collector's role to decrypt). A standard parameter holds up to 4 KB, an
advanced one 8 KB.

A query that is not valid YAML or misses a required field is reported as a
`QueryError` with `ErrorType` `InvalidDefinition` every run until it is
fixed. The other queries in the same parameter still run. A failure to read
the parameters is retried a minute later. See [Query errors](#query-errors).

The database user needs whatever privileges the queries use, for example
`SELECT` on the tables a query reads. Only the first 100 rows are used, and
each distinct dimension value becomes a separate CloudWatch metric, so keep
dimensions low in cardinality.

## Invoking the collector

The schedules invoke the `live` alias of the collector function with an
event describing one database. To collect from a database that is not
tagged, or to test a change, invoke the alias by hand with such an event:

```json
{
  "id": "orders-db",
  "engine": "postgres",
  "host": "orders.abc123.us-east-2.rds.amazonaws.com",
  "username": "database_collector"
}
```

| Field | Description |
|---|---|
| `id` | Required. Identifies the database in logs and the `Target` dimension. |
| `secretId` | Secret to log in with. IAM authentication is used without it, except on Oracle and SQL Server, which require a secret. |
| `engine`, `host` | Required, from the event or the secret. |
| `port`, `database` | Default to the engine's port, and to `postgres`, `information_schema`, `ORCL` (Oracle service name) or `master`. |
| `username` | Required for IAM authentication; otherwise read from the secret. |
| `tls` | `verify` (default), `encrypt` (no certificate check) or `off`. |
| `scheduledTime` | ISO 8601 time that decides which queries are due. Filled in by the schedules; the current time, rounded to the minute, without it. |

## Tags

Tags are read from RDS instances and Secrets Manager secrets. RDS clusters are
not supported yet.

| Tag                             | Description                                                    |
|---------------------------------|----------------------------------------------------------------|
| `database-collector:enabled`    | Set to `true` to collect from this database.                   |
| `database-collector:secret`     | RDS only. Secret to log in with. IAM authentication if absent. |
| `database-collector:allow`      | On a secret named by the tag above: set to `true` so the collector may read it. |
| `database-collector:username`   | RDS only. Database user for IAM authentication.                |
| `database-collector:database`   | RDS only. Database name to connect to.                         |

A tagged database is scheduled within a minute or so of the tag change, and
its schedule removed when the `enabled` tag is removed or no longer `true`.
Every hour the schedules are also reconciled with the tags, which catches
missed tag events, deleted instances and instances that had no endpoint yet
when they were tagged. The value must be exactly `true`.

The schedules are kept in the EventBridge Scheduler group
`<stack name>-<region>`, one per database, named after the instance or secret.
Changes to them are logged by the registrar function. Do not edit them by
hand: the hourly reconcile overwrites or deletes them.

An RDS instance is collected from as follows:

- With `database-collector:secret`: logs in with that secret. The user name
  comes from the secret unless `database-collector:username` is set.
- Without it: logs in with IAM authentication as
  `database-collector:username`, or the deployment's database user
  (`database_collector` by default).
- Instances whose engine the collector does not support, such as DocumentDB
  or Neptune, are skipped even when tagged.

A secret tagged `database-collector:enabled` is collected from using the
connection details in the secret, and its name is the `Target` dimension.
