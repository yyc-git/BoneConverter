/**
 * Block: upload（bone_converter 版）
 *
 * 上传文件到页面中的 <input type="file"> 元素。
 * filePath 相对于仓库根（如 demo/snapshot_EliteGiantess10/tripo_convert_1efef564-f149-410e-8df7-aff0deb624f6.zip）。
 *
 * 参数：
 *   selector - CSS 选择器，目标 <input type="file"> 元素（如 "#file-zip"）
 *   filePath - 相对于仓库根的文件路径
 *
 * deps: ['browser']
 */

const path = require('path');
const fs = require('fs');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

module.exports = {
  name: 'upload',
  deps: ['browser'],

  async run(ctx, params) {
    const page = ctx.page;
    const selector = params.selector;
    const filePath = params.filePath;

    if (!selector) throw new Error('upload requires "selector" parameter');
    if (!filePath) throw new Error('upload requires "filePath" parameter');

    const absPath = path.resolve(REPO_ROOT, filePath);
    if (!fs.existsSync(absPath)) {
      throw new Error(`[upload] File not found: ${absPath}`);
    }

    await page.setInputFiles(selector, absPath);
    console.log(`[upload] Set input "${selector}" to ${filePath}`);
  },
};
