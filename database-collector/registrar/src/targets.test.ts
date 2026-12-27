import {describe, expect, test} from 'vitest';
import {
  type DbInstance,
  isSupportedEngine,
  scheduleName,
  secretName,
  targetFromInstance,
  targetFromSecret,
} from './targets.js';

const config = {
  tagPrefix: 'database-collector:',
  databaseUser: 'database_collector',
};
const INSTANCE_ARN = 'arn:aws:rds:us-east-2:100000000000:db:orders';
const SECRET_ARN =
  'arn:aws:secretsmanager:us-east-2:100000000000:secret:prod/orders-AbC123';

function instance(overrides: Partial<DbInstance> = {}): DbInstance {
  return {
    arn: INSTANCE_ARN,
    identifier: 'orders',
    engine: 'postgres',
    address: 'orders.abc123.us-east-2.rds.amazonaws.com',
    port: 5432,
    tags: {'database-collector:enabled': 'true'},
    ...overrides,
  };
}

describe('targetFromInstance', () => {
  test('uses IAM authentication as the default user', () => {
    expect(targetFromInstance(instance(), config)).toEqual({
      target: {
        resourceArn: INSTANCE_ARN,
        scheduleName: scheduleName('rds', INSTANCE_ARN),
        input: {
          id: 'orders',
          engine: 'postgres',
          host: 'orders.abc123.us-east-2.rds.amazonaws.com',
          port: 5432,
          username: 'database_collector',
        },
      },
    });
  });

  test('takes the user from the secret when one is tagged', () => {
    const resolution = targetFromInstance(
      instance({
        tags: {
          'database-collector:enabled': 'true',
          'database-collector:secret': 'orders-monitoring',
          'database-collector:database': 'orders',
        },
      }),
      config,
    );
    expect(resolution).toMatchObject({
      target: {
        input: {
          secretId: 'orders-monitoring',
          database: 'orders',
          username: undefined,
        },
      },
    });
  });

  test('a username tag wins over the default', () => {
    const resolution = targetFromInstance(
      instance({
        tags: {
          'database-collector:enabled': 'true',
          'database-collector:username': 'monitor',
        },
      }),
      config,
    );
    expect(resolution).toMatchObject({target: {input: {username: 'monitor'}}});
  });

  test('leaves the port of an Oracle instance to the secret', () => {
    const resolution = targetFromInstance(
      instance({
        engine: 'oracle-ee',
        port: 1521,
        tags: {
          'database-collector:enabled': 'true',
          'database-collector:secret': 'orders-monitoring',
        },
      }),
      config,
    );
    expect(resolution).toMatchObject({target: {input: {port: undefined}}});
  });

  test.each([
    ['missing', {}],
    ['not exactly true', {'database-collector:enabled': 'True'}],
    ['padded', {'database-collector:enabled': ' true '}],
    ['under another prefix', {'other:enabled': 'true'}],
  ])('skips an instance whose enabled tag is %s', (_, tags) => {
    expect(targetFromInstance(instance({tags}), config)).toEqual({
      skipped: 'not enabled',
    });
  });

  test('skips an unsupported engine', () => {
    expect(
      targetFromInstance(instance({engine: 'docdb'}), config),
    ).toMatchObject({skipped: expect.stringContaining('docdb')});
  });

  test('skips an instance without an endpoint', () => {
    expect(targetFromInstance(instance({address: undefined}), config)).toEqual({
      skipped: 'no endpoint',
    });
  });
});

describe('targetFromSecret', () => {
  test('passes only the secret, which holds the connection details', () => {
    expect(
      targetFromSecret(
        SECRET_ARN,
        {'database-collector:enabled': 'true'},
        config,
      ),
    ).toEqual({
      target: {
        resourceArn: SECRET_ARN,
        scheduleName: scheduleName('secret', SECRET_ARN),
        input: {id: 'prod/orders', secretId: SECRET_ARN},
      },
    });
  });

  test('skips a secret that is only allowed', () => {
    expect(
      targetFromSecret(
        SECRET_ARN,
        {'database-collector:allow': 'true'},
        config,
      ),
    ).toEqual({skipped: 'not enabled'});
  });
});

test('secretName drops the random suffix', () => {
  expect(secretName(SECRET_ARN)).toBe('prod/orders');
});

test.each([
  ['postgres', true],
  ['aurora-postgresql', true],
  ['aurora-mysql', true],
  ['aurora', true],
  ['mariadb', true],
  ['oracle-ee', true],
  ['sqlserver-se', true],
  ['docdb', false],
  ['neptune', false],
])('isSupportedEngine(%s) is %s', (engine, expected) => {
  expect(isSupportedEngine(engine)).toBe(expected);
});

describe('scheduleName', () => {
  test('is readable and valid', () => {
    const name = scheduleName('secret', SECRET_ARN);
    expect(name).toMatch(/^secret-prod-orders-[0-9a-f]{12}$/);
  });

  test('stays within 64 characters', () => {
    const arn = `arn:aws:rds:us-east-2:100000000000:db:${'a'.repeat(63)}`;
    const name = scheduleName('rds', arn);
    expect(name.length).toBeLessThanOrEqual(64);
    expect(name).toMatch(/^[0-9A-Za-z_.-]+$/);
  });

  test('differs for names that clean up the same', () => {
    const a = `${SECRET_ARN.slice(0, -18)}prod/orders-AbC123`;
    const b = `${SECRET_ARN.slice(0, -18)}prod-orders-XyZ789`;
    expect(scheduleName('secret', a)).not.toBe(scheduleName('secret', b));
  });
});
