/**
 * E2E 积木式组合测试 Runner — 共享库
 *
 * 按 JSON 场景文件定义的 blocks 顺序执行 E2E 测试。
 * 以 export 模式导出 runScenario(config) 函数，供各项目薄封装调用。
 *
 * 用法（项目薄封装）：
 *   const { runScenario } = require('path/to/e2e-runner-lib.cjs');
 *   runScenario({
 *     scenarioPath: 'path/to/scenario.json',
 *     env: 'local',
 *     projectBlocksDir: path.join(__dirname, 'blocks'),
 *     resolveUrl: (ctx, url) => helpers.resolveUrl(ctx, url),
 *     screenshotsDir: path.join(__dirname, 'screenshots'),
 *     userDataPrefix: 'pw-forum-',
 *   });
 *
 * config 字段：
 *   scenarioPath   - 场景 JSON 文件的绝对路径
 *   env            - 环境标识（local / scf 等）
 *   projectBlocksDir - 项目 blocks 目录路径（优先搜索）
 *   resolveUrl(ctx, url?) - 解析项目 URL 的函数，必须有
 *   screenshotsDir - 截图保存目录路径
 *   userDataPrefix - 浏览器临时目录标签（如 'pw-forum-'）
 *
 * 场景文件格式：
 *   { "blocks": [ { "type": "browser", ... }, ... ] }
 *
 * 退出码：0（通过） / 1（失败）
 */

const path = require('path');
const fs = require('fs');

/**
 * 搜索 block 文件：项目目录优先 → 共享目录兜底
 */
function resolveBlockPath(type, projectBlocksDir, sharedBlocksDir) {
  // 1. 项目 blocks 目录优先
  if (projectBlocksDir) {
    const projectPath = path.join(projectBlocksDir, `${type}.cjs`);
    if (fs.existsSync(projectPath)) {
      return projectPath;
    }
  }
  // 2. 共享 blocks 目录兜底
  const sharedPath = path.join(sharedBlocksDir, `${type}.cjs`);
  if (fs.existsSync(sharedPath)) {
    return sharedPath;
  }
  return null;
}

/**
 * 运行场景
 * @param {object} config
 * @returns {Promise<number>} 退出码（0=通过, 1=失败）
 */
async function runScenario(config) {
  const {
    scenarioPath,
    env,
    projectBlocksDir,
    resolveUrl,
    screenshotsDir,
    userDataPrefix,
    skipLogs = false,
  } = config;

  // ---- 参数验证 ----
  if (!scenarioPath) {
    console.error('[runScenario] missing required config: scenarioPath');
    return 1;
  }
  if (!fs.existsSync(scenarioPath)) {
    console.error(`[runScenario] Scenario file not found: ${scenarioPath}`);
    return 1;
  }
  if (typeof resolveUrl !== 'function') {
    console.error('[runScenario] missing required config: resolveUrl (function)');
    return 1;
  }

  const sharedBlocksDir = path.join(__dirname, 'blocks');

  const scenario = JSON.parse(fs.readFileSync(scenarioPath, 'utf8'));
  const ctx = {
    env,
    skipLogs,
    resolveUrl: (url) => resolveUrl(ctx, url),
    screenshotsDir: screenshotsDir || path.join(path.dirname(scenarioPath), '..', 'screenshots'),
    userDataPrefix: userDataPrefix || 'pw-e2e-',
  };
  let passed = 0;
  let failed = 0;
  let errored = 0;

  console.log(`=== E2E Runner: ${path.basename(scenarioPath)} ===`);
  console.log(`Environment: ${ctx.env}`);
  console.log(`Blocks: ${scenario.blocks.length}`);
  if (projectBlocksDir) {
    console.log(`Project blocks: ${projectBlocksDir}`);
  }
  console.log(`Shared blocks: ${sharedBlocksDir}`);
  console.log(`Screenshots dir: ${ctx.screenshotsDir}`);
  console.log('');

  for (let i = 0; i < scenario.blocks.length; i++) {
    const blockDef = scenario.blocks[i];
    const { type, ...params } = blockDef;

    // 1. 解析 block 路径（项目优先 → 共享兜底）
    const blockPath = resolveBlockPath(type, projectBlocksDir, sharedBlocksDir);
    if (!blockPath) {
      console.error(`[${i + 1}/${scenario.blocks.length}] BLOCK_NOT_FOUND: "${type}"`);
      errored++;
      ctx.failed = true;
      break;
    }

    const block = require(blockPath);

    // 2. 检查依赖
    let depsMet = true;
    for (const dep of block.deps) {
      if (!(dep in ctx) || ctx[dep] === undefined) {
        console.error(`[${i + 1}/${scenario.blocks.length}] DEP_FAIL: "${type}" requires "${dep}" (ctx has: ${Object.keys(ctx).join(', ')})`);
        depsMet = false;
        errored++;
        ctx.failed = true;
        break;
      }
    }
    if (!depsMet) break;

    // 3. 执行
    try {
      console.log(`[${i + 1}/${scenario.blocks.length}] RUN: ${type}${params.player !== undefined ? ` (P${params.player + 1})` : ''}...`);
      await block.run(ctx, params);
      console.log(`[${i + 1}/${scenario.blocks.length}] PASS: ${type}`);
      passed++;
    } catch (e) {
      console.error(`[${i + 1}/${scenario.blocks.length}] FAIL: ${type} - ${e.message}`);
      const stackLines = (e.stack || '').split('\n');
      if (stackLines.length > 1) {
        console.error(`  ${stackLines.slice(0, 3).join('\n  ')}`);
      }
      failed++;
      ctx.failed = true;
      break;
    }
  }

  // ---- 结果摘要 ----
  const total = scenario.blocks.length;
  console.log('\n=== Test Result ===');
  console.log(`Total: ${total} | Passed: ${passed} | Failed: ${failed} | Errored: ${errored}`);

  if (ctx.failed) {
    console.log('\nResult: FAILED');
  } else {
    console.log('\nResult: PASSED');
  }

  // ---- 清理 ----
  if (ctx.separate && ctx.browserContexts) {
    console.log('[cleanup] Closing separate browsers...');
    for (let i = 0; i < ctx.browserContexts.length; i++) {
      try { await ctx.browserContexts[i].close(); } catch (e) { /* ignore */ }
    }
  } else if (ctx.persistentContext) {
    try { await ctx.persistentContext.close(); } catch (e) { /* ignore */ }
  }

  return ctx.failed ? 1 : 0;
}

module.exports = { runScenario };
