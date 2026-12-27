# TrueMark AutoBackup

## 0.1.1
### Patch Changes

- 72ee85d: Build with TypeScript 7.1. There is no change to the public API or type declarations.
  
  - The compiled JavaScript in `truemark-cdk-lib` now uses TypeScript's ES module interop helpers
    for namespace imports, which TypeScript turns on by default.
  - The AutoAlarm, AutoLog and AutoState CDK apps run with `tsx` instead of `ts-node`, which does
    not support TypeScript 7. `ts-node` is no longer a dependency of any package.
- Updated dependencies [72ee85d]
  - truemark-cdk-lib@2.2.2
