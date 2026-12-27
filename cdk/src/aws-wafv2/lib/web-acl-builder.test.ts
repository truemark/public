import {CfnParameter, RemovalPolicy, Token} from 'aws-cdk-lib';
import {Match, Template} from 'aws-cdk-lib/assertions';
import type {CfnWebACL} from 'aws-cdk-lib/aws-wafv2';
import {expect, test} from 'vitest';
import {HelperTest} from '../../helper.test';
import {WebAclBuilder} from './web-acl-builder';
import {WebAclRuleBuilder} from './web-acl-rule-builder';

function newBuilder(): WebAclBuilder {
  return new WebAclBuilder(HelperTest.stack(), 'Acl', 'REGIONAL');
}

function rulesOf(builder: WebAclBuilder): CfnWebACL.RuleProperty[] {
  return builder.buildWebAclProps().rules as CfnWebACL.RuleProperty[];
}

function priorities(builder: WebAclBuilder): Record<string, number> {
  return Object.fromEntries(rulesOf(builder).map((r) => [r.name, r.priority]));
}

test('Starts with no rules', () => {
  expect(rulesOf(newBuilder())).toEqual([]);
});

test('Baseline rules only count by default', () => {
  const rules = rulesOf(newBuilder().withBaselineRules());
  expect(rules.map((r) => [r.name, r.priority])).toEqual([
    ['AWS-AWSManagedRulesCommonRuleSet', 0],
    ['AWS-AWSManagedRulesKnownBadInputsRuleSet', 1],
    ['AWS-AWSManagedRulesAnonymousIpList', 2],
    ['AWS-AWSManagedRulesAmazonIpReputationList', 3],
    ['RateLimit-AllEndpoints', 4],
    ['GeoCount-HighRiskCountries', 5],
  ]);
  for (const rule of rules) {
    expect(rule.action ?? rule.overrideAction).toEqual({count: {}});
  }
});

test('Baseline rules can be left out', () => {
  const builder = newBuilder().withBaselineRules({
    commonRuleSet: false,
    knownBadInputs: false,
    anonymousIpList: false,
    ipReputationList: false,
    rateLimit: false,
    geoCountries: [],
  });
  expect(rulesOf(builder)).toEqual([]);
});

test('Login rate limit is opt-in and blocks unless told to count', () => {
  const loginRateLimit = {path: '/login', limit: 50};
  const find = (builder: WebAclBuilder) =>
    rulesOf(builder).find((r) => r.name === 'RateLimit-Login');
  const rule = find(newBuilder().withBaselineRules({loginRateLimit}));
  expect(rule?.action).toEqual({block: {}});
  expect(rule?.statement).toMatchObject({
    rateBasedStatement: {
      limit: 50,
      scopeDownStatement: {byteMatchStatement: {searchString: '/login'}},
    },
  });
  expect(
    find(
      newBuilder().withBaselineRules({
        loginRateLimit: {...loginRateLimit, action: 'count'},
      }),
    )?.action,
  ).toEqual({count: {}});
});

test('Automatic priorities skip explicit ones', () => {
  const builder = newBuilder().addCommonRuleSet();
  builder.rule('Late').priority(1).geoMatchRule(['US']);
  builder.addSqlInjectionRuleSet();
  builder.rule('First').priority(0).geoMatchRule(['CA']);
  expect(priorities(builder)).toEqual({
    'AWS-AWSManagedRulesCommonRuleSet': 2,
    Late: 1,
    'AWS-AWSManagedRulesSQLiRuleSet': 3,
    First: 0,
  });
});

test('Duplicate priorities and names are rejected', () => {
  const samePriority = newBuilder();
  samePriority.rule('A').priority(1).geoMatchRule(['US']);
  samePriority.rule('B').priority(1).geoMatchRule(['CA']);
  expect(() => samePriority.buildWebAclProps()).toThrow('priority 1');

  const sameName = newBuilder().withBaselineRules().addCommonRuleSet();
  expect(() => sameName.buildWebAclProps()).toThrow(
    'named "AWS-AWSManagedRulesCommonRuleSet"',
  );
});

test('Mode applies to groups added before and after it is set', () => {
  const builder = newBuilder()
    .addCommonRuleSet()
    .managedRuleGroupsMode('active')
    .addLinuxRuleSet();
  builder
    .rule('Pinned')
    .awsManagedRuleGroup('AWSManagedRulesUnixRuleSet')
    .overrideCount();
  expect(rulesOf(builder).map((r) => r.overrideAction)).toEqual([
    {none: {}},
    {none: {}},
    {count: {}},
  ]);
});

test('build() does not freeze later changes', () => {
  const builder = newBuilder().addCommonRuleSet();
  expect(builder.buildWebAclProps()).toEqual(builder.buildWebAclProps());
  builder.managedRuleGroupsMode('active').addPhpRuleSet();
  expect(rulesOf(builder).map((r) => r.overrideAction)).toEqual([
    {none: {}},
    {none: {}},
  ]);
});

test('Directly constructed rules are included once', () => {
  const builder = newBuilder();
  const rule = new WebAclRuleBuilder(builder, 'Direct')
    .name('Direct')
    .geoMatchRule(['US'])
    .blockAction();
  builder.addRule(rule);
  expect(priorities(builder)).toEqual({Direct: 0});
});

