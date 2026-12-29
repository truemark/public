---
'autoalarm-handlers': minor
'autoalarm-cdk': minor
'autolog-handlers': minor
---

Move the AutoAlarm and AutoLog handlers to `@nr1e/logging` 3.0.0, which replaces pino with LogTape.

- **The log line format changes.** `level` is now a name (`"ERROR"`) instead of a number (`50`), `msg` is now `message`, `time` is an ISO 8601 string, and `svc` and `name` are replaced by `type`, such as `AutoAlarm.main-handler`. Update saved queries, metric filters and subscription filters that read the old fields.
- **AutoAlarm's log alarms match the new format.** The filter still counts any line containing `ERROR`, which now includes the handlers' own errors, and also counts their fatal lines (`"level":"FATAL"`).
- **AutoLog's log alarm now counts handler errors.** Its filter matches the word `ERROR`, which the numeric level never contained, so expect it to fire where it was silent before.
- **`LOG_LEVEL` no longer accepts `silent`,** and AutoLog now rejects an unknown level instead of passing it on. `warn` still works.
