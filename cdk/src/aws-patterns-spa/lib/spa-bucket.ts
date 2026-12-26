import {Duration, RemovalPolicy} from 'aws-cdk-lib';
import {CacheControl} from 'aws-cdk-lib/aws-s3-deployment';
import type {Construct} from 'constructs';
import {CloudFrontBucketV2} from '../../aws-s3/index';

/**
 * Properties for SpaBucket.
 */
export interface SpaBucketProps {
  /**
   * Optional bucket name. If not provided a name is generated.
   */
  readonly bucketName?: string;
  /**
   * Path to the built application to upload.
   */
  readonly path: string;
  /**
   * The index file of the application.
   *
   * @default 'index.html'
   */
  readonly indexFile?: string;
}

/**
 * Bucket holding a built single page application, for use behind a SpaEdge.
 * Every file but the index is cached for a year, so give the others hashed names.
 */
export class SpaBucket extends CloudFrontBucketV2 {
  constructor(scope: Construct, id: string, props: SpaBucketProps) {
    super(scope, id, {
      removalPolicy: RemovalPolicy.DESTROY,
      bucketName: props.bucketName,
    });
    const index = props.indexFile ?? 'index.html';
    // Never prune. A browser session that is already open still loads the
    // previous build's hashed assets, and deleting them would break it until
    // the page is reloaded.
    const assets = this.deploy({
      source: props.path,
      exclude: [index],
      cacheControl: [CacheControl.maxAge(Duration.days(365))],
      prune: false,
    });
    const indexDeployment = this.deploy({
      source: props.path,
      // `include` only re-admits files an `exclude` removed; on its own it
      // filters nothing and this would re-upload every asset with a 5s max-age.
      exclude: ['*'],
      include: [index],
      cacheControl: [CacheControl.maxAge(Duration.seconds(5))],
      prune: false,
    });
    // The uploads would otherwise run in parallel, and an index that lands first
    // names assets that do not exist yet.
    for (const deployment of indexDeployment) {
      deployment.node.addDependency(...assets);
    }
  }
}
