import {ArnFormat, type RemovalPolicy, Stack} from 'aws-cdk-lib';
import {LogGroup, RetentionDays} from 'aws-cdk-lib/aws-logs';
import {
  CfnLoggingConfiguration,
  CfnWebACL,
  type CfnWebACLProps,
} from 'aws-cdk-lib/aws-wafv2';
import type {Construct} from 'constructs';
import {ExtendedConstruct} from '../../aws-cdk/index';
import {defaultMetricName} from './default-metric-name';
import {WebAclRuleBuilder} from './web-acl-rule-builder';

export type WebAclScope = 'CLOUDFRONT' | 'REGIONAL';

export type WebAclRuleGroupsMode = 'count' | 'active';

const DEFAULT_GEO_COUNTRIES = ['CN', 'RU', 'KP'];

export interface WebAclLoginRateLimitOptions {
  /**
   * Requests whose URI path starts with this value are counted.
   */
  readonly path: string;
  /**
   * Requests allowed per source IP in five minutes. Users behind a shared IP
   * share the limit. Behind a proxy the source IP is the proxy's, so use
   * WebAclRuleBuilder.rateBasedRuleForwardedIp() there instead.
   */
  readonly limit: number;
  /**
   * What to do with requests over the limit.
   *
   * @default 'block'
   */
  readonly action?: 'count' | 'block';
}

export interface WebAclBaselineRulesOptions {
  /**
   * Include the AWS Common Rule Set.
   *
   * @default true
   */
  readonly commonRuleSet?: boolean;
  /**
   * Include the AWS Known Bad Inputs Rule Set.
   *
   * @default true
   */
  readonly knownBadInputs?: boolean;
  /**
   * Include the AWS Anonymous IP List.
   *
   * @default true
   */
  readonly anonymousIpList?: boolean;
  /**
   * Include the Amazon IP Reputation List.
   *
   * @default true
   */
  readonly ipReputationList?: boolean;
  /**
   * Count source IPs that send more than this many requests in five minutes.
   * Never blocks. Set to false to leave the rule out.
   *
   * @default 100
   */
  readonly rateLimit?: number | false;
  /**
   * Count requests from these countries. Never blocks. Set to an empty array to
   * leave the rule out.
   *
   * @default ['CN', 'RU', 'KP']
   */
  readonly geoCountries?: string[];
  /**
   * Rate limit a login path.
   *
   * @default - no login rate limit
   */
  readonly loginRateLimit?: WebAclLoginRateLimitOptions;
}

/**
 * Builder for creating WAFv2 WebACLs with a fluent API.
 * Similar to DistributionBuilder for CloudFront distributions.
 *
 * The WebACL starts with no rules. Call withBaselineRules() for a standard set.
 */
export class WebAclBuilder extends ExtendedConstruct {
  private _name?: string;
  private _scope: WebAclScope;
  private _defaultAction: CfnWebACL.DefaultActionProperty = {allow: {}};
  private _description?: string;
  private _visibilityConfig?: CfnWebACL.VisibilityConfigProperty;
  private _logRetention?: RetentionDays;
  private _logRemovalPolicy?: RemovalPolicy;
  private _enableLogging: boolean = true;
  private _customResponseBodies?: {
    [key: string]: CfnWebACL.CustomResponseBodyProperty;
  };
  private _tokenDomains?: string[];
  private _ruleGroupsMode: WebAclRuleGroupsMode = 'count';
  private rules: WebAclRuleBuilder[] = [];

  constructor(scope: Construct, id: string, wafScope: WebAclScope) {
    super(scope, id);
    this._scope = wafScope;
  }

  /**
   * Sets the name of the WebACL. CloudFormation generates one by default.
   */
  name(name: string): WebAclBuilder {
    this._name = name;
    return this;
  }

  /**
   * Sets the description of the WebACL.
   */
  description(description: string): WebAclBuilder {
    this._description = description;
    return this;
  }

  /**
   * Sets the default action to allow. This is the default.
   */
  defaultAllow(): WebAclBuilder {
    this._defaultAction = {allow: {}};
    return this;
  }

