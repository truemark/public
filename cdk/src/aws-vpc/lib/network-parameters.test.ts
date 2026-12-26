import {expect, test} from 'vitest';
import {HelperTest} from '../../helper.test';
import {NetworkParameters} from './network-parameters';

test('Keeps public and private subnet IDs separate', () => {
  const parameters = new NetworkParameters(HelperTest.stack(), 'Parameters', {
    name: 'test',
    vpcId: 'vpc-1',
    publicSubnetIds: ['subnet-public'],
    privateSubnetIds: ['subnet-private'],
  });
  expect(parameters.publicSubnetIds).toEqual(['subnet-public']);
  expect(parameters.privateSubnetIds).toEqual(['subnet-private']);
});
