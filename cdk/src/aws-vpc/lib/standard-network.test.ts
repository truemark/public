import {Match, Template} from 'aws-cdk-lib/assertions';
import {expect, test} from 'vitest';
import {HelperTest} from '../../helper.test';
import {StandardNetwork} from './standard-network';

test('Happy path test for StandardNetwork', () => {
  const stack = HelperTest.stack();
  new StandardNetwork(stack, 'TestNetwork', {
    name: 'TestNetwork',
    vpcCidr: '10.0.0.0/16',
    azCount: 3,
    natType: 'natInstance',
  });
  const template = Template.fromStack(stack);

  // One VPC named as configured.
  template.resourceCountIs('AWS::EC2::VPC', 1);
  template.hasResourceProperties('AWS::EC2::VPC', {
    CidrBlock: '10.0.0.0/16',
    Tags: Match.arrayWith([{Key: 'Name', Value: 'TestNetwork'}]),
  });

  // Five default subnet groups (public, private, intra, database,
  // elasticache; redshift is off by default) across 3 AZs => 15 subnets.
  template.resourceCountIs('AWS::EC2::Subnet', 15);

  // natType is 'natInstance', so no NAT gateways should be created.
  template.resourceCountIs('AWS::EC2::NatGateway', 0);

  // Verify NAT instance infrastructure is created instead.
  template.resourceCountIs('AWS::AutoScaling::AutoScalingGroup', 1);
  template.resourceCountIs('AWS::EC2::NetworkInterface', 1);
  template.hasResourceProperties('AWS::EC2::NetworkInterface', {
    SourceDestCheck: false,
  });

  // Verify default routes targeting the NAT instance ENI.
  const allRoutes = template.findResources('AWS::EC2::Route', {
    Properties: {
      DestinationCidrBlock: '0.0.0.0/0',
    },
  });
  // Filter to only NAT instance routes (those with NetworkInterfaceId, not GatewayId)
  const natRoutes = Object.values(allRoutes).filter(
    (route: any) => route.Properties.NetworkInterfaceId !== undefined,
  );
  // Should have routes for private subnets (3 AZs = 3 private subnets).
  expect(natRoutes.length).toBeGreaterThan(0);

  // S3 and DynamoDB gateway endpoints are created by default.
  template.resourceCountIs('AWS::EC2::VPCEndpoint', 2);

  // Each gateway endpoint carries its own Name tag rather than inheriting the
  // VPC's. The service name is asserted alongside the tag so that swapping the
  // two tags would fail this test.
  template.hasResourceProperties('AWS::EC2::VPCEndpoint', {
    ServiceName: {
      'Fn::Join': ['', ['com.amazonaws.', {Ref: 'AWS::Region'}, '.s3']],
    },
    Tags: Match.arrayWith([{Key: 'Name', Value: 'TestNetwork-s3'}]),
  });
  template.hasResourceProperties('AWS::EC2::VPCEndpoint', {
    ServiceName: {
      'Fn::Join': ['', ['com.amazonaws.', {Ref: 'AWS::Region'}, '.dynamodb']],
    },
    Tags: Match.arrayWith([{Key: 'Name', Value: 'TestNetwork-dynamodb'}]),
  });

  // SSM parameters are published for the VPC and subnet groups.
  expect(
    Object.keys(template.findResources('AWS::SSM::Parameter')).length,
  ).toBeGreaterThan(0);

  // CloudFormation outputs are exported for the VPC and subnet IDs.
  template.hasOutput('*', {
    Export: {Name: `${stack.stackName}:VpcId`},
  });
});

