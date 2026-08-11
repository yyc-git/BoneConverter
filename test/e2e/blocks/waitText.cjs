/**
 * Block: waitText（共享通用版）
 *
 * 等待页面 body 内包含指定文本（使用 Playwright 原生方法）
 *
 * 参数：
 *   text    - 要等待的文本
 *   timeout - 超时（毫秒，默认 30000）
 *
 * deps: ['browser']
 */

module.exports = {
  name: 'waitText',
  deps: ['browser'],

  async run(ctx, params) {
    const page = ctx.page;
    const text = params.text;
    const timeout = params.timeout || 30000;

    if (!text) throw new Error('waitText requires "text" parameter');

    await page.getByText(text, { exact: false }).first().waitFor({ state: 'visible', timeout });
    console.log(`[waitText] Found "${text}"`);
  },
};