test('Generated rule IDs do not collide with directly constructed rules', () => {
  const builder = newBuilder();
  for (const id of ['Rule1', 'GeneratedRule2']) {
    new WebAclRuleBuilder(builder, id).name(id).geoMatchRule(['US']);
  }
  builder.rule('Other').geoMatchRule(['CA']);
  builder.rule('Another').geoMatchRule(['MX']);
  new WebAclRuleBuilder(builder, 'Rule0').name('Rule0').geoMatchRule(['US']);
  expect(rulesOf(builder)).toHaveLength(5);
});

test('Actions must match the statement type', () => {
  const group = newBuilder();
  group
    .rule('A')
    .awsManagedRuleGroup('AWSManagedRulesPHPRuleSet')
    .blockAction();
  expect(() => group.buildWebAclProps()).toThrow('must use overrideAction');

  const plain = newBuilder();
  plain.rule('A').geoMatchRule(['US']).overrideNone();
  expect(() => plain.buildWebAclProps()).toThrow('must use action');

  const undefinedKey = newBuilder();
  undefinedKey
    .rule('A')
    .customStatement({
      managedRuleGroupStatement: undefined,
      geoMatchStatement: {countryCodes: ['US']},
    })
    .blockAction();
  expect(rulesOf(undefinedKey)[0].action).toEqual({block: {}});
});

test('Default metric names are bounded, distinct and not reserved', () => {
  const builder = newBuilder()
    .name('N'.repeat(128))
    .addGeoBlockRule(['US'], `${'A'.repeat(127)}1`)
    .addGeoBlockRule(['CA'], `${'A'.repeat(127)}2`);
  builder.rule('All').geoMatchRule(['US']);
  builder.rule('Default_Action').geoMatchRule(['US']);
  const metrics = [builder.buildWebAclProps(), ...rulesOf(builder)].map(
    (r) =>
      (r.visibilityConfig as CfnWebACL.VisibilityConfigProperty).metricName,
  );
  expect(new Set(metrics).size).toBe(5);
  for (const metric of metrics) {
    expect(metric.length).toBeLessThanOrEqual(128);
  }
  expect(metrics.slice(3)).toEqual(['AllMetric', 'Default_ActionMetric']);
});

test('Names with unresolved tokens get a metric name from the construct', () => {
  const stack = HelperTest.stack();
  const env = new CfnParameter(stack, 'Env').valueAsString;
  const builder = new WebAclBuilder(stack, 'Acl', 'REGIONAL')
    .name(`${'A'.repeat(110)}${env}`)
    .addGeoBlockRule(['US'], `Geo-${env}`)
    .addGeoBlockRule(['CA'], `Other-${env}`);
  const metrics = [builder.buildWebAclProps(), ...rulesOf(builder)].map(
    (r) =>
      (r.visibilityConfig as CfnWebACL.VisibilityConfigProperty).metricName,
  );
  expect(new Set(metrics).size).toBe(3);
  for (const metric of metrics) {
    expect(Token.isUnresolved(metric)).toBe(false);
    expect(metric).toMatch(/^[A-Za-z0-9]{1,122}Metric$/);
  }
});

test('AND and OR need at least two statements', () => {
  const us = {geoMatchStatement: {countryCodes: ['US']}};
  const ca = {geoMatchStatement: {countryCodes: ['CA']}};
  const rule = newBuilder().rule('A');
  expect(() => rule.andStatement(us)).toThrow('at least two');
  expect(() => rule.orStatement()).toThrow('at least two');
  expect(rule.andStatement(us, ca).buildRule(0).statement).toEqual({
    andStatement: {statements: [us, ca]},
  });
  expect(rule.orStatement(us, ca).buildRule(0).statement).toEqual({
    orStatement: {statements: [us, ca]},
  });
});

test('Creates the WebACL and logging', () => {
  const stack = HelperTest.stack();
  new WebAclBuilder(stack, 'Acl', 'REGIONAL')
    .withBaselineRules()
    .logRemovalPolicy(RemovalPolicy.DESTROY)
    .toWebAcl();
  const template = Template.fromStack(stack);
  template.hasResourceProperties('AWS::WAFv2::WebACL', {
    Name: Match.absent(),
    Scope: 'REGIONAL',
  });
  template.hasResource('AWS::Logs::LogGroup', {DeletionPolicy: 'Delete'});

  const [logGroupId, logGroup] = Object.entries(
    template.findResources('AWS::Logs::LogGroup'),
  )[0];
  const logging = Object.values(
    template.findResources('AWS::WAFv2::LoggingConfiguration'),
  )[0];
  const arn = JSON.stringify(logging.Properties.LogDestinationConfigs);
  expect(arn).toContain(`:log-group:${logGroup.Properties.LogGroupName}`);
  expect(arn).not.toContain(':*');
  expect(logging.DependsOn).toContain(logGroupId);
});

test('Log group is retained by default and logging can be disabled', () => {
  const stack = HelperTest.stack();
  new WebAclBuilder(stack, 'Logged', 'REGIONAL').toWebAcl();
  new WebAclBuilder(stack, 'Unlogged', 'REGIONAL')
    .enableLogging(false)
    .toWebAcl();
  const template = Template.fromStack(stack);
  template.resourceCountIs('AWS::WAFv2::WebACL', 2);
  template.resourceCountIs('AWS::Logs::LogGroup', 1);
  template.resourceCountIs('AWS::WAFv2::LoggingConfiguration', 1);
  template.hasResource('AWS::Logs::LogGroup', {DeletionPolicy: 'Retain'});
});
