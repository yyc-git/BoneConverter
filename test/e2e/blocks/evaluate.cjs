/**
 * Block: evaluate（共享通用版）
 *
 * 在浏览器页面中执行 JS 代码
 *
 * 参数：
 *   code    - 要执行的 JS 代码
 *   expect  - 期望值（可选）
 *
 * deps: ['browser']
 */

module.exports = {
  name: 'evaluate',
  deps: ['browser'],

  async run(ctx, params) {
    const page = ctx.page;
    const code = params.code;
    const expect = params.expect;

    if (!code) throw new Error('evaluate requires "code" parameter');

    const fn = new Function(`return (${code})`);
    const result = await page.evaluate(fn);
    const resultStr = String(result);
    console.log(`[evaluate] Result: ${resultStr.substring(0, 200)}`);

    if (expect !== undefined) {
      if (resultStr.includes(String(expect))) {
        console.log(`[evaluate] ✅ Expected "${expect}" found`);
      } else {
        throw new Error(`Expected "${expect}" in result, got "${resultStr.substring(0, 100)}"`);
      }
    }
  },
};
