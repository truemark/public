---
'truemark-cdk-lib': minor
---

Add AWS Config constructs in `truemark-cdk-lib/aws-config` (#466).

- **`ConformancePack` and `OrganizationConformancePack`** deploy a conformance pack to one account
  or across an AWS Organization. Set `packName` to one of 15 bundled AWS Labs templates, including
  HIPAA, PCI DSS 4.0, NIST, CIS, CMMC 2.0 and FedRAMP, or provide your own with `templateBody` or
  `templateS3Uri`. Bundled templates are pinned, so their rules change only when you upgrade the
  library. FedRAMP High is two packs, `fedramp-high-part1` and `fedramp-high-part2`; deploy both.
- **`ConfigRecorder` and `DeliveryChannel`** turn on AWS Config recording in an account and region.
  The recorder creates its IAM role unless you pass one. Pass `recorder.role` to the channel to grant
  it access to the delivery bucket.
