import type {CfnWebACL} from 'aws-cdk-lib/aws-wafv2';
import {ExtendedConstruct} from '../../aws-cdk/index';
import {defaultMetricName} from './default-metric-name';
import type {WebAclBuilder} from './web-acl-builder';

/**
 * Builder for creating WAFv2 rules with a fluent API. A rule is added to its
 * WebAclBuilder when it is constructed.
 * Similar to BehaviorBuilder for CloudFront distributions.
 */
export class WebAclRuleBuilder extends ExtendedConstruct {
  private _name?: string;
  private _priority?: number;
  private _action?: CfnWebACL.RuleActionProperty;
  private _overrideAction?: CfnWebACL.OverrideActionProperty;
  private _statement?: CfnWebACL.StatementProperty;
  private _visibilityConfig?: CfnWebACL.VisibilityConfigProperty;
  private readonly parentBuilder: WebAclBuilder;

  constructor(scope: WebAclBuilder, id: string) {
    super(scope, id);
    this.parentBuilder = scope;
    scope.addRule(this);
  }

  /**
   * Sets the name of the rule.
   */
  name(name: string): WebAclRuleBuilder {
    this._name = name;
    return this;
  }

  /**
   * Sets the priority of the rule. Lower numbers are processed first. Rules
   * without one get the lowest unused priorities, in the order they were added.
   */
  priority(priority: number): WebAclRuleBuilder {
    this._priority = priority;
    return this;
  }

  /**
   * Returns the priority set with priority(), or undefined if it is automatic.
   */
  get rulePriority(): number | undefined {
    return this._priority;
  }

  /**
   * Sets an allow action for the rule.
   */
  allowAction(): WebAclRuleBuilder {
    this._action = {allow: {}};
    this._overrideAction = undefined;
    return this;
  }

  /**
   * Sets a block action for the rule.
   */
  blockAction(): WebAclRuleBuilder {
    this._action = {block: {}};
    this._overrideAction = undefined;
    return this;
  }

  /**
   * Sets a count action for the rule.
   */
  countAction(): WebAclRuleBuilder {
    this._action = {count: {}};
    this._overrideAction = undefined;
    return this;
  }

  /**
   * Sets the override action to none (for managed rule groups).
   */
  overrideNone(): WebAclRuleBuilder {
    this._overrideAction = {none: {}};
    this._action = undefined;
    return this;
  }

  /**
   * Sets the override action to count (for managed rule groups).
   */
  overrideCount(): WebAclRuleBuilder {
    this._overrideAction = {count: {}};
    this._action = undefined;
    return this;
  }

  /**
   * Sets the visibility configuration for CloudWatch metrics and sampling.
   */
  visibilityConfig(
    metricName: string,
    cloudWatchMetricsEnabled: boolean = true,
    sampledRequestsEnabled: boolean = true,
  ): WebAclRuleBuilder {
    this._visibilityConfig = {
      metricName,
      cloudWatchMetricsEnabled,
      sampledRequestsEnabled,
    };
    return this;
  }

  /**
   * Configures an AWS managed rule group statement.
   */
  awsManagedRuleGroup(
    name: string,
    excludedRules?: string[],
    ruleActionOverrides?: CfnWebACL.RuleActionOverrideProperty[],
  ): WebAclRuleBuilder {
    this._statement = {
      managedRuleGroupStatement: {
        vendorName: 'AWS',
        name,
        excludedRules: excludedRules?.map((ruleName) => ({name: ruleName})),
        ruleActionOverrides,
      },
    };
    return this;
  }

  /**
   * Configures a custom managed rule group statement.
   */
  managedRuleGroup(
    vendorName: string,
    name: string,
    excludedRules?: string[],
    ruleActionOverrides?: CfnWebACL.RuleActionOverrideProperty[],
  ): WebAclRuleBuilder {
    this._statement = {
      managedRuleGroupStatement: {
        vendorName,
        name,
        excludedRules: excludedRules?.map((ruleName) => ({name: ruleName})),
        ruleActionOverrides,
      },
    };
    return this;
  }

  /**
   * Configures a rate-based statement with IP aggregation.
   */
  rateBasedRule(
    limit: number,
    scopeDownStatement?: CfnWebACL.StatementProperty,
    evaluationWindowSec: number = 300,
  ): WebAclRuleBuilder {
    this._statement = {
      rateBasedStatement: {
        limit,
        aggregateKeyType: 'IP',
        evaluationWindowSec,
        scopeDownStatement,
      },
    };
    return this;
  }

  /**
   * Configures a rate-based statement with forwarded IP aggregation.
   */
  rateBasedRuleForwardedIp(
    limit: number,
    headerName: string,
    fallbackBehavior: 'MATCH' | 'NO_MATCH',
    scopeDownStatement?: CfnWebACL.StatementProperty,
    evaluationWindowSec: number = 300,
  ): WebAclRuleBuilder {
    this._statement = {
      rateBasedStatement: {
        limit,
        aggregateKeyType: 'FORWARDED_IP',
        evaluationWindowSec,
        forwardedIpConfig: {
          headerName,
          fallbackBehavior,
        },
        scopeDownStatement,
      },
    };
    return this;
  }

