// Opaque-box Playwright E2E test suite & zero-dependency static server harness for NEON OVERDRIVE.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
});

const STORAGE_KEY = 'neon_overdrive_v1';
const KNOWN_PLAYWRIGHT_ENTRY =
  'C:\\Users\\Owner\\AppData\\Local\\npm-cache\\_npx\\8399c221d38f6d1b\\node_modules\\playwright\\index.mjs';
const KNOWN_CHROMIUM_EXE =
  'C:\\Users\\Owner\\AppData\\Local\\ms-playwright\\chromium-1255\\chrome-win64\\chrome.exe';

class CliArgError extends Error {
  constructor(message, exitCode = 2) {
    super(message);
    this.name = 'CliArgError';
    this.exitCode = exitCode;
  }
}

export function parseArgs(argv = process.argv.slice(2)) {
  let tierRaw = 'all';
  let urlRaw = null;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--tier' || arg.startsWith('--tier=')) {
      const val = arg === '--tier' ? argv[++i] : arg.slice('--tier='.length);
      if (val === undefined || val === '') {
        throw new CliArgError('Missing value for --tier');
      }
      tierRaw = val;
      continue;
    }
    if (arg === '--url' || arg.startsWith('--url=')) {
      const val = arg === '--url' ? argv[++i] : arg.slice('--url='.length);
      if (val === undefined || val === '') {
        throw new CliArgError('Missing value for --url');
      }
      urlRaw = val;
      continue;
    }
    throw new CliArgError(`Unknown argument: ${arg}`);
  }

  const tokens = tierRaw.split(',').map((t) => t.trim().toLowerCase());
  if (tokens.length === 0 || tokens.some((t) => t === '')) {
    throw new CliArgError(`Invalid --tier value: ${tierRaw}`);
  }

  let tiers;
  if (tokens.includes('all')) {
    if (tokens.some((t) => !['1', '2', '3', '4', '5', 'all'].includes(t))) {
      throw new CliArgError(`Invalid --tier value: ${tierRaw}`);
    }
    tiers = [1, 2, 3, 4, 5];
  } else {
    const set = new Set();
    for (const t of tokens) {
      if (!['1', '2', '3', '4', '5'].includes(t)) {
        throw new CliArgError(`Invalid --tier value: ${tierRaw}`);
      }
      set.add(Number(t));
    }
    tiers = Array.from(set).sort((a, b) => a - b);
  }

  let url = null;
  if (urlRaw !== null) {
    let parsed;
    try {
      parsed = new URL(urlRaw);
    } catch {
      throw new CliArgError(`Invalid --url value: ${urlRaw}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new CliArgError(`Unsupported --url protocol (${parsed.protocol}); expected http: or https:`);
    }
    url = parsed.href;
  }

  return { help, tiers, url };
}

export function isAllowedRequestUrl(reqUrl, targetBaseUrl) {
  if (typeof reqUrl !== 'string' || typeof targetBaseUrl !== 'string') return false;
  if (/^(data|blob):/i.test(reqUrl)) return true;
  try {
    const reqOrigin = new URL(reqUrl).origin;
    const baseOrigin = new URL(targetBaseUrl).origin;
    return reqOrigin !== 'null' && reqOrigin === baseOrigin;
  } catch {
    return false;
  }
}

export async function startStaticServer(rootDir) {
  const rootResolved = path.resolve(rootDir);

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return;
    }

    const rawPathOnly = (req.url || '/').split(/[?#]/, 1)[0];
    let decodedRawPath;
    try {
      decodedRawPath = decodeURIComponent(rawPathOnly);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }

    if (decodedRawPath.includes('\0') || decodedRawPath.includes('\\')) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    const rawSegments = decodedRawPath.split('/').filter(Boolean);
    if (rawSegments.some((seg) => seg === '.' || seg === '..' || seg.startsWith('.'))) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    let relTarget;
    try {
      if (rawPathOnly.startsWith('//')) {
        throw new TypeError('Invalid scheme-relative URL');
      }
      const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
      relTarget = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad Request');
      return;
    }
    const resolved = path.resolve(rootResolved, relTarget);
    const relFromRoot = path.relative(rootResolved, resolved);
    if (
      relFromRoot.startsWith('..') ||
      path.isAbsolute(relFromRoot) ||
      relFromRoot.split(path.sep).some((seg) => seg.startsWith('.'))
    ) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    try {
      const stat = await fsp.stat(resolved);
      if (!stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      const ext = path.extname(resolved).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const headers = {
        'Content-Type': contentType,
        'Content-Length': String(stat.size),
        'Cache-Control': 'no-store',
      };
      if (method === 'HEAD') {
        res.writeHead(200, headers);
        res.end();
        return;
      }
      const body = await fsp.readFile(resolved);
      res.writeHead(200, headers);
      res.end(body);
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }
      if (err && (err.code === 'EACCES' || err.code === 'EPERM')) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal Server Error');
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  async function close() {
    server.closeAllConnections?.();
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }

  return { server, baseUrl, close };
}

async function importPlaywrightEntry(entryPath) {
  const mod = await import(pathToFileURL(entryPath).href);
  const pw = mod.chromium ? mod : mod.default;
  if (!pw?.chromium) {
    throw new Error(`Module at ${entryPath} does not export chromium`);
  }
  return pw;
}

export async function resolvePlaywright() {
  const checked = [];
  const envPath = process.env.PLAYWRIGHT_PATH?.trim();

  if (envPath) {
    checked.push(`PLAYWRIGHT_PATH=${envPath}`);
    if (fs.existsSync(envPath)) {
      const stat = fs.statSync(envPath);
      const target = stat.isDirectory()
        ? [path.join(envPath, 'index.mjs'), path.join(envPath, 'index.js')].find((p) => fs.existsSync(p))
        : envPath;
      if (target) {
        return importPlaywrightEntry(target);
      }
    }
    try {
      const mod = await import(envPath);
      const pw = mod.chromium ? mod : mod.default;
      if (pw?.chromium) return pw;
    } catch {
      // fall through to loud failure when PLAYWRIGHT_PATH is invalid
    }
    throw new Error(`Unable to load Playwright from PLAYWRIGHT_PATH: ${envPath}`);
  }

  checked.push('import("playwright")');
  try {
    const mod = await import('playwright');
    const pw = mod.chromium ? mod : mod.default;
    if (pw?.chromium) return pw;
  } catch {
    // expected in zero-dependency repo without node_modules
  }

  checked.push(KNOWN_PLAYWRIGHT_ENTRY);
  if (fs.existsSync(KNOWN_PLAYWRIGHT_ENTRY)) {
    return importPlaywrightEntry(KNOWN_PLAYWRIGHT_ENTRY);
  }

  const npxDirs = [
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'npm-cache', '_npx') : null,
    path.join(os.homedir(), '.npm', '_npx'),
  ].filter(Boolean);

  for (const npxRoot of npxDirs) {
    checked.push(`${npxRoot}\\*\\node_modules\\playwright\\index.mjs`);
    if (!fs.existsSync(npxRoot)) continue;
    const entries = fs.readdirSync(npxRoot, { withFileTypes: true }).filter((d) => d.isDirectory());
    for (const dir of entries) {
      for (const file of ['index.mjs', 'index.js']) {
        const candidate = path.join(npxRoot, dir.name, 'node_modules', 'playwright', file);
        if (fs.existsSync(candidate)) {
          return importPlaywrightEntry(candidate);
        }
      }
    }
  }

  throw new Error(`Playwright not found. Checked:\n- ${checked.join('\n- ')}`);
}

function parseRevisionDesc(prefix, name) {
  if (!name.startsWith(prefix)) return -1;
  const num = Number.parseInt(name.slice(prefix.length), 10);
  return Number.isFinite(num) ? num : -1;
}

export function resolveChromiumExecutable(pw) {
  const checked = [];
  const envExe = process.env.CHROMIUM_PATH?.trim();
  if (envExe) {
    checked.push(`CHROMIUM_PATH=${envExe}`);
    if (fs.existsSync(envExe)) return envExe;
    throw new Error(`CHROMIUM_PATH does not exist: ${envExe}`);
  }

  checked.push(KNOWN_CHROMIUM_EXE);
  if (fs.existsSync(KNOWN_CHROMIUM_EXE)) return KNOWN_CHROMIUM_EXE;

  const msRoots = [
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'ms-playwright') : null,
    path.join(os.homedir(), '.cache', 'ms-playwright'),
  ].filter(Boolean);

  const fullRelCandidates = [
    path.join('chrome-win64', 'chrome.exe'),
    path.join('chrome-linux', 'chrome'),
    path.join('chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
  ];
  const shellRelCandidates = [
    path.join('chrome-headless-shell-win64', 'chrome-headless-shell.exe'),
    path.join('chrome-linux', 'headless_shell'),
  ];

  for (const msRoot of msRoots) {
    checked.push(`${msRoot}\\chromium-*`);
    if (!fs.existsSync(msRoot)) continue;
    const dirs = fs.readdirSync(msRoot, { withFileTypes: true }).filter((d) => d.isDirectory());

    const fullDirs = dirs
      .map((d) => ({ name: d.name, rev: parseRevisionDesc('chromium-', d.name) }))
      .filter((d) => d.rev >= 0)
      .sort((a, b) => b.rev - a.rev);

    for (const d of fullDirs) {
      for (const rel of fullRelCandidates) {
        const candidate = path.join(msRoot, d.name, rel);
        if (fs.existsSync(candidate)) return candidate;
      }
    }

    const shellDirs = dirs
      .map((d) => ({ name: d.name, rev: parseRevisionDesc('chromium_headless_shell-', d.name) }))
      .filter((d) => d.rev >= 0)
      .sort((a, b) => b.rev - a.rev);

    for (const d of shellDirs) {
      for (const rel of shellRelCandidates) {
        const candidate = path.join(msRoot, d.name, rel);
        if (fs.existsSync(candidate)) return candidate;
      }
    }
  }

  const defaultExe = pw?.chromium?.executablePath?.();
  if (defaultExe) {
    checked.push(`pw.chromium.executablePath()=${defaultExe}`);
    if (fs.existsSync(defaultExe)) return defaultExe;
  }

  throw new Error(`Chromium executable not found. Checked:\n- ${checked.join('\n- ')}`);
}

async function launchBrowser(pw, executablePath) {
  try {
    return await pw.chromium.launch({ executablePath, headless: true });
  } catch (err) {
    const msg = String(err?.message || err);
    if (/sandbox|zygote|suid|namespace/i.test(msg)) {
      return await pw.chromium.launch({ executablePath, headless: true, args: ['--no-sandbox'] });
    }
    throw err;
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function assertEqual(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(`${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function parseFirstInt(text) {
  const m = String(text ?? '').match(/-?\d+/);
  return m ? Number.parseInt(m[0], 10) : Number.NaN;
}

function parseTimerSeconds(text) {
  const s = String(text ?? '').trim();
  const mmss = s.match(/(\d+):(\d+(?:\.\d+)?)/);
  if (mmss) return Number.parseInt(mmss[1], 10) * 60 + Number.parseFloat(mmss[2]);
  const num = s.match(/-?\d+(?:\.\d+)?/);
  return num ? Number.parseFloat(num[0]) : Number.NaN;
}

async function waitForCondition(fn, { timeout = 1500, interval = 40, message = 'Condition timed out' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (true) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    if (Date.now() >= deadline) {
      throw new Error(lastError ? `${message}: ${lastError.message || lastError}` : message);
    }
    await new Promise((r) => setTimeout(r, interval));
  }
}

function attachDiagnostics(page, targetBaseUrl) {
  const diag = {
    consoleErrors: [],
    pageErrors: [],
    requestFailed: [],
    disallowedRequests: [],
    non200Responses: [],
    loadedUrls: [],
  };

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      diag.consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    diag.pageErrors.push(String(err?.stack || err));
  });
  page.on('requestfailed', (req) => {
    diag.requestFailed.push(`${req.method()} ${req.url()} (${req.failure()?.errorText || 'failed'})`);
  });
  page.on('request', (req) => {
    const url = req.url();
    if (!isAllowedRequestUrl(url, targetBaseUrl)) {
      diag.disallowedRequests.push(`${req.method()} ${url}`);
    }
  });
  page.on('response', (res) => {
    const url = res.url();
    if (/^https?:/i.test(url)) {
      diag.loadedUrls.push({ url, status: res.status() });
      if (res.status() !== 200) {
        diag.non200Responses.push(`HTTP ${res.status()} ${url}`);
      }
    }
  });

  return diag;
}

function assertDiagnosticsClean(diag, label) {
  const problems = [];
  if (diag.non200Responses.length > 0) {
    problems.push(`Non-200 HTTP responses: ${diag.non200Responses.join('; ')}`);
  }
  if (diag.disallowedRequests.length > 0) {
    problems.push(`External/disallowed requests: ${diag.disallowedRequests.join('; ')}`);
  }
  if (diag.requestFailed.length > 0) {
    problems.push(`Failed requests: ${diag.requestFailed.join('; ')}`);
  }
  if (diag.pageErrors.length > 0) {
    problems.push(`Uncaught pageerror(s): ${diag.pageErrors.join(' | ')}`);
  }
  if (diag.consoleErrors.length > 0) {
    problems.push(`Console error(s): ${diag.consoleErrors.join(' | ')}`);
  }
  assert(problems.length === 0, `[${label}] Page diagnostics failed:\n  - ${problems.join('\n  - ')}`);
}

async function openCleanPage(browser, targetBaseUrl, contextOptions = {}) {
  const context = await browser.newContext({
    viewport: { width: 1024, height: 768 },
    ...contextOptions,
  });
  const page = await context.newPage();
  const diag = attachDiagnostics(page, targetBaseUrl);
  return { context, page, diag };
}

async function gotoApp(page, targetBaseUrl, diag) {
  const response = await page.goto(targetBaseUrl, { waitUntil: 'load' });
  assert(response, `Navigation to ${targetBaseUrl} returned null response`);
  if (response.status() !== 200) {
    throw new Error(`HTTP ${response.status()} loading ${targetBaseUrl}`);
  }
  assertDiagnosticsClean(diag, `goto ${targetBaseUrl}`);
}

async function readProfile(page) {
  return page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  }, STORAGE_KEY);
}

