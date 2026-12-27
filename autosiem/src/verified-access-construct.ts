import {
  CfnVerifiedAccessEndpoint,
  CfnVerifiedAccessGroup,
  CfnVerifiedAccessInstance,
  CfnVerifiedAccessTrustProvider,
  type IVpc,
  Peer,
  Port,
  SecurityGroup,
  type SubnetSelection,
  SubnetType,
} from 'aws-cdk-lib/aws-ec2';
import {
  ApplicationLoadBalancer,
  ApplicationProtocol,
  ApplicationTargetGroup,
  ListenerCertificate,
  TargetType,
} from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import {IpTarget} from 'aws-cdk-lib/aws-elasticloadbalancingv2-targets';
import {LogGroup, RetentionDays} from 'aws-cdk-lib/aws-logs';
import {Construct} from 'constructs';

/**
 * Properties for AutoSocSiemVerifiedAccess.
 */
export interface AutoSocSiemVerifiedAccessProps {
  /** VPC the OpenSearch domain and its node ENIs live in. */
  readonly vpc: IVpc;

  /**
   * Subnets to place the internal ALB adapter and the Verified Access
   * endpoint in.
   *
   * @default - private subnets with egress
   */
  readonly subnets?: SubnetSelection;

  /**
   * Private IP addresses of the OpenSearch domain's own VPC endpoint
   * network interfaces. Verified Access has no native OpenSearch endpoint
   * type, so this construct fronts OpenSearch through an internal ALB
   * whose IP-type target group targets these addresses directly — there is
   * no public DNS name to target from outside the domain's VPC. Discover
   * them with:
   *
   * ```
   * aws ec2 describe-network-interfaces \
   *   --filters Name=group-id,Values=<domain's security group id>
   * ```
   *
   * AWS provisions one ENI per node regardless of how many actually carry
   * live traffic (e.g. a single-node domain still gets multiple ENIs); the
   * ALB health check correctly routes around the ones that don't.
   */
  readonly openSearchTargetIpAddresses: string[];

  /**
   * Port the OpenSearch domain's node ENIs listen on.
   *
   * @default 443
   */
  readonly openSearchPort?: number;

  /**
   * ARN of the ACM (or imported) TLS certificate used for both the ALB's
   * HTTPS listener and the Verified Access endpoint's own domain
   * certificate. Must cover `applicationDomain`.
   */
  readonly certificateArn: string;

  /** DNS name users will use to reach OpenSearch Dashboards. */
  readonly applicationDomain: string;

  /** Subdomain prefix Verified Access generates its own DNS name under. */
  readonly endpointDomainPrefix: string;

  /**
   * IAM Identity Center group ids authorized to reach OpenSearch
   * Dashboards. Used to build the default Cedar policy
   * (`context.idc.groups has "<id>"`, OR'd across all ids). Ignored if
   * `policyDocument` is supplied.
   */
  readonly authorizedIdentityCenterGroupIds?: string[];

  /**
   * Cedar policy document for the Verified Access group, overriding the
   * default built from `authorizedIdentityCenterGroupIds`.
   *
   * @default - built from authorizedIdentityCenterGroupIds
   */
  readonly policyDocument?: string;

  /**
   * Enable FIPS 140-2 validated endpoints on the Verified Access instance.
   * This can only be set when the instance is created — AWS has no API to
   * add or remove it afterward, so changing this prop replaces the
   * instance (and everything attached to it).
   *
   * @default false
   */
  readonly fipsEnabled?: boolean;

  /**
   * HTTP status codes the ALB target group health check treats as healthy.
   *
   * @default '200,401' - OpenSearch's fine-grained access control rejects
   * an unauthenticated health-check request with 401, which still proves
   * the node is alive.
   */
  readonly healthCheckHttpCodes?: string;

  /** Retention for the Verified Access CloudWatch log group. */
  readonly logRetention?: RetentionDays;

  /**
   * CIDR allowed to reach the ALB and Verified Access endpoint on 443.
   *
   * @default - the VPC's own CIDR block
   */
  readonly allowedCidr?: string;
}

/**
 * Fronts an OpenSearch domain's Dashboards with AWS Verified Access,
 * authenticated against an IAM Identity Center group.
 *
 * Verified Access has no native OpenSearch endpoint type, so this
 * construct adapts it through an internal Application Load Balancer whose
 * IP-type target group targets the OpenSearch domain's own VPC endpoint
 * network interfaces (see {@link AutoSocSiemVerifiedAccessProps.openSearchTargetIpAddresses}).
 *
 * Creates its own trust provider, instance, group, and endpoint — it does
 * not attach to or share an existing Verified Access instance.
 */
export class AutoSocSiemVerifiedAccess extends Construct {
  /** The internal ALB adapting Verified Access to OpenSearch. */
  readonly loadBalancer: ApplicationLoadBalancer;

