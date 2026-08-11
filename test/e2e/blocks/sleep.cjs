/**
 * Block: sleep（共享通用版）
 *
 * 等待指定毫秒
 *
 * 参数：
 *   ms - 等待毫秒数
 *
 * deps: []
 */

const helpers = require('../e2e-helpers.cjs');

module.exports = {
  name: 'sleep',
  deps: [],

  async run(ctx, params) {
    const ms = params.ms || 1000;
    console.log(`[sleep] Waiting ${ms}ms...`);
    await helpers.sleep(ms);
  },
};
