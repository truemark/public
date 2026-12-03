---
'autolog-cdk': minor
'autolog-handlers': minor
---

Add tag-driven shipping of CloudWatch log groups to Amazon Security Lake.

- **New tags `autolog:securitylake` / `autolog:securitylakeclass`** — independent of the
  existing `autolog:dest`/`autolog:disabled` tags. A log group can ship to overwatch, to
  Security Lake, to both, or to neither.
- Events are mapped to OCSF (`APPLICATION_LIFECYCLE` by default, or `API_ACTIVITY` via
  `autolog:securitylakeclass`) and converted to Parquet via a dedicated Firehose delivery
  stream, written to a new staging S3 bucket partitioned `region=/accountId=/eventDay=` —
  the layout a Security Lake custom source expects.
- **v1 scope**: single-account only. Objects land in the staging bucket; the cross-account
  shipper that copies them into a real Security Lake custom source isn't built yet, so a
  30-day lifecycle rule expires staging objects in the meantime.
