import {Duration, RemovalPolicy} from 'aws-cdk-lib';
import {type CorsRule, HttpMethods} from 'aws-cdk-lib/aws-s3';
import type {Construct} from 'constructs';
import {CloudFrontBucketV2} from '../../aws-s3/index';

/**
 * Properties for UploadBucket.
 */
export interface UploadBucketProps {
  /**
   * Optional bucket name. If not provided a name is generated.
   */
  readonly bucketName?: string;
  /**
   * Policy applied when the bucket is removed from the stack. Defaults to
   * RETAIN so uploaded files survive a stack replacement; DESTROY also auto
   * deletes objects.
   *
   * @default RemovalPolicy.RETAIN
   */
  readonly removalPolicy?: RemovalPolicy;
  /**
   * Web origins permitted to upload directly to S3 via a presigned
   * POST. Defaults to any origin; restrict this to the
   * app's domains in production.
   *
   * @default ['*']
   */
  readonly allowedOrigins?: string[];
  /**
   * Whether to keep prior versions of an object. Defaults to false; uploads
   * are addressed by an immutable, id-derived key so versioning is rarely
   * needed.
   *
   * @default false
   */
  readonly versioned?: boolean;
}

/**
 * S3 bucket that browsers upload to directly with a presigned POST, so CORS
 * permits cross-origin POST and PUT. Public access is blocked; put an
 * {@link UploadEdge} in front of the bucket to serve its files.
 */
export class UploadBucket extends CloudFrontBucketV2 {
  constructor(scope: Construct, id: string, props?: UploadBucketProps) {
    const cors: CorsRule[] = [
      {
        allowedOrigins: props?.allowedOrigins ?? ['*'],
        allowedMethods: [
          HttpMethods.POST,
          HttpMethods.PUT,
          HttpMethods.GET,
          HttpMethods.HEAD,
        ],
        allowedHeaders: ['*'],
        // Expose ETag so a client can verify the stored object after upload.
        exposedHeaders: ['ETag'],
        maxAge: 3000,
      },
    ];

    super(scope, id, {
      bucketName: props?.bucketName,
      removalPolicy: props?.removalPolicy ?? RemovalPolicy.RETAIN,
      versioned: props?.versioned,
      cors,
    });

    // Browser POSTs are never multipart, but a server or SDK writing here may be,
    // and the parts of an unfinished upload are billed until they are removed.
    this.bucket.addLifecycleRule({
      abortIncompleteMultipartUploadAfter: Duration.days(1),
    });
  }
}
