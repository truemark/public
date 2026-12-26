---
'truemark-cdk-lib': minor
---

Create Route53 records for the additional `domainNames` of `StandardApplicationFargateService` (#3).

- **`domainNames` now get DNS records.** When `domainZone` is set, an alias A record is created for each name inside that zone. Before this, only `domainName` got one. Names outside `domainZone` are skipped and need their own records.
- **Check existing services before upgrading.** If you already create records for `domainNames` yourself, the deployment fails because the records exist. Remove yours first, or set `skipCreateRoute53Records: true` and manage every record yourself, including the one for `domainName`.
- **New `domainRecords` property** exposes the created `DomainName` and `ARecord` objects, keyed by domain name.
- **`NetworkParameters.publicSubnetIds`** returns the public subnet IDs it was created with. It returned the private subnet IDs. The SSM parameters were always correct.
