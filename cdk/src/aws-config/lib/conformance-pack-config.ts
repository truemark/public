import {Token} from 'aws-cdk-lib';
import {Asset} from 'aws-cdk-lib/aws-s3-assets';
import type {Construct} from 'constructs';
import type {ConformancePackProps} from './conformance-pack';
import {getConformancePackTemplatePath} from './conformance-pack-templates';

const MAX_TEMPLATE_BODY_BYTES = 51_200;

interface ConformancePackConfig {
  readonly conformancePackName: string;
  readonly templateBody?: string;
  readonly templateS3Uri?: string;
  readonly deliveryS3Bucket?: string;
  readonly deliveryS3KeyPrefix?: string;
  readonly conformancePackInputParameters?: {
    parameterName: string;
    parameterValue: string;
  }[];
}

/**
 * Builds the properties shared by account and organization conformance packs.
 */
export function buildConformancePackConfig(
  scope: Construct,
  props: ConformancePackProps,
  maxNameLength: number,
): ConformancePackConfig {
  const conformancePackName = `${props.packNamePrefix ?? ''}${props.packName}`;
  if (
    !Token.isUnresolved(conformancePackName) &&
    (!/^[a-zA-Z][-a-zA-Z0-9]*$/.test(conformancePackName) ||
      conformancePackName.length > maxNameLength)
  ) {
    throw new Error(
      `Invalid conformance pack name: ${conformancePackName}. Names must start with a letter, contain only letters, numbers and hyphens, and be at most ${maxNameLength} characters`,
    );
  }

  const deliveryS3Bucket =
    props.deliveryBucket?.bucketName ?? props.deliveryBucketName;

  return {
    conformancePackName,
    ...buildTemplateSource(scope, props),
    deliveryS3Bucket,
    deliveryS3KeyPrefix: deliveryS3Bucket
      ? (props.deliveryS3KeyPrefix ?? 'config')
      : undefined,
    conformancePackInputParameters: props.inputParameters
      ? Object.entries(props.inputParameters).map(
          ([parameterName, parameterValue]) => ({
            parameterName,
            parameterValue,
          }),
        )
      : undefined,
  };
}

function buildTemplateSource(
  scope: Construct,
  props: ConformancePackProps,
): Pick<ConformancePackConfig, 'templateBody' | 'templateS3Uri'> {
  const {templateBody, templateS3Uri} = props;
  if (templateBody !== undefined && templateS3Uri !== undefined) {
    throw new Error(
      'Only one of templateBody or templateS3Uri may be provided',
    );
  }
  if (templateBody !== undefined) {
    if (
      !Token.isUnresolved(templateBody) &&
      Buffer.byteLength(templateBody) > MAX_TEMPLATE_BODY_BYTES
    ) {
      throw new Error(
        `templateBody exceeds ${MAX_TEMPLATE_BODY_BYTES} bytes. Use templateS3Uri instead`,
      );
    }
    return {templateBody};
  }
  if (templateS3Uri !== undefined) {
    if (
      !Token.isUnresolved(templateS3Uri) &&
      !templateS3Uri.startsWith('s3://')
    ) {
      throw new Error(`templateS3Uri must start with s3://: ${templateS3Uri}`);
    }
    return {templateS3Uri};
  }
  // The asset key is a content hash, so a changed template changes the URI and
  // triggers an update. It also avoids the templateBody size limit.
  const asset = new Asset(scope, 'Template', {
    path: getConformancePackTemplatePath(props.packName),
  });
  return {templateS3Uri: asset.s3ObjectUrl};
}