  /**
   * Configures a geo match statement.
   */
  geoMatchRule(countryCodes: string[]): WebAclRuleBuilder {
    this._statement = {
      geoMatchStatement: {
        countryCodes,
      },
    };
    return this;
  }

  /**
   * Configures a byte match statement for URI path.
   */
  uriPathMatch(
    searchString: string,
    positionalConstraint: 'EXACTLY' | 'STARTS_WITH' | 'ENDS_WITH' | 'CONTAINS',
  ): WebAclRuleBuilder {
    this._statement = {
      byteMatchStatement: {
        searchString,
        fieldToMatch: {
          uriPath: {},
        },
        positionalConstraint,
        textTransformations: [
          {
            priority: 0,
            type: 'NONE',
          },
        ],
      },
    };
    return this;
  }

  /**
   * Configures a reference to a custom rule group.
   */
  ruleGroupReference(
    arn: string,
    excludedRules?: string[],
    ruleActionOverrides?: CfnWebACL.RuleActionOverrideProperty[],
  ): WebAclRuleBuilder {
    this._statement = {
      ruleGroupReferenceStatement: {
        arn,
        excludedRules: excludedRules?.map((name) => ({name})),
        ruleActionOverrides,
      },
    };
    return this;
  }

  /**
   * Combines multiple statements with AND logic.
   */
  andStatement(
    ...statements: CfnWebACL.StatementProperty[]
  ): WebAclRuleBuilder {
    this.requireNested('AND', statements);
    this._statement = {
      andStatement: {
        statements,
      },
    };
    return this;
  }

  /**
   * Combines multiple statements with OR logic.
   */
  orStatement(...statements: CfnWebACL.StatementProperty[]): WebAclRuleBuilder {
    this.requireNested('OR', statements);
    this._statement = {
      orStatement: {
        statements,
      },
    };
    return this;
  }

  /**
   * Sets a custom statement property directly for advanced use cases.
   */
  customStatement(statement: CfnWebACL.StatementProperty): WebAclRuleBuilder {
    this._statement = statement;
    return this;
  }

  /**
   * Builds and returns the rule configuration.
   *
   * @param automaticPriority used when priority() was not called.
   */
  buildRule(automaticPriority?: number): CfnWebACL.RuleProperty {
    const priority = this._priority ?? automaticPriority;
    if (this._name === undefined || this._name === '') {
      throw new Error('Rule name is required');
    }
    if (priority === undefined) {
      throw new Error(`Rule "${this._name}" requires a priority`);
    }
    if (this._statement === undefined) {
      throw new Error(`Rule "${this._name}" requires a statement`);
    }

    return {
      name: this._name,
      priority,
      statement: this._statement,
      visibilityConfig: this._visibilityConfig ?? {
        sampledRequestsEnabled: true,
        cloudWatchMetricsEnabled: true,
        metricName: defaultMetricName(this, this._name),
      },
      ...this.resolveAction(this._statement),
    };
  }

  private requireNested(
    operator: string,
    statements: CfnWebACL.StatementProperty[],
  ): void {
    if (statements.length < 2) {
      throw new Error(
        `Rule "${this._name}" needs at least two statements to combine with ${operator}`,
      );
    }
  }

  private resolveAction(
    statement: CfnWebACL.StatementProperty,
  ): Pick<CfnWebACL.RuleProperty, 'action' | 'overrideAction'> {
    const isRuleGroup =
      statement.managedRuleGroupStatement !== undefined ||
      statement.ruleGroupReferenceStatement !== undefined;

    if (isRuleGroup) {
      if (this._action !== undefined) {
        throw new Error(
          `Rule "${this._name}" uses a rule group statement and must use overrideAction, not action. ` +
            `Use .overrideCount() or .overrideNone() instead of .countAction(), .allowAction(), or .blockAction().`,
        );
      }
      return {
        overrideAction:
          this._overrideAction ??
          (this.parentBuilder.ruleGroupsMode === 'active'
            ? {none: {}}
            : {count: {}}),
      };
    }

    if (this._overrideAction !== undefined) {
      throw new Error(
        `Rule "${this._name}" does not use a rule group statement and must use action, not overrideAction. ` +
          `Use .countAction(), .allowAction(), or .blockAction() instead of .overrideCount() or .overrideNone().`,
      );
    }
    return {action: this._action ?? {count: {}}};
  }

  /**
   * Creates a new rule builder on the parent WebAclBuilder.
   */
  rule(name: string): WebAclRuleBuilder {
    return this.parentBuilder.rule(name);
  }

  /**
   * Creates the CfnWebACL resource from the parent builder.
   */
  toWebAcl(): CfnWebACL {
    return this.parentBuilder.toWebAcl();
  }
}
