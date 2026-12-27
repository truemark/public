---
'autoalarm-cdk': minor
'autoalarm-handlers': patch
---

AutoAlarm's own Lambda functions get log alarms that work, and failures that were logged and dropped now fail the SQS record so it is retried and reaches the dead-letter queue.

- **Per-function log alarms.** Each function's log alarm watches its own metric (`TrueMark/Logs` / `<log group name>-CriticalLogCount`) and matches the handlers' error and fatal lines (`"level":50` / `60`) as well as the word `ERROR`. Expect these alarms to fire more often.
- **Renamed function log groups.** They are now `/aws/lambda/<stack>-<function>-<account>-<region>-<hash>`, so the stack can deploy to an account that receives centralized copies of other accounts' log groups. **The next deploy replaces the five log groups and deletes their existing log events**; saved queries and subscription filters that name the old groups need updating.
- **Failures that now fail the record:** alarm deletion on six surfaces, a single alarm that cannot be deleted, a failed tag lookup on every surface, a failed target group lookup, an ECS service ARN without a cluster, and SQS entries rejected inside a successful `SendMessageBatch` in the ReAlarm producer.
- **Events that are now skipped instead of failing:** a tag event for a CloudWatch Logs resource that is not a log group, and a failed CloudWatch Logs API call such as a denied `CreateLogGroup`.
- **Still skipped:** the create event of a load balancer or target group that was deleted before the event was processed.
