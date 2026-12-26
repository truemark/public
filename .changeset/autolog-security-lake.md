---
'autolog-cdk': minor
'autolog-handlers': minor
---

Add tag-driven staging of CloudWatch log groups for Amazon Security Lake.

- **New tags `autolog:securitylake` / `autolog:securitylakeclass`** — independent of the
  existing `autolog:dest`/`autolog:disabled` tags. A log group can ship to overwatch, to
  Security Lake, to both, or to neither.
  `autolog:disabled` only affects `autolog:dest`.
- Events are mapped to the OCSF `APPLICATION_LIFECYCLE` class and converted to Parquet via a
  Firehose delivery stream shared by all log groups of that class, written to a new staging S3
  bucket partitioned `region=/accountId=/eventDay=` — the layout a Security Lake custom source
  expects.
- A failure in either destination now fails the invocation so Lambda retries it, and the two
  are reconciled concurrently so one cannot block the other.
- Every deployment gains the staging bucket, a Glue database, a Firehose delivery stream and a
  processor Lambda, whether or not the tags are used. The bucket is retained if the stack is deleted.
- **v1 scope**: single-account only. Objects land in the staging bucket; the cross-account
  shipper that copies them into a real Security Lake custom source isn't built yet, so a
  30-day lifecycle rule expires staging objects in the meantime.
