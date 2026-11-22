// AgentPay headless Chromium audit.
// Serves the repo over a localhost port, drives a real headless Chromium over
// raw CDP at two viewport sizes, and counts console errors, page exceptions,
// failed external requests and horizontal overflow elements. Zero
// dependencies: the WebSocket client is the one built into Node 22+.
// Exits nonzero if any check fails. Cleans up the server, the browser and
// its profile in a finally block no matter what happens.

import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const CHROME_CANDIDATES = [
  process.env.AGENTPAY_CHROME,
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-mac-arm64/chrome-headless-shell`,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].filter(Boolean);

const CHROME = CHROME_CANDIDATES.find((p) => existsSync(p));
if (!CHROME) {
  console.error('no headless chromium found; set AGENTPAY_CHROME');
  process.exit(2);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.md': 'text/markdown; charset=utf-8',
  '.mp4': 'video/mp4',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      try {
        const url = new URL(req.url, 'http://localhost');
        let rel = decodeURIComponent(url.pathname);
        if (rel === '/') rel = '/index.html';
        const file = path.join(ROOT, rel);
        if (!file.startsWith(ROOT) || !existsSync(file)) {
          res.writeHead(404); res.end('not found'); return;
        }
        res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
        res.end(readFileSync(file));
      } catch (err) {
        res.writeHead(500); res.end(String(err));
      }
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function launchChrome(port, width, height) {
  const profile = mkdtempSync(path.join(tmpdir(), 'agentpay-audit-'));
  const args = [
    '--headless=new', '--disable-gpu', '--no-first-run', '--hide-scrollbars',
    `--remote-debugging-port=0`, `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`, 'about:blank'
  ];
  const proc = spawn(CHROME, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  return { proc, profile };
}

async function waitWsUrl(proc) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('devtools ws timeout')), 15000);
    proc.stderr.on('data', (d) => {
      buf += d;
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    proc.on('exit', () => { clearTimeout(timer); reject(new Error('chrome exited early')); });
  });
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    this.listeners = [];
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    const cdp = new CDP(ws);
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = (e) => reject(new Error('ws connect failed'));
    });
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== undefined && cdp.pending.has(msg.id)) {
        const { resolve, reject } = cdp.pending.get(msg.id);
        cdp.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      } else if (msg.method) {
        cdp.events.push(msg);
        for (const l of cdp.listeners) l(msg);
      }
    };
    return cdp;
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  on(fn) { this.listeners.push(fn); }
  async evaluate(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('evaluate failed: ' + JSON.stringify(r.exceptionDetails));
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch {} }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function auditViewport(port, browser, width, height) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  let page = list.find((t) => t.type === 'page');
  if (!page) {
    await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' });
    const again = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    page = again.find((t) => t.type === 'page');
  }
  const cdp = await CDP.connect(page.webSocketDebuggerUrl);
  const errors = { console: [], page: [], network: [] };
  const requestUrls = new Map();
  cdp.on((msg) => {
    if (msg.method === 'Network.requestWillBeSent') {
      requestUrls.set(msg.params.requestId, msg.params.request.url);
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.console.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      errors.page.push(d.text + ' ' + (d.exception?.description || ''));
    }
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      const e = msg.params.entry;
      if (e.source === 'network') errors.network.push(e.url + ' ' + e.text);
      else errors.console.push(e.source + ': ' + e.text);
    }
    if (msg.method === 'Network.loadingFailed') {
      const url = requestUrls.get(msg.params.requestId) || msg.params.requestId;
      errors.network.push((msg.params.errorText || 'failed') + ' ' + url);
    }
  });

  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Log.enable');
  await cdp.send('Network.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile: width < 500
  });

  const loaded = new Promise((resolve) => {
    cdp.on((msg) => { if (msg.method === 'Page.loadEventFired') resolve(); });
    setTimeout(resolve, 12000);
  });
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${auditPort}/` });
  await loaded;
  await sleep(2200);

  const checks = await cdp.evaluate(`(() => {
    const docW = document.documentElement.scrollWidth;
    const winW = window.innerWidth;
    const docH = document.documentElement.scrollHeight;
    const skip = (el) => el.closest('.table-scroll, .grid-wrap, .ag-body-viewport, .ag-center-cols-viewport, svg, .lab-timeline, .skip-link, .sr-only, .visually-hidden');
    const overflowing = [];
    for (const el of document.querySelectorAll('body *')) {
      if (skip(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0) continue;
      if (r.right > winW + 1.5 || r.left < -1.5) {
        overflowing.push(el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + '.' + String(el.className).slice(0, 40) + ' right=' + Math.round(r.right));
        if (overflowing.length > 12) break;
      }
    }
    return {
      docW, winW, docH,
      scrollOverflow: docW > winW + 1,
      overflowing,
      attackRows: document.querySelectorAll('#lab-attacks tbody tr').length,
      compareRows: document.querySelectorAll('#lab-compare tbody tr').length,
      timelineSvg: !!document.querySelector('#lab-timeline svg'),
      blockedText: (document.getElementById('lab-blocked') || {}).textContent,
      auditChain: (document.getElementById('audit-chain') || {}).textContent,
      h1: (document.querySelector('h1') || {}).textContent
    };
  })()`);

  // Click through the interactive lab path: policy switch, self tests, exports verify.
  const interactive = await cdp.evaluate(`(() => {
    const out = {};
    const policy = document.getElementById('lab-policy');
    policy.value = 'unrestricted';
    policy.dispatchEvent(new Event('change', { bubbles: true }));
    out.blockedAfterSwitch = (document.getElementById('lab-blocked') || {}).textContent;
    policy.value = 'zero-drain';
    policy.dispatchEvent(new Event('change', { bubbles: true }));
    document.getElementById('lab-selftest-run').click();
    const chips = [...document.querySelectorAll('#lab-selftest-chips .chip')];
    out.selfTestChips = chips.length;
    out.selfTestBad = chips.filter((c) => c.className.includes('bad')).length;
    out.selfTestItems = document.querySelectorAll('#lab-selftest-results .selftest-item').length;
    document.getElementById('lab-export-json').click();
    out.exportStatus = (document.getElementById('lab-export-status') || {}).textContent;
    document.getElementById('lab-verify').click();
    out.verifyStatus = (document.getElementById('lab-export-status') || {}).textContent;
    return out;
  })()`);
  await sleep(400);

  cdp.close();
  return { width, height, errors, checks, interactive };
}

