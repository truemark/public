---
'autoalarm-handlers': patch
---

AutoAlarm reads an OpenSearch domain's ARN from `responseElements.domainStatus.aRN`, where CloudTrail records it for `CreateDomain`, and falls back to the old `responseElements.domain.arn`. Before this, every domain created with `autoalarm` tags failed in the main handler, was retried three times and landed in the failed queue without alarms. A `CreateDomain` call that failed (for example with `AccessDenied`) is now skipped instead of failing the record.
