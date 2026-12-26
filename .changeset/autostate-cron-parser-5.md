---
'autostate-handlers': patch
---

Upgrade `cron-parser` from 4 to 5. Existing schedule tags keep their meaning, including ones that
repeat a value (`0,7`) or spell out a full day range (`1-31`).

- Midnight schedules now run on the day clocks go forward in timezones that change at midnight,
  such as `America/Santiago` and `Africa/Cairo`. They were skipped before.