let auditPort = 0;
const server = await serve();
auditPort = server.address().port;
let chrome = null;

try {
  chrome = launchChrome(0, 1440, 900);
  const wsUrl = await waitWsUrl(chrome.proc);
  const debugPort = Number(new URL(wsUrl).port);

  const results = [];
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    results.push(await auditViewport(debugPort, null, w, h));
  }

  let failures = 0;
  const report = [];
  for (const r of results) {
    const netFails = r.errors.network.filter((n) => !n.includes('ERR_ABORTED'));
    const lines = [
      `viewport ${r.width}x${r.height}`,
      `  console errors: ${r.errors.console.length}${r.errors.console.length ? ' -> ' + r.errors.console.slice(0, 5).join(' | ') : ''}`,
      `  page exceptions: ${r.errors.page.length}${r.errors.page.length ? ' -> ' + r.errors.page.slice(0, 3).join(' | ') : ''}`,
      `  failed external requests: ${netFails.length}${netFails.length ? ' -> ' + netFails.slice(0, 5).join(' | ') : ''}`,
      `  document scrollWidth ${r.checks.docW} vs window ${r.checks.winW}, overflow elements: ${r.checks.overflowing.length}${r.checks.overflowing.length ? ' -> ' + r.checks.overflowing.join(' | ') : ''}`,
      `  lab: attack rows ${r.checks.attackRows}, compare rows ${r.checks.compareRows}, timeline svg ${r.checks.timelineSvg}, blocked ${r.checks.blockedText}`,
      `  interactive: switch blocked=${r.interactive.blockedAfterSwitch}, selftest chips ${r.interactive.selfTestChips} (${r.interactive.selfTestBad} bad), items ${r.interactive.selfTestItems}, verify="${r.interactive.verifyStatus.slice(0, 60)}"`
    ];
    const bad = r.errors.console.length + r.errors.page.length + netFails.length +
      r.checks.overflowing.length + (r.checks.scrollOverflow ? 1 : 0) +
      (r.interactive.selfTestBad > 0 ? 1 : 0) +
      (r.checks.attackRows < 6 ? 1 : 0);
    failures += bad;
    lines.push(`  verdict: ${bad === 0 ? 'CLEAN' : bad + ' problem(s)'}`);
    report.push(lines.join('\n'));
  }
  console.log(report.join('\n\n'));
  console.log(`\nTOTAL CHECK FAILURES: ${failures}`);
  process.exitCode = failures === 0 ? 0 : 1;
} finally {
  if (chrome) {
    try { chrome.proc.kill('SIGKILL'); } catch {}
    for (let i = 0; i < 20 && chrome.proc.exitCode === null; i++) await sleep(100);
    try { rmSync(chrome.profile, { recursive: true, force: true }); } catch {}
  }
  try { server.close(); } catch {}
}