async function clickInteractiveTarget(locator) {
  const innerBtn = locator.locator('button').first();
  if ((await innerBtn.count()) > 0 && (await innerBtn.isVisible())) {
    await innerBtn.click();
    return;
  }
  await locator.click();
}

async function isLockedTarget(locator) {
  return locator.evaluate((el) => {
    const btn = el.tagName === 'BUTTON' ? el : el.querySelector('button');
    const disabled = Boolean(el.disabled || btn?.disabled || el.getAttribute('aria-disabled') === 'true' || btn?.getAttribute('aria-disabled') === 'true');
    const lockedClass = /locked|disabled|unavailable/i.test(`${el.className} ${btn?.className || ''}`);
    const lockedDataset = el.dataset?.locked === 'true' || el.dataset?.unlocked === 'false';
    return disabled || lockedClass || lockedDataset || /lock|120|240/i.test(el.textContent || '');
  });
}

async function getChassisVisualState(locator) {
  return locator.evaluate((el) => {
    const btn = el.tagName === 'BUTTON' ? el : el.querySelector('button');
    const classes = `${el.className} ${btn?.className || ''}`;
    const active =
      /\b(active|selected|is-active|is-selected)\b/i.test(classes) ||
      el.getAttribute('aria-pressed') === 'true' ||
      btn?.getAttribute('aria-pressed') === 'true' ||
      el.getAttribute('aria-selected') === 'true' ||
      btn?.getAttribute('aria-selected') === 'true' ||
      el.getAttribute('aria-current') === 'true' ||
      btn?.getAttribute('aria-current') === 'true' ||
      el.dataset?.selected === 'true' ||
      el.dataset?.active === 'true';
    const disabled = Boolean(
      el.disabled ||
        btn?.disabled ||
        el.getAttribute('aria-disabled') === 'true' ||
        btn?.getAttribute('aria-disabled') === 'true'
    );
    const lockedClass = /locked|disabled|unavailable/i.test(classes);
    const lockedDataset = el.dataset?.locked === 'true' || el.dataset?.unlocked === 'false';
    const locked = disabled || lockedClass || lockedDataset || /lock|120|240/i.test(el.textContent || '');
    return { active, locked, disabled };
  });
}

async function sampleCanvasMetrics(page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('#game');
    if (!canvas) throw new Error('Missing <canvas id="game">');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Unable to acquire 2D context from #game');
    const w = canvas.width;
    const h = canvas.height;
    const data = ctx.getImageData(0, 0, w, h).data;
    let nonDarkPixels = 0;
    let hash = 2166136261;
    const step = Math.max(4, Math.floor(data.length / 4096) * 4);
    for (let i = 0; i < data.length; i += step) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];
      if (a > 0 && (r > 28 || g > 28 || b > 28)) nonDarkPixels += 1;
      hash = ((hash ^ r ^ (g << 8) ^ (b << 16)) >>> 0) * 16777619 >>> 0;
    }
    return {
      width: w,
      height: h,
      clientWidth: canvas.clientWidth,
      clientHeight: canvas.clientHeight,
      nonDarkPixels,
      hash,
      dataUrl: canvas.toDataURL('image/png'),
    };
  });
}

async function measureOdContainment(page) {
  return page.evaluate(() => {
    const barOd = document.querySelector('.bar-od');
    const barHp = document.querySelector('.bar-hp');
    const barXp = document.querySelector('.bar-xp');
    const odEl = document.querySelector('#hud-overdrive');
    const labelEl = document.querySelector('.bar-od .bar-label');
    if (!barOd || !odEl || !labelEl || !barHp || !barXp) {
      return null;
    }
    const barOdRect = barOd.getBoundingClientRect();
    const odRect = odEl.getBoundingClientRect();
    const labelRect = labelEl.getBoundingClientRect();
    return {
      odText: (odEl.textContent || '').trim(),
      odRects: odEl.getClientRects().length,
      labelH: labelRect.height,
      barOdClientW: barOd.clientWidth,
      barOdScrollW: barOd.scrollWidth,
      barOdTop: barOdRect.top,
      barOdWidth: barOdRect.width,
      barOdRight: barOdRect.right,
      odRight: odRect.right,
      barHpTop: barHp.getBoundingClientRect().top,
      barXpTop: barXp.getBoundingClientRect().top,
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
    };
  });
}

async function runTier1(browser, targetBaseUrl) {
  const results = [];

  // 1. Core Load, Zero-CDN, HTTP 200, Hangar & Launch
  {
    const { context, page, diag } = await openCleanPage(browser, targetBaseUrl, {
      viewport: { width: 1024, height: 768 },
    });
    try {
      await gotoApp(page, targetBaseUrl, diag);

      const loadedPaths = diag.loadedUrls.map((u) => new URL(u.url).pathname);
      assert(loadedPaths.some((p) => p.endsWith('/') || p.endsWith('/index.html')), 'Expected document response');
      assert(loadedPaths.some((p) => p.endsWith('/style.css')), 'Expected style.css HTTP 200');
      assert(loadedPaths.some((p) => p.endsWith('/src/main.js')), 'Expected src/main.js HTTP 200');

      const canvas = page.locator('#game');
      await canvas.waitFor({ state: 'visible' });
      const box = await canvas.boundingBox();
      assert(box && box.width > 100 && box.height > 100, `Expected non-zero #game canvas, got ${JSON.stringify(box)}`);

      assert(await page.locator('#hangar-modal').isVisible(), '#hangar-modal should be visible initially');
      assert(!(await page.locator('#levelup-modal').isVisible()), '#levelup-modal should be hidden initially');
      assert(!(await page.locator('#pause-modal').isVisible()), '#pause-modal should be hidden initially');
      assert(!(await page.locator('#gameover-modal').isVisible()), '#gameover-modal should be hidden initially');

      for (const id of ['#hangar-high-score', '#hangar-best-wave', '#hangar-shards']) {
        const loc = page.locator(id);
        await loc.waitFor({ state: 'visible' });
        const val = parseFirstInt(await loc.textContent());
        assertEqual(val, 0, `${id} initial value`);
      }

      const chassisCards = page.locator('#chassis-list [data-chassis-id]');
      assertEqual(await chassisCards.count(), 3, 'Chassis card count');
      for (const id of ['interceptor', 'vanguard', 'phantom']) {
        await page.locator(`#chassis-list [data-chassis-id="${id}"]`).waitFor({ state: 'visible' });
      }
      assert(
        await isLockedTarget(page.locator('#chassis-list [data-chassis-id="vanguard"]')),
        'vanguard should appear locked when shards === 0'
      );
      assert(
        await isLockedTarget(page.locator('#chassis-list [data-chassis-id="phantom"]')),
        'phantom should appear locked when shards === 0'
      );

      // Verify clicking locked chassis (if clickable) does not unlock/switch away from interceptor
      const interceptorCard = page.locator('#chassis-list [data-chassis-id="interceptor"]');
      const interceptorInitialState = await getChassisVisualState(interceptorCard);
      for (const lockedId of ['vanguard', 'phantom']) {
        const card = page.locator(`#chassis-list [data-chassis-id="${lockedId}"]`);
        const initialLockedState = await getChassisVisualState(card);
        assert(!initialLockedState.active, `Locked ${lockedId} must not start visually active`);
        if (!initialLockedState.disabled) {
          await clickInteractiveTarget(card);
          await waitForCondition(
            async () => {
              const lockedAfter = await getChassisVisualState(card);
              const interceptorAfter = await getChassisVisualState(interceptorCard);
              return !lockedAfter.active && lockedAfter.locked && (!interceptorInitialState.active || interceptorAfter.active);
            },
            { message: `Locked ${lockedId} must remain inactive/locked and interceptor selected` }
          );
          const profile = await readProfile(page);
          if (profile) {
            assertEqual(profile.selectedChassis, 'interceptor', `Locked ${lockedId} must not become selected`);
          }
        }
      }

      const armoryButtons = page.locator('#armory-list [data-meta-id]');
      assertEqual(await armoryButtons.count(), 5, 'Armory meta-upgrade count');
      for (const metaId of ['hull', 'core', 'thrusters', 'magnet', 'greed']) {
        await page.locator(`#armory-list [data-meta-id="${metaId}"]`).waitFor({ state: 'visible' });
      }

      // Launch run from Hangar
      await page.locator('#btn-play').click();
      await page.locator('#hangar-modal').waitFor({ state: 'hidden' });
      await page.locator('#hud').waitFor({ state: 'visible' });

      assertDiagnosticsClean(diag, 'Tier1 Core Load & Hangar');
      results.push('Tier 1.1 Core Load, Zero-CDN, HTTP 200, Hangar & Launch: PASS');
    } finally {
      await context.close();
    }
  }

  // 2. Responsive iPad Viewports (1024x768 landscape & 820x1180 portrait)
  for (const vp of [
    { name: 'iPad Landscape 1024x768', width: 1024, height: 768 },
    { name: 'iPad Portrait 820x1180', width: 820, height: 1180 },
  ]) {
    const { context, page, diag } = await openCleanPage(browser, targetBaseUrl, {
      viewport: { width: vp.width, height: vp.height },
    });
    try {
      await gotoApp(page, targetBaseUrl, diag);
      await page.locator('#hangar-modal').waitFor({ state: 'visible' });
      await page.locator('#btn-play').waitFor({ state: 'visible' });

      const layout = await page.evaluate(() => {
        const hangar = document.querySelector('#hangar-modal')?.getBoundingClientRect();
        const play = document.querySelector('#btn-play')?.getBoundingClientRect();
        return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          scrollWidth: document.documentElement.scrollWidth,
          hangar: hangar ? { left: hangar.left, top: hangar.top, right: hangar.right, bottom: hangar.bottom } : null,
          play: play ? { left: play.left, top: play.top, right: play.right, bottom: play.bottom } : null,
        };
      });

      assert(
        layout.scrollWidth <= layout.innerWidth,
        `${vp.name} horizontal overflow: scrollWidth=${layout.scrollWidth} > innerWidth=${layout.innerWidth}`
      );
      assert(layout.hangar && layout.play, `${vp.name} missing #hangar-modal or #btn-play rect`);
      assert(
        layout.play.left >= 0 &&
          layout.play.top >= 0 &&
          layout.play.right <= layout.innerWidth + 1 &&
          layout.play.bottom <= layout.innerHeight + 1,
        `${vp.name} #btn-play outside viewport: ${JSON.stringify(layout.play)}`
      );
      assert(
        layout.hangar.left >= -1 &&
          layout.hangar.right <= layout.innerWidth + 1,
        `${vp.name} #hangar-modal exceeds horizontal viewport: ${JSON.stringify(layout.hangar)}`
      );

      assertDiagnosticsClean(diag, `Tier1 Viewport ${vp.name}`);
      results.push(`Tier 1.2 Responsive ${vp.name}: PASS`);
    } finally {
      await context.close();
    }
  }

  return results;
}

