---
'truemark-cdk-lib': minor
---

Add `WebAclBuilder` and `WebAclRuleBuilder` to `aws-wafv2` for building WAFv2 web ACLs with a fluent API (#435).

- **`WebAclBuilder` starts with no rules.** Add AWS managed rule groups with methods such as `addCommonRuleSet()`, and your own rules with `rule(name)`.
- **`withBaselineRules()`** adds four AWS managed rule groups, a per-IP rate limit and a geo match. All of them only count until you change them. A login rate limit is added only when you pass `loginRateLimit`, and it blocks by default.
- **`managedRuleGroupsMode('active')`** enforces every rule group in the web ACL, except rules that set their own override.
- **Priorities are assigned in the order rules are added**, around any you set with `priority()`. Duplicate priorities and rule names fail at synth.
- **Logging to CloudWatch Logs is on by default.** The log group is retained unless you set `logRemovalPolicy()`. Turn logging off with `enableLogging(false)`.
