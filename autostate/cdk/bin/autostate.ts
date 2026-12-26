#!/usr/bin/env node
import 'source-map-support/register';
import {ExtendedApp} from 'truemark-cdk-lib/aws-cdk';
import {AutoStateStack} from '../lib/autostate-stack';

const app = new ExtendedApp({
  standardTags: {
    automationTags: {
      id: 'autostate',
      url: 'https://github.com/truemark/public/tree/main/autostate',
    },
  },
});
new AutoStateStack(app, 'AutoState', {});
