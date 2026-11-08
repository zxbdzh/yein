import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import console from 'node:console';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, rmdirSync, statSync, writeFileSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { cpus, release, tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';

// 规模和门禁固定在代码中，禁止用命令行悄悄降低语料规模。
const CONFIG = Object.freeze({
  chunks: 100_000,
  dimensions: 384,
  documents: 10_000,
  chunksPerDocument: 10,
  batchSize: 500,
  seed: 0x51f7a11,
  warmup: 5,
  queries: 20,
  limit: 10,
  p95GateMs: 1000,
  rssDeltaGateBytes: 512 * 1024 * 1024
});
const RESULT_PREFIX = 'VECTOR_BENCHMARK_RESULT ';
const scriptPath = fileURLToPath(import.meta.url);
const require = createRequire(import.meta.url);

function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function vector(next) {
  return Array.from({ length: CONFIG.dimensions }, () => next() * 2 - 1);
}

function nearestRank(samples, percentile) {
  return [...samples].sort((left, right) => left - right)[Math.ceil(samples.length * percentile) - 1];
}

function diskBytes(databasePath) {
  const bytes = (path) => existsSync(path) ? statSync(path).size : 0;
  const database = bytes(databasePath);
  const wal = bytes(`${databasePath}-wal`);
  const shm = bytes(`${databasePath}-shm`);
  return { database, wal, shm, total: database + wal + shm };
}

function memoryMeter() {
  globalThis.gc?.();
  const baselineRssBytes = process.memoryUsage().rss;
  let peakRssBytes = baselineRssBytes;
  const sample = () => {
    // 原生 DLL 查询会阻塞 JS 定时器，OS 高水位补足批次之间采样看不到的峰值。
    peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss, process.resourceUsage().maxRSS * 1024);
  };
  return {
    sample,
    result() {
      sample();
      return {
        baselineRssBytes,
        peakRssBytes,
        finalRssBytes: process.memoryUsage().rss,
        deltaRssBytes: peakRssBytes - baselineRssBytes
      };
    }
  };
}

async function worker(phase, directory) {
  const memory = memoryMeter();
  const databasePath = join(directory, 'vectors.sqlite');
  const importStart = performance.now();
  const { KnowledgeVectorStore } = await import(pathToFileURL(join(directory, 'backend.mjs')).href);
  const backendImportMs = performance.now() - importStart;
  memory.sample();
  const openStart = performance.now();
  const store = new KnowledgeVectorStore(databasePath);
  const openMs = performance.now() - openStart;
  memory.sample();
  let result;
  try {
    if (phase === 'write') {
      const next = random(CONFIG.seed);
      const started = performance.now();
      assert.deepEqual(store.begin({
        namespace: 'benchmark',
        scopeKey: 'benchmark-scope-v1',
        spaceKey: 'benchmark-space-384-v1',
        dimensions: CONFIG.dimensions,
        revision: 1
      }), { sinceRevision: 0 });
      for (let offset = 0; offset < CONFIG.chunks; offset += CONFIG.batchSize) {
        const upserts = [];
        for (let index = offset; index < Math.min(offset + CONFIG.batchSize, CONFIG.chunks); index++) {
          const document = Math.floor(index / CONFIG.chunksPerDocument);
          upserts.push({
            id: `doc-${String(document).padStart(5, '0')}/chunk-${index % CONFIG.chunksPerDocument}`,
            vector: vector(next)
          });
        }
        memory.sample();
        store.apply('benchmark', { upserts, deletes: [] });
        memory.sample();
      }
      store.commit('benchmark', 1);
      const ingestMs = performance.now() - started;
      const closeStart = performance.now();
      store.close();
      const closeCheckpointMs = performance.now() - closeStart;
      // 从真实 SQLite 元数据复核总行数及 doc ID 数，而非只报告循环计划值。
      const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
      const inspection = new DatabaseSync(databasePath);
      let counts;
      try {
        counts = inspection.prepare(`SELECT count(*) AS chunks,
          count(DISTINCT substr(opaque_id, 1, instr(opaque_id, '/') - 1)) AS documents
          FROM vector_items`).get();
      } finally {
        inspection.close();
      }
      assert.equal(counts.chunks, CONFIG.chunks);
      assert.equal(counts.documents, CONFIG.documents);
      result = {
        phase, backendImportMs, openMs, ingestMs, closeCheckpointMs,
        writeIncludingCheckpointMs: ingestMs + closeCheckpointMs,
        ...counts,
        memory: memory.result(),
        disk: diskBytes(databasePath)
      };
    } else {
      const next = random(CONFIG.seed ^ 0x9e3779b9);
      const queryVectors = Array.from({ length: 1 + CONFIG.warmup + CONFIG.queries }, () => vector(next));
      function measuredQuery(embedding) {
        const started = performance.now();
        const hits = store.query('benchmark', embedding, CONFIG.limit);
        const elapsed = performance.now() - started;
        assert.equal(hits.length, CONFIG.limit);
        assert.equal(new Set(hits.map((hit) => hit.id)).size, CONFIG.limit);
        assert.ok(hits.every((hit) => Number.isFinite(hit.score) && hit.id.startsWith('doc-')));
        memory.sample();
        return elapsed;
      }
      const firstQueryMs = measuredQuery(queryVectors[0]);
      const warmupMs = queryVectors.slice(1, CONFIG.warmup + 1).map(measuredQuery);
      const samplesMs = queryVectors.slice(CONFIG.warmup + 1).map(measuredQuery);
      assert.equal(samplesMs.length, CONFIG.queries);
      const duringQueryDisk = diskBytes(databasePath);
      store.close();
      result = {
        phase, backendImportMs, openMs,
        coldStartOpenMs: backendImportMs + openMs,
        firstQueryMs, warmupMs, samplesMs,
        p50Ms: nearestRank(samplesMs, 0.5),
        p95Ms: nearestRank(samplesMs, 0.95),
        memory: memory.result(),
        duringQueryDisk,
        disk: diskBytes(databasePath)
      };
    }
  } finally {
    store.close();
  }
  console.log(RESULT_PREFIX + JSON.stringify(result));
}

