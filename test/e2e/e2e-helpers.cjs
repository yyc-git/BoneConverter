/**
 * E2E Helpers（bone_converter 版）
 *
 * 继承共享 helpers + bone_converter 特有：resolveUrl
 */

const shared = require('./e2e-helpers-lib.cjs');

const BASE_URL = 'http://localhost:8095';

function resolveUrl(ctx, url) {
  if (url) return url;
  return BASE_URL;
}

module.exports = {
  ...shared,
  BASE_URL,
  resolveUrl,
};