async function runTier2(browser, targetBaseUrl) {
  const results = [];

  // 1. HUD, Controls, Aim, Audio Mute, Pause/Resume/Restart/Hangar
  {
    const { context, page, diag } = await openCleanPage(browser, targetBaseUrl);
    try {
      await gotoApp(page, targetBaseUrl, diag);
      await page.locator('#btn-play').click();
      await page.locator('#hud').waitFor({ state: 'visible' });

      const requiredHud = [
        '#hud-hp',
        '#hud-xp',
        '#hud-level',
        '#hud-wave',
        '#hud-timer',
        '#hud-score',
        '#hud-combo',
        '#hud-overdrive',
        '#hud-shards',
        '#btn-aim',
        '#btn-mute-sfx',
        '#btn-mute-music',
        '#btn-pause',
      ];
      for (const sel of requiredHud) {
        await page.locator(sel).waitFor({ state: 'visible' });
      }
      assert(!(await page.locator('#hud-boss').isVisible()), '#hud-boss should be hidden in Wave 1');
      assertEqual(parseFirstInt(await page.locator('#hud-hp').textContent()), 100, 'Interceptor starting HP');
      assertEqual(parseFirstInt(await page.locator('#hud-level').textContent()), 1, 'Starting level');
      assertEqual(parseFirstInt(await page.locator('#hud-wave').textContent()), 1, 'Starting wave');

      // Keyboard movement + Dash without Safari page scroll
      await page.keyboard.down('KeyW');
      await page.keyboard.down('KeyD');
      await page.waitForTimeout(200);
      await page.keyboard.press('Space');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ShiftLeft');
      await page.waitForTimeout(150);
      await page.keyboard.up('KeyW');
      await page.keyboard.up('KeyD');

      const scrollPos = await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
      assertEqual(scrollPos.x, 0, 'window.scrollX after Space/Arrows');
      assertEqual(scrollPos.y, 0, 'window.scrollY after Space/Arrows');

      // Space on focused HUD buttons (#btn-aim, #btn-pause) triggers Dash without re-clicking the HUD button
      await page.locator('#btn-aim').focus();
      await page.keyboard.press('Space');
      assert(/auto/i.test((await page.locator('#btn-aim').textContent()) || ''), 'Space on focused #btn-aim must not toggle aim');
      await page.locator('#btn-pause').focus();
      await page.keyboard.press('Space');
      assert(!(await page.locator('#pause-modal').isVisible()), 'Space on focused #btn-pause must not open pause modal');
      await page.evaluate(() => document.activeElement?.blur?.());

      // Mouse pointer move + right-click dash + contextmenu prevented
      const canvasBox = await page.locator('#game').boundingBox();
      assert(canvasBox, 'Missing #game boundingBox');
      await page.evaluate(() => {
        window.__ctxPrevented = null;
        window.addEventListener(
          'contextmenu',
          (e) => {
            window.__ctxPrevented = e.defaultPrevented;
          },
          { once: true }
        );
      });
      await page.mouse.move(canvasBox.x + canvasBox.width * 0.7, canvasBox.y + canvasBox.height * 0.4);
      await page.mouse.click(canvasBox.x + canvasBox.width * 0.7, canvasBox.y + canvasBox.height * 0.4, {
        button: 'right',
      });
      const ctxPrevented = await page.evaluate(() => window.__ctxPrevented);
      assert(ctxPrevented === true, `Expected contextmenu defaultPrevented === true, got ${ctxPrevented}`);

      // Q aim toggle
      const aimBefore = (await page.locator('#btn-aim').textContent()) || '';
      assert(/auto/i.test(aimBefore), `Expected initial #btn-aim AUTO, got ${aimBefore}`);
      await page.keyboard.press('KeyQ');
      await waitForCondition(
        async () => /manual/i.test((await page.locator('#btn-aim').textContent()) || ''),
        { message: 'Expected MANUAL on #btn-aim after Q' }
      );
      await page.keyboard.press('KeyQ');
      await waitForCondition(
        async () => /auto/i.test((await page.locator('#btn-aim').textContent()) || ''),
        { message: 'Expected AUTO on #btn-aim after second Q' }
      );

      // M quick mute + #btn-mute-music
      const sfxTextBefore = (await page.locator('#btn-mute-sfx').textContent()) || '';
      await page.keyboard.press('KeyM');
      await waitForCondition(
        async () => {
          const prof = await readProfile(page);
          const sfxText = (await page.locator('#btn-mute-sfx').textContent()) || '';
          const sfxAttr = await page.locator('#btn-mute-sfx').getAttribute('aria-pressed');
          return prof?.muted === true && (sfxText !== sfxTextBefore || sfxAttr === 'true');
        },
        { message: 'Expected neon_overdrive_v1.muted === true and #btn-mute-sfx updated after M' }
      );
      await page.keyboard.press('KeyM');
      await waitForCondition(
        async () => (await readProfile(page))?.muted === false,
        { message: 'Expected neon_overdrive_v1.muted === false after second M' }
      );

      await page.locator('#btn-mute-music').click();
      await waitForCondition(
        async () => (await readProfile(page))?.musicMuted === true,
        { message: 'Expected neon_overdrive_v1.musicMuted === true after click' }
      );
      await page.locator('#btn-mute-music').click();
      await waitForCondition(
        async () => (await readProfile(page))?.musicMuted === false,
        { message: 'Expected neon_overdrive_v1.musicMuted === false after second click' }
      );

      // P / Esc pause -> timer freezes -> #btn-resume -> #btn-restart-pause -> #btn-hangar-pause
      await page.keyboard.press('Escape');
      await page.locator('#pause-modal').waitFor({ state: 'visible' });
      const timerPaused1 = (await page.locator('#hud-timer').textContent())?.trim();
      await page.waitForTimeout(1150);
      const timerPaused2 = (await page.locator('#hud-timer').textContent())?.trim();
      assertEqual(timerPaused2, timerPaused1, '#hud-timer must not advance while paused');

      await page.locator('#btn-resume').click();
      await page.locator('#pause-modal').waitFor({ state: 'hidden' });
      await page.waitForTimeout(1250);
      const timerResumed = (await page.locator('#hud-timer').textContent())?.trim();
      assert(timerResumed !== timerPaused2, '#hud-timer must resume advancing after resume');

      // P pause -> Restart
      await page.keyboard.press('KeyP');
      await page.locator('#pause-modal').waitFor({ state: 'visible' });
      await page.locator('#btn-restart-pause').click();
      await page.locator('#pause-modal').waitFor({ state: 'hidden' });
      await page.locator('#hud').waitFor({ state: 'visible' });
      await waitForCondition(
        async () => {
          const wave = parseFirstInt(await page.locator('#hud-wave').textContent());
          const level = parseFirstInt(await page.locator('#hud-level').textContent());
          const score = parseFirstInt(await page.locator('#hud-score').textContent());
          return wave === 1 && level === 1 && score === 0;
        },
        { message: 'Wave/Level/Score reset after pause restart' }
      );

      // R quick restart (ensure timer ticks below 25s first, then verify timer resets back toward 26s)
      await page.waitForTimeout(1150);
      await waitForCondition(
        async () => {
          const sec = parseTimerSeconds(await page.locator('#hud-timer').textContent());
          return Number.isFinite(sec) && sec < 25;
        },
        { timeout: 2500, message: 'Expected #hud-timer to drop below 25s before KeyR quick restart' }
      );
      const timerBeforeQuickRestart = parseTimerSeconds(await page.locator('#hud-timer').textContent());
      await page.keyboard.press('KeyR');
      await page.locator('#hud').waitFor({ state: 'visible' });
      await waitForCondition(
        async () => {
          const level = parseFirstInt(await page.locator('#hud-level').textContent());
          const score = parseFirstInt(await page.locator('#hud-score').textContent());
          const timerAfter = parseTimerSeconds(await page.locator('#hud-timer').textContent());
          return (
            level === 1 &&
            score === 0 &&
            Number.isFinite(timerAfter) &&
            timerAfter > timerBeforeQuickRestart &&
            timerAfter >= 25
          );
        },
        {
          message: `Expected Level=1, Score=0, and #hud-timer reset >= 25 (from ${timerBeforeQuickRestart}) after KeyR`,
        }
      );

      // Pause -> Return to Hangar
      await page.keyboard.press('KeyP');
      await page.locator('#pause-modal').waitFor({ state: 'visible' });
      await page.locator('#btn-hangar-pause').click();
      await page.locator('#hangar-modal').waitFor({ state: 'visible' });

      assertDiagnosticsClean(diag, 'Tier2 Controls, HUD, Mute, Pause');
      results.push('Tier 2.1 HUD, Controls, Aim, Audio Mute, Pause & Quick Restart: PASS');
    } finally {
      await context.close();
    }
  }

  // 2. Organic Level-Up Flow, Reroll & Card Pick
  {
    const { context, page, diag } = await openCleanPage(browser, targetBaseUrl);
    try {
      await gotoApp(page, targetBaseUrl, diag);
      await page.locator('#btn-play').click();
      await page.locator('#hud').waitFor({ state: 'visible' });

      // Manual aim briefly while circling so swarmers close inside magnetRadius, then Auto aim + sweep
      await page.keyboard.press('KeyQ');
      const box = await page.locator('#game').boundingBox();
      await page.mouse.move(box.x + 8, box.y + 8);

      const smallSweep = ['KeyW', 'KeyD', 'KeyS', 'KeyA'];
      for (let i = 0; i < 8; i += 1) {
        const key = smallSweep[i % smallSweep.length];
        await page.keyboard.down(key);
        await page.waitForTimeout(550);
        await page.keyboard.up(key);
      }

      // Switch back to Auto-Aim and patrol in 1200ms sweeps to kill gathered swarmers and collect 9+ gems (65 XP)
      await page.keyboard.press('KeyQ');
      let leveledUp = false;
      const deadline = Date.now() + 35000;
      let stepIdx = 0;
      while (Date.now() < deadline && !leveledUp) {
        if (await page.locator('#levelup-modal').isVisible()) {
          leveledUp = true;
          break;
        }
        const key = smallSweep[stepIdx % smallSweep.length];
        stepIdx += 1;
        await page.keyboard.down(key);
        try {
          for (let chunk = 0; chunk < 4 && Date.now() < deadline; chunk += 1) {
            await page.waitForTimeout(300);
            if (await page.locator('#levelup-modal').isVisible()) {
              leveledUp = true;
              break;
            }
          }
        } finally {
          await page.keyboard.up(key);
        }
      }

      assert(leveledUp, 'Expected organic Level-Up (#levelup-modal visible) within 35s');

      const cards = page.locator('#upgrade-cards .upgrade-card');
      assertEqual(await cards.count(), 3, 'Level-Up upgrade card count');
      for (let idx = 0; idx < 3; idx += 1) {
        const card = page.locator(`#upgrade-cards .upgrade-card[data-upgrade-index="${idx}"]`);
        await card.waitFor({ state: 'visible' });
        const cls = (await card.getAttribute('class')) || '';
        assert(
          /\brarity-(common|rare|epic|overclock)\b/.test(cls),
          `Card ${idx} missing rarity class, got "${cls}"`
        );
      }

      const rerollBtn = page.locator('#btn-reroll');
      await rerollBtn.waitFor({ state: 'visible' });
      assertEqual(parseFirstInt(await rerollBtn.textContent()), 2, 'Initial rerolls remaining');
      await rerollBtn.click();
      assertEqual(parseFirstInt(await rerollBtn.textContent()), 1, 'Rerolls after 1 reroll');
      assertEqual(await cards.count(), 3, 'Upgrade cards remain 3 after reroll');

      await page.keyboard.press('Digit1');
      await page.locator('#levelup-modal').waitFor({ state: 'hidden' });
      assertEqual(parseFirstInt(await page.locator('#hud-level').textContent()), 2, '#hud-level advances to 2');

      assertDiagnosticsClean(diag, 'Tier2 Organic Level-Up');
      results.push('Tier 2.2 Organic Level-Up, Reroll & Upgrade Selection: PASS');
    } finally {
      await context.close();
    }
  }

  // 3. Overdrive Activation (Virtual Clock via page.clock.install)
  {
    const { context, page, diag } = await openCleanPage(browser, targetBaseUrl);
    try {
      await page.clock.install();
      await gotoApp(page, targetBaseUrl, diag);
      await page.locator('#btn-play').click();
      await page.locator('#hud').waitFor({ state: 'visible' });

      const odViewports = [
        { label: '1024x768', width: 1024, height: 768, expectSingleRow: true },
        { label: '820x1180', width: 820, height: 1180, expectSingleRow: true },
        { label: '375x667', width: 375, height: 667, expectSingleRow: false },
      ];
      const beforeOdByVp = {};
      for (const vp of odViewports) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.clock.runFor(16);
        const m = await measureOdContainment(page);
        assert(m, `Missing .bar-od metrics at ${vp.label} before Overdrive`);
        assert(
          m.barOdScrollW <= m.barOdClientW,
          `${vp.label} initial .bar-od overflow: scrollWidth=${m.barOdScrollW} > clientWidth=${m.barOdClientW}`
        );
        assert(
          m.odRight <= m.barOdRight + 0.5,
          `${vp.label} initial #hud-overdrive right (${m.odRight}) exceeds .bar-od right (${m.barOdRight})`
        );
        beforeOdByVp[vp.label] = m;
      }
      await page.setViewportSize({ width: 1024, height: 768 });
      await page.clock.runFor(16);

      const keys = ['KeyW', 'KeyD', 'KeyS', 'KeyA'];
      let overdriveReady = false;
      for (let step = 0; step < 120; step += 1) {
        if (await page.locator('#levelup-modal').isVisible()) {
          await page.keyboard.press('Digit1');
          await page.clock.runFor(100);
        }
        const odVal = parseFirstInt(await page.locator('#hud-overdrive').textContent());
        if (odVal >= 100) {
          overdriveReady = true;
          break;
        }
        const k = keys[Math.floor(step / 2) % keys.length];
        await page.keyboard.down(k);
        await page.clock.runFor(500);
        await page.keyboard.up(k);
      }

      assert(overdriveReady, 'Expected Overdrive to reach 100% under virtual clock');
      const odTextBefore = ((await page.locator('#hud-overdrive').textContent()) || '').trim();
      await page.keyboard.press('KeyE');
      await page.clock.runFor(600);

      const odTextAfter = ((await page.locator('#hud-overdrive').textContent()) || '').trim();
      const odValAfter = parseFirstInt(odTextAfter);
      const isConsumedOrCountdown = Number.isFinite(odValAfter) && odValAfter < 100;
      const isActiveLabel = !Number.isFinite(odValAfter) && /active|engaged|overdrive/i.test(odTextAfter);
      assert(
        (isConsumedOrCountdown || isActiveLabel) && odTextAfter !== odTextBefore,
        `Expected Overdrive to activate after KeyE (before="${odTextBefore}"), got "${odTextAfter}"`
      );
      for (const vp of odViewports) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.clock.runFor(16);
        const odLayout = await measureOdContainment(page);
        const before = beforeOdByVp[vp.label];
        assert(odLayout, `Missing .bar-od metrics at ${vp.label} during Overdrive`);
        assertEqual(odLayout.odRects, 1, `${vp.label} #hud-overdrive text must stay single-line during ACTIVE`);
        assert(
          odLayout.labelH > 0 && odLayout.labelH <= 22,
          `${vp.label} .bar-od .bar-label height expected single-line <=22px, got ${odLayout.labelH}`
        );
        assert(
          odLayout.scrollW <= odLayout.innerW,
          `${vp.label} zero horizontal overflow during Overdrive: ${odLayout.scrollW} > ${odLayout.innerW}`
        );
        assert(
          odLayout.barOdScrollW <= odLayout.barOdClientW,
          `${vp.label} .bar-od horizontal overflow during ACTIVE: scrollWidth=${odLayout.barOdScrollW} > clientWidth=${odLayout.barOdClientW}`
        );
        assert(
          odLayout.odRight <= odLayout.barOdRight + 0.5,
          `${vp.label} #hud-overdrive right (${odLayout.odRight}) exceeds .bar-od right (${odLayout.barOdRight}) during ACTIVE`
        );
        assert(
          Math.abs(odLayout.barOdTop - before.barOdTop) <= 1,
          `${vp.label} .bar-od row jump during Overdrive: before top=${before.barOdTop}, during top=${odLayout.barOdTop}`
        );
        assert(
          Math.abs(odLayout.barOdWidth - before.barOdWidth) <= 1,
          `${vp.label} .bar-od width jump during Overdrive: before width=${before.barOdWidth}, during width=${odLayout.barOdWidth}`
        );
        if (vp.expectSingleRow) {
          assert(
            Math.abs(odLayout.barOdTop - odLayout.barHpTop) <= 1 &&
              Math.abs(odLayout.barOdTop - odLayout.barXpTop) <= 1,
            `${vp.label} expected all 3 HUD bars on row 1 (hp=${odLayout.barHpTop}, xp=${odLayout.barXpTop}, od=${odLayout.barOdTop})`
          );
        }
      }

      assertDiagnosticsClean(diag, 'Tier2 Overdrive Virtual Clock');
      results.push('Tier 2.3 Overdrive 100% & KeyE Activation (page.clock): PASS');
    } finally {
      await context.close();
    }
  }

  // 4. Touch Fallback (hasTouch: true, 820x1180, dpr: 2)
  {
    const { context, page, diag } = await openCleanPage(browser, targetBaseUrl, {
      viewport: { width: 820, height: 1180 },
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
    });
    try {
      await gotoApp(page, targetBaseUrl, diag);
      await page.locator('#btn-play').tap();
      await page.locator('#hud').waitFor({ state: 'visible' });

      const box = await page.locator('#game').boundingBox();
      const tx = box.x + box.width * 0.25;
      const ty = box.y + box.height * 0.65;
      await page.touchscreen.tap(tx, ty);
      await page.evaluate(
        ({ x, y }) => {
          const canvas = document.querySelector('#game');
          const t1 = new Touch({ identifier: 1, target: canvas, clientX: x, clientY: y });
          canvas.dispatchEvent(
            new TouchEvent('touchstart', { touches: [t1], targetTouches: [t1], changedTouches: [t1], bubbles: true, cancelable: true })
          );
          const t2 = new Touch({ identifier: 1, target: canvas, clientX: x + 35, clientY: y - 20 });
          canvas.dispatchEvent(
            new TouchEvent('touchmove', { touches: [t2], targetTouches: [t2], changedTouches: [t2], bubbles: true, cancelable: true })
          );
          canvas.dispatchEvent(
            new TouchEvent('touchend', { touches: [], targetTouches: [], changedTouches: [t2], bubbles: true, cancelable: true })
          );
        },
        { x: tx, y: ty }
      );

      for (const sel of ['#touch-controls', '#touch-dash', '#touch-overdrive', '#touch-pause']) {
        await page.locator(sel).waitFor({ state: 'visible' });
      }
      await page.locator('#touch-pause').tap();
      await page.locator('#pause-modal').waitFor({ state: 'visible' });

      assertDiagnosticsClean(diag, 'Tier2 Touch Fallback');
      results.push('Tier 2.4 Touch Fallback & #touch-pause: PASS');
    } finally {
      await context.close();
    }
  }

  // 5. visibilitychange hidden auto-pauses active gameplay & clears held keys
  {
    const { context, page, diag } = await openCleanPage(browser, targetBaseUrl);
    try {
      await gotoApp(page, targetBaseUrl, diag);
      await page.locator('#btn-play').click();
      await page.locator('#hud').waitFor({ state: 'visible' });

      // Hold movement key, then simulate tab becoming hidden without keyup
      await page.keyboard.down('KeyD');
      await page.waitForTimeout(150);
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.locator('#pause-modal').waitFor({ state: 'visible' });

      const pausedTimer1 = (await page.locator('#hud-timer').textContent())?.trim();
      await page.waitForTimeout(1150);
      const pausedTimer2 = (await page.locator('#hud-timer').textContent())?.trim();
      assertEqual(pausedTimer2, pausedTimer1, '#hud-timer must freeze after visibilitychange hidden auto-pause');

      // Restore visibility, release physical key, resume via Space on focused #btn-resume
      await page.keyboard.up('KeyD');
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.locator('#btn-resume').focus();
      await page.keyboard.press('Space');
      await page.locator('#pause-modal').waitFor({ state: 'hidden' });
      await page.waitForTimeout(1150);
      const resumedTimer = (await page.locator('#hud-timer').textContent())?.trim();
      assert(resumedTimer !== pausedTimer2, '#hud-timer must resume advancing after modal Space resume');

      assertDiagnosticsClean(diag, 'Tier2 visibilitychange Auto-Pause');
      results.push('Tier 2.5 visibilitychange Auto-Pause & Key Reset: PASS');
    } finally {
      await context.close();
    }
  }

  // 6. Missing / permanently suspended AudioContext resilience
  for (const mode of ['missing', 'suspended']) {
    const { context, page, diag } = await openCleanPage(browser, targetBaseUrl);
    try {
      await context.addInitScript((audioMode) => {
        if (audioMode === 'missing') {
          delete window.AudioContext;
          delete window.webkitAudioContext;
        } else {
          class SuspendedAudioContext {
            constructor() {
              this.state = 'suspended';
              this.currentTime = 0;
              this.sampleRate = 44100;
              this.destination = {};
            }
            resume() {
              return Promise.reject(new DOMException('NotAllowedError', 'NotAllowedError'));
            }
            createGain() {
              return {
                gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {} },
                connect() { return this; },
                disconnect() {},
              };
            }
            createOscillator() {
              return {
                type: 'sine',
                frequency: { value: 440, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
                connect() { return this; },
                start() {},
                stop() {},
              };
            }
            createBiquadFilter() {
              return {
                type: 'lowpass',
                frequency: { value: 1000, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
                Q: { value: 1 },
                connect() { return this; },
              };
            }
            createBuffer(ch, len, sr) {
              return { getChannelData: () => new Float32Array(len), numberOfChannels: ch, length: len, sampleRate: sr };
            }
            createBufferSource() {
              return { buffer: null, connect() { return this; }, start() {}, stop() {} };
            }
          }
          window.AudioContext = SuspendedAudioContext;
          window.webkitAudioContext = SuspendedAudioContext;
        }
      }, mode);

      await gotoApp(page, targetBaseUrl, diag);
      await page.locator('#btn-play').click();
      await page.locator('#hud').waitFor({ state: 'visible' });
      await page.keyboard.press('Space');
      await page.keyboard.press('KeyM');
      await page.locator('#btn-mute-music').click();
      await page.keyboard.press('KeyM');
      await page.locator('#btn-mute-music').click();
      await page.waitForTimeout(250);

      assertDiagnosticsClean(diag, `Tier2 AudioContext (${mode})`);
    } finally {
      await context.close();
    }
  }
  results.push('Tier 2.6 Missing & Suspended AudioContext Resilience: PASS');

  return results;
}