  /**
   * Sets the default action to block.
   */
  defaultBlock(): WebAclBuilder {
    this._defaultAction = {block: {}};
    return this;
  }

  /**
   * Sets the visibility configuration for the WebACL.
   */
  visibilityConfig(
    metricName: string,
    cloudWatchMetricsEnabled: boolean = true,
    sampledRequestsEnabled: boolean = true,
  ): WebAclBuilder {
    this._visibilityConfig = {
      metricName,
      cloudWatchMetricsEnabled,
      sampledRequestsEnabled,
    };
    return this;
  }

  /**
   * Sets the CloudWatch log retention period.
   */
  logRetention(retention: RetentionDays): WebAclBuilder {
    this._logRetention = retention;
    return this;
  }

  /**
   * Sets the removal policy of the log group. Its name is fixed, so a retained
   * group must be deleted before the same stack can be deployed again.
   *
   * @default RemovalPolicy.RETAIN
   */
  logRemovalPolicy(policy: RemovalPolicy): WebAclBuilder {
    this._logRemovalPolicy = policy;
    return this;
  }

  /**
   * Enables or disables logging to CloudWatch Logs. Enabled by default.
   */
  enableLogging(enabled: boolean): WebAclBuilder {
    this._enableLogging = enabled;
    return this;
  }

  /**
   * Sets custom response bodies.
   */
  customResponseBodies(bodies: {
    [key: string]: CfnWebACL.CustomResponseBodyProperty;
  }): WebAclBuilder {
    this._customResponseBodies = bodies;
    return this;
  }

  /**
   * Sets token domains for CAPTCHA/Challenge.
   */
  tokenDomains(domains: string[]): WebAclBuilder {
    this._tokenDomains = domains;
    return this;
  }

  /**
   * Sets the mode of every rule group in the WebACL, whenever it was added:
   * 'count' for testing, 'active' to enforce. A rule that calls overrideCount()
   * or overrideNone() keeps its own setting.
   *
   * @default 'count'
   */
  managedRuleGroupsMode(mode: WebAclRuleGroupsMode): WebAclBuilder {
    this._ruleGroupsMode = mode;
    return this;
  }

  /**
   * Returns the mode set with managedRuleGroupsMode().
   */
  get ruleGroupsMode(): WebAclRuleGroupsMode {
    return this._ruleGroupsMode;
  }

  /**
   * Adds the standard rules: four AWS managed rule groups, plus a rate limit and
   * a geo match that only count. Turn a rule off here before adding your own
   * version of it, because rule names must be unique.
   */
  withBaselineRules(options: WebAclBaselineRulesOptions = {}): WebAclBuilder {
    if (options.commonRuleSet ?? true) {
      this.addCommonRuleSet();
    }
    if (options.knownBadInputs ?? true) {
      this.addKnownBadInputsRuleSet();
    }
    if (options.anonymousIpList ?? true) {
      this.addAnonymousIpList();
    }
    if (options.ipReputationList ?? true) {
      this.addIpReputationList();
    }

    // The rule only counts, so a low threshold reports heavy clients without
    // affecting them.
    const rateLimit = options.rateLimit ?? 100;
    if (rateLimit !== false) {
      this.rule('RateLimit-AllEndpoints')
        .rateBasedRule(rateLimit)
        .countAction()
        .visibilityConfig('RateLimitAllEndpointsMetric');
    }

    const login = options.loginRateLimit;
    if (login !== undefined) {
      const rule = this.rule('RateLimit-Login')
        .rateBasedRule(login.limit, {
          byteMatchStatement: {
            searchString: login.path,
            fieldToMatch: {uriPath: {}},
            positionalConstraint: 'STARTS_WITH',
            textTransformations: [{priority: 0, type: 'NONE'}],
          },
        })
        .visibilityConfig('RateLimitLoginMetric');
      if (login.action === 'count') {
        rule.countAction();
      } else {
        rule.blockAction();
      }
    }

    const geoCountries = options.geoCountries ?? DEFAULT_GEO_COUNTRIES;
    if (geoCountries.length > 0) {
      this.rule('GeoCount-HighRiskCountries')
        .geoMatchRule(geoCountries)
        .countAction()
        .visibilityConfig('GeoCountHighRiskCountriesMetric');
    }
    return this;
  }