  /** The Verified Access instance created for this application. */
  readonly instance: CfnVerifiedAccessInstance;

  /** The Verified Access group holding the Cedar policy. */
  readonly group: CfnVerifiedAccessGroup;

  /** The Verified Access endpoint users connect to. */
  readonly endpoint: CfnVerifiedAccessEndpoint;

  constructor(
    scope: Construct,
    id: string,
    props: AutoSocSiemVerifiedAccessProps,
  ) {
    super(scope, id);

    if (props.openSearchTargetIpAddresses.length === 0) {
      throw new Error(
        'AutoSocSiemVerifiedAccess: openSearchTargetIpAddresses must ' +
          'contain at least one IP address.',
      );
    }
    const authorizedIdentityCenterGroupIds =
      props.authorizedIdentityCenterGroupIds ?? [];
    if (
      props.policyDocument === undefined &&
      authorizedIdentityCenterGroupIds.length === 0
    ) {
      throw new Error(
        'AutoSocSiemVerifiedAccess: supply authorizedIdentityCenterGroupIds ' +
          'or an explicit policyDocument — an empty default policy would ' +
          'deny every request.',
      );
    }

    const subnets = props.subnets ?? {
      subnetType: SubnetType.PRIVATE_WITH_EGRESS,
    };
    const allowedCidr = props.allowedCidr ?? props.vpc.vpcCidrBlock;

    const securityGroup = new SecurityGroup(this, 'SecurityGroup', {
      vpc: props.vpc,
      description:
        'Shared by the Verified Access endpoint and the internal ALB ' +
        'adapter fronting OpenSearch Dashboards.',
    });
    securityGroup.addIngressRule(
      Peer.ipv4(allowedCidr),
      Port.tcp(443),
      'HTTPS from the VPC',
    );

    this.loadBalancer = new ApplicationLoadBalancer(this, 'LoadBalancer', {
      vpc: props.vpc,
      vpcSubnets: subnets,
      internetFacing: false,
      securityGroup,
    });

    const targetGroup = new ApplicationTargetGroup(this, 'TargetGroup', {
      vpc: props.vpc,
      port: props.openSearchPort ?? 443,
      protocol: ApplicationProtocol.HTTPS,
      targetType: TargetType.IP,
      targets: props.openSearchTargetIpAddresses.map((ip) => new IpTarget(ip)),
      healthCheck: {
        healthyHttpCodes: props.healthCheckHttpCodes ?? '200,401',
      },
    });

    this.loadBalancer.addListener('Listener', {
      port: 443,
      protocol: ApplicationProtocol.HTTPS,
      certificates: [ListenerCertificate.fromArn(props.certificateArn)],
      defaultTargetGroups: [targetGroup],
    });

    const trustProvider = new CfnVerifiedAccessTrustProvider(
      this,
      'TrustProvider',
      {
        trustProviderType: 'user',
        userTrustProviderType: 'iam-identity-center',
        policyReferenceName: 'idc',
      },
    );

    const logGroup = new LogGroup(this, 'LogGroup', {
      retention: props.logRetention ?? RetentionDays.ONE_MONTH,
    });

    this.instance = new CfnVerifiedAccessInstance(this, 'Instance', {
      fipsEnabled: props.fipsEnabled ?? false,
      verifiedAccessTrustProviderIds: [
        trustProvider.attrVerifiedAccessTrustProviderId,
      ],
      loggingConfigurations: {
        cloudWatchLogs: {
          enabled: true,
          logGroup: logGroup.logGroupName,
        },
        includeTrustContext: true,
        logVersion: 'ocsf-1.0.0-rc.2',
      },
    });

    this.group = new CfnVerifiedAccessGroup(this, 'Group', {
      verifiedAccessInstanceId: this.instance.attrVerifiedAccessInstanceId,
      policyDocument:
        props.policyDocument ??
        buildDefaultPolicyDocument(authorizedIdentityCenterGroupIds),
    });

    this.endpoint = new CfnVerifiedAccessEndpoint(this, 'Endpoint', {
      endpointType: 'load-balancer',
      attachmentType: 'vpc',
      applicationDomain: props.applicationDomain,
      endpointDomainPrefix: props.endpointDomainPrefix,
      domainCertificateArn: props.certificateArn,
      securityGroupIds: [securityGroup.securityGroupId],
      verifiedAccessGroupId: this.group.attrVerifiedAccessGroupId,
      loadBalancerOptions: {
        loadBalancerArn: this.loadBalancer.loadBalancerArn,
        port: 443,
        protocol: 'https',
        subnetIds: props.vpc.selectSubnets(subnets).subnetIds,
      },
    });
  }
}

function buildDefaultPolicyDocument(identityCenterGroupIds: string[]): string {
  const clauses = identityCenterGroupIds
    .map((groupId) => `context.idc.groups has "${groupId}"`)
    .join(' || ');
  return `permit(principal, action, resource) when { ${clauses} };`;
}