async function runTier3(browser, targetBaseUrl) {
  const results = [];

  // 1. Organic Game Over & Reload Persistence
  {
    const { context, page, diag } = await openCleanPage(browser, targetBaseUrl);
    try {
      await gotoApp(page, targetBaseUrl, diag);
      await page.locator('#btn-play').click();
      await page.locator('#hud').waitFor({ state: 'visible' });

      // Manual aim into top-left corner so swarmers surround and defeat interceptor
      await page.keyboard.press('KeyQ');
      const box = await page.locator('#game').boundingBox();
      await page.mouse.move(box.x + 6, box.y + 6);

      await page.locator('#gameover-modal').waitFor({ state: 'visible', timeout: 30000 });
      const statsText = ((await page.locator('#gameover-stats').textContent()) || '').trim();
      assert(statsText.length > 0, '#gameover-stats should be populated');
      const earned = parseFirstInt(await page.locator('#gameover-shards').textContent());
      assert(Number.isFinite(earned) && earned >= 10, `Expected #gameover-shards >= 10, got ${earned}`);

      const stored = await readProfile(page);
      assert(stored && stored.shards >= 10, `Expected persisted shards >= 10, got ${JSON.stringify(stored)}`);
      assert(stored.bestWave >= 1, `Expected persisted bestWave >= 1, got ${stored.bestWave}`);

      // Test #btn-hangar-gameover + reload persistence
      await page.locator('#btn-hangar-gameover').click();
      await page.locator('#hangar-modal').waitFor({ state: 'visible' });
      assert(parseFirstInt(await page.locator('#hangar-shards').textContent()) >= 10, '#hangar-shards >= 10');

      await page.reload({ waitUntil: 'load' });
      const reloadedProfile = await readProfile(page);
      assertEqual(reloadedProfile.shards, stored.shards, 'Shards persisted across reload');
      assertEqual(
        parseFirstInt(await page.locator('#hangar-shards').textContent()),
        stored.shards,
        '#hangar-shards matches persisted shards after reload'
      );
      assertEqual(
        parseFirstInt(await page.locator('#hangar-best-wave').textContent()),
        stored.bestWave,
        '#hangar-best-wave matches persisted bestWave after reload'
      );

      // Also verify #btn-retry works cleanly from a fresh Game Over
      await page.locator('#btn-play').click();
      await page.locator('#hud').waitFor({ state: 'visible' });
      // Toggle to MANUAL if autoAim is still true
      if (/auto/i.test((await page.locator('#btn-aim').textContent()) || '')) {
        await page.keyboard.press('KeyQ');
      }
      await page.mouse.move(box.x + 6, box.y + 6);
      await page.locator('#gameover-modal').waitFor({ state: 'visible', timeout: 30000 });
      await page.locator('#btn-retry').click();
      await page.locator('#gameover-modal').waitFor({ state: 'hidden' });
      await page.locator('#hud').waitFor({ state: 'visible' });
      await waitForCondition(
        async () => parseFirstInt(await page.locator('#hud-hp').textContent()) === 100,
        { message: 'HP reset on #btn-retry' }
      );

      assertDiagnosticsClean(diag, 'Tier3 Organic Game Over & Reload Persistence');
      results.push('Tier 3.1 Organic Game Over & localStorage Persistence: PASS');
    } finally {
      await context.close();
    }
  }

  // 2. Seeded Armory & Chassis Unlock Flow
  {
    const { context, page, diag } = await openCleanPage(browser, targetBaseUrl);
    try {
      await gotoApp(page, targetBaseUrl, diag);
      await page.evaluate((key) => {
        const seeded = {
          highScore: 0,
          bestWave: 0,
          bestCombo: 0,
          totalKills: 0,
          bossesSlain: 0,
          shards: 600,
          selectedChassis: 'interceptor',
          unlockedChassis: ['interceptor'],
          metaRanks: { hull: 0, core: 0, thrusters: 0, magnet: 0, greed: 0 },
          muted: false,
          musicMuted: false,
          autoAim: true,
        };
        window.localStorage.setItem(key, JSON.stringify(seeded));
      }, STORAGE_KEY);
      await page.reload({ waitUntil: 'load' });

      assertEqual(parseFirstInt(await page.locator('#hangar-shards').textContent()), 600, 'Seeded #hangar-shards');

      // Buy hull (cost 45 -> 555)
      await clickInteractiveTarget(page.locator('#armory-list [data-meta-id="hull"]'));
      await waitForCondition(
        async () => {
          const shards = parseFirstInt(await page.locator('#hangar-shards').textContent());
          const p = await readProfile(page);
          return shards === 555 && p?.metaRanks?.hull === 1;
        },
        { message: 'Expected shards === 555 and metaRanks.hull === 1 after buying hull' }
      );

      await page.locator('#btn-play').click();
      await page.locator('#hangar-modal').waitFor({ state: 'hidden' });
      await page.locator('#hud').waitFor({ state: 'visible' });
      await waitForCondition(
        async () => parseFirstInt(await page.locator('#hud-hp').textContent()) === 115,
        { message: 'Interceptor + Hull1 HP (100+15)' }
      );
      await page.keyboard.press('Escape');
      await page.locator('#pause-modal').waitFor({ state: 'visible' });
      await page.locator('#btn-hangar-pause').click();
      await page.locator('#hangar-modal').waitFor({ state: 'visible' });

      // Unlock & select vanguard (cost 120 -> 435)
      await clickInteractiveTarget(page.locator('#chassis-list [data-chassis-id="vanguard"]'));
      await waitForCondition(
        async () => {
          const shards = parseFirstInt(await page.locator('#hangar-shards').textContent());
          const p = await readProfile(page);
          return shards === 435 && p?.unlockedChassis?.includes('vanguard') && p?.selectedChassis === 'vanguard';
        },
        { message: 'Expected vanguard unlocked/selected and shards === 435' }
      );

      await page.locator('#btn-play').click();
      await page.locator('#hangar-modal').waitFor({ state: 'hidden' });
      await page.locator('#hud').waitFor({ state: 'visible' });
      await waitForCondition(
        async () => parseFirstInt(await page.locator('#hud-hp').textContent()) === 160,
        { message: 'Vanguard + Hull1 HP (145+15)' }
      );
      await page.keyboard.press('Escape');
      await page.locator('#pause-modal').waitFor({ state: 'visible' });
      await page.locator('#btn-hangar-pause').click();
      await page.locator('#hangar-modal').waitFor({ state: 'visible' });

      // Unlock & select phantom (cost 240 -> 195)
      await clickInteractiveTarget(page.locator('#chassis-list [data-chassis-id="phantom"]'));
      await waitForCondition(
        async () => {
          const shards = parseFirstInt(await page.locator('#hangar-shards').textContent());
          const p = await readProfile(page);
          return shards === 195 && p?.selectedChassis === 'phantom';
        },
        { message: 'Expected phantom unlocked/selected and shards === 195' }
      );

      // Reload & verify persistence
      await page.reload({ waitUntil: 'load' });
      const prof = await readProfile(page);
      assertEqual(prof.shards, 195, 'Shards persist after reload');
      assertEqual(prof.metaRanks.hull, 1, 'Hull rank persists after reload');
      assert(prof.unlockedChassis.includes('vanguard'), 'vanguard unlock persists');
      assert(prof.unlockedChassis.includes('phantom'), 'phantom unlock persists');
      assertEqual(prof.selectedChassis, 'phantom', 'selectedChassis persists');

      assertDiagnosticsClean(diag, 'Tier3 Seeded Armory & Chassis');
      results.push('Tier 3.2 Seeded Armory Meta-Upgrades & Chassis Unlocks: PASS');
    } finally {
      await context.close();
    }
  }

  // 3. Safari Private Browsing Storage Fallback Resilience
  {
    const { context, page, diag } = await openCleanPage(browser, targetBaseUrl);
    try {
      await context.addInitScript(() => {
        const throwQuota = () => {
          throw new DOMException('QuotaExceededError', 'QuotaExceededError');
        };
        Storage.prototype.getItem = throwQuota;
        Storage.prototype.setItem = throwQuota;
        Storage.prototype.removeItem = throwQuota;
      });

      await gotoApp(page, targetBaseUrl, diag);
      await page.locator('#hangar-modal').waitFor({ state: 'visible' });
      assertEqual(parseFirstInt(await page.locator('#hangar-shards').textContent()), 0, 'Private mode shards fallback');

      await page.locator('#btn-play').click();
      await page.locator('#hud').waitFor({ state: 'visible' });
      await page.keyboard.press('KeyM');
      await page.keyboard.press('Escape');
      await page.locator('#pause-modal').waitFor({ state: 'visible' });
      await page.locator('#btn-resume').click();
      await page.locator('#pause-modal').waitFor({ state: 'hidden' });

      assertDiagnosticsClean(diag, 'Tier3 Safari Private Browsing Fallback');
      results.push('Tier 3.3 Safari Private Browsing QuotaExceededError Fallback: PASS');
    } finally {
      await context.close();
    }
  }

  return results;
}