  /**
   * Adds AWS Managed Rules Common Rule Set.
   */
  addCommonRuleSet(excludedRules?: string[]): WebAclBuilder {
    return this.addAwsManagedRuleGroup(
      'AWSManagedRulesCommonRuleSet',
      'AWS-AWSManagedRulesCommonRuleSet',
      excludedRules,
    );
  }

  /**
   * Adds AWS Managed Rules Known Bad Inputs Rule Set.
   */
  addKnownBadInputsRuleSet(excludedRules?: string[]): WebAclBuilder {
    return this.addAwsManagedRuleGroup(
      'AWSManagedRulesKnownBadInputsRuleSet',
      'AWS-AWSManagedRulesKnownBadInputsRuleSet',
      excludedRules,
    );
  }

  /**
   * Adds AWS Managed Rules Amazon IP Reputation List.
   */
  addIpReputationList(excludedRules?: string[]): WebAclBuilder {
    return this.addAwsManagedRuleGroup(
      'AWSManagedRulesAmazonIpReputationList',
      'AWS-AWSManagedRulesAmazonIpReputationList',
      excludedRules,
    );
  }

  /**
   * Adds AWS Managed Rules SQL Injection Rule Set.
   */
  addSqlInjectionRuleSet(excludedRules?: string[]): WebAclBuilder {
    return this.addAwsManagedRuleGroup(
      'AWSManagedRulesSQLiRuleSet',
      'AWS-AWSManagedRulesSQLiRuleSet',
      excludedRules,
    );
  }

  /**
   * Adds AWS Managed Rules Linux Operating System Rule Set.
   */
  addLinuxRuleSet(excludedRules?: string[]): WebAclBuilder {
    return this.addAwsManagedRuleGroup(
      'AWSManagedRulesLinuxRuleSet',
      'AWS-AWSManagedRulesLinuxRuleSet',
      excludedRules,
    );
  }

  /**
   * Adds AWS Managed Rules Unix Operating System Rule Set.
   */
  addUnixRuleSet(excludedRules?: string[]): WebAclBuilder {
    return this.addAwsManagedRuleGroup(
      'AWSManagedRulesUnixRuleSet',
      'AWS-AWSManagedRulesUnixRuleSet',
      excludedRules,
    );
  }

  /**
   * Adds AWS Managed Rules Windows Operating System Rule Set.
   */
  addWindowsRuleSet(excludedRules?: string[]): WebAclBuilder {
    return this.addAwsManagedRuleGroup(
      'AWSManagedRulesWindowsRuleSet',
      'AWS-AWSManagedRulesWindowsRuleSet',
      excludedRules,
    );
  }

  /**
   * Adds AWS Managed Rules PHP Application Rule Set.
   */
  addPhpRuleSet(excludedRules?: string[]): WebAclBuilder {
    return this.addAwsManagedRuleGroup(
      'AWSManagedRulesPHPRuleSet',
      'AWS-AWSManagedRulesPHPRuleSet',
      excludedRules,
    );
  }

  /**
   * Adds AWS Managed Rules WordPress Application Rule Set.
   */
  addWordPressRuleSet(excludedRules?: string[]): WebAclBuilder {
    return this.addAwsManagedRuleGroup(
      'AWSManagedRulesWordPressRuleSet',
      'AWS-AWSManagedRulesWordPressRuleSet',
      excludedRules,
    );
  }

  /**
   * Adds AWS Managed Rules Anonymous IP List. HostingProviderIPList only counts
   * unless ruleActionOverrides is given.
   */
  addAnonymousIpList(
    excludedRules?: string[],
    ruleActionOverrides: CfnWebACL.RuleActionOverrideProperty[] = [
      {name: 'HostingProviderIPList', actionToUse: {count: {}}},
    ],
  ): WebAclBuilder {
    return this.addAwsManagedRuleGroup(
      'AWSManagedRulesAnonymousIpList',
      'AWS-AWSManagedRulesAnonymousIpList',
      excludedRules,
      ruleActionOverrides,
    );
  }

