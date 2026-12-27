# AWS Config

Constructs for turning on AWS Config and deploying conformance packs.

- `ConfigRecorder` and `DeliveryChannel` turn on AWS Config recording.
- `ConformancePack` deploys a conformance pack to one account and region.
- `OrganizationConformancePack` deploys one across an AWS Organization.

## Turn on AWS Config and deploy a pack

An account can have one recorder and one delivery channel per region. Skip them
if AWS Config is already on, for example through Control Tower.

```typescript
import {BlockPublicAccess, Bucket} from 'aws-cdk-lib/aws-s3';
import type {Construct} from 'constructs';
import {ExtendedStack, type ExtendedStackProps} from 'truemark-cdk-lib/aws-cdk';
import {ConfigRecorder, ConformancePack, DeliveryChannel} from 'truemark-cdk-lib/aws-config';

export class ComplianceStack extends ExtendedStack {
  constructor(scope: Construct, id: string, props?: ExtendedStackProps) {
    super(scope, id, props);

    const bucket = new Bucket(this, 'ConfigBucket', {
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
    });

    const recorder = new ConfigRecorder(this, 'Recorder');
    const channel = new DeliveryChannel(this, 'Channel', {
      bucket,
      role: recorder.role,
    });

    const pack = new ConformancePack(this, 'Hipaa', {
      packName: 'hipaa',
      inputParameters: {AccessKeysRotatedParamMaxAccessKeyAge: '45'},
    });
    pack.node.addDependency(recorder, channel);
  }
}
```

The recorder creates its own role unless you pass `role`. Passing the role to the
channel grants it access to the bucket. A bucket in another account also needs a
bucket policy that allows the role.

Do not add a dependency between the recorder and the channel. CloudFormation
starts the recorder only once the channel exists, and the channel needs the
recorder to exist.

## Deploy across an organization

Deploy from the management account or a delegated administrator. AWS Config must
already be recording in the member accounts. A delivery bucket is optional; if you
set one, its name must start with `awsconfigconforms`.

```typescript
new OrganizationConformancePack(this, 'OrgNistCsf', {
  packName: 'nist-csf',
  excludedAccounts: ['123456789012'],
});
```

## Bundled packs

| Name | Framework |
|---|---|
| `aws-well-architected-security` | AWS Well-Architected Security Pillar |
| `cis-aws-v1-4-level1`, `cis-aws-v1-4-level2` | CIS AWS Foundations v1.4 |
| `cmmc-2-0-level1`, `cmmc-2-0-level2` | CMMC 2.0 |
| `fedramp-low`, `fedramp-moderate` | FedRAMP Low and Moderate |
| `fedramp-high-part1`, `fedramp-high-part2` | FedRAMP High. Deploy both for full coverage |
| `hipaa` | HIPAA Security |
| `nist-800-171` | NIST 800-171 |
| `nist-800-53-rev5` | NIST 800-53 Rev 5 |
| `nist-csf` | NIST Cybersecurity Framework |
| `pci-dss-4-0-with-global`, `pci-dss-4-0-without-global` | PCI DSS 4.0, with or without global resource types |

The templates are pinned copies from
[awslabs/aws-config-rules](https://github.com/awslabs/aws-config-rules), so the
rules change only when you upgrade this library. They are uploaded as CDK assets,
which requires a bootstrapped account.

Each template lists its input parameters and their defaults in the `Parameters`
section at the top. Read them in the
[pinned upstream templates](https://github.com/awslabs/aws-config-rules/tree/4ba27e80ed96fc5e94acc298bf2ad888c340826e/aws-config-conformance-packs);
`CONFORMANCE_PACK_TEMPLATES` maps each pack name to its file.

A conformance pack helps check a framework's controls. Passing one does not mean
an account is compliant.

## Use your own template

Pass `templateBody` (up to 51,200 bytes) or `templateS3Uri` (up to 300 KB, in the
same region as the pack). `packName` can then be any valid name.

```typescript
new ConformancePack(this, 'Custom', {
  packName: 'custom-pack',
  templateS3Uri: 's3://my-bucket/custom-pack.yaml',
});
```
