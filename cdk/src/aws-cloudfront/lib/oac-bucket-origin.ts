import {Stack} from 'aws-cdk-lib';
import {type IOrigin, S3OriginAccessControl} from 'aws-cdk-lib/aws-cloudfront';
import {S3BucketOrigin} from 'aws-cdk-lib/aws-cloudfront-origins';
import {Bucket, type IBucket} from 'aws-cdk-lib/aws-s3';
import type {Construct} from 'constructs';

/**
 * Origin for a bucket that already lets CloudFront read it through the given
 * Origin Access Control, as CloudFrontBucketV2 does.
 */
export function oacBucketOrigin(
  scope: Construct,
  id: string,
  bucket: IBucket,
  oacId: string,
): IOrigin {
  // CDK adds a statement naming the distribution to the policy of a bucket it
  // owns. From another stack that makes the two stacks depend on each other.
  const originBucket =
    Stack.of(bucket) === Stack.of(scope)
      ? bucket
      : Bucket.fromBucketAttributes(scope, `${id}Bucket`, {
          bucketName: bucket.bucketName,
          bucketRegionalDomainName: bucket.bucketRegionalDomainName,
        });
  return S3BucketOrigin.withOriginAccessControl(originBucket, {
    originAccessControl: S3OriginAccessControl.fromOriginAccessControlId(
      scope,
      `${id}Oac`,
      oacId,
    ),
  });
}