  /**
   * Adds an AWS managed rule group by name.
   */
  addAwsManagedRuleGroup(
    name: string,
    displayName: string,
    excludedRules?: string[],
    ruleActionOverrides?: CfnWebACL.RuleActionOverrideProperty[],
  ): WebAclBuilder {
    const rule = this.rule(displayName);
    rule
      .awsManagedRuleGroup(name, excludedRules, ruleActionOverrides)
      .visibilityConfig(defaultMetricName(rule, name));
    return this;
  }

  /**
   * Adds a rule that blocks traffic from the given countries.
   */
  addGeoBlockRule(
    countryCodes: string[] = DEFAULT_GEO_COUNTRIES,
    ruleName: string = 'GeoBlock',
  ): WebAclBuilder {
    this.rule(ruleName).geoMatchRule(countryCodes).blockAction();
    return this;
  }

  /**
   * Creates a new custom rule builder.
   */
  rule(name: string): WebAclRuleBuilder {
    // Rules constructed directly choose their own IDs, which may match these.
    let index = this.rules.length;
    while (this.node.tryFindChild(`GeneratedRule${index}`) !== undefined) {
      index++;
    }
    return new WebAclRuleBuilder(this, `GeneratedRule${index}`).name(name);
  }

  /**
   * Adds a rule builder to the WebACL (used internally by WebAclRuleBuilder).
   */
  addRule(builder: WebAclRuleBuilder): WebAclBuilder {
    if (!this.rules.includes(builder)) {
      this.rules.push(builder);
    }
    return this;
  }

  private buildRules(): CfnWebACL.RuleProperty[] {
    const reserved = new Set<number>();
    for (const rule of this.rules) {
      const priority = rule.rulePriority;
      if (priority === undefined) {
        continue;
      }
      if (reserved.has(priority)) {
        throw new Error(`More than one rule has priority ${priority}`);
      }
      reserved.add(priority);
    }

    const names = new Set<string>();
    let next = 0;
    return this.rules.map((builder) => {
      while (reserved.has(next)) {
        next++;
      }
      const rule = builder.buildRule(
        builder.rulePriority === undefined ? next++ : undefined,
      );
      if (names.has(rule.name)) {
        throw new Error(`More than one rule is named "${rule.name}"`);
      }
      names.add(rule.name);
      return rule;
    });
  }

  /**
   * Builds and returns the WebACL properties.
   */
  buildWebAclProps(): CfnWebACLProps {
    return {
      name: this._name,
      scope: this._scope,
      defaultAction: this._defaultAction,
      visibilityConfig: this._visibilityConfig ?? {
        sampledRequestsEnabled: true,
        cloudWatchMetricsEnabled: true,
        metricName: defaultMetricName(this, this._name),
      },
      rules: this.buildRules(),
      description: this._description,
      customResponseBodies: this._customResponseBodies,
      tokenDomains: this._tokenDomains,
    };
  }

  /**
   * Creates the CfnWebACL resource and optionally logging.
   */
  toWebAcl(): CfnWebACL {
    const webAcl = new CfnWebACL(this, 'WebACL', this.buildWebAclProps());

    if (this._enableLogging) {
      const logGroupName = `aws-waf-logs-${this._scope.toLowerCase()}-${this.node.addr}`;
      const logGroup = new LogGroup(this, 'LogGroup', {
        logGroupName,
        retention: this._logRetention ?? RetentionDays.ONE_YEAR,
        removalPolicy: this._logRemovalPolicy,
      });

      const logging = new CfnLoggingConfiguration(
        this,
        'LoggingConfiguration',
        {
          resourceArn: webAcl.attrArn,
          // logGroupArn ends in ':*'; AWS WAF documents the log group ARN without it.
          logDestinationConfigs: [
            Stack.of(this).formatArn({
              service: 'logs',
              resource: 'log-group',
              resourceName: logGroupName,
              arnFormat: ArnFormat.COLON_RESOURCE_NAME,
            }),
          ],
        },
      );
      // The ARN is built from the name, so CloudFormation no longer infers the order.
      logging.node.addDependency(logGroup);
    }

    return webAcl;
  }
}
