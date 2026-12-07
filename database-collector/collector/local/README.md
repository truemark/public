# Running the collector locally

Runs the real collector code against PostgreSQL, MySQL, MariaDB, Oracle and
SQL Server in Docker, with no Lambda or AWS account. Metric lines are written to stdout exactly as
the deployed function writes them (CloudWatch embedded metric format), and a
one-line summary per database goes to stderr.

`LocalRunner` (in `src/local`, never part of the Lambda package) stands in for
the Lambda handler. It reads secrets from `targets.yaml` instead of Secrets
Manager, and collects at the start of every minute. Its first collection runs
every query, so the 5- and 15-minute ones show up straight away. IAM
authentication is not available locally.

## Start the databases

```bash
cd database-collector/collector/local
docker compose up -d --wait
```

Each server gets a `database_collector` user with the privileges the main
README asks for, and some sample data (`init/`). They listen on localhost
ports 15432 (PostgreSQL), 13306 (MySQL), 13307 (MariaDB), 11521 (Oracle,
service `FREEPDB1`) and 11433 (SQL Server).

The Oracle and SQL Server images are about 1.5 GB each and need about 2 GB of
memory each, so the first start takes a while. The SQL Server image is x86-64
only; on Apple silicon Docker Desktop runs it under Rosetta emulation. To
start only some databases, name them: `docker compose up -d --wait postgres
mysql` (the others are then reported as down).

## Run the collector

From your shell (fastest while changing code):

```bash
cd database-collector/collector
./gradlew runLocal --args="local/targets.yaml --once"   # one collection
./gradlew runLocal                                      # every minute until Ctrl+C
```

Or in a container next to the databases:

```bash
./gradlew localDist                                  # from database-collector/collector
docker compose --profile collector up -d collector   # from local/
docker compose logs -f collector
```

`docker compose logs` only shows stdout and stderr together. To pick out
metrics from the shell runner, pipe stdout through `jq`, for example:

```bash
./gradlew -q runLocal --args="local/targets.yaml --once" 2>/dev/null \
  | jq -c 'select(.Query == "collector") | {Target, Up, CollectMillis, QueryErrors}'
```

Set `METRICS_NAMESPACE=` (empty) to get plain JSON without the `_aws` block.

## Things to try

- `local-unreachable` points at a closed port and shows how a down database
  is reported (`Up` = 0 plus an ERROR line).
- Stop a database (`docker compose stop mysql`) while the collector runs in
  a loop, then start it again, to watch it go down and recover.
- Open a long transaction (`docker compose exec postgres psql -U postgres -c
  "BEGIN; SELECT pg_sleep(120);"`) to see `LongestTransactionSeconds` rise.
  On SQL Server, `docker compose exec sqlserver /opt/mssql-tools18/bin/sqlcmd
  -C -S localhost -U sa -P Admin-local-1 -Q "BEGIN TRAN; SELECT 1; WAITFOR
  DELAY '00:02:00'; ROLLBACK"` does the same.
- Add your own targets and secrets to `targets.yaml`. `${NAME:-default}`
  is replaced with environment variables.
- Try custom queries under `querySets:` in `targets.yaml`, keyed by target ID
  and then parameter name. They stand in for the parameters under
  `/database-collector/query-sets/<target id>/` (see the main README).
  `local-postgres` has one working query and one that fails on purpose, to
  show the `QueryError` line with its `ErrorType`.

## Clean up

```bash
docker compose --profile collector down -v
```