async function runTier4(browser, targetBaseUrl) {
  const results = [];

  // 1. DPR <= 2 Cap Check (deviceScaleFactor: 3)
  {
    const { context, page, diag } = await openCleanPage(browser, targetBaseUrl, {
      viewport: { width: 1024, height: 768 },
      deviceScaleFactor: 3,
    });
    try {
      await gotoApp(page, targetBaseUrl, diag);
      const dims = await page.evaluate(() => {
        const c = document.querySelector('#game');
        return {
          dpr: window.devicePixelRatio,
          width: c.width,
          height: c.height,
          clientWidth: c.clientWidth,
          clientHeight: c.clientHeight,
        };
      });
      assert(dims.dpr === 3, `Expected emulated dpr 3, got ${dims.dpr}`);
      assert(
        dims.clientWidth > 300 &&
          dims.clientHeight > 150 &&
          dims.width >= dims.clientWidth - 2 &&
          dims.height >= dims.clientHeight - 2 &&
          dims.width <= Math.ceil(dims.clientWidth * 2) + 2 &&
          dims.height <= Math.ceil(dims.clientHeight * 2) + 2,
        `Canvas backing store violates 1x..2x DPR bounds: ${JSON.stringify(dims)}`
      );

      assertDiagnosticsClean(diag, 'Tier4 DPR Cap');
      results.push('Tier 4.1 Retina DPR <= 2 Cap Check: PASS');
    } finally {
      await context.close();
    }
  }

  // 2. Real-Time Non-Blank Rendering, Frame Progression, Resize & Lifecycle
  {
    const { context, page, diag } = await openCleanPage(browser, targetBaseUrl, {
      viewport: { width: 1024, height: 768 },
      deviceScaleFactor: 2,
    });
    try {
      await gotoApp(page, targetBaseUrl, diag);
      await page.locator('#btn-play').click();
      await page.locator('#hud').waitFor({ state: 'visible' });
      await page.waitForTimeout(250);

      const frame1 = await sampleCanvasMetrics(page);
      assert(frame1.nonDarkPixels > 10, `Expected non-blank neon pixels on canvas, got ${frame1.nonDarkPixels}`);

      await page.keyboard.down('KeyD');
      await page.keyboard.down('KeyW');
      await page.waitForTimeout(450);
      await page.keyboard.press('Space');
      await page.waitForTimeout(250);
      await page.keyboard.up('KeyD');
      await page.keyboard.up('KeyW');

      const frame2 = await sampleCanvasMetrics(page);
      assert(frame2.nonDarkPixels > 10, 'Expected non-blank neon pixels in frame 2');
      assert(
        frame1.dataUrl !== frame2.dataUrl || frame1.hash !== frame2.hash,
        'Expected canvas pixel buffer to change across real-time frames during movement'
      );

      // Mid-run viewport resize 1024x768 -> 820x1180
      await page.setViewportSize({ width: 820, height: 1180 });
      await waitForCondition(
        async () => {
          const m = await sampleCanvasMetrics(page);
          return (
            m.clientWidth === 820 &&
            m.clientHeight === 1180 &&
            m.width >= 820 * 2 - 2 &&
            m.width <= 820 * 2 + 2 &&
            m.height >= 1180 * 2 - 2 &&
            m.height <= 1180 * 2 + 2
          );
        },
        { timeout: 1000, message: 'Canvas backing store did not resize to ~1640x2360' }
      ).catch(() => {});
      const resized = await sampleCanvasMetrics(page);
      assert(
        resized.clientWidth === 820 && resized.clientHeight === 1180,
        `Expected canvas client size 820x1180 after resize, got ${resized.clientWidth}x${resized.clientHeight}`
      );
      assert(
        resized.width >= 820 * 2 - 2 &&
          resized.width <= 820 * 2 + 2 &&
          resized.height >= 1180 * 2 - 2 &&
          resized.height <= 1180 * 2 + 2 &&
          (resized.width !== frame2.width || resized.height !== frame2.height),
        `Expected backing store ~1640x2360 after resize from ${frame2.width}x${frame2.height}, got ${resized.width}x${resized.height}`
      );

      // Pause / Resume / Restart / Game Over cycle mid-run
      await page.keyboard.press('Escape');
      await page.locator('#pause-modal').waitFor({ state: 'visible' });
      await page.locator('#btn-resume').click();
      await page.locator('#pause-modal').waitFor({ state: 'hidden' });
      await page.keyboard.press('KeyR');
      await waitForCondition(
        async () => parseFirstInt(await page.locator('#hud-wave').textContent()) === 1,
        { message: 'Wave 1 after mid-run restart' }
      );

      if (/auto/i.test((await page.locator('#btn-aim').textContent()) || '')) {
        await page.keyboard.press('KeyQ');
      }
      const resizedBox = await page.locator('#game').boundingBox();
      await page.mouse.move(resizedBox.x + 6, resizedBox.y + 6);
      await page.locator('#gameover-modal').waitFor({ state: 'visible', timeout: 30000 });

      assertDiagnosticsClean(diag, 'Tier4 Real-Time Canvas & Lifecycle');
      results.push('Tier 4.2 Real-Time Non-Blank Canvas, Frame Delta, Resize & Lifecycle: PASS');
    } finally {
      await context.close();
    }
  }

  // 3. Narrow Viewport (375x667) Zero Horizontal Overflow, HUD Fit & Modal Space Launch
  {
    const { context, page, diag } = await openCleanPage(browser, targetBaseUrl, {
      viewport: { width: 375, height: 667 },
    });
    try {
      await gotoApp(page, targetBaseUrl, diag);
      await page.locator('#hangar-modal').waitFor({ state: 'visible' });

      const hangarCheck = await page.evaluate(() => {
        const play = document.querySelector('#btn-play')?.getBoundingClientRect();
        return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          scrollWidth: document.documentElement.scrollWidth,
          play: play ? { left: play.left, top: play.top, right: play.right, bottom: play.bottom } : null,
        };
      });
      assert(
        hangarCheck.scrollWidth <= hangarCheck.innerWidth,
        `375x667 Hangar horizontal overflow: ${hangarCheck.scrollWidth} > ${hangarCheck.innerWidth}`
      );
      assert(
        hangarCheck.play &&
          hangarCheck.play.left >= 0 &&
          hangarCheck.play.right <= hangarCheck.innerWidth + 1 &&
          hangarCheck.play.bottom <= hangarCheck.innerHeight + 1,
        `375x667 #btn-play outside viewport: ${JSON.stringify(hangarCheck.play)}`
      );

      // Focus #btn-play and launch via Space key
      await page.locator('#btn-play').focus();
      await page.keyboard.press('Space');
      await page.locator('#hangar-modal').waitFor({ state: 'hidden' });
      await page.locator('#hud').waitFor({ state: 'visible' });
      await page.waitForTimeout(200);

      const hudCheck = await page.evaluate(() => {
        const hud = document.querySelector('#hud')?.getBoundingClientRect();
        return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          scrollWidth: document.documentElement.scrollWidth,
          hud: hud ? { left: hud.left, top: hud.top, right: hud.right, bottom: hud.bottom, height: hud.height } : null,
        };
      });
      assert(
        hudCheck.scrollWidth <= hudCheck.innerWidth,
        `375x667 Gameplay horizontal overflow: ${hudCheck.scrollWidth} > ${hudCheck.innerWidth}`
      );
      assert(
        hudCheck.hud &&
          hudCheck.hud.height > 0 &&
          hudCheck.hud.right <= hudCheck.innerWidth + 1 &&
          hudCheck.hud.bottom < hudCheck.innerHeight * 0.5,
        `375x667 #hud layout invalid: ${JSON.stringify(hudCheck.hud)}`
      );
      const narrowOd = await measureOdContainment(page);
      assert(
        narrowOd &&
          narrowOd.odRects === 1 &&
          narrowOd.barOdScrollW <= narrowOd.barOdClientW &&
          narrowOd.odRight <= narrowOd.barOdRight + 0.5,
        `375x667 .bar-od containment invalid: ${JSON.stringify(narrowOd)}`
      );

      assertDiagnosticsClean(diag, 'Tier4 Narrow 375x667 Layout & Space Launch');
      results.push('Tier 4.3 Narrow 375x667 Zero Overflow, HUD Fit & Space Launch: PASS');
    } finally {
      await context.close();
    }
  }

  return results;
}

