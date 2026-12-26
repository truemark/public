import {Vpc} from 'aws-cdk-lib/aws-ec2';
import {Cluster, ContainerImage} from 'aws-cdk-lib/aws-ecs';
import {
  ApplicationLoadBalancer,
  ListenerAction,
} from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import {CfnRecordSet, PublicHostedZone} from 'aws-cdk-lib/aws-route53';
import {expect, test} from 'vitest';
import {HelperTest} from '../../helper.test';
import {
  StandardApplicationFargateService,
  type StandardApplicationFargateServiceProps,
} from './standard-application-fargate-service';

function createService(props: Partial<StandardApplicationFargateServiceProps>) {
  const stack = HelperTest.stack();
  const vpc = new Vpc(stack, 'Vpc');
  const loadBalancer = new ApplicationLoadBalancer(stack, 'Alb', {vpc});
  const service = new StandardApplicationFargateService(stack, 'Service', {
    cluster: new Cluster(stack, 'Cluster', {vpc}),
    image: ContainerImage.fromRegistry('nginx:latest'),
    loadBalancer,
    listener: loadBalancer.addListener('Listener', {
      port: 80,
      defaultAction: ListenerAction.fixedResponse(404),
    }),
    targetGroupPriority: 1,
    domainZone: new PublicHostedZone(stack, 'Zone', {zoneName: 'example.com'}),
    ...props,
  });
  const names = service.node
    .findAll()
    .filter((child) => child instanceof CfnRecordSet)
    .map((record) => record.name);
  return {service, names: names.sort()};
}

test('Creates records for domainName and domainNames', () => {
  const {service, names} = createService({
    domainName: 'app.example.com',
    domainNames: ['www.example.com', 'example.com'],
  });
  expect(names).toEqual([
    'app.example.com.',
    'example.com.',
    'www.example.com.',
  ]);
  expect(Object.keys(service.domainRecords).sort()).toEqual([
    'app.example.com',
    'example.com',
    'www.example.com',
  ]);
  expect(service.route53Record).toBe(
    service.domainRecords['app.example.com'].route53Record,
  );
});

test('Creates one record for a repeated domain name', () => {
  const {names} = createService({
    domainName: 'app.example.com',
    domainNames: ['app.example.com', 'www.example.com', 'www.example.com'],
  });
  expect(names).toEqual(['app.example.com.', 'www.example.com.']);
});

test('Skips domain names outside the zone', () => {
  const {names} = createService({
    domainName: 'app.example.com',
    domainNames: ['www.other.com', 'www.notexample.com'],
  });
  expect(names).toEqual(['app.example.com.']);
});

test('Creates no records when skipCreateRoute53Records is set', () => {
  const {service, names} = createService({
    domainName: 'app.example.com',
    domainNames: ['www.example.com'],
    skipCreateRoute53Records: true,
  });
  expect(names).toEqual([]);
  expect(service.domainRecords).toEqual({});
});