function runPhase(phase, directory) {
  // 两个新进程串行运行；查询进程不继承写入进程的 SQLite 页缓存和 JS 堆。
  const child = spawnSync(process.execPath, [
    '--expose-gc', scriptPath, `--phase=${phase}`, directory
  ], { encoding: 'utf8', timeout: 30 * 60 * 1000, maxBuffer: 2 * 1024 * 1024, windowsHide: true });
  if (child.stderr) process.stderr.write(child.stderr);
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(`${phase} failed (${child.status}): ${child.stdout}`);
  const record = child.stdout.split(/\r?\n/).find((line) => line.startsWith(RESULT_PREFIX));
  assert.ok(record, `${phase} did not produce a benchmark result`);
  const result = JSON.parse(record.slice(RESULT_PREFIX.length));
  console.log(JSON.stringify(result));
  return result;
}

function cleanup(root, directory) {
  const target = resolve(directory);
  const withinRoot = relative(resolve(root), target);
  // 只删除本进程刚创建的临时子目录，不接收外部清理路径。
  if (!withinRoot || withinRoot.startsWith('..') || isAbsolute(withinRoot)) {
    throw new Error('Unsafe benchmark cleanup path');
  }
  rmSync(target, { recursive: true, force: true });
  rmdirSync(root);
}

async function main() {
  assert.equal(process.versions.node.split('.')[0], '22', 'Run this benchmark with Node 22');
  const root = mkdtempSync(join(tmpdir(), 'siftmark-vector-benchmark-'));
  const directory = join(root, 'run');
  mkdirSync(directory);
  try {
    const { build } = await import('esbuild');
    const built = await build({
      entryPoints: [fileURLToPath(new URL('./mcp/vector-store.ts', import.meta.url))],
      bundle: true,
      platform: 'node',
      format: 'esm',
      write: false,
      packages: 'external',
      plugins: [{
        name: 'absolute-sqlite-vec',
        setup(builder) {
          // 临时模块仍加载仓库已安装的官方包，避免临时目录找不到依赖。
          builder.onResolve({ filter: /^sqlite-vec$/ }, () => ({
            path: pathToFileURL(require.resolve('sqlite-vec')).href,
            external: true
          }));
        }
      }]
    });
    writeFileSync(join(directory, 'backend.mjs'), built.outputFiles[0].text, { flag: 'wx' });
    console.log(JSON.stringify({ event: 'predeclared-gates', config: CONFIG }));
    const write = runPhase('write', directory);
    const query = runPhase('query', directory);
    const rssDeltaBytes = Math.max(write.memory.deltaRssBytes, query.memory.deltaRssBytes);
    const gates = {
      p95: query.p95Ms < CONFIG.p95GateMs,
      rss: rssDeltaBytes < CONFIG.rssDeltaGateBytes
    };
    const packagePath = join(require.resolve('sqlite-vec'), '..', 'package.json');
    const report = {
      measuredAt: new Date().toISOString(),
      environment: {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        osRelease: release(),
        cpu: cpus()[0]?.model,
        sqliteVecPackage: JSON.parse(readFileSync(packagePath, 'utf8')).version
      },
      config: CONFIG,
      rawFloat32Bytes: CONFIG.chunks * CONFIG.dimensions * 4,
      write, query, rssDeltaBytes, gates,
      passed: gates.p95 && gates.rss,
      limitations: [
        'Fresh-process reopen; operating-system filesystem cache was not flushed.',
        'Synthetic vectors measure exact cosine speed, not semantic retrieval quality.',
        'RSS is per worker, includes backend/DLL load, excludes the esbuild coordinator.',
        'Twenty measured queries and one run are a local smoke benchmark, not a capacity guarantee.'
      ]
    };
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) process.exitCode = 1;
  } finally {
    cleanup(root, directory);
  }
}

try {
  const phase = process.argv[2];
  if (phase === '--phase=write' || phase === '--phase=query') {
    assert.ok(process.argv[3], 'Missing temporary benchmark directory');
    await worker(phase.slice('--phase='.length), process.argv[3]);
  } else {
    assert.equal(process.argv.length, 2, 'The benchmark has no corpus-size overrides');
    await main();
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
