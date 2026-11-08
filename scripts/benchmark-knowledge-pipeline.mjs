import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { execFile, spawn, spawnSync } from 'node:child_process';
import console from 'node:console';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { cpus, release, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { pathToFileURL, URL } from 'node:url';
import { promisify } from 'node:util';
import { setInterval, clearInterval } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';

// 首次运行前固定规模与门槛，禁止通过参数缩减数据量来让结果通过。
const CONFIG = Object.freeze({
  documents: 10_000, chunks: 100_000, dimensions: 384, seed: 0x51f7a11,
  queries: 10, warmup: 2, firstSyncGateMs: 60_000,
  warmP95GateMs: 5000, incrementalGateMs: 10_000,
  combinedRssDeltaGateBytes: 1536 * 1024 * 1024
});
// 恢复场景是独立门禁；不把分次完成当作原“单次首次同步 <60s”已通过。
const RESUME_CONFIG = Object.freeze({ interruptAfterItems: 30_000, maxRecoveryRequests: 3, recoveryGateMs: 180_000 });
const resumeMode = process.argv.includes('--resume');
let faultInjected = false;
const recoveryStarts = [];
const require = createRequire(import.meta.url);
const executeFile = promisify(execFile);
const { build } = require('esbuild');
const { chromium } = require('@playwright/test');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
const reportDirectory = resolve('docs/reports');
const fixtureArgument = process.argv.indexOf('--fixture');
const directory = fixtureArgument < 0
  ? await mkdtemp(join(tmpdir(), 'siftmark-pipeline-benchmark-'))
  : resolve(process.argv[fixtureArgument + 1]);
const isolated = relative(resolve(tmpdir()), resolve(directory));
assert.ok(isolated && !isolated.startsWith('..') && !isAbsolute(isolated));
assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
assert.ok(basename(directory).startsWith('siftmark-pipeline-benchmark-'));
let context;
let client;
let server;
let store;
let host;
let activePage;
let hostBuffer = Buffer.alloc(0);
let hostFailure;
let hostStderr = '';
let nativeCalls = 0;
let deltaCalls = 0;
let deltaItems = 0;
let nativeReplyBytes = 0;
let maxNativeReplyBytes = 0;
let credentials;
let sentinelId;
const hostExecutable = join(directory, `NativeHost-${process.pid}.exe`);
const vectorDatabasePath = join(directory, `vectors-${process.pid}.sqlite`);
let peakCombinedRssBytes = 0;
let memorySampling = false;
let memoryTimer;
let browserPidList = [];
const clientTiming = { nativeMs: 0, applyMs: 0, commitMs: 0 };
const result = {
  configuration: CONFIG,
  ...(resumeMode ? { recoveryConfiguration: RESUME_CONFIG } : {}),
  environment: {
    node: process.version, os: `${process.platform} ${release()} ${process.arch}`,
    cpu: cpus()[0]?.model, logicalCpus: cpus().length
  },
  scope: 'real Chromium IndexedDB/bookmarks + production application/bridge + real C# host/named pipe + SDK + SQLite; native browser registration replaced by a Playwright binding; controlled embeddings, no network'
};

function frame(message) {
  const data = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(data.length);
  return Buffer.concat([header, data]);
}

async function directoryBytes(path) {
  let total = 0;
  try {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const target = join(path, entry.name);
      if (entry.isDirectory()) total += await directoryBytes(target);
      else if (entry.isFile()) total += (await stat(target)).size;
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return total;
}

async function sampleMemory() {
  if (memorySampling) return;
  memorySampling = true;
  try {
    const ids = [process.pid, host?.pid, ...browserPidList].filter(Number.isInteger);
    const response = await executeFile('powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      '$items = Get-Process -Id ($env:SIFTMARK_BENCHMARK_PIDS -split "," | ForEach-Object { [int]$_ }) -ErrorAction SilentlyContinue; ' +
      '$sum = ($items | Measure-Object -Property WorkingSet64 -Sum).Sum; [Console]::Write([string]$sum)'
    ], {
      encoding: 'utf8', windowsHide: true, timeout: 4000,
      env: { ...process.env, SIFTMARK_BENCHMARK_PIDS: ids.join(',') }
    });
    if (Number.isFinite(Number(response.stdout))) {
      peakCombinedRssBytes = Math.max(peakCombinedRssBytes, Number(response.stdout));
    }
  } catch {
    result.memorySamplingIncomplete = true;
  } finally { memorySampling = false; }
}

async function launch() {
  context = await chromium.launchPersistentContext(join(directory, 'profile'), {
    channel: 'chromium', headless: true,
    args: [
      `--disable-extensions-except=${join(directory, 'extension')}`,
      `--load-extension=${join(directory, 'extension')}`, '--no-proxy-server'
    ]
  });
  const cdp = await context.browser().newBrowserCDPSession();
  browserPidList = (await cdp.send('SystemInfo.getProcessInfo')).processInfo.map(row => row.id);
  result.environment.browser = await context.browser().version();
  await cdp.detach();
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const extensionId = new URL(worker.url()).host;
  activePage = await context.newPage();
  await activePage.exposeFunction('__pipelineNativePost', message => {
    if (!host || host.exitCode !== null) throw new Error('Native host unavailable');
    if (message.kind === 'result') {
      const bytes = Buffer.byteLength(JSON.stringify(message), 'utf8');
      nativeReplyBytes += bytes;
      maxNativeReplyBytes = Math.max(maxNativeReplyBytes, bytes);
      if (message.result?.data?.upserts) {
        deltaItems += message.result.data.upserts.length + message.result.data.deletes.length;
      }
    }
    host.stdin.write(frame(message));
  });
  await activePage.goto(`chrome-extension://${extensionId}/benchmark.html`);
  await activePage.waitForFunction(() => !!globalThis.__pipelineBenchmark);
}

async function startHost() {
  host = spawn(hostExecutable, [], { windowsHide: true, stdio: 'pipe' });
  host.stdin.on('error', error => { hostFailure = error; });
  host.stderr.on('data', chunk => { hostStderr += chunk.toString(); });
  host.on('error', error => { hostFailure = error; });
  host.stdout.on('data', chunk => {
    hostBuffer = Buffer.concat([hostBuffer, chunk]);
    while (hostBuffer.length >= 4) {
      const length = hostBuffer.readUInt32LE(0);
      if (length > 2 * 1024 * 1024) { hostFailure = new Error('Oversized host frame'); return; }
      if (hostBuffer.length < length + 4) return;
      const message = JSON.parse(hostBuffer.subarray(4, length + 4).toString('utf8'));
      hostBuffer = hostBuffer.subarray(length + 4);
      if (message.kind === 'call') {
        nativeCalls++;
        if (message.request?.tool === '_knowledge_delta') deltaCalls++;
      }
      void activePage.evaluate(message => globalThis.__pipelineBenchmark.receive(message), message)
        .catch(error => { hostFailure = error; });
    }
  });
  await activePage.evaluate(() => globalThis.__pipelineBenchmark.connect());
  await activePage.waitForFunction(() => globalThis.__pipelineBenchmark.status().state === 'connected');
}

async function openMcp() {
  const { createMcpServer } = await import(pathToFileURL(join(directory, 'mcp-runtime.mjs')).href);
  const { createKnowledgeInvoker, invokeKnowledgeNative, KnowledgeVectorStore } =
    await import(pathToFileURL(join(directory, 'knowledge-runtime.mjs')).href);
  store = new KnowledgeVectorStore(vectorDatabasePath);
  const timedStore = new Proxy(store, {
    get(target, key) {
      const value = Reflect.get(target, key);
      if (typeof value !== 'function') return value;
      return (...parameters) => {
        const started = performance.now();
        try { return value.apply(target, parameters); }
        finally {
          if (key === 'apply') clientTiming.applyMs += performance.now() - started;
          if (key === 'commit') clientTiming.commitMs += performance.now() - started;
        }
      };
    }
  });
  let firstDelta = true;
  const invoke = createKnowledgeInvoker({
    invoke: async (identity, request, options) => {
      if (request.tool === '_knowledge_delta') {
        if (firstDelta) {
          recoveryStarts.push(request.input.afterRevision ?? 0);
          firstDelta = false;
        }
        if (resumeMode && !faultInjected && deltaItems >= RESUME_CONFIG.interruptAfterItems) {
          faultInjected = true;
          return { ok: false, error: { code: 'unavailable', message: 'Controlled transport interruption' } };
        }
      }
      const started = performance.now();
      const response = await invokeKnowledgeNative(identity, request, options);
      clientTiming.nativeMs += performance.now() - started;
      if (!response.ok) console.log('Controlled native diagnostic:', request.tool, response.error);
      return response;
    },
    store: () => timedStore
  });
  server = createMcpServer({ credentials, invoke: (identity, request, signal) => invoke(identity, request, { signal }) });
  client = new Client({ name: 'controlled-scale-benchmark', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
}

async function query(tool = 'siftmark_search_knowledge') {
  const before = { deltaCalls, nativeCalls, deltaItems, nativeReplyBytes };
  const started = performance.now();
  const response = await client.callTool({
    name: tool, arguments: { text: 'pipelinesentinel', limit: 10 }
  }, undefined, { timeout: 90_000 });
  const durationMs = performance.now() - started;
  if (hostFailure) throw hostFailure;
  const content = response.structuredContent;
  assert.equal(content?.ok, true, `Request failed: ${JSON.stringify(content?.error)}`);
  assert.ok(content.data.results.length > 0, 'Missing original citation');
  if (tool === 'siftmark_search_knowledge') {
    const citation = content.data.results[0];
    assert.equal(citation.source, 'original');
    assert.equal(citation.bookmarkId, sentinelId);
    assert.ok(citation.excerpt.includes('pipelinesentinel'));
  }
  return {
    durationMs, mode: content.data.mode, degradation: content.data.degradation ?? null,
    ...(content.data.sync ? { sync: content.data.sync } : {}),
    nativeCalls: nativeCalls - before.nativeCalls, deltaCalls: deltaCalls - before.deltaCalls,
    syncedItems: deltaItems - before.deltaItems, replyBytes: nativeReplyBytes - before.nativeReplyBytes
  };
}

async function stopConnections() {
  await client?.close();
  await server?.close();
  client = undefined;
  server = undefined;
  store?.close();
  store = undefined;
  if (host) {
    const current = host;
    current.stdin.end();
    await Promise.race([
      new Promise(resolveExit => current.once('close', resolveExit)),
      delay(2000).then(() => { if (current.exitCode === null) current.kill(); })
    ]);
    host = undefined;
  }
  hostBuffer = Buffer.alloc(0);
}

try {
  assert.equal(process.platform, 'win32');
  assert.match(process.version, /^v22\./);
  const clone = join(directory, 'extension');
  await cp(resolve('.output/chrome-mv3'), clone, { recursive: true });
  const manifest = JSON.parse(await readFile(join(clone, 'manifest.json'), 'utf8'));
  // 基准仅启动应用服务，避免生产后台在播种时触发与查询无关的自动任务。
  manifest.background = { service_worker: 'benchmark-worker.js' };
  await writeFile(join(clone, 'manifest.json'), JSON.stringify(manifest));
  await writeFile(join(clone, 'benchmark-worker.js'), 'chrome.runtime.onInstalled.addListener(() => {});');
  await writeFile(join(clone, 'benchmark.html'), '<!doctype html><meta charset="UTF-8"><script src="benchmark.js"></script>');
  await build({
    entryPoints: [resolve('tests/performance/knowledge-pipeline-harness.ts')], outfile: join(clone, 'benchmark.js'),
    bundle: true, platform: 'browser', format: 'iife', logLevel: 'silent'
  });
  await build({
    entryPoints: [resolve('scripts/mcp/server.ts')], outfile: join(directory, 'mcp-runtime.mjs'),
    bundle: true, platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent'
  });
  await build({
    stdin: {
      contents: 'export { createKnowledgeInvoker, invokeKnowledgeNative } from "./scripts/mcp/knowledge-client.ts"; export { KnowledgeVectorStore } from "./scripts/mcp/vector-store.ts";',
      resolveDir: process.cwd(), loader: 'ts'
    }, outfile: join(directory, 'knowledge-runtime.mjs'),
    bundle: true, platform: 'node', format: 'esm', packages: 'external', logLevel: 'silent'
  });
  // 外部依赖由项目定位，临时脚本自身不读取用户配置。
  const { symlink } = await import('node:fs/promises');
  if (!existsSync(join(directory, 'node_modules'))) {
    await symlink(resolve('node_modules'), join(directory, 'node_modules'), 'junction');
  }
  const compiled = spawnSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    '$ErrorActionPreference = "Stop"; Add-Type -Path $env:SIFTMARK_HOST_SOURCE ' +
    '-ReferencedAssemblies System.Web.Extensions -OutputAssembly $env:SIFTMARK_HOST_EXE -OutputType ConsoleApplication'
  ], {
    env: { ...process.env, SIFTMARK_HOST_SOURCE: resolve('scripts/mcp/NativeHost.cs'), SIFTMARK_HOST_EXE: hostExecutable },
    encoding: 'utf8', windowsHide: true, timeout: 20_000
  });
  assert.equal(compiled.status, 0, compiled.stderr);
  await launch();
  let seeded;
  const marker = join(directory, 'fixture-complete.json');
  if (fixtureArgument >= 0) {
    const previous = JSON.parse(await readFile(marker, 'utf8'));
    seeded = { ...previous, ...await activePage.evaluate(() => globalThis.__pipelineBenchmark.reopenFixture()) };
  } else {
    console.log('Seeding fixed 10,000 bookmarks / 100,000 chunks in real Chromium IndexedDB...');
    seeded = await activePage.evaluate(() => globalThis.__pipelineBenchmark.seed());
    await writeFile(marker, JSON.stringify({
      counts: seeded.counts, seedMs: seeded.seedMs, totalBytes: seeded.totalBytes, sentinelId: seeded.sentinelId
    }));
  }
  credentials = seeded.credentials;
  sentinelId = seeded.sentinelId;
  result.fixture = { counts: seeded.counts, seedMs: seeded.seedMs, originalUtf8Bytes: seeded.totalBytes };
  await activePage.evaluate(() => globalThis.__pipelineBenchmark.close());
  await context.close();
  context = undefined;
  const coldStart = performance.now();
  await launch();
  await startHost();
  await openMcp();
  result.coldStartMs = performance.now() - coldStart;
  await sampleMemory();
  result.baselineCombinedRssBytes = peakCombinedRssBytes;
  memoryTimer = setInterval(() => { void sampleMemory(); }, 2500);
  console.log('Measuring first real named-pipe sync (60 second production budget)...');
  result.firstSync = await query();
  result.firstSync.applicationTiming = await activePage.evaluate(() => globalThis.__pipelineBenchmark.timing());
  result.firstSync.clientTiming = { ...clientTiming };
  console.log('First sync:', result.firstSync);
  if (resumeMode) {
    assert.equal(faultInjected, true, 'Controlled interruption was not reached');
    assert.equal(result.firstSync.mode, 'keyword');
    assert.equal(result.firstSync.sync?.state, 'paused');
    assert.ok(result.firstSync.sync.afterRevision > 0);
    result.recoveredQueries = [];
    const recoveryStarted = performance.now();
    for (let attempt = 0; attempt < RESUME_CONFIG.maxRecoveryRequests; attempt++) {
      await stopConnections();
      await activePage.evaluate(() => globalThis.__pipelineBenchmark.close());
      await context.close();
      context = undefined;
      await launch();
      await startHost();
      await openMcp();
      const recovered = await query();
      result.recoveredQueries.push(recovered);
      console.log(`Recovery ${attempt + 1}:`, recovered);
      if (recovered.mode === 'hybrid') break;
    }
    result.recoveryMs = performance.now() - recoveryStarted;
    result.recoveryStarts = [...recoveryStarts];
    assert.equal(result.recoveredQueries.at(-1)?.mode, 'hybrid');
    assert.ok(recoveryStarts[1] > 0, 'Restart did not use a persisted checkpoint');
    assert.equal(result.firstSync.syncedItems +
      result.recoveredQueries.reduce((sum, entry) => sum + entry.syncedItems, 0), CONFIG.chunks,
    'Recovery retransferred already committed pages');
  } else assert.equal(result.firstSync.mode, 'hybrid', 'First sync degraded; skip repeated full-sync attempts');
  const warmups = [];
  const samples = [];
  for (let index = 0; index < CONFIG.warmup; index++) warmups.push(await query());
  for (let index = 0; index < CONFIG.queries; index++) {
    samples.push(await query());
    console.log(`Warm query ${index + 1}/${CONFIG.queries}: ${samples.at(-1).durationMs.toFixed(1)} ms`);
  }
  const sorted = samples.map(sample => sample.durationMs).sort((left, right) => left - right);
  result.warm = {
    warmups, samples, p50Ms: sorted[Math.ceil(sorted.length * 0.5) - 1],
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1]
  };
  result.metadataQuery = await query('siftmark_search');
  await activePage.evaluate(() => globalThis.__pipelineBenchmark.deleteOneDocument());
  result.incremental = await query();
  result.afterDeleteCounts = await activePage.evaluate(() => globalThis.__pipelineBenchmark.counts());
  assert.equal(result.afterDeleteCounts.documents, CONFIG.documents - 1);
  assert.equal(result.afterDeleteCounts.chunks, CONFIG.chunks - 10);
  assert.equal(result.incremental.syncedItems, 10);
  await sampleMemory();
  clearInterval(memoryTimer);
  memoryTimer = undefined;
  await stopConnections();
  await activePage.evaluate(() => globalThis.__pipelineBenchmark.close());
  await context.close();
  context = undefined;
  const reopenStarted = performance.now();
  await launch();
  await startHost();
  await openMcp();
  result.reopenMs = performance.now() - reopenStarted;
  result.afterRestart = await query();
  await sampleMemory();
  result.memory = {
    peakCombinedRssBytes,
    deltaCombinedRssBytes: peakCombinedRssBytes - result.baselineCombinedRssBytes,
    note: 'sum of sampled working sets of benchmark Node + C# host + Chromium process IDs; shared pages may be counted twice; seeding excluded'
  };
  result.maxNativeReplyBytes = maxNativeReplyBytes;
  await stopConnections();
  await context.close();
  context = undefined;
  result.disk = {
    chromiumProfileBytes: await directoryBytes(join(directory, 'profile')),
    sqliteBytes: (await stat(vectorDatabasePath)).size,
    note: 'profile includes Chromium settings/caches/bookmarks/IndexedDB; SQLite sidecars recorded after connection close'
  };
  result.gates = {
    ...(resumeMode ? {
      resume: result.recoveredQueries.at(-1)?.mode === 'hybrid' &&
        result.recoveryMs < RESUME_CONFIG.recoveryGateMs && recoveryStarts[1] > 0
    } : { firstSync: result.firstSync.mode === 'hybrid' && result.firstSync.durationMs < CONFIG.firstSyncGateMs }),
    warmQuery: samples.every(sample => sample.mode === 'hybrid' && sample.deltaCalls === 0) &&
      result.warm.p95Ms < CONFIG.warmP95GateMs,
    restart: result.afterRestart.mode === 'hybrid' && result.afterRestart.deltaCalls === 0,
    incremental: result.incremental.mode === 'hybrid' &&
      result.incremental.durationMs < CONFIG.incrementalGateMs && result.incremental.syncedItems === 10,
    memory: result.memory.deltaCombinedRssBytes < CONFIG.combinedRssDeltaGateBytes,
    frame: maxNativeReplyBytes < 1024 * 1024
  };
  result.passed = Object.values(result.gates).every(Boolean);
} catch (error) {
  result.passed = false;
  result.failure = { message: error.message, stack: error.stack };
  if (hostStderr) result.hostStderr = hostStderr.slice(-2000);
} finally {
  clearInterval(memoryTimer);
  await stopConnections().catch(() => undefined);
  await context?.close().catch(() => undefined);
  await mkdir(reportDirectory, { recursive: true });
  const reportName = resumeMode
    ? '2026-11-08-knowledge-sync-recovery.json' : '2026-11-08-knowledge-pipeline-benchmark.json';
  await writeFile(join(reportDirectory, reportName), JSON.stringify(result, null, 2) + '\n');
  console.log('PIPELINE_BENCHMARK_RESULT', JSON.stringify(result));
  // 失败保留合成 fixture 供同规模复验；报告不保存凭据，后续通过 --fixture 指定该临时目录。
  assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
  assert.ok(basename(directory).startsWith('siftmark-pipeline-benchmark-'));
  if (result.passed) await rm(directory, { recursive: true, force: true });
  else console.log('Synthetic fixture retained:', directory);
}
if (!result.passed) process.exitCode = 1;
