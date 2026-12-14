---
'autosiem': minor
---

Add `AutoSocSiemVerifiedAccess`, a construct and standalone stack that fronts OpenSearch
Dashboards with AWS Verified Access, authenticated against an IAM Identity Center group.

- Adapts Verified Access to OpenSearch (which has no native Verified Access endpoint type)
  through an internal ALB whose IP-type target group targets the domain's own VPC endpoint
  network interfaces.
- Creates its own trust provider, instance, group, and endpoint — deploy with
  `cdk deploy AutoSocSiemVerifiedAccess` once `vaVpcId`, `vaOpenSearchTargetIpAddresses`,
  `vaCertificateArn`, `vaApplicationDomain`, and `vaEndpointDomainPrefix` context flags are set.
- Takes the TLS certificate ARN as a required prop/flag rather than generating one.
