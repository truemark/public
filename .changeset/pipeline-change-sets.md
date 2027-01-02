---
'truemark-cdk-lib': minor
---

Add `useChangeSets` to `CdkPipeline`. Set it to `false` to deploy each stack in a single pipeline action instead of creating a CloudFormation change set and then executing it. The default is `true`, so existing pipelines do not change.
