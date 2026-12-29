---
'truemark-cdk-lib': patch
---

`CdkPipeline` now throws when `packageManager` is `NodePackageManager.YARN` and `commands` is not set.
Previously it silently ran the npm commands. To use yarn, set `commands`. `NodePackageManager.YARN` is
deprecated.

The documented default of `packageManager` is corrected to `NodePackageManager.NPM`. The behavior when
it is unset has not changed.
