import {App, Stack} from 'aws-cdk-lib';
import {Match, Template} from 'aws-cdk-lib/assertions';
import {IpAddresses, Vpc} from 'aws-cdk-lib/aws-ec2';
import {describe, expect, test} from 'vitest';
import {
  AutoSocSiemVerifiedAccess,
  type AutoSocSiemVerifiedAccessProps,
} from './verified-access-construct.js';

const CERTIFICATE_ARN =
  'arn:aws:acm:us-east-2:100000000000:certificate/11111111-1111-1111-1111-111111111111';

function synth(
  overrides: Partial<AutoSocSiemVerifiedAccessProps> = {},
): Template {
  const app = new App();
  const stack = new Stack(app, 'TestStack', {
    env: {account: '100000000000', region: 'us-east-2'},
  });
  const vpc = new Vpc(stack, 'Vpc', {
    ipAddresses: IpAddresses.cidr('10.0.0.0/16'),
    maxAzs: 2,
  });
  new AutoSocSiemVerifiedAccess(stack, 'VerifiedAccess', {
    vpc,
    openSearchTargetIpAddresses: ['10.0.0.180', '10.0.0.163'],
    certificateArn: CERTIFICATE_ARN,
    applicationDomain: 'siem.security-audit.internal',
    endpointDomainPrefix: 'siem',
    authorizedIdentityCenterGroupIds: ['015ba520-e0b1-70ed-54db-f46f1e61344e'],
    ...overrides,
  });
  return Template.fromStack(stack);
}

describe('AutoSocSiemVerifiedAccess validation', () => {
  test('rejects an empty openSearchTargetIpAddresses list', () => {
    expect(() => synth({openSearchTargetIpAddresses: []})).toThrow(
      /openSearchTargetIpAddresses must contain at least one IP address/,
    );
  });

  test('rejects omitting both authorizedIdentityCenterGroupIds and policyDocument', () => {
    expect(() => synth({authorizedIdentityCenterGroupIds: undefined})).toThrow(
      /would deny every request/,
    );
  });

  test('accepts an explicit policyDocument with no authorizedIdentityCenterGroupIds', () => {
    expect(() =>
      synth({
        authorizedIdentityCenterGroupIds: undefined,
        policyDocument: 'permit(principal, action, resource);',
      }),
    ).not.toThrow();
  });
});

describe('AutoSocSiemVerifiedAccess security group', () => {
  test('allows 443 from the VPC CIDR by default', () => {
    const template = synth();
    // vpc.vpcCidrBlock resolves to an Fn::GetAtt token, not a literal, so
    // only the port/protocol are asserted here; the literal-CIDR path is
    // covered by the allowedCidr override test below.
    template.hasResourceProperties('AWS::EC2::SecurityGroup', {
      SecurityGroupIngress: Match.arrayWith([
        Match.objectLike({
          CidrIp: Match.objectLike({'Fn::GetAtt': Match.anyValue()}),
          FromPort: 443,
          ToPort: 443,
          IpProtocol: 'tcp',
        }),
      ]),
    });
  });

  test('allowedCidr overrides the default VPC CIDR', () => {
    const template = synth({allowedCidr: '203.0.113.0/24'});
    template.hasResourceProperties('AWS::EC2::SecurityGroup', {
      SecurityGroupIngress: Match.arrayWith([
        Match.objectLike({CidrIp: '203.0.113.0/24'}),
      ]),
    });
  });
});

