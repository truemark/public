import {Subnet, type SubnetSelection, Vpc} from 'aws-cdk-lib/aws-ec2';
import type {Construct} from 'constructs';
import {ExtendedStack, type ExtendedStackProps} from 'truemark-cdk-lib/aws-cdk';
import {
  AutoSocSiemVerifiedAccess,
  type AutoSocSiemVerifiedAccessProps,
} from './verified-access-construct.js';

export interface AutoSocSiemVerifiedAccessStackProps
  extends ExtendedStackProps,
    Omit<AutoSocSiemVerifiedAccessProps, 'vpc' | 'subnets'> {
  /** VPC the OpenSearch domain and its node ENIs live in. */
  readonly vpcId: string;

  /**
   * Explicit subnet ids to place the ALB adapter and Verified Access
   * endpoint in.
   *
   * @default - the looked-up VPC's own default subnet selection
   */
  readonly subnetIds?: string[];
}

/**
 * Deploys {@link AutoSocSiemVerifiedAccess} as its own top-level stack, so
 * it can be versioned, deployed, and rolled back independently of
 * `AutoSocSiemStack` (e.g. without redeploying the nested aes-siem
 * template on every Verified Access policy change).
 */
export class AutoSocSiemVerifiedAccessStack extends ExtendedStack {
  readonly verifiedAccess: AutoSocSiemVerifiedAccess;

  constructor(
    scope: Construct,
    id: string,
    props: AutoSocSiemVerifiedAccessStackProps,
  ) {
    super(scope, id, props);

    const vpc = Vpc.fromLookup(this, 'Vpc', {vpcId: props.vpcId});
    const subnets: SubnetSelection | undefined = props.subnetIds
      ? {
          subnets: props.subnetIds.map((subnetId, index) =>
            Subnet.fromSubnetId(this, `Subnet${index}`, subnetId),
          ),
        }
      : undefined;

    this.verifiedAccess = new AutoSocSiemVerifiedAccess(
      this,
      'VerifiedAccess',
      {
        vpc,
        subnets,
        openSearchTargetIpAddresses: props.openSearchTargetIpAddresses,
        openSearchPort: props.openSearchPort,
        certificateArn: props.certificateArn,
        applicationDomain: props.applicationDomain,
        endpointDomainPrefix: props.endpointDomainPrefix,
        authorizedIdentityCenterGroupIds:
          props.authorizedIdentityCenterGroupIds,
        policyDocument: props.policyDocument,
        fipsEnabled: props.fipsEnabled,
        healthCheckHttpCodes: props.healthCheckHttpCodes,
        logRetention: props.logRetention,
        allowedCidr: props.allowedCidr,
      },
    );
  }
}
