import {Token} from 'aws-cdk-lib';
import {CfnOrganizationConformancePack} from 'aws-cdk-lib/aws-config';
import {Construct} from 'constructs';
import type {ConformancePackProps} from './conformance-pack';
import {buildConformancePackConfig} from './conformance-pack-config';

/**
 * Properties for OrganizationConformancePack.
 *
 * If a delivery bucket is provided, its name must start with awsconfigconforms.
 */
export interface OrganizationConformancePackProps extends ConformancePackProps {
  /**
   * AWS accounts to exclude from the conformance pack.
   *
   * @default - No excluded accounts
   */
  readonly excludedAccounts?: string[];
}

/**
 * Deploys an AWS Config conformance pack to every account in an AWS
 * Organization.
 *
 * Must be deployed from the management account or a delegated administrator, and
 * AWS Config recording must be enabled in the member accounts first.
 */
export class OrganizationConformancePack extends Construct {
  /**
   * The underlying CfnOrganizationConformancePack resource.
   */
  readonly conformancePack: CfnOrganizationConformancePack;

  /**
   * The name of the organization conformance pack, including the prefix.
   */
  readonly conformancePackName: string;

  constructor(
    scope: Construct,
    id: string,
    props: OrganizationConformancePackProps,
  ) {
    super(scope, id);
    const {conformancePackName, ...config} = buildConformancePackConfig(
      this,
      props,
      128,
    );
    if (
      config.deliveryS3Bucket !== undefined &&
      !Token.isUnresolved(config.deliveryS3Bucket) &&
      !config.deliveryS3Bucket.startsWith('awsconfigconforms')
    ) {
      throw new Error(
        `Organization conformance pack delivery bucket names must start with awsconfigconforms: ${config.deliveryS3Bucket}`,
      );
    }
    this.conformancePackName = conformancePackName;
    this.conformancePack = new CfnOrganizationConformancePack(
      this,
      'Resource',
      {
        ...config,
        organizationConformancePackName: conformancePackName,
        excludedAccounts: props.excludedAccounts,
      },
    );
  }
}
