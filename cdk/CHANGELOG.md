# TrueMark CDK Library Changelog

## 3.2.0

### Minor Changes

- 52b7e14: Add `useChangeSets` to `CdkPipeline`. Set it to `false` to deploy each stack in a single pipeline action instead of creating a CloudFormation change set and then executing it. The default is `true`, so existing pipelines do not change.

## 3.1.3

### Patch Changes

- 6c9e141: Stop redeclaring `healthCheckGracePeriod` on `StandardApplicationFargateServiceProps` and
  `StandardNetworkFargateServiceProps`. The redeclarations only changed the doc comment, but they made
  the jsii assembly declare the `interface-member-doc-overrides` feature, which
  [Construct Hub](https://constructs.dev) does not accept, so the package was never listed. The
  property is still inherited from `StandardFargateServiceProps`, whose doc now covers both defaults.

## 3.1.2

### Patch Changes

- 3d7fe36: `CdkPipeline` now throws when `packageManager` is `NodePackageManager.YARN` and `commands` is not set.
  Previously it silently ran the npm commands. To use yarn, set `commands`. `NodePackageManager.YARN` is
  deprecated.
  
  The documented default of `packageManager` is corrected to `NodePackageManager.NPM`. The behavior when
  it is unset has not changed.

## 3.1.1

### Patch Changes

- b3a4492: Add npm `keywords` so [Construct Hub](https://constructs.dev) lists the package, and point
  `repository.directory` at `cdk/` so its source link lands on the package instead of the repository root.

## 3.1.0

### Minor Changes

- 5955a50: Require `cdk-monitoring-constructs` 11.0.0.
  
  The `cdk-monitoring-constructs` peer dependency moves from `10.3.1` to `11.0.0`. It is pinned to an exact version, so update `cdk-monitoring-constructs` to `11.0.0` in your project when you upgrade. Version 11 needs `aws-cdk-lib` 2.260.0 or later, which this library already requires.

## 3.0.0

### Major Changes

- 5c457cd: Build `truemark-cdk-lib` with jsii so its constructs can be used from Python, Java and .NET, and add `truemark-cdk-lib-extra` for the TypeScript and JavaScript only pieces.
  
  The npm package now ships a `.jsii` assembly. `pnpm run package` builds the Python, Java and .NET packages with jsii-pacmak; they are not published yet. Go is not offered because `cdk-monitoring-constructs` has no Go module.
  
  jsii restricts what a public API may look like, so this release has breaking changes for TypeScript users.
  
  **Moved to `truemark-cdk-lib-extra`**
  
  - `SingleStackStage` and `WrapperStageProps`: import from `truemark-cdk-lib-extra/aws-cdk`.
  - `StandardTable`, `StandardTableProps`, `StandardTableV2`, `StandardTablePropsV2` and `getGlobalIndexes`: import from `truemark-cdk-lib-extra/aws-dynamodb`.
  
  **Renamed**
  
  - Enum members are now upper case. Their values are unchanged: `AlarmCategory.CRITICAL` / `WARNING`, `DataClassification.EXPORT_RESTRICTED` / `RESTRICTED` / `CONTROLLED` / `PUBLIC`, `RedirectType.PERMANENT` / `TEMPORARY`, `SourceType.CUSTOM` / `HUGO` / `NPM_DIST` / `STATIC`.
  - `getXxx()` methods without arguments became properties:
    - `AlarmsBase.getCriticalAlarms()` / `getWarningAlarms()` → `criticalAlarms` / `warningAlarms` (this applies to `FunctionAlarms`, `TableAlarms` and `QueueAlarms`).
    - `DomainName.getPrefix()` / `getZone()` / `getVpcId()` → `prefix` / `zone` / `vpcId`.
    - `SingleEnvApp.getEnvironmentName()` → `environmentName`, `getEnvironmentNameTitleCase()` → `environmentNameTitleCase`.
    - `ParameterReader.getStringValue()` → `stringValue`.
    - `WebAclBuilder.getRuleGroupsMode()` → `ruleGroupsMode`, `WebAclRuleBuilder.getPriority()` → `rulePriority`.
    - `DistributionBuilder.getOrigins()` / `getBehaviorPaths()` → `origins` / `behaviorPaths`, `BehaviorBuilder.getOrigin()` → `origin`.
  - `DistributionBuilder.build()` and `BehaviorBuilder.build()` → `buildDistributionProps()`, and `WebAclBuilder.build()` → `buildWebAclProps()`.
  - Static `DomainName.createCertificate(scope, id, domainNames)` → `DomainName.createCertificateForDomains(...)`. The instance method `createCertificate(scope, opts)` is unchanged.
  - `ExtendedRecordTarget.fromAlias(target, evaluateTargetHealth)` → `ExtendedRecordTarget.fromAliasTarget(...)`.
  - `Collection.registerIndex()` → `_registerIndex()`. It is internal.
  
  **Changed signatures and types**
  
  - `ExtendedStack.exportAndOutputParameter()` returns `{parameter, output}` (`ExportedParameter`) instead of a `[StringParameter, CfnOutput]` tuple.
  - `ShellHelper` version methods return `undefined` instead of `null` when the command is not found.
  - `ExtendedApp.account` and `ExtendedApp.region` are typed `string | undefined` to match `Stage`. They are still always set.
  - `CollectionGroup.generation` and `standbyReplicas` are typed as optional to match `ICollectionGroup`. They are still always set.
  - `BundledFunctionProps.isLocalBundlingSupported: () => boolean` is replaced by `localBundlingSupport: ILocalBundlingSupport`, an object with an `isLocalBundlingSupported()` method.
  - `QwikFunctionEdgeProps.configureBehaviors: (context) => void` is replaced by `additionalBehaviors: IQwikFunctionEdgeBehaviors`, an object with a `configureBehaviors(context)` method.
  - `StandardFargateCluster.resolveExecuteCommandConfiguration(scope, props, logGroup?)`: `logGroup` moved to the end.
  - `MetricAlarmBase`, `AlarmsBase` and `AlarmsOptions` are no longer generic. Subclasses of `MetricAlarmBase` receive `MetricAlarmBaseProps` in `createMetric` and `createAlarm`. `criticalAlarmOptions` and `warningAlarmOptions` are declared on `FunctionAlarmsOptions`, `TableAlarmsOptions` and `QueueAlarmsOptions`. The protected `AlarmsBase.props` and `AlarmsBase.toRecord()` are gone.
  - `AlarmHelper.toRecord()` is replaced by the `toAlarmRecord()` function. It and `AlarmFacadeSet` are TypeScript only.
  - `aws-patterns-workspaces` no longer re-exports `aws-workspaces`. Import `AwsWorkspaces` and related types from `truemark-cdk-lib/aws-workspaces`.
  - `BatchWriteItemProps.items` is typed `Record<string, any>`. The `BatchWriteItemRequestItems` type is still exported and still assignable to it.
  - `Collection.addIndex()` takes the new `CollectionIndexOptions`, and `CollectionIndexProps.indexSchema` objects are typed `Record<string, any>`.
  - `BucketDeploymentConfig.source` is typed `string | ISource | (string | ISource)[]`.
  - `StandardApplicationFargateServiceProps.scaleOnTargetResponseTime` uses the new `ScaleOnTargetResponseTimeOptions`.
  - `AlarmFacadeProps`, `FunctionLogOptions` and `AutoBackupProps` properties are now `readonly`.
  
  **Added**
  
  - `FunctionLogOptions`, `FunctionLogConfig`, `CustomResourceLogOptions` and the OpenTelemetry types are exported from `aws-lambda`.
  - `aws_patterns_autobackup` is exported from the package root.

## 2.7.0
### Minor Changes

- 6abce66: - aws-cloudwatch: `ExtendedAlarm` now sends `okActions` to the alarm's OK actions and
    `insufficientDataActions` to its insufficient-data actions. Both were added to the alarm
    actions, so they fired when the alarm went into ALARM and never on OK or INSUFFICIENT_DATA.
    This also applies to `EstimatedChargesAlarm`, which passes its props to `ExtendedAlarm`.
    Behaviour change on deploy for any alarm built with `okActions` or
    `insufficientDataActions`: CloudFormation moves those ARNs from `AlarmActions` to
    `OKActions` / `InsufficientDataActions` in place (no replacement), so those targets stop
    receiving ALARM notifications and start receiving the ones they were meant for. Alarms
    built only with `alarmActions` or the `*Topics` props are unchanged.
  - aws-sqs: `StandardQueue` takes an optional `contentBasedDeduplication`, for FIFO queues
    whose producers do not send a deduplication ID. It is applied to the queue, not its dead
    letter queue, and the constructor throws unless `fifo: true` is also set. Consumers
    setting it through a `CfnQueue` escape hatch can drop the escape hatch; the template is
    the same.
  - aws-sqs: a `StandardQueue` with a dead letter queue carries two alarms on the dead letter
    queue's visible messages: the `StandardDeadLetterQueue` alarm (>= 1 over one 5-minute
    period, unnamed, no actions) and the `QueueAlarms` critical alarm
    (`<prefix>-DLQ-Queue-Message-Count-Max-Critical`, set by
    `criticalAlarmOptions.deadLetterQueueMaxSize`, sent to the `criticalAlarmOptions` topics
    and actions). The new `createDeadLetterQueueAlarm: false` keeps only the `QueueAlarms`
    one. The default is unchanged (both alarms); opting in deletes the dead letter queue's own
    alarm (logical ID `<id>DlqAlarm…`) and nothing else. The remaining alarm goes to ALARM
    after 15 minutes by default rather than 5. If you also set `createAlarms: false`, nothing
    alarms on the dead letter queue; `criticalAlarmOptions.deadLetterQueueMaxSize: -1` removes
    only the critical depth alarm and leaves any other dead letter queue alarms you configured.
  - aws-sqs: the `QueueAlarms` alarms on a dead letter queue (`deadLetterQueueMaxSize`,
    `deadLetterQueueMaxAgeInSeconds` and `deadLetterQueueMaxIncoming`) now treat missing data
    as not breaching. SQS stops publishing metrics for idle queues, so these alarms could go
    to INSUFFICIENT_DATA instead of OK. Behaviour change on deploy for every `StandardQueue`
    and `ExtendedQueue` with a dead letter queue and alarms enabled: `TreatMissingData`
    changes from `missing` to `notBreaching` in place (no replacement).
  - aws-monitoring: `treatMissingDataOverride` on `AlarmFacade`, `AlarmFacadeSet` and
    `AlarmHelper.toRecord` is now applied. It was accepted but ignored.
  - aws-sqs: `StandardDeadLetterQueue` takes an optional `createAlarm` (default `true`).
    With `createAlarm: false` it creates no alarm and reading `alarm` throws. `alarm` is
    still typed `Alarm`.

## 2.6.0
### Minor Changes

- d8f1392: Add AWS Config constructs in `truemark-cdk-lib/aws-config` (#466).
  
  - **`ConformancePack` and `OrganizationConformancePack`** deploy a conformance pack to one account
    or across an AWS Organization. Set `packName` to one of 15 bundled AWS Labs templates, including
    HIPAA, PCI DSS 4.0, NIST, CIS, CMMC 2.0 and FedRAMP, or provide your own with `templateBody` or
    `templateS3Uri`. Bundled templates are pinned, so their rules change only when you upgrade the
    library. FedRAMP High is two packs, `fedramp-high-part1` and `fedramp-high-part2`; deploy both.
  - **`ConfigRecorder` and `DeliveryChannel`** turn on AWS Config recording in an account and region.
    The recorder creates its IAM role unless you pass one. Pass `recorder.role` to the channel to grant
    it access to the delivery bucket.

## 2.5.0
### Minor Changes

- c317cb3: Add patterns for Qwik applications, single page applications, GraphQL APIs and browser uploads (#416).
  
  - **New `aws-patterns-qwik`**: `QwikFunction` runs a Qwik application on Lambda with a bucket for its static content, and `QwikFunctionEdge` puts CloudFront in front of it. Deploy the function to several regions and each request goes to the nearest one.
  - **New `aws-patterns-spa`**: `SpaBucket` uploads a built single page application and `SpaEdge` serves it, with an optional second region to fall back to and an optional `/auth/*` origin.
  - **New `aws-patterns-graph`**: `GraphEdge` puts CloudFront in front of a GraphQL API deployed to one or more regions.
  - **New `aws-patterns-upload`**: `UploadBucket` takes presigned POST uploads from a browser and `UploadEdge` serves the files.
  - **`aws-cloudfront`** gains `BestOriginFunction`, a Lambda@Edge function that picks the nearest origin from latency CNAMEs, `ForwardedHostFunction` and `StandardSecurityHeadersPolicy`.
  - **`aws-dynamodb`** gains `LocalStreamArn`, which looks up the stream ARN of a global table's replica in the stack's own region.
  - **`BucketDeploymentConfig`** gains `contentType`, and `deploy` on `ExtendedBucket`, `CloudFrontBucketV2` and `WebsiteBucket` now returns the deployments it creates. A subclass that overrides `deploy` must return them too.
  - **`RedirectFunction` keeps the query string** when it redirects. It used to drop it, so `www.example.com/a?b=c` went to `example.com/a`. This changes every existing distribution that uses it, including through `DomainRedirect`.
  - The documentation for `BucketDeploymentConfig.prune` said the default is `false`. It has always been `true`, and now says so.

## 2.4.0
### Minor Changes

- 0892ef0: Add `WebAclBuilder` and `WebAclRuleBuilder` to `aws-wafv2` for building WAFv2 web ACLs with a fluent API (#435).
  
  - **`WebAclBuilder` starts with no rules.** Add AWS managed rule groups with methods such as `addCommonRuleSet()`, and your own rules with `rule(name)`.
  - **`withBaselineRules()`** adds four AWS managed rule groups, a per-IP rate limit and a geo match. All of them only count until you change them. A login rate limit is added only when you pass `loginRateLimit`, and it blocks by default.
  - **`managedRuleGroupsMode('active')`** enforces every rule group in the web ACL, except rules that set their own override.
  - **Priorities are assigned in the order rules are added**, around any you set with `priority()`. Duplicate priorities and rule names fail at synth.
  - **Logging to CloudWatch Logs is on by default.** The log group is retained unless you set `logRemovalPolicy()`. Turn logging off with `enableLogging(false)`.

## 2.3.0
### Minor Changes

- bf02e46: Create Route53 records for the additional `domainNames` of `StandardApplicationFargateService` (#3).
  
  - **`domainNames` now get DNS records.** When `domainZone` is set, an alias A record is created for each name inside that zone. Before this, only `domainName` got one. Names outside `domainZone` are skipped and need their own records.
  - **Check existing services before upgrading.** If you already create records for `domainNames` yourself, the deployment fails because the records exist. Remove yours first, or set `skipCreateRoute53Records: true` and manage every record yourself, including the one for `domainName`.
  - **New `domainRecords` property** exposes the created `DomainName` and `ARecord` objects, keyed by domain name.
  - **`NetworkParameters.publicSubnetIds`** returns the public subnet IDs it was created with. It returned the private subnet IDs. The SSM parameters were always correct.

## 2.2.2
### Patch Changes

- 72ee85d: Build with TypeScript 7.1. There is no change to the public API or type declarations.
  
  - The compiled JavaScript in `truemark-cdk-lib` now uses TypeScript's ES module interop helpers
    for namespace imports, which TypeScript turns on by default.
  - The AutoAlarm, AutoLog and AutoState CDK apps run with `tsx` instead of `ts-node`, which does
    not support TypeScript 7. `ts-node` is no longer a dependency of any package.

## 2.2.1
### Patch Changes

- b32f339: Fix `StandardDeadLetterQueue` alarms getting stuck in `ALARM` after the queue is emptied.
  
  - **The alarm now treats missing data as not breaching** instead of ignoring it. SQS stops
    publishing metrics for idle queues, so an alarm could hold its last state indefinitely. It now
    returns to `OK` when the metric stops.
  - **Existing deployments** will see `TreatMissingData` change from `ignore` to `notBreaching` on the
    alarm of every `StandardDeadLetterQueue`, including those created by `StandardQueue`. The alarm is
    updated in place and no code change is needed.

## 2.2.0
### Minor Changes

- 4b10555: Global secondary indexes on `ExtendedTable`, `ExtendedTableV2`, `StandardTable` and
  `StandardTableV2` now get throttle alarms and are no longer added to dashboards by default.
  
  **Behavior change — indexes leave the dashboards.** Each monitored index used to add four
  widgets to every dashboard it was on. CloudWatch rejects a dashboard with more than 500 widgets
  (`"/widgets" Should NOT have more than 500 items`), so a stack with many tables and indexes
  failed to deploy once `ExtendedTableV2` began monitoring indexes in 1.32.0. On upgrade the index
  widgets are removed from existing dashboards; the table's own widgets stay. Set the new
  `addGlobalSecondaryIndexesToDashboards: true` on a table to keep them:
  
  ```ts
  new StandardTableV2(this, 'Core', {
    globalSecondaryIndexes: 5,
    addGlobalSecondaryIndexesToDashboards: true,
  });
  ```
  
  **Behavior change — two new alarms per index.** Every index now gets a read-throttle and a
  write-throttle alarm, named `<prefix>-<table>-<index name>-<hash>-Read-Throttled-Events-Critical`
  (and `-Write-`), where `<table>` is whatever the table's own alarms use: its explicit `tableName`
  when it has one, otherwise its construct id. `<hash>` is eight hex characters derived from the
  table's construct path and the index name; it keeps index `Gs1` on a table named `Orders` from
  colliding with the alarms of a table named `Orders-Gs1`, and changes only if the table moves in
  the construct tree. When the whole name would pass CloudWatch's 255-character limit, the table
  and index names in it are cut to fit and the hash keeps the cut names distinct.
  A `MonitoringFacade` whose alarm name prefix is longer than 212 characters leaves no room for an
  index alarm name at all, and synthesis fails with an error saying how much to shorten it by.
  An index whose name is a token (a `CfnParameter` or an imported value) gets alarms named
  `<prefix>-<table>-<hash>-…`, without the index name.
  They use the table's existing `maxReadThrottledEventsCount` and
  `maxWriteThrottledEventsCount` thresholds — critical at more than 0 by default — and the same
  notification topics and actions as the table's alarms. Expect two additional
  `AWS::CloudWatch::Alarm` resources per index on the next deploy, which counts toward the
  500-resource limit of a stack. `createAlarms: false` still turns off all monitoring for a table,
  its indexes included.
  
  `StandardTableProps` now extends `TableAlarmsOptions`, so `StandardTable` accepts
  `addGlobalSecondaryIndexesToDashboards` along with the other alarm options (`createAlarms`,
  `criticalAlarmOptions`, `warningAlarmOptions`, the `addTo*Dashboard` flags), as `StandardTableV2`
  already did. Previously these were rejected by the type even though the constructor passed them
  through.
  
  Also fixed: `StandardTable` registered each index for monitoring twice, which duplicated its
  dashboard widgets.

## 2.1.0
### Minor Changes

- b35862c: Add `ExtendedVpc` to `aws-vpc` and rebuild `StandardNetwork` on it.
  
  - **New `ExtendedVpc` construct** — an extension of `aws-cdk-lib`'s `Vpc` for VPCs whose subnet
    layout is your own, rather than the multi-tier one `StandardNetwork` prescribes. It adds
    `subnetGroupTags` (tags applied to every subnet in a named group, e.g. load balancer discovery
    tags for EKS, rejecting a group name the VPC does not have), `createS3Endpoint` and
    `createDynamoDbEndpoint` (gateway endpoints attached to all non-public subnet groups by
    default, or to `gatewayEndpointSubnets` when given), and the `subnetGroupNames`,
    `hasSubnetGroup()` and `subnetGroupIds()` helpers — the last returning `undefined` for a
    missing group where `selectSubnets` throws. Both endpoints are off by default and exposed as
    `s3GatewayEndpoint` and `dynamoDbGatewayEndpoint`.
  - **`StandardNetwork` now builds its VPC with `ExtendedVpc`** and keeps its own opinions: the
    terraform-style subnet sizing, address space validation, CloudFormation outputs and SSM
    parameters. Its `vpc` property is typed `ExtendedVpc` instead of `Vpc`, which is additive —
    `ExtendedVpc` extends `Vpc`, so existing code reading `network.vpc` keeps working.
  
  No change to what `StandardNetwork` synthesizes: construct IDs are unchanged and rendered
  templates were diffed as identical across the default layout, single and multi NAT, the NAT
  instance, IPv6 dual-stack, per-group subnet tags, redshift, and endpoints disabled.

## 2.0.0
### Major Changes

- 7a5a5ba: Upgrade to the latest stable AWS CDK and move Lambdas to Node.js 24.
  
  **Breaking — `ExtendedNodejsFunction` now defaults to `Runtime.NODEJS_24_X`** (previously
  `Runtime.NODEJS_22_X`). `nodejs24.x` removes callback-based handlers along with
  `context.succeed`, `context.fail`, `context.done` and
  `context.callbackWaitsForEmptyEventLoop`. A function whose handler still uses a callback
  signature or those APIs will therefore break on its next deploy without any change of its own.
  Migrate those handlers to `async`, or pin `runtime: Runtime.NODEJS_22_X` to keep the previous
  behaviour. Handlers that are already `async` need no change.
  
  **Breaking — the default OpenTelemetry collector layer pin moves from `:1` to `:6`.** This
  only affects functions with `otel.enabled`; consumers setting `otel.layerVersionArn` are
  unaffected.
  
  Other changes:
  
  - `aws-cdk-lib` moves to `^2.272.0`, `constructs` to `^10.8.1`, the CDK alpha modules to
    `^2.272.0-alpha.0`, and `cdk-monitoring-constructs` to `10.3.1`.
  - The internal custom-resource functions behind `KnowledgeBaseCollectionIndex` and
    `PriorityAllocator` move from `Runtime.NODEJS_20_X` to `Runtime.NODEJS_24_X`. Both
    handlers are `async`, so they are unaffected by the Node 24 handler changes.
  - `StandardQueue` implements `metricApproximateNumberOfMessagesOutstanding`, the metric
    `IQueue` gained in `aws-cdk-lib` 2.272.0.
  - The library's TypeScript `target` moves from `ES2018` to `ES2022`.

## 1.35.1
### Patch Changes

- 97cdfb4: Disable pnpm's `minimumReleaseAge` publish cooldown for the `CdkPipeline` synth build (`PNPM_CONFIG_MINIMUM_RELEASE_AGE=0`). pnpm 11 defaults this to a one-day cooldown, which breaks aws-cdk-lib `NodejsFunction` bundling: that runs an isolated `pnpm install` over a copy of the workspace lockfile without the workspace's `minimumReleaseAgeExclude`, so a freshly published dependency fails the check.
  
  The default pnpm synth commands now run `pnpm exec cdk synth` instead of `pnpx cdk synth`, so the synth uses the project's lockfile-installed `aws-cdk` CLI rather than downloading the latest `cdk` package from the registry on every build. Projects using the default pnpm commands must list `aws-cdk` as a dependency.
  
  With that change the workspace install (`--frozen-lockfile`) and the CDK CLI resolve no new versions. `NodejsFunction` bundling still can: its isolated install passes `--no-prefer-frozen-lockfile` over a generated `package.json`, so it may resolve versions outside the reviewed lockfile (within the declared ranges), and with this change it does so without the cooldown. Custom `commands` that resolve packages outside the lockfile (e.g. `pnpm dlx`) also run without the cooldown. Pin bundled `nodeModules` to exact versions where that matters.

## 1.35.0
### Minor Changes

- 1abad6c: Give the S3 and DynamoDB VPC gateway endpoints created by `StandardNetwork` their own
  `Name` tags, `<name>-s3` and `<name>-dynamodb`, so the two are distinguishable in the
  console and in tag-based queries.
  
  Both endpoints previously inherited the VPC's `Name` tag, so they were each labeled
  `<name>`. This changes those existing tag values rather than adding a tag where none
  was present: anything keyed on `Name = <name>` for these two endpoints — cost
  allocation, resource groups, tag-condition IAM policies — will need updating. The
  endpoints' logical IDs are unchanged, so CloudFormation applies this as an in-place
  tag update with no resource replacement.

## 1.34.0
### Minor Changes

- 2e56f11: Add OpenSearch Serverless collection and collection group constructs with NextGen scale-to-zero support, shared group references, encryption and network configuration, access grants, and optional index provisioning. Validate generation-specific configuration and order index creation after data access policies.
  
  Upgrade aws-cdk-lib to 2.260.0 for NextGen collection group support. This raises the
  peer floor to 2.260.0, which also changes the runtime CDK picks for its internal
  LogRetention helper function from `nodejs22.x` to `nodejs24.x` — visible in the
  StandardPostgresAuroraServerlessCluster snapshots. That runtime is chosen by
  aws-cdk-lib itself (`determineLatestNodeRuntimeName`) and synthesized as a literal
  with no per-region CloudFormation mapping, so any stack that sets
  `cloudwatchLogsRetention` gets `nodejs24.x` in every region it deploys to.

## 1.33.0
### Minor Changes

- e354108: aws-lambda: `FunctionAlarms` takes an optional `isIterator` prop, marking a function as a
  stream consumer (e.g. a DynamoDB or Kinesis stream). It is forwarded to
  cdk-monitoring-constructs, where it controls the iterator-age dashboard widget and gates
  `maxIteratorAge` alarms. Unset keeps today's behaviour: the prop is passed through
  undefined, so the cdk-monitoring-constructs default of `true` still applies and existing
  `maxIteratorAge` alarms and dashboards are unchanged. Pass `isIterator: false` on a
  non-stream function to drop the iterator-age widget.

## 1.32.0
### Minor Changes

- 952790d: - aws-sqs: `StandardQueue` implements `metricApproximateNumberOfMessagesOutstanding`, which
    `IQueue` gained in newer aws-cdk-lib releases. Consumers on those releases no longer get
    TS2420 from `standard-queue.d.ts` or TS2741 when passing a `StandardQueue` as an `IQueue`.
    No template change.
  - aws-sqs: `StandardQueue` takes an optional `enforceSSL` prop, applied to the queue and its
    dead letter queue. Unset keeps today's behaviour: not enforced on the queue, enforced on the
    dead letter queue.
  - aws-wafv2: `CloudFrontSecurityBaselineWebAcl` and `RegionalSecurityBaselineWebAcl` import
    `Construct` from `constructs` instead of `constructs/lib/construct`, which does not resolve
    under `moduleResolution: NodeNext` with constructs 10.8 or later.
  - aws-wafv2: both baselines send logs to the log group ARN without the trailing `:*`, the
    format AWS WAF documents. On deploy the existing `AWS::WAFv2::LoggingConfiguration` is
    updated in place; nothing is replaced.
  - aws-wafv2: both baselines take an optional `logRemovalPolicy` for the WAF log group. Unset
    keeps today's behaviour (retained). Pass `RemovalPolicy.DESTROY` where the stack is torn
    down and redeployed: the group's name is fixed, so a retained group blocks the next deploy
    until it is deleted by hand.
  - aws-cloudfront: `apiDefaults()` takes an optional second list of headers that go to the
    origin request policy only, for headers a cache policy rejects such as
    `CloudFront-Viewer-Address`. Existing calls produce the same policies.
  - aws-ssm: `ParameterReader`, used by `ParameterStore.read` across regions, grants
    `ssm:GetParameter` on the parameter's ARN in the target region instead of `*`. The stack's
    shared `AwsCustomResource` provider function logs to a new log group with 3 days'
    retention, one per stack, unless a custom resource created before it already set one. On
    deploy the stack gains that log group and the function's logging configuration is updated
    in place. The function's previous `/aws/lambda/<function>` group, created by Lambda or,
    under `@aws-cdk/aws-lambda:useCdkManagedLogGroup`, by CDK with a retain policy, is left
    behind and can be deleted.
  - aws-dynamodb: `ExtendedTableV2` (and so `StandardTableV2`) now sets `tableAlarms`, which was
    always `undefined`, and adds every global secondary index, whether passed in
    `globalSecondaryIndexes` or added later, to the monitoring dashboards when the stack creates
    them. No alarms are added.

## 1.31.0
### Minor Changes

- a866bd7: Add NAT instance and IPv6 support to `aws-vpc` (#483).
  
  - **New `NatInstance` construct** — a self-managed, ASG-backed NAT instance with a dedicated
    ENI, offered as a lower-cost alternative to a managed NAT Gateway. Defaults to ARM64 on
    `t4g.micro` (`t3a.micro` on X86_64), with optional spot instances (`useSpotInstance`),
    a custom `imageId`, extra cloud-init files/commands (`additionalWriteFiles`,
    `additionalRunCmds`), and a configurable `ssmPolicyArn`. Exported from `aws-vpc`.
  - **`NatType` gains `'natInstance'`** — `StandardNetwork` provisions a `NatInstance` and points
    the private subnet route tables at its ENI when selected. Requires at least one public subnet
    and one private subnet; both are validated.
  - **New `enableIpv6` prop on `StandardNetwork`** — associates an Amazon-provided IPv6 CIDR and
    configures the VPC for dual-stack (`ec2.IpProtocol.DUAL_STACK`). IPv6-only mode is not yet
    supported.
  - **Migration note for older versions:** `StandardNetwork` defaults to 3 availability zones
    (already the default in `1.29.0`). Consumers upgrading from a version that defaulted to 2
    may get new per-AZ resources **and replacements of existing subnets**: adding a third private
    subnet shifts sequential CIDR allocations in the public and later subnet groups.
    Set `azCount: 2` before upgrading to retain the two-AZ setting; otherwise review `cdk diff`
    and plan the subnet/resource migration.

## 1.30.0
### Minor Changes

- 937eab0: aws-securitylake: `StandardSecurityLake` now supports a `subscribers` prop
  that creates `AWS::SecurityLake::Subscriber` (access type `S3`) plus
  `AWS::SecurityLake::SubscriberNotification` resources. SQS notification is
  the default; HTTPS notification is supported via `httpsNotificationEndpoint`.
  Exposed as `SecurityLakeSubscriberProps` / `SecurityLakeSubscriberSourceProps`
  with `subscribers` and `subscriberNotifications` arrays on the construct for
  downstream wiring.

## 1.29.0

### Minor Changes

- d1d05fd: aws-securitylake: add StandardSecurityLake construct that wraps the Security Lake L1 constructs to stand up a data lake. Supports an optional `createLakeFormationServiceLinkedRole` flag to provision the `AWSServiceRoleForLakeFormationDataAccess` SLR required by Security Lake.

## 1.28.2

### Patch Changes

- 0e52ce7: AutoBackup selection roles now carry `AWSBackupServiceRolePolicyForS3Backup`, so S3 buckets tagged with `backup:policy` are backed up instead of failing with a permission error. Buckets must still have versioning enabled for AWS Backup to protect them.

## 1.28.1

### Patch Changes

- 4df3a8b: Remove `@aws-sdk/credential-provider-node` peer dependency. The bedrock knowledge base collection index handler now relies on the OpenSearch signer's default credential lookup, which uses the module provided by the Lambda runtime.

## 1.28.0

### Minor Changes

- 02f8085: Add an exported `getGlobalIndexes` helper to `aws-dynamodb` for generating global secondary index names (`Gs1`, `Gs2`, …).

## 1.27.0

### Minor Changes

- cf9923c: Add aws-rds module and implement StandardPostgresAuroraServerlessCluster (Aurora Serverless v2 PostgreSQL).

## 1.26.0
### Minor Changes

- 6644d4d: Add AWS WorkSpaces constructs and supporting modules: `aws_workspaces`, `aws_patterns_workspaces`, `aws_directory_service` (Managed AD, Simple AD, directory groups), and SSM helpers `aws_ssm_activation` (hybrid activations) and `aws_ssm_patch` (patch baselines and run-shell-script associations).

## 1.25.1
### Patch Changes

- fbe9289: Loosen the `aws-cdk-lib` (`^2.256.0`) and `aws-cdk` (`^2.1124.0`) catalog dependencies to caret ranges so consumers can resolve compatible newer 2.x releases

## 1.25.0
### Minor Changes

- 7c5cfe2: Fixed CloudFrontBucketV2 ignoring the bucketName prop. Stacks that set bucketName previously had it silently ignored and an auto-generated name was used. The value now takes effect, so on the next deployment CloudFormation will replace the bucket to apply the new name (the old bucket is retained or deleted per its removal policy, and any existing objects must be migrated).

## 1.24.0
### Minor Changes

- ef6b750: Add StandardNetwork VPC construct with a `none | single | multi` NatType string union

## 1.23.1
### Patch Changes

- a1f7628: Fixed log group conflicts

## 1.23.0
### Minor Changes

- 419ecdd: Updated dependencies, replaced eslint and refactored code for updates

## 1.22.15
### Patch Changes

- bd7e93c: Updated redirect function to handle www redirection

## 1.22.14
### Patch Changes

- 1bba7dc: Fixed issues with gitPushFilter

## 1.22.13
### Patch Changes

- f182ce5: Added AutoBackup construct

## 1.22.12
### Patch Changes

- 3e1c604: Added FunctionLogOptions to StandardPythonFunction
- 7b4b8d3: Updated default python runtime to 3_14

## 1.22.11
### Patch Changes

- ce36da7: Set enableDockerBuildxOnAssetPublish to false when computeType is lambda.

## 1.22.10
### Patch Changes

- f5612d4: Updated cache paths in CdkPipeline

## 1.22.9
### Patch Changes

- 194db9b: Disabled docker when compute type is lambda

## 1.22.8
### Patch Changes

- c4b62e4: Set buildEnvironment for synth in CdkPipeline to allow for lambda usage

## 1.22.7
### Patch Changes

- 342ace9: Fixed privileged setting in CdkPipeline

## 1.22.6
### Patch Changes

- d2230d6: Fixed logic with privileged mode

## 1.22.5
### Patch Changes

- 0619bc4: Set privileged mode to false when compute type is lambda

## 1.22.4
### Patch Changes

- 78ed4ec: Added restartExecutionOnUpdate to CdkPipeline

## 1.22.3
### Patch Changes

- b8f6d52: Replaced triggers with gitPushFilter

## 1.22.2
### Patch Changes

- 14c817f: Added new runtime versions for CdkPipeline

## 1.22.1
### Patch Changes

- c49b7e3: Added tiggers to CodePipeline

## 1.22.0
### Minor Changes

- 5abe56d: Add automatic ALB listener rule priority allocation for StandardApplicationFargateService. Add new construct for ECS Run Tasks StandardFargateRunTask.

## 1.21.8
### Patch Changes

- 6e08dea: Added standard-fargate-runtask

## 1.21.7
### Patch Changes

- 3fcc8aa: Added typesVersions

## 1.21.6
### Patch Changes

- 8891a3e: Fixed module exports

## 1.21.5
### Patch Changes

- 338cf4e: Fixed main and types

## 1.21.4
### Patch Changes

- 10648a2: Added deliveryDelay to StandardQueue

## 1.21.3
### Patch Changes

- cc53d96: Improved regular expression in isPascalCase
- e3e7cc4: Improved regex on isCamelCase

## 1.21.2
### Patch Changes

- 3f5248e: Added cors support to WebsiteBucket

## 1.21.1
### Patch Changes

- 6f95456: Added include to BucketDeploymentConfig
- a412028: Added @changesets/cli and changed to new publishing workflow
