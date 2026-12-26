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