async function runTier5(browser, targetBaseUrl) {
  const results = [];

  // 1. Wave 5 Boss HUD & Telegraphs (real browser run via page.clock + Armory progression)
  {
    const { context, page, diag } = await openCleanPage(browser, targetBaseUrl);
    try {
      await context.addInitScript(() => {
        const origSetLineDash = CanvasRenderingContext2D.prototype.setLineDash;
        window.__lineDashNonEmptyCount = 0;
        CanvasRenderingContext2D.prototype.setLineDash = function (segments) {
          if (Array.isArray(segments) && segments.length > 0) {
            window.__lineDashNonEmptyCount += 1;
          }
          return origSetLineDash.call(this, segments);
        };
      });

      await page.clock.install();
      await gotoApp(page, targetBaseUrl, diag);

      await page.evaluate((key) => {
        const seeded = {
          highScore: 0,
          bestWave: 0,
          bestCombo: 0,
          totalKills: 0,
          bossesSlain: 0,
          shards: 0,
          selectedChassis: 'interceptor',
          unlockedChassis: ['interceptor'],
          metaRanks: { hull: 5, core: 5, thrusters: 3, magnet: 3, greed: 0 },
          muted: false,
          musicMuted: false,
          autoAim: true,
        };
        window.localStorage.setItem(key, JSON.stringify(seeded));
      }, STORAGE_KEY);
      await page.reload({ waitUntil: 'load' });
      await page.locator('#btn-play').click();
      await page.locator('#hud').waitFor({ state: 'visible' });

      const moveKeys = ['KeyW', 'KeyD', 'KeyS', 'KeyA'];
      let reachedWave5 = false;
      for (let step = 0; step < 300; step += 1) {
        if (await page.locator('#gameover-modal').isVisible()) {
          throw new Error(`Player died before reaching Wave 5 (step=${step})`);
        }
        if (await page.locator('#levelup-modal').isVisible()) {
          await page.keyboard.press(`Digit${(step % 3) + 1}`);
          await page.clock.runFor(60);
        }
        const odVal = parseFirstInt(await page.locator('#hud-overdrive').textContent());
        if (odVal >= 100) {
          await page.keyboard.press('KeyE');
          await page.clock.runFor(32);
        }
        const waveNum = parseFirstInt(await page.locator('#hud-wave').textContent());
        if (waveNum >= 5) {
          reachedWave5 = true;
          break;
        }
        const k = moveKeys[Math.floor(step / 2) % moveKeys.length];
        await page.keyboard.down(k);
        if (step % 7 === 0) {
          await page.keyboard.press('Space');
        }
        await page.clock.runFor(500);
        await page.keyboard.up(k);
      }

      assert(reachedWave5, 'Expected to reach Wave 5 within virtual clock budget');
      await page.clock.runFor(160);

      assertEqual((await page.locator('#hud-timer').textContent())?.trim(), 'BOSS', '#hud-timer on Wave 5');
      await page.locator('#hud-boss').waitFor({ state: 'visible' });
      const bossName = ((await page.locator('#hud-boss-name').textContent()) || '').trim();
      assert(/HEXA-WARDEN/i.test(bossName), `Expected HEXA-WARDEN in #hud-boss-name, got "${bossName}"`);

      const initialBossHpPct = await page.evaluate(() => {
        const bar = document.querySelector('#hud-boss-hp-bar');
        return bar ? Number.parseFloat(bar.style.width || '0') : 0;
      });
      assert(initialBossHpPct > 50, `Expected initial #hud-boss-hp-bar > 50%, got ${initialBossHpPct}`);

      // Verify dashed telegraphs (Dasher/Sniper/Pylon) were drawn on canvas during Waves 2-4
      const telegraphDashCount = await page.evaluate(() => window.__lineDashNonEmptyCount);
      assert(
        telegraphDashCount > 0,
        `Expected dashed telegraph canvas draws > 0 across Waves 2-4, got ${telegraphDashCount}`
      );

      const bossFrame1 = await sampleCanvasMetrics(page);
      assert(bossFrame1.nonDarkPixels > 10, 'Expected non-blank boss canvas pixels in Wave 5');

      let bossHpAfter = initialBossHpPct;
      for (let step = 0; step < 35; step += 1) {
        if (await page.locator('#levelup-modal').isVisible()) {
          await page.keyboard.press('Digit1');
          await page.clock.runFor(50);
        }
        const k = moveKeys[step % moveKeys.length];
        await page.keyboard.down(k);
        await page.clock.runFor(450);
        await page.keyboard.up(k);

        bossHpAfter = await page.evaluate(() => {
          const bar = document.querySelector('#hud-boss-hp-bar');
          return bar ? Number.parseFloat(bar.style.width || '0') : 0;
        });
        if (bossHpAfter < initialBossHpPct - 2) {
          break;
        }
      }

      assert(
        bossHpAfter < initialBossHpPct,
        `Expected #hud-boss-hp-bar to drain from ${initialBossHpPct}%, got ${bossHpAfter}%`
      );

      const bossFrame2 = await sampleCanvasMetrics(page);
      assert(bossFrame2.nonDarkPixels > 10, 'Expected non-blank boss canvas pixels after combat');
      assert(
        bossFrame1.dataUrl !== bossFrame2.dataUrl || bossFrame1.hash !== bossFrame2.hash,
        'Expected Wave 5 boss canvas visuals to update across frames'
      );

      assertDiagnosticsClean(diag, 'Tier5 Wave 5 Boss HUD & Telegraphs');
      results.push('Tier 5.1 Wave 5 Boss HUD, HP Drain & Canvas Visuals: PASS');
    } finally {
      await context.close();
    }
  }

  // 2. Live Touch Gameplay Controls (Virtual Thumbstick, #touch-dash, #touch-overdrive, Touch->Keyboard Switch)
  {
    const { context, page, diag } = await openCleanPage(browser, targetBaseUrl, {
      viewport: { width: 820, height: 1180 },
      deviceScaleFactor: 2,
      hasTouch: true,
      isMobile: true,
    });
    try {
      await page.clock.install();
      await gotoApp(page, targetBaseUrl, diag);
      await page.locator('#btn-play').tap();
      await page.locator('#hud').waitFor({ state: 'visible' });
      assert(!(await page.locator('#touch-controls').isVisible()), '#touch-controls should start hidden');

      const box = await page.locator('#game').boundingBox();
      assert(box, 'Missing #game boundingBox');
      const ox = box.x + box.width * 0.25;
      const oy = box.y + box.height * 0.65;

      // Start virtual thumbstick drag right+up
      await page.evaluate(
        ({ x, y }) => {
          const canvas = document.querySelector('#game');
          const t1 = new Touch({ identifier: 7, target: canvas, clientX: x, clientY: y });
          canvas.dispatchEvent(
            new TouchEvent('touchstart', { touches: [t1], targetTouches: [t1], changedTouches: [t1], bubbles: true, cancelable: true })
          );
          const t2 = new Touch({ identifier: 7, target: canvas, clientX: x + 48, clientY: y - 16 });
          canvas.dispatchEvent(
            new TouchEvent('touchmove', { touches: [t2], targetTouches: [t2], changedTouches: [t2], bubbles: true, cancelable: true })
          );
        },
        { x: ox, y: oy }
      );
      await page.clock.runFor(60);

      for (const sel of ['#touch-controls', '#touch-dash', '#touch-overdrive', '#touch-pause']) {
        await page.locator(sel).waitFor({ state: 'visible' });
      }

      const beforeStickMove = await sampleCanvasMetrics(page);
      await page.clock.runFor(600);
      const afterStickMove = await sampleCanvasMetrics(page);
      assert(afterStickMove.nonDarkPixels > 10, 'Expected non-blank canvas during virtual stick drag');
      assert(
        afterStickMove.dataUrl !== beforeStickMove.dataUrl || afterStickMove.hash !== beforeStickMove.hash,
        'Expected virtual thumbstick drag to move player and update canvas'
      );

      // Tap #touch-dash while moving
      const beforeTouchDash = await sampleCanvasMetrics(page);
      await page.locator('#touch-dash').tap();
      await page.clock.runFor(150);
      const afterTouchDash = await sampleCanvasMetrics(page);
      assert(
        afterTouchDash.dataUrl !== beforeTouchDash.dataUrl || afterTouchDash.hash !== beforeTouchDash.hash,
        'Expected #touch-dash tap to produce dash movement/afterimages on canvas'
      );

      // Steer virtual thumbstick in 4 quadrants until Overdrive reaches 100%, then activate via #touch-overdrive
      const stickOffsets = [
        { dx: 48, dy: 0 },
        { dx: 0, dy: 48 },
        { dx: -48, dy: 0 },
        { dx: 0, dy: -48 },
      ];
      let odReady = false;
      for (let step = 0; step < 120; step += 1) {
        if (await page.locator('#levelup-modal').isVisible()) {
          await page.locator('#upgrade-cards .upgrade-card').first().tap();
          await page.clock.runFor(60);
        }
        const odVal = parseFirstInt(await page.locator('#hud-overdrive').textContent());
        if (odVal >= 100) {
          odReady = true;
          break;
        }
        const off = stickOffsets[Math.floor(step / 2) % stickOffsets.length];
        await page.evaluate(
          ({ x, y, dx, dy }) => {
            const canvas = document.querySelector('#game');
            const tm = new Touch({ identifier: 7, target: canvas, clientX: x + dx, clientY: y + dy });
            canvas.dispatchEvent(
              new TouchEvent('touchmove', { touches: [tm], targetTouches: [tm], changedTouches: [tm], bubbles: true, cancelable: true })
            );
          },
          { x: ox, y: oy, dx: off.dx, dy: off.dy }
        );
        await page.clock.runFor(500);
      }
      assert(odReady, 'Expected Overdrive to reach 100% during touch gameplay');

      // Release thumbstick cleanly before tapping #touch-overdrive and testing keyboard mode switch
      await page.evaluate(
        ({ x, y }) => {
          const canvas = document.querySelector('#game');
          const te = new Touch({ identifier: 7, target: canvas, clientX: x, clientY: y });
          canvas.dispatchEvent(
            new TouchEvent('touchend', { touches: [], targetTouches: [], changedTouches: [te], bubbles: true, cancelable: true })
          );
        },
        { x: ox, y: oy }
      );
      await page.clock.runFor(32);

      const odBeforeTap = ((await page.locator('#hud-overdrive').textContent()) || '').trim();
      await page.locator('#touch-overdrive').tap();
      await page.clock.runFor(300);
      const odAfterTap = ((await page.locator('#hud-overdrive').textContent()) || '').trim();
      assert(
        /active/i.test(odAfterTap) && odAfterTap !== odBeforeTap,
        `Expected #touch-overdrive tap to activate Overdrive (before="${odBeforeTap}"), got "${odAfterTap}"`
      );

      // Switching back to hardware keyboard action key (Space / KeyQ) hides #touch-controls promptly
      assert(await page.locator('#touch-controls').isVisible(), '#touch-controls should still be visible before keyboard input');
      await page.keyboard.press('Space');
      await page.clock.runFor(32);
      assert(!(await page.locator('#touch-controls').isVisible()), 'Space key should switch out of touch mode and hide #touch-controls');

      assertDiagnosticsClean(diag, 'Tier5 Live Touch Gameplay Controls');
      results.push('Tier 5.2 Live Touch Stick, #touch-dash, #touch-overdrive & Keyboard Switch: PASS');
    } finally {
      await context.close();
    }
  }

  // 3. Live AudioContext Gesture Unlock & Background-Resume Re-Unlock
  {
    const { context, page, diag } = await openCleanPage(browser, targetBaseUrl);
    try {
      await context.addInitScript(() => {
        const NativeAudioContext = window.AudioContext || window.webkitAudioContext;
        const spy = {
          instances: [],
          allowResume: true,
        };
        window.__audioSpy = spy;

        class SpyAudioContext {
          constructor() {
            this._native = NativeAudioContext ? new NativeAudioContext() : null;
            this._state = 'suspended';
            this.onstatechange = null;
            this.resumeCalls = 0;
            this.createdNodes = { gains: 0, oscillators: 0, buffers: 0, compressors: 0 };
            this.destination = this._native ? this._native.destination : {};
            this.sampleRate = this._native ? this._native.sampleRate : 44100;
            spy.instances.push(this);
          }
          get state() {
            return this._state;
          }
          get currentTime() {
            return this._native ? this._native.currentTime : 0;
          }
          setState(next) {
            this._state = next;
            if (typeof this.onstatechange === 'function') {
              this.onstatechange(new Event('statechange'));
            }
          }
          resume() {
            this.resumeCalls += 1;
            if (this._native && typeof this._native.resume === 'function') {
              this._native.resume().catch(() => {});
            }
            if (!spy.allowResume) {
              return Promise.reject(new DOMException('NotAllowedError', 'NotAllowedError'));
            }
            this._state = 'running';
            if (typeof this.onstatechange === 'function') {
              this.onstatechange(new Event('statechange'));
            }
            return Promise.resolve();
          }
          close() {
            this._state = 'closed';
            if (this._native && typeof this._native.close === 'function') {
              return this._native.close().catch(() => {});
            }
            return Promise.resolve();
          }
          createGain() {
            this.createdNodes.gains += 1;
            if (this._native) return this._native.createGain();
            return {
              gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {} },
              connect() { return this; },
              disconnect() {},
            };
          }
          createDynamicsCompressor() {
            this.createdNodes.compressors += 1;
            if (this._native && typeof this._native.createDynamicsCompressor === 'function') {
              return this._native.createDynamicsCompressor();
            }
            return this.createGain();
          }
          createOscillator() {
            this.createdNodes.oscillators += 1;
            if (this._native) return this._native.createOscillator();
            return {
              type: 'sine',
              frequency: { value: 440, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
              connect() { return this; },
              start() {},
              stop() {},
            };
          }
          createBiquadFilter() {
            if (this._native) return this._native.createBiquadFilter();
            return {
              type: 'lowpass',
              frequency: { value: 1000, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
              Q: { value: 1 },
              connect() { return this; },
            };
          }
          createBuffer(ch, len, sr) {
            this.createdNodes.buffers += 1;
            if (this._native) return this._native.createBuffer(ch, len, sr);
            return { getChannelData: () => new Float32Array(len), numberOfChannels: ch, length: len, sampleRate: sr };
          }
          createBufferSource() {
            if (this._native) return this._native.createBufferSource();
            return { buffer: null, connect() { return this; }, start() {}, stop() {} };
          }
        }

        window.AudioContext = SpyAudioContext;
        window.webkitAudioContext = SpyAudioContext;
      });

      await gotoApp(page, targetBaseUrl, diag);
      assertEqual(
        await page.evaluate(() => window.__audioSpy.instances.length),
        0,
        'AudioContext must not be constructed before first user gesture'
      );

      // First user gesture: #btn-play click unlocks NeonAudio to 'running'
      await page.locator('#btn-play').click();
      await page.locator('#hud').waitFor({ state: 'visible' });
      await waitForCondition(
        async () =>
          page.evaluate(() => {
            const inst = window.__audioSpy.instances[0];
            return inst && inst.state === 'running' && inst.resumeCalls >= 1 && inst.createdNodes.gains >= 3;
          }),
        { message: 'Expected AudioContext to transition to running with active gain graph on first gesture' }
      );

      // Simulate iPadOS Safari tab backgrounding -> interrupted state + failed non-gesture visibilitychange resume
      const resumeCallsBeforeInterrupt = await page.evaluate(() => {
        const spy = window.__audioSpy;
        const inst = spy.instances[0];
        spy.allowResume = false;
        inst.setState('interrupted');
        document.dispatchEvent(new Event('visibilitychange'));
        return inst.resumeCalls;
      });
      await page.waitForTimeout(40);
      assertEqual(
        await page.evaluate(() => window.__audioSpy.instances[0].state),
        'interrupted',
        'AudioContext must stay interrupted when non-gesture visibilitychange resume rejects'
      );

      // Next gameplay keypress (KeyW) must re-unlock AudioContext via re-attached gesture listeners
      await page.evaluate(() => {
        window.__audioSpy.allowResume = true;
      });
      await page.keyboard.press('KeyW');
      await waitForCondition(
        async () =>
          page.evaluate((prevCalls) => {
            const inst = window.__audioSpy.instances[0];
            return inst.state === 'running' && inst.resumeCalls > prevCalls;
          }, resumeCallsBeforeInterrupt),
        { message: 'Expected gameplay KeyW to re-unlock interrupted AudioContext back to running' }
      );

      // Also verify defensive re-attach when state turns 'suspended' silently without onstatechange
      const callsBeforeSilentSuspend = await page.evaluate(() => {
        const inst = window.__audioSpy.instances[0];
        inst._state = 'suspended';
        return inst.resumeCalls;
      });
      await page.waitForTimeout(80); // let updateMusic / rAF observe non-running state
      const canvasBox = await page.locator('#game').boundingBox();
      await page.mouse.click(canvasBox.x + canvasBox.width * 0.5, canvasBox.y + canvasBox.height * 0.5);
      await waitForCondition(
        async () =>
          page.evaluate((prevCalls) => {
            const inst = window.__audioSpy.instances[0];
            return inst.state === 'running' && inst.resumeCalls > prevCalls;
          }, callsBeforeSilentSuspend),
        { message: 'Expected pointerdown on canvas to re-unlock silently suspended AudioContext' }
      );

      assertDiagnosticsClean(diag, 'Tier5 Live AudioContext Unlock & Re-Unlock');
      results.push('Tier 5.3 Live AudioContext Gesture Unlock & Background Re-Unlock: PASS');
    } finally {
      await context.close();
    }
  }

  // 4. Upgrade Selection via Digit2, Digit3 & .upgrade-card Click
  {
    const { context, page, diag } = await openCleanPage(browser, targetBaseUrl);
    try {
      await page.clock.install();
      await gotoApp(page, targetBaseUrl, diag);
      await page.locator('#btn-play').click();
      await page.locator('#hud').waitFor({ state: 'visible' });

      const moveKeys = ['KeyW', 'KeyD', 'KeyS', 'KeyA'];
      const advanceUntilLevelUp = async (maxSteps = 120) => {
        for (let step = 0; step < maxSteps; step += 1) {
          if (await page.locator('#gameover-modal').isVisible()) {
            throw new Error(`Player died before reaching expected level-up (step=${step})`);
          }
          if (await page.locator('#levelup-modal').isVisible()) {
            return true;
          }
          const k = moveKeys[Math.floor(step / 2) % moveKeys.length];
          await page.keyboard.down(k);
          await page.clock.runFor(450);
          await page.keyboard.up(k);
        }
        return false;
      };

      // Level 1 -> 2 via Digit2
      assert(await advanceUntilLevelUp(120), 'Expected first Level-Up modal');
      await page.keyboard.press('Digit2');
      await page.locator('#levelup-modal').waitFor({ state: 'hidden' });
      assertEqual(parseFirstInt(await page.locator('#hud-level').textContent()), 2, 'Level after Digit2 pick');

      // Level 2 -> 3 via Digit3
      assert(await advanceUntilLevelUp(140), 'Expected second Level-Up modal');
      await page.keyboard.press('Digit3');
      await page.locator('#levelup-modal').waitFor({ state: 'hidden' });
      assertEqual(parseFirstInt(await page.locator('#hud-level').textContent()), 3, 'Level after Digit3 pick');

      // Level 3 -> 4 via clicking .upgrade-card[data-upgrade-index="1"]
      assert(await advanceUntilLevelUp(160), 'Expected third Level-Up modal');
      await page.locator('#upgrade-cards .upgrade-card[data-upgrade-index="1"]').click();
      await page.locator('#levelup-modal').waitFor({ state: 'hidden' });
      assertEqual(parseFirstInt(await page.locator('#hud-level').textContent()), 4, 'Level after .upgrade-card click');

      assertDiagnosticsClean(diag, 'Tier5 Upgrade Selection Digit2/Digit3/CardClick');
      results.push('Tier 5.4 Upgrade Selection (Digit2, Digit3 & Card Click): PASS');
    } finally {
      await context.close();
    }
  }

  return results;
}

function printUsage() {
  console.log(`Usage: node tests/e2e.mjs [options]

Options:
  --tier=<1|2|3|4|5|all>   Run specific tier(s), comma-separated (default: all)
  --url=<http/https>       Target a live URL instead of starting local static server
  --help, -h               Show this help message`);
}

async function runCli() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    if (err instanceof CliArgError) {
      console.error(`Error: ${err.message}`);
      printUsage();
      process.exit(err.exitCode);
    }
    throw err;
  }

  if (opts.help) {
    printUsage();
    process.exit(0);
  }

  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  let staticSrv = null;
  let browser = null;
  const allResults = [];

  try {
    const targetBaseUrl = opts.url || (staticSrv = await startStaticServer(rootDir)).baseUrl;
    const pw = await resolvePlaywright();
    const executablePath = resolveChromiumExecutable(pw);
    browser = await launchBrowser(pw, executablePath);

    console.log(`Target: ${targetBaseUrl}`);
    console.log(`Tiers: ${opts.tiers.join(', ')}`);
    console.log(`Chromium: ${executablePath}`);

    const runners = {
      1: runTier1,
      2: runTier2,
      3: runTier3,
      4: runTier4,
      5: runTier5,
    };

    for (const tier of opts.tiers) {
      console.log(`\n=== Running Tier ${tier} ===`);
      const res = await runners[tier](browser, targetBaseUrl);
      for (const line of res) {
        console.log(`  [PASS] ${line}`);
        allResults.push(line);
      }
    }

    console.log(`\nALL SELECTED E2E CHECKS PASSED (${allResults.length} suites).`);
  } catch (err) {
    console.error(`\n[FAIL] ${err?.stack || err}`);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (staticSrv) await staticSrv.close().catch(() => {});
  }
}

const isMainModule =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainModule) {
  await runCli();
}
