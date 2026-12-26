---
'truemark-cdk-lib': patch
---

Fix `StandardDeadLetterQueue` alarms getting stuck in `ALARM` after the queue is emptied.

- **The alarm now treats missing data as not breaching** instead of ignoring it. SQS stops
  publishing metrics for idle queues, so an alarm could hold its last state indefinitely. It now
  returns to `OK` when the metric stops.
- **Existing deployments** will see `TreatMissingData` change from `ignore` to `notBreaching` on the
  alarm of every `StandardDeadLetterQueue`, including those created by `StandardQueue`. The alarm is
  updated in place and no code change is needed.
