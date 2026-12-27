import {Match, Template} from 'aws-cdk-lib/assertions';
import {
  IpAddresses,
  type SubnetConfiguration,
  SubnetType,
} from 'aws-cdk-lib/aws-ec2';
import {expect, test} from 'vitest';
import {HelperTest} from '../../helper.test';
import {ExtendedVpc} from './extended-vpc';

const SUBNET_CONFIGURATION: SubnetConfiguration[] = [
  {
    name: 'private',
    subnetType: SubnetType.PRIVATE_WITH_EGRESS,
    cidrMask: 19,
  },
  {name: 'public', subnetType: SubnetType.PUBLIC, cidrMask: 22},
  {name: 'intra', subnetType: SubnetType.PRIVATE_ISOLATED, cidrMask: 22},
];

test('ExtendedVpc applies tags to the named subnet group only', () => {
  const stack = HelperTest.stack();
  new ExtendedVpc(stack, 'TestVpc', {
    maxAzs: 2,
    natGateways: 0,
    ipAddresses: IpAddresses.cidr('10.0.0.0/16'),
    subnetConfiguration: SUBNET_CONFIGURATION,
    subnetGroupTags: {
      intra: {'kubernetes.io/role/internal-elb': '1'},
    },
  });
  const template = Template.fromStack(stack);

  // Both intra subnets carry the tag.
  template.resourcePropertiesCountIs(
    'AWS::EC2::Subnet',
    {
      Tags: Match.arrayWith([
        {Key: 'kubernetes.io/role/internal-elb', Value: '1'},
      ]),
    },
    2,
  );

  // The other four subnets do not, so the tag did not leak across groups.
  template.resourceCountIs('AWS::EC2::Subnet', 6);
});

test('ExtendedVpc rejects tags for a subnet group that does not exist', () => {
  const stack = HelperTest.stack();

  expect(() => {
    new ExtendedVpc(stack, 'TestVpc', {
      maxAzs: 2,
      natGateways: 0,
      ipAddresses: IpAddresses.cidr('10.0.0.0/16'),
      subnetConfiguration: SUBNET_CONFIGURATION,
      subnetGroupTags: {
        // 'database' is not in SUBNET_CONFIGURATION.
        database: {Tier: 'data'},
      },
    });
  }).toThrow(/Cannot apply tags to subnet group "database": no such group/);
});

test('ExtendedVpc attaches gateway endpoints to non-public groups by default', () => {
  const stack = HelperTest.stack();
  const vpc = new ExtendedVpc(stack, 'TestVpc', {
    maxAzs: 2,
    natGateways: 0,
    ipAddresses: IpAddresses.cidr('10.0.0.0/16'),
    subnetConfiguration: SUBNET_CONFIGURATION,
    createS3Endpoint: true,
    createDynamoDbEndpoint: true,
  });
  const template = Template.fromStack(stack);

  expect(vpc.s3GatewayEndpoint).toBeDefined();
  expect(vpc.dynamoDbGatewayEndpoint).toBeDefined();
  template.resourceCountIs('AWS::EC2::VPCEndpoint', 2);

  // Each endpoint is attached to the private and intra route tables, but not
  // the public ones: 2 AZs x 2 non-public groups = 4 route tables.
  for (const endpoint of Object.values(
    template.findResources('AWS::EC2::VPCEndpoint'),
  )) {
    expect(endpoint.Properties.RouteTableIds).toHaveLength(4);
  }
});

test('ExtendedVpc creates no gateway endpoints by default', () => {
  const stack = HelperTest.stack();
  const vpc = new ExtendedVpc(stack, 'TestVpc', {
    maxAzs: 2,
    natGateways: 0,
    ipAddresses: IpAddresses.cidr('10.0.0.0/16'),
    subnetConfiguration: SUBNET_CONFIGURATION,
  });

  expect(vpc.s3GatewayEndpoint).toBeUndefined();
  expect(vpc.dynamoDbGatewayEndpoint).toBeUndefined();
  Template.fromStack(stack).resourceCountIs('AWS::EC2::VPCEndpoint', 0);
});

test('ExtendedVpc honors explicit gatewayEndpointSubnets', () => {
  const stack = HelperTest.stack();
  new ExtendedVpc(stack, 'TestVpc', {
    maxAzs: 2,
    natGateways: 0,
    ipAddresses: IpAddresses.cidr('10.0.0.0/16'),
    subnetConfiguration: SUBNET_CONFIGURATION,
    createS3Endpoint: true,
    gatewayEndpointSubnets: [{subnetGroupName: 'intra'}],
  });
  const template = Template.fromStack(stack);

  // Only the two intra route tables, rather than all four non-public ones.
  for (const endpoint of Object.values(
    template.findResources('AWS::EC2::VPCEndpoint'),
  )) {
    expect(endpoint.Properties.RouteTableIds).toHaveLength(2);
  }
});

test('ExtendedVpc reports subnet groups from an explicit configuration', () => {
  const stack = HelperTest.stack();
  const vpc = new ExtendedVpc(stack, 'TestVpc', {
    maxAzs: 2,
    natGateways: 0,
    ipAddresses: IpAddresses.cidr('10.0.0.0/16'),
    subnetConfiguration: [
      ...SUBNET_CONFIGURATION,
      {name: 'reserved', subnetType: SubnetType.PUBLIC, reserved: true},
    ],
  });

  // Reserved groups allocate address space but create no subnets, so they are
  // not reported and cannot be tagged or looked up.
  expect(vpc.subnetGroupNames).toEqual(['private', 'public', 'intra']);
  expect(vpc.hasSubnetGroup('intra')).toBe(true);
  expect(vpc.hasSubnetGroup('reserved')).toBe(false);
  expect(vpc.hasSubnetGroup('database')).toBe(false);

  expect(vpc.subnetGroupIds('intra')).toHaveLength(2);
  // Undefined rather than the throw selectSubnets would raise.
  expect(vpc.subnetGroupIds('database')).toBeUndefined();
});

// The subnet groups ExtendedVpc reports when subnetConfiguration is omitted
// are derived from Vpc.DEFAULT_SUBNETS / DEFAULT_SUBNETS_NO_NAT. These two
// tests pin that derivation against the subnets Vpc actually creates, so the
// helpers cannot silently drift from CDK's own defaulting.
test('ExtendedVpc reports the default subnet groups', () => {
  const stack = HelperTest.stack();
  const vpc = new ExtendedVpc(stack, 'TestVpc', {maxAzs: 2});

  expect(vpc.subnetGroupNames).toEqual(['Public', 'Private']);
  expect(vpc.subnetGroupIds('Public')).toHaveLength(2);
  expect(vpc.subnetGroupIds('Private')).toHaveLength(2);
  expect(vpc.subnetGroupIds('Isolated')).toBeUndefined();
});

test('ExtendedVpc reports the default subnet groups with no NAT', () => {
  const stack = HelperTest.stack();
  const vpc = new ExtendedVpc(stack, 'TestVpc', {maxAzs: 2, natGateways: 0});

  expect(vpc.subnetGroupNames).toEqual(['Public', 'Isolated']);
  expect(vpc.subnetGroupIds('Public')).toHaveLength(2);
  expect(vpc.subnetGroupIds('Isolated')).toHaveLength(2);
  expect(vpc.subnetGroupIds('Private')).toBeUndefined();
});
