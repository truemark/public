---
'truemark-cdk-lib': minor
---

Global secondary indexes on `ExtendedTable`, `ExtendedTableV2`, `StandardTable` and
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
