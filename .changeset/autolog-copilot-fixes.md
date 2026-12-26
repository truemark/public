---
'autolog-cdk': patch
'autolog-handlers': patch
---

Fix defects found in review of the AutoLog monorepo move (#540).

- The Firehose delivery role now has the full S3 delivery action set and `lambda:GetFunctionConfiguration` on the processor.
- New delivery streams are named `AutoLog-<bucket>-<index>-<hash>`, bounded to 64 characters, so two destinations can no longer share a stream. A stream that already exists under the old `AutoLog-<bucket>-<index>` name is still used when it delivers to the same bucket and prefix.
- A log group whose `autolog:dest` tag is removed has its subscription removed unless `autolog:disabled` is `true`.
- Log messages that are JSON scalars, `null` or arrays are kept as `message` instead of being dropped.
- Dynamically created delivery streams get their `automation:id` tag, and the stack's `Version` output is the package version.
- A failed resource now fails the invocation so Lambda retries it, and concurrent creation of the same delivery stream is tolerated.