describe('AutoSocSiemVerifiedAccess ALB adapter', () => {
  test('creates an internal ALB with an HTTPS listener using the supplied certificate', () => {
    const template = synth();
    template.hasResourceProperties(
      'AWS::ElasticLoadBalancingV2::LoadBalancer',
      {
        Scheme: 'internal',
        Type: 'application',
      },
    );
    template.hasResourceProperties('AWS::ElasticLoadBalancingV2::Listener', {
      Port: 443,
      Protocol: 'HTTPS',
      Certificates: Match.arrayWith([
        Match.objectLike({CertificateArn: CERTIFICATE_ARN}),
      ]),
    });
  });

  test('IP-type target group targets the supplied OpenSearch node addresses with a 200,401 health matcher', () => {
    const template = synth();
    template.hasResourceProperties('AWS::ElasticLoadBalancingV2::TargetGroup', {
      TargetType: 'ip',
      Port: 443,
      Protocol: 'HTTPS',
      Targets: Match.arrayWith([
        Match.objectLike({Id: '10.0.0.180'}),
        Match.objectLike({Id: '10.0.0.163'}),
      ]),
      Matcher: Match.objectLike({HttpCode: '200,401'}),
    });
  });

  test('healthCheckHttpCodes overrides the default matcher', () => {
    const template = synth({healthCheckHttpCodes: '200'});
    template.hasResourceProperties('AWS::ElasticLoadBalancingV2::TargetGroup', {
      Matcher: Match.objectLike({HttpCode: '200'}),
    });
  });
});

describe('AutoSocSiemVerifiedAccess Verified Access resources', () => {
  test('trust provider is an IAM Identity Center user trust provider', () => {
    const template = synth();
    template.hasResourceProperties('AWS::EC2::VerifiedAccessTrustProvider', {
      TrustProviderType: 'user',
      UserTrustProviderType: 'iam-identity-center',
      PolicyReferenceName: 'idc',
    });
  });

  test('instance defaults FIPS off and enables trust-context CloudWatch logging', () => {
    const template = synth();
    template.hasResourceProperties('AWS::EC2::VerifiedAccessInstance', {
      FipsEnabled: false,
      VerifiedAccessTrustProviderIds: Match.anyValue(),
      LoggingConfigurations: Match.objectLike({
        IncludeTrustContext: true,
        LogVersion: 'ocsf-1.0.0-rc.2',
        CloudWatchLogs: Match.objectLike({Enabled: true}),
      }),
    });
  });

  test('fipsEnabled prop is threaded through to the instance', () => {
    const template = synth({fipsEnabled: true});
    template.hasResourceProperties('AWS::EC2::VerifiedAccessInstance', {
      FipsEnabled: true,
    });
  });

  test('group policy document permits the supplied Identity Center group', () => {
    const template = synth();
    template.hasResourceProperties('AWS::EC2::VerifiedAccessGroup', {
      PolicyDocument: Match.stringLikeRegexp(
        String.raw`context\.idc\.groups has "015ba520-e0b1-70ed-54db-f46f1e61344e"`,
      ),
    });
  });

  test('group policy ORs multiple Identity Center group ids', () => {
    const template = synth({
      authorizedIdentityCenterGroupIds: ['group-a', 'group-b'],
    });
    template.hasResourceProperties('AWS::EC2::VerifiedAccessGroup', {
      PolicyDocument:
        'permit(principal, action, resource) when { context.idc.groups has "group-a" || context.idc.groups has "group-b" };',
    });
  });

  test('explicit policyDocument overrides the default', () => {
    const template = synth({
      policyDocument: 'forbid(principal, action, resource);',
    });
    template.hasResourceProperties('AWS::EC2::VerifiedAccessGroup', {
      PolicyDocument: 'forbid(principal, action, resource);',
    });
  });

  test('endpoint is a load-balancer type endpoint on the configured domain', () => {
    const template = synth();
    template.hasResourceProperties('AWS::EC2::VerifiedAccessEndpoint', {
      EndpointType: 'load-balancer',
      AttachmentType: 'vpc',
      ApplicationDomain: 'siem.security-audit.internal',
      EndpointDomainPrefix: 'siem',
      DomainCertificateArn: CERTIFICATE_ARN,
      LoadBalancerOptions: Match.objectLike({
        Port: 443,
        Protocol: 'https',
      }),
    });
  });
});
