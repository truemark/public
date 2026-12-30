---
'truemark-cdk-lib': patch
---

Stop redeclaring `healthCheckGracePeriod` on `StandardApplicationFargateServiceProps` and
`StandardNetworkFargateServiceProps`. The redeclarations only changed the doc comment, but they made
the jsii assembly declare the `interface-member-doc-overrides` feature, which
[Construct Hub](https://constructs.dev) does not accept, so the package was never listed. The
property is still inherited from `StandardFargateServiceProps`, whose doc now covers both defaults.
