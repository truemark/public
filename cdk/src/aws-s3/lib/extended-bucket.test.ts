import {Template} from 'aws-cdk-lib/assertions';
import {Source} from 'aws-cdk-lib/aws-s3-deployment';
import {expect, test} from 'vitest';
import {HelperTest} from '../../helper.test';
import {ExtendedBucket} from './extended-bucket';

test('deploy sets the content type and returns the deployments', () => {
  const stack = HelperTest.stack();
  const deployments = new ExtendedBucket(stack, 'Bucket', {}).deploy([
    {source: Source.data('a', 'a'), contentType: 'application/json'},
    {source: Source.data('b', 'b')},
  ]);
  expect(deployments.map((d) => d.node.id)).toEqual(['Deploy', 'Deploy1']);
  Template.fromStack(stack).hasResourceProperties(
    'Custom::CDKBucketDeployment',
    {SystemMetadata: {'content-type': 'application/json'}},
  );
});
