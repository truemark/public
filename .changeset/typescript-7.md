---
'truemark-cdk-lib': patch
'autoalarm-cdk': patch
'autolog-cdk': patch
'autostate-cdk': patch
'autobackup': patch
'autofim': patch
'autosiem': patch
'autosoc': patch
'aws-workspaces': patch
---

Build with TypeScript 7.1. There is no change to the public API or type declarations.

- The compiled JavaScript in `truemark-cdk-lib` now uses TypeScript's ES module interop helpers
  for namespace imports, which TypeScript turns on by default.
- The AutoAlarm, AutoLog and AutoState CDK apps run with `tsx` instead of `ts-node`, which does
  not support TypeScript 7. `ts-node` is no longer a dependency of any package.
