import {Match, Template} from 'aws-cdk-lib/assertions';
import {expect, test} from 'vitest';
import {HelperTest} from '../../helper.test';
import {GraphEdge, type GraphEdgeProps} from './graph-edge';

function edgeTemplate(props?: Partial<GraphEdgeProps>) {
  const stack = HelperTest.stack();
  new GraphEdge(stack, 'Graph', {
    originZone: 'example.com',
    zones: ['example.com'],
    prefix: 'graph',
    originPrefix: 'graph-origin',
    ...props,
  });
  return Template.fromStack(stack);
}

test('GraphEdge keeps origin request headers out of the cache key', () => {
  const template = edgeTemplate({
    originRequestHeaders: ['CloudFront-Viewer-Address'],
  });
  const json = (type: string) => JSON.stringify(template.findResources(type));
  expect(json('AWS::CloudFront::OriginRequestPolicy')).toContain(
    'CloudFront-Viewer-Address',
  );
  expect(json('AWS::CloudFront::CachePolicy')).not.toContain(
    'CloudFront-Viewer-Address',
  );
});

test('GraphEdge adds custom headers to the default origin', () => {
  edgeTemplate({
    originCustomHeaders: {'origin-verify': 'value'},
  }).hasResourceProperties('AWS::CloudFront::Distribution', {
    DistributionConfig: {
      Origins: [
        Match.objectLike({
          OriginCustomHeaders: [
            {HeaderName: 'origin-verify', HeaderValue: 'value'},
          ],
        }),
      ],
    },
  });
});

test('GraphEdge creates no records for additional domains', () => {
  const template = edgeTemplate({
    additionalDomains: [{prefix: 'api', zone: 'example.net'}],
    additionalCertificateDomains: [{prefix: 'old', zone: 'example.org'}],
  });
  template.hasResourceProperties('AWS::CloudFront::Distribution', {
    DistributionConfig: {Aliases: ['graph.example.com', 'api.example.net']},
  });
  template.hasResourceProperties('AWS::CertificateManager::Certificate', {
    DomainName: 'graph.example.com',
    SubjectAlternativeNames: ['api.example.net', 'old.example.org'],
  });
  template.resourceCountIs('AWS::Route53::RecordSet', 1);
});

test('GraphEdge caches per Origin and lists each header once', () => {
  const template = edgeTemplate({
    additionalHeaders: ['Signature'],
    extraBehaviors: [{path: 'webhook', originPrefix: 'webhook-origin'}],
  });
  const cachePolicies = Object.values(
    template.findResources('AWS::CloudFront::CachePolicy'),
  );
  expect(cachePolicies).toHaveLength(2);
  for (const policy of cachePolicies) {
    expect(
      policy.Properties.CachePolicyConfig
        .ParametersInCacheKeyAndForwardedToOrigin.HeadersConfig.Headers,
    ).toContain('Origin');
  }
  for (const policy of Object.values(
    template.findResources('AWS::CloudFront::OriginRequestPolicy'),
  )) {
    const headers: string[] =
      policy.Properties.OriginRequestPolicyConfig.HeadersConfig.Headers;
    expect(headers).toContain('Origin');
    expect(new Set(headers).size).toBe(headers.length);
  }
});

test('GraphEdge serves several paths from one origin', () => {
  edgeTemplate({
    extraBehaviors: [
      {path: 'webhook/a', originPrefix: 'webhook-origin'},
      {path: 'webhook/b', originPrefix: 'webhook-origin'},
      {path: 'health', originPrefix: 'graph-origin'},
    ],
  }).hasResourceProperties('AWS::CloudFront::Distribution', {
    DistributionConfig: {
      Origins: [
        Match.objectLike({Id: 'graph-origin'}),
        Match.objectLike({Id: 'webhook-origin'}),
      ],
    },
  });
});

test('GraphEdge sends the custom headers to every origin', () => {
  const [distribution] = Object.values(
    edgeTemplate({
      originCustomHeaders: {'origin-verify': 'value'},
      extraBehaviors: [{path: 'webhook', originPrefix: 'webhook-origin'}],
    }).findResources('AWS::CloudFront::Distribution'),
  );
  const origins = distribution.Properties.DistributionConfig.Origins;
  expect(origins).toHaveLength(2);
  for (const origin of origins) {
    expect(origin.OriginCustomHeaders).toEqual([
      {HeaderName: 'origin-verify', HeaderValue: 'value'},
    ]);
  }
});
