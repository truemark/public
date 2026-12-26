---
'truemark-cdk-lib': minor
---

Add `ExtendedVpc` to `aws-vpc` and rebuild `StandardNetwork` on it.

- **New `ExtendedVpc` construct** — an extension of `aws-cdk-lib`'s `Vpc` for VPCs whose subnet
  layout is your own, rather than the multi-tier one `StandardNetwork` prescribes. It adds
  `subnetGroupTags` (tags applied to every subnet in a named group, e.g. load balancer discovery
  tags for EKS, rejecting a group name the VPC does not have), `createS3Endpoint` and
  `createDynamoDbEndpoint` (gateway endpoints attached to all non-public subnet groups by
  default, or to `gatewayEndpointSubnets` when given), and the `subnetGroupNames`,
  `hasSubnetGroup()` and `subnetGroupIds()` helpers — the last returning `undefined` for a
  missing group where `selectSubnets` throws. Both endpoints are off by default and exposed as
  `s3GatewayEndpoint` and `dynamoDbGatewayEndpoint`.
- **`StandardNetwork` now builds its VPC with `ExtendedVpc`** and keeps its own opinions: the
  terraform-style subnet sizing, address space validation, CloudFormation outputs and SSM
  parameters. Its `vpc` property is typed `ExtendedVpc` instead of `Vpc`, which is additive —
  `ExtendedVpc` extends `Vpc`, so existing code reading `network.vpc` keeps working.

No change to what `StandardNetwork` synthesizes: construct IDs are unchanged and rendered
templates were diffed as identical across the default layout, single and multi NAT, the NAT
instance, IPv6 dual-stack, per-group subnet tags, redshift, and endpoints disabled.
