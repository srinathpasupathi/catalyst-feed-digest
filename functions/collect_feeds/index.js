'use strict';

const { zcAuth } = require('@zcatalyst/auth');
const { runJob } = require('./collector');
const { readConfig } = require('./config');
const { fetchFeed } = require('./fetcher');
const { createStore, describe } = require('./store');

module.exports = async (jobRequest, context) => {
  try {
    const config = readConfig(process.env);
    // Admin scope: a scheduled job has no signed-in user.
    const app = await zcAuth.init(context, { scope: 'admin' });
    const summary = await runJob({ store: createStore(app), fetchFeed, config });
    console.log('Run finished:', JSON.stringify(summary));
    if (summary.errors.length) context.closeWithFailure();
    else context.closeWithSuccess();
  } catch (error) {
    console.error('Run failed:', describe(error));
    context.closeWithFailure();
  }
};
