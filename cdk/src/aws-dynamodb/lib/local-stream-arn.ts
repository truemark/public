import {Stack} from 'aws-cdk-lib';
import type {ITable} from 'aws-cdk-lib/aws-dynamodb';
import {
  AwsCustomResource,
  AwsCustomResourcePolicy,
  PhysicalResourceId,
} from 'aws-cdk-lib/custom-resources';
import {Construct} from 'constructs';
import {
  type CustomResourceLogOptions,
  configureLogGroupForCustomResource,
} from '../../aws-lambda/lib/function-log-options';

/**
 * Properties for LocalStreamArn.
 */
export interface LocalStreamArnProps extends CustomResourceLogOptions {
  /**
   * The table whose replica stream ARN to resolve.
   */
  readonly table: ITable;
}

/**
 * Looks up the stream ARN of a global table's replica in the stack's own
 * region, for use as a Lambda event source. Every replica's stream ARN carries
 * its own label, so it cannot be derived from the primary region's, and a Lambda
 * function cannot read a stream in another region.
 *
 * The lookup runs when the resource is created or the table name changes, so a
 * stream that is turned off and on again under the same table is not noticed.
 */
export class LocalStreamArn extends Construct {
  readonly streamArn: string;

  constructor(scope: Construct, id: string, props: LocalStreamArnProps) {
    super(scope, id);
    const {tableName} = props.table;
    const describe = new AwsCustomResource(this, 'Describe', {
      logGroup: configureLogGroupForCustomResource(this, 'LogGroup', props),
      installLatestAwsSdk: false,
      onUpdate: {
        service: 'DynamoDB',
        action: 'describeTable',
        parameters: {TableName: tableName},
        physicalResourceId: PhysicalResourceId.of(`${tableName}-stream`),
        // DescribeTable returns the whole table, which can pass the 4 KB limit
        // on custom resource responses.
        outputPaths: ['Table.LatestStreamArn'],
      },
      policy: AwsCustomResourcePolicy.fromSdkCalls({
        // Not table.tableArn, which may name the primary region.
        resources: [
          Stack.of(this).formatArn({
            service: 'dynamodb',
            resource: 'table',
            resourceName: tableName,
          }),
        ],
      }),
    });
    // The table name is a literal when the table's stack is in another region, so
    // it does not make the lookup wait for the table.
    describe.node.addDependency(props.table);
    this.streamArn = describe.getResponseField('Table.LatestStreamArn');
  }
}