test('StandardNetwork with IPv6 enabled', () => {
  const stack = HelperTest.stack();
  new StandardNetwork(stack, 'TestNetworkIpv6', {
    name: 'TestNetworkIpv6',
    vpcCidr: '10.0.0.0/20',
    azCount: 2,
    enableIpv6: true,
  });
  const template = Template.fromStack(stack);

  // Verify VPC has IPv6 enabled (dual-stack mode)
  template.resourceCountIs('AWS::EC2::VPC', 1);
  template.hasResourceProperties('AWS::EC2::VPC', {
    CidrBlock: '10.0.0.0/20',
  });

  // Verify IPv6 CIDR block is associated with the VPC
  template.resourceCountIs('AWS::EC2::VPCCidrBlock', 1);
  template.hasResourceProperties('AWS::EC2::VPCCidrBlock', {
    AmazonProvidedIpv6CidrBlock: true,
  });

  // Five default subnet groups across 2 AZs => 10 subnets
  template.resourceCountIs('AWS::EC2::Subnet', 10);

  // Verify subnets have IPv6 CIDR blocks assigned
  const subnets = template.findResources('AWS::EC2::Subnet');
  const subnetKeys = Object.keys(subnets);
  expect(subnetKeys.length).toBeGreaterThan(0);
  // Check that at least one subnet has an Ipv6CidrBlock
  const hasIpv6Cidr = subnetKeys.some(
    (key) => subnets[key].Properties.Ipv6CidrBlock !== undefined,
  );
  expect(hasIpv6Cidr).toBe(true);

  // Verify Egress-Only Internet Gateway is created for IPv6 egress
  template.resourceCountIs('AWS::EC2::EgressOnlyInternetGateway', 1);

  // Verify private subnets have IPv6 routes to EIGW
  const routes = template.findResources('AWS::EC2::Route');
  const ipv6Routes = Object.values(routes).filter(
    (route: any) => route.Properties.DestinationIpv6CidrBlock === '::/0',
  );
  expect(ipv6Routes.length).toBeGreaterThan(0);
});

test('StandardNetwork defaults to 3 availability zones', () => {
  const stack = HelperTest.stack();
  new StandardNetwork(stack, 'TestNetworkDefaultAz', {
    name: 'TestNetworkDefaultAz',
    vpcCidr: '10.0.0.0/16',
    // azCount intentionally omitted to test default
  });
  const template = Template.fromStack(stack);

  // Five default subnet groups (public, private, intra, database,
  // elasticache) across 3 AZs (default) => 15 subnets.
  template.resourceCountIs('AWS::EC2::Subnet', 15);

  // Verify we have 3 public subnets (one per AZ)
  const subnets = template.findResources('AWS::EC2::Subnet', {
    Properties: {
      MapPublicIpOnLaunch: true,
    },
  });
  expect(Object.keys(subnets).length).toBe(3);
});

test('StandardNetwork with natType none does not create NAT resources', () => {
  const stack = HelperTest.stack();
  new StandardNetwork(stack, 'TestNetworkNoNat', {
    name: 'TestNetworkNoNat',
    vpcCidr: '10.0.0.0/16',
    azCount: 2,
    natType: 'none',
  });
  const template = Template.fromStack(stack);

  // Verify no NAT gateways are created
  template.resourceCountIs('AWS::EC2::NatGateway', 0);

  // Verify no NAT instance infrastructure is created
  template.resourceCountIs('AWS::AutoScaling::AutoScalingGroup', 0);
  template.resourceCountIs('AWS::EC2::LaunchTemplate', 0);

  // Verify no default routes to NAT are created
  const allRoutes = template.findResources('AWS::EC2::Route', {
    Properties: {
      DestinationCidrBlock: '0.0.0.0/0',
    },
  });
  // Filter to only NAT instance routes (those with NetworkInterfaceId)
  const natRoutes = Object.values(allRoutes).filter(
    (route: any) => route.Properties.NetworkInterfaceId !== undefined,
  );
  // Should have routes for public subnets to IGW, but not for private subnets
  expect(Object.keys(allRoutes).length).toBeGreaterThan(0);
  // Verify no NAT instance routes exist
  expect(natRoutes.length).toBe(0);
});

test('StandardNetwork ignores subnet tags for disabled subnet groups', () => {
  const stack = HelperTest.stack();
  new StandardNetwork(stack, 'TestNetwork', {
    name: 'TestNetwork',
    vpcCidr: '10.0.0.0/16',
    azCount: 2,
    createPublicSubnets: false,
    createIntraSubnets: false,
    // Tags are supplied for groups that are not created. These must be
    // dropped rather than forwarded, since ExtendedVpc rejects tags naming
    // a group that does not exist.
    publicSubnetTags: {Tier: 'public'},
    intraSubnetTags: {Tier: 'intra'},
    databaseSubnetTags: {Tier: 'data'},
  });
  const template = Template.fromStack(stack);

  // Tags for the enabled group are still applied.
  template.resourcePropertiesCountIs(
    'AWS::EC2::Subnet',
    {Tags: Match.arrayWith([{Key: 'Tier', Value: 'data'}])},
    2,
  );
  // Tags naming the disabled groups reach nothing.
  template.resourcePropertiesCountIs(
    'AWS::EC2::Subnet',
    {Tags: Match.arrayWith([{Key: 'Tier', Value: 'public'}])},
    0,
  );
  template.resourcePropertiesCountIs(
    'AWS::EC2::Subnet',
    {Tags: Match.arrayWith([{Key: 'Tier', Value: 'intra'}])},
    0,
  );
});
