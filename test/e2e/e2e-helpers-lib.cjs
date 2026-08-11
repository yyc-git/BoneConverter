/**
 * E2E Helpers（共享通用版）
 *
 * 抽取自 forum E2E 框架的纯通用函数，供各项目继承使用。
 * 各项目通过 spreads `...shared` 继承本模块，并添加项目特有函数。
 */

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const START_TIME = Date.now();

const CHROME_ARGS = [
  '--enable-webgl',
  '--disable-dev-shm-usage',
  '--disable-setuid-sandbox',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--disable-background-networking',
  '--disable-sync',
  '--disable-translate',
  '--disable-default-apps',
  '--mute-audio',
  '--disable-features=TranslateUI',
  '--disable-component-update',
  '--disable-domain-reliability',
];

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function log(m) {
  console.log(`[${((Date.now() - START_TIME) / 1000).toFixed(1)}s] ${m}`);
}

function setupErrorMonitor(page, label) {
  const errors = [];
  page.on('pageerror', err => {
    errors.push({ type: 'pageerror', message: err.message, stack: err.stack });
    console.error(`[${label}] ❌ pageerror: ${err.message}`);
  });
  page.on('response', response => {
    if (response.status() >= 400) {
      errors.push({ type: 'http', url: response.url(), status: response.status() });
      console.error(`[${label}] ❌ http ${response.status()}: ${response.url().substring(0, 120)}`);
    }
  });
  return errors;
}

async function checkForErrors(page, label, context) {
  try {
    const pageErrors = await page.evaluate(() => {
      const results = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null, false);
      let node;
      while (node = walker.nextNode()) {
        if (node.parentElement?.offsetParent !== null) {
          const text = (node.textContent || '').trim();
          if (text && (text.includes('错误') || text.includes('失败') || text.includes('error') ||
              text.includes('failed') || /timeout/.test(text))) {
            results.push('TEXT: ' + text.substring(0, 200));
          }
        }
      }
      return results;
    }).catch(() => []);
    if (pageErrors.length > 0) {
      console.error(`[${label}] ❌ ${context} - 页面检测到错误：`);
      pageErrors.forEach(e => console.error(`  ${e}`));
      return true;
    }
  } catch {}
  return false;
}

function killPlaywrightChrome() {
  try {
    const isWin = process.platform === 'win32';
    if (isWin) {
      const result = execSync('wmic process where "name=\'chrome.exe\'" get commandline,processid /format:csv 2>nul', { encoding: 'utf8', timeout: 5000 }).trim();
      const lines = result.split('\n').filter(l => l.includes('-pw-test-'));
      for (const line of lines) {
        const parts = line.trim().split(',');
        const pid = parts[parts.length - 1]?.trim();
        if (pid && /^\d+$/.test(pid)) {
          try { execSync(`taskkill /F /PID ${pid} 2>nul`, { timeout: 3000 }); } catch {}
        }
      }
    } else {
      try {
        const pids = execSync('ps aux | grep "-pw-test-" | grep -v grep | awk \'{print $2}\'', { encoding: 'utf8', timeout: 5000 }).trim().split('\n').filter(Boolean);
        for (const pid of pids) {
          try { execSync(`kill -9 ${pid} 2>/dev/null`, { timeout: 3000 }); } catch {}
        }
      } catch {}
    }
  } catch {}
}

module.exports = {
  sleep,
  log,
  killPlaywrightChrome,
  setupErrorMonitor,
  checkForErrors,
  CHROME_ARGS,
};
