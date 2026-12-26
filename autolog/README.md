# AutoLog

AWS CDK deployed stack that allows you to manipulate and ship AWS CloudWatch logs through tags.

## Installation

AutoLog lives in the `autolog/` directory of the truemark/public monorepo.

1. Install Node version 22+. The use of nvm is recommended. See https://github.com/nvm-sh/nvm
2. Clone the repository and install dependencies (pnpm 10+, see `packageManager` in the repository root `package.json`):
    ```bash
    git clone https://github.com/truemark/public.git
    cd public
    pnpm install
    ```
3. Set the AWS_REGION environment variable and credentials in your terminal or alternatively use AWS_PROFILE.
4. Build the project. This builds the shared `truemark-cdk-lib` library and both AutoLog packages:
    ```bash
    pnpm -r build
    ```
5. Run a diff
    ```bash
    cd autolog/cdk && cdk diff AutoLog
    ```
6. Deploy the stack
    ```bash
    cd autolog/cdk && cdk deploy AutoLog
    ```


## Supported Tags

### CloudWatch LogGroup Tags

| Tag                       | Description                                                                               |
|---------------------------|---------------------------------------------------------------------------------------------|
| autolog:dest              | The destination logs will be written to                                                   |
| autolog:disabled          | If set to true, AutoLog removes the `autolog:dest` subscription filter. It does not affect `autolog:securitylake` |
| autolog:securitylake      | If set to true, ships this log group's events to Security Lake (see below)                |
| autolog:securitylakeclass | The OCSF event class to map events into. Only read when autolog:securitylake=true         |

`autolog:dest` and `autolog:securitylake` are independent — a log group can
have either, both, or neither configured, and each is created/torn down on
its own regardless of the other's state. In particular `autolog:disabled=true`
only stops `autolog:dest`; to stop Security Lake shipping, remove
`autolog:securitylake` or set it to `false`.

The following destination patterns are supported for `autolog:dest`

| Destination                  | Description                                                                                                                                                      |
|------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| {{bucketName}}/{{indexName}} | Logs will be written to an s3 bucket managed by [overwatch](https://github.com/truemark/overwatch) using the path /autolog/{{indexName}}/{{account}}/{{region}}/ |

### Shipping to Amazon Security Lake

Setting `autolog:securitylake=true` on a log group maps its events to
[OCSF](https://schema.ocsf.io/) and writes them, converted to Parquet, to a
staging S3 bucket (`SecurityLakeStagingBucket`) partitioned
`region=/accountId=/eventDay=` — the layout a Security Lake custom source
expects. `autolog:securitylakeclass` picks which OCSF event class to map
into; if omitted it defaults to `APPLICATION_LIFECYCLE`. Currently supported
classes:

| Class                  | OCSF class_uid | Best fit for                                              |
|------------------------|-----------------|------------------------------------------------------------|
| APPLICATION_LIFECYCLE  | 6002            | Generic application log lines (the default)               |

An unrecognized `autolog:securitylakeclass` value falls back to the default
and logs an error rather than failing the whole tag event.

**This is a v1, single-account implementation.** Events land in the staging
bucket; there is no cross-account shipper yet to copy them into a real
Security Lake custom source (that requires registering the custom source in
the Security Lake delegated administrator account — e.g. where `autosoc`
runs — and assuming a cross-account IAM role Security Lake creates for the
purpose). Until that shipper exists, a lifecycle rule expires staging
objects after 30 days so storage doesn't grow unbounded.

CloudWatch Logs batches too large to transform within Lambda's 6 MB response
limit are split and put back on the delivery stream. Records that cannot be
transformed are written under `ext/{class}/errors/` in the staging bucket.

The mapping is intentionally minimal — the required OCSF base fields plus
each class's required objects, not an exhaustive implementation of every
optional OCSF attribute. See `handlers/src/ocsf/ocsf-mapper.mts`.

#### How to start ingesting a log group

1. **Tag the log group.** `AutoLog` reacts to a tag *change* event, so the tag
   must actually be added or updated — tagging with the same value twice
   doesn't re-trigger anything.
    ```bash
    aws logs tag-log-group \
      --log-group-name /aws/lambda/my-app \
      --tags autolog:securitylake=true
    ```
   Events use the default class (`APPLICATION_LIFECYCLE`) unless
   `autolog:securitylakeclass` is also set.

2. **Confirm the subscription filter was created** (`MainFunction` creates it
   within a few seconds of the tag event; the first call for a brand-new
   class also waits for a fresh Firehose delivery stream to go `ACTIVE`,
   which can take a minute or two):
    ```bash
    aws logs describe-subscription-filters \
      --log-group-name /aws/lambda/my-app \
      --query 'subscriptionFilters[?filterName==`AutoLogSecurityLake`]'
    ```

3. **Find the delivery stream** it was pointed at. The name is
   `AutoLogSL-{class}`, where `{class}` is the lowercased OCSF class (e.g.
   `application_lifecycle`). Every log group of the same class shares it:
    ```bash
    aws firehose list-delivery-streams \
      --query 'DeliveryStreamNames[?starts_with(@, `AutoLogSL-`)]'
    ```

4. **Check for Parquet objects landing in the staging bucket**, under the
   prefix for the class:
    ```bash
    aws s3 ls "s3://$(aws cloudformation describe-stacks --stack-name AutoLog \
      --query "Stacks[0].Outputs[?OutputKey=='SecurityLakeStagingBucketName'].OutputValue" \
      --output text)/ext/application_lifecycle/" --recursive
    ```
   Buffering is 128 MB / 60 seconds (whichever comes first), so expect up to
   a minute before the first object appears after the log group actually
   produces events.

5. **Query the Parquet data directly with Athena**, using the Glue database
   AutoLog manages (`autolog_security_lake`) and the table matching your
   class (`application_lifecycle`). These tables use
   [partition projection](https://docs.aws.amazon.com/athena/latest/ug/partition-projection-supported-types.html)
   rather than a crawler, so **`accountid` must always be filtered with an
   exact `=` match** (its `injected` projection type requires this — the
   query fails otherwise) — `eventday` is optional but, if filtered, needs
   `yyyyMMdd` format within the last 30 days (matching the staging bucket's
   lifecycle expiration):
    ```sql
    SELECT time, message, unmapped.log_group
    FROM autolog_security_lake.application_lifecycle
    WHERE accountid = '<your-account-id>'
    ORDER BY time DESC
    LIMIT 20;
    ```
   You'll need an Athena query-results location configured in your account
   for this — AutoLog's own staging bucket isn't set up as one.

6. **To stop ingesting**, either remove the `autolog:securitylake` tag or set
   it to anything other than `true` — the subscription filter is torn down
   on the next tag change, same as `autolog:dest`. The delivery stream,
   staging bucket contents, and Glue table are left in place (they're
   account-wide infrastructure, not scoped to one log group) — only the
   30-day lifecycle rule cleans up the actual objects.

