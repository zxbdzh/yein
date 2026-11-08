// @vitest-environment node
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import { beforeAll, describe, expect, it } from 'vitest';

const execute = promisify(execFile);
const nodePath = 'D:\\env\\nvm\\v22.22.0\\node.exe';
const fixturePath = resolve('tests/fixtures/mcp-installation-lifecycle.ps1');
const packageFiles = ['install.ps1', 'uninstall.ps1', 'NativeHost.cs', 'server.cjs', 'vec0.dll'];
const extensionA = 'a'.repeat(32);
const extensionB = 'b'.repeat(32);
const registryPaths = [
  'HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.siftmark.bridge',
  'HKCU:\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.siftmark.bridge'
];
const environment = { ...process.env, PATH: `${dirname(nodePath)}${delimiter}${process.env.PATH ?? ''}` };
let packageContents: Map<string, Buffer>;

interface Installation {
  directory: string;
  manifestPath: string;
  manifest: { name: string; type: string; path: string; allowed_origins: string[] };
  record: { manifestPath: string; previous: { path: string; value: string | null }[] };
  files: { name: string; size: number; sha256: string; prefix: string }[];
}

interface LifecycleResult {
  isolation: {
    providerVerified: boolean;
    realRegistrationsUnchanged: boolean;
    registryRootRemoved: boolean;
    redirectReset: boolean;
  };
  installed: Installation;
  registrations: { path: string; value: string | null }[];
}

interface UpgradeResult extends LifecycleResult {
  repeated: Installation;
  upgraded: Installation;
  afterStaleUninstall: LifecycleResult['registrations'];
  afterUpgradeUninstall: LifecycleResult['registrations'];
  afterRepeatUninstall: LifecycleResult['registrations'];
  afterInitialUninstall: LifecycleResult['registrations'];
  afterSecondUninstall: LifecycleResult['registrations'];
  retained: Installation[];
}

interface RestoreResult extends LifecycleResult {
  previousRegistrations: LifecycleResult['registrations'];
  afterUninstall: LifecycleResult['registrations'];
  retained: Installation;
}

interface ForeignResult extends RestoreResult {
  unrelatedBefore: { path: string; value: string; marker: string }[];
  unrelatedAfter: ForeignResult['unrelatedBefore'];
}

interface RejectedResult extends LifecycleResult {
  rejection: string | null;
  afterUninstall: LifecycleResult['registrations'];
}

function assertTemporaryPath(temporaryRoot: string, candidate: string): void {
  const child = relative(resolve(temporaryRoot), resolve(candidate));
  if (!child || child === '..' || child.startsWith(`..\\`) || isAbsolute(child)) {
    throw new Error(`Path is outside the temporary root: ${candidate}`);
  }
}

async function runLifecycle<T extends LifecycleResult>(
  scenario: string,
  verify: (result: T, temporaryRoot: string) => void
): Promise<void> {
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'siftmark-mcp-lifecycle-'));
  const registryId = randomUUID();
  let completed = false;
  assertTemporaryPath(tmpdir(), temporaryRoot);
  try {
    const packageDirectory = join(temporaryRoot, 'package');
    await mkdir(packageDirectory);
    await mkdir(join(temporaryRoot, 'compiler'));
    for (const [name, contents] of packageContents) {
      await writeFile(join(packageDirectory, name), contents);
    }
    const upgradeDirectory = join(temporaryRoot, 'package-upgrade');
    if (scenario === 'upgrade') {
      await mkdir(upgradeDirectory);
      for (const [name, contents] of packageContents) {
        await writeFile(join(upgradeDirectory, name), name === 'server.cjs'
          ? Buffer.concat([contents, Buffer.from('\n// Lifecycle upgrade fixture.\n')])
          : contents);
      }
    }
    const { stdout } = await execute('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', fixturePath, '-TemporaryRoot', temporaryRoot,
      '-PackageDirectory', packageDirectory, '-NodePath', nodePath,
      '-UpgradePackageDirectory', upgradeDirectory,
      '-RegistryId', registryId, '-Scenario', scenario
    ], {
      env: {
        ...environment,
        LOCALAPPDATA: join(temporaryRoot, 'local-app-data'),
        TEMP: join(temporaryRoot, 'compiler'),
        TMP: join(temporaryRoot, 'compiler')
      },
      timeout: 45_000,
      maxBuffer: 1024 * 1024
    });
    const result = JSON.parse(stdout.trim()) as T;
    completed = true;
    expect(result.isolation).toEqual({
      providerVerified: true,
      realRegistrationsUnchanged: true,
      registryRootRemoved: true,
      redirectReset: true
    });
    verify(result, temporaryRoot);
  } finally {
    try {
      if (!completed) {
        // 子进程异常退出时，只允许按随机 ID 与所有权标记清理本轮测试键。
        await execute('powershell.exe', [
          '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
          '-File', fixturePath, '-TemporaryRoot', temporaryRoot,
          '-RegistryId', registryId, '-CleanupOnly'
        ], { env: environment, timeout: 10_000 });
      }
    } finally {
      assertTemporaryPath(tmpdir(), temporaryRoot);
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  }
}

describe.runIf(process.platform === 'win32')('Windows MCP installation lifecycle in a redirected HKCU', () => {
  beforeAll(async () => {
    expect(resolve(process.execPath).toLowerCase()).toBe(resolve(nodePath).toLowerCase());
    await execute(nodePath, ['scripts/prepare-mcp.mjs'], { env: environment, timeout: 30_000 });
    const archive = await JSZip.loadAsync(await readFile('public/siftmark-windows-mcp.zip'));
    packageContents = new Map();
    for (const name of packageFiles) {
      const entry = archive.file(name);
      if (!entry) throw new Error(`Missing package file: ${name}`);
      packageContents.set(name, await entry.async('nodebuffer'));
    }
    for (const name of ['install.ps1', 'uninstall.ps1', 'NativeHost.cs']) {
      expect(packageContents.get(name)).toEqual(await readFile(join('scripts/mcp', name)));
    }
  }, 40_000);

  it('registers Chrome and Edge with deduplicated origins and actual component files', async () => {
    await runLifecycle('install', (result, temporaryRoot) => {
      const installation = result.installed;
      assertTemporaryPath(temporaryRoot, installation.directory);
      expect(result.registrations).toEqual(registryPaths.map(path => ({
        path, value: installation.manifestPath
      })));
      expect(installation.manifest).toEqual({
        name: 'com.siftmark.bridge',
        description: 'Siftmark read-only MCP bridge',
        type: 'stdio',
        path: join(installation.directory, 'siftmark-bridge.exe'),
        allowed_origins: [`chrome-extension://${extensionA}/`, `chrome-extension://${extensionB}/`]
      });
      expect(installation.record).toEqual({
        manifestPath: installation.manifestPath,
        previous: registryPaths.map(path => ({ path, value: null }))
      });
      expect(installation.files.map(file => file.name).sort()).toEqual([
        'com.siftmark.bridge.json', 'installation.json', 'server.cjs',
        'siftmark-bridge.exe', 'uninstall.ps1', 'vec0.dll'
      ]);
      for (const name of ['server.cjs', 'uninstall.ps1', 'vec0.dll']) {
        const file = installation.files.find(candidate => candidate.name === name);
        expect(file?.size).toBeGreaterThan(0);
        expect(file?.sha256).toBe(createHash('sha256').update(packageContents.get(name)!).digest('hex'));
      }
      for (const name of ['siftmark-bridge.exe', 'vec0.dll']) {
        expect(installation.files.find(file => file.name === name)?.prefix).toBe('4d5a');
      }
    });
  }, 60_000);

  it('reinstalls and upgrades the payload, ignores an older uninstaller, and restores each previous registration', async () => {
    await runLifecycle<UpgradeResult>('upgrade', (result, temporaryRoot) => {
      const installations = [result.installed, result.repeated, result.upgraded];
      expect(new Set(installations.map(installation => installation.directory)).size).toBe(3);
      for (const installation of installations) assertTemporaryPath(temporaryRoot, installation.directory);
      expect(result.repeated.manifest.allowed_origins).toEqual([`chrome-extension://${extensionA}/`]);
      expect(result.upgraded.manifest.allowed_origins).toEqual([
        `chrome-extension://${extensionB}/`, `chrome-extension://${extensionA}/`
      ]);
      expect(result.repeated.record.previous).toEqual(registryPaths.map(path => ({
        path, value: result.installed.manifestPath
      })));
      expect(result.upgraded.record.previous).toEqual(registryPaths.map(path => ({
        path, value: result.repeated.manifestPath
      })));
      for (const registrations of [result.registrations, result.afterStaleUninstall]) {
        expect(registrations).toEqual(registryPaths.map(path => ({
          path, value: result.upgraded.manifestPath
        })));
      }
      expect(result.afterUpgradeUninstall).toEqual(registryPaths.map(path => ({
        path, value: result.repeated.manifestPath
      })));
      expect(result.afterRepeatUninstall).toEqual(registryPaths.map(path => ({
        path, value: result.installed.manifestPath
      })));
      expect(result.afterInitialUninstall).toEqual(registryPaths.map(path => ({ path, value: null })));
      expect(result.afterSecondUninstall).toEqual(result.afterInitialUninstall);
      expect(result.retained).toEqual(installations);
      const originalHash = createHash('sha256').update(packageContents.get('server.cjs')!).digest('hex');
      const upgradeHash = createHash('sha256').update(Buffer.concat([
        packageContents.get('server.cjs')!, Buffer.from('\n// Lifecycle upgrade fixture.\n')
      ])).digest('hex');
      expect(result.installed.files.find(file => file.name === 'server.cjs')?.sha256).toBe(originalHash);
      expect(result.repeated.files.find(file => file.name === 'server.cjs')?.sha256).toBe(originalHash);
      expect(result.upgraded.files.find(file => file.name === 'server.cjs')?.sha256).toBe(upgradeHash);
      expect(upgradeHash).not.toBe(originalHash);
    });
  }, 60_000);

  it('inherits only valid origins from both previous host manifests and restores both registrations', async () => {
    await runLifecycle<RestoreResult>('origins', (result, temporaryRoot) => {
      expect(result.installed.manifest.allowed_origins).toEqual([
        extensionA, extensionB, 'c'.repeat(32), 'd'.repeat(32)
      ].map(extension => `chrome-extension://${extension}/`));
      expect(result.installed.record.previous).toEqual(result.previousRegistrations);
      for (const registration of result.previousRegistrations) {
        assertTemporaryPath(temporaryRoot, registration.value!);
      }
      expect(result.afterUninstall).toEqual(result.previousRegistrations);
      expect(result.retained).toEqual(result.installed);
    });
  }, 60_000);

  it('does not inherit origins from a different host and clears a missing previous manifest on uninstall', async () => {
    await runLifecycle<RestoreResult>('foreign-previous', (result, temporaryRoot) => {
      expect(result.installed.manifest.allowed_origins).toEqual([`chrome-extension://${extensionA}/`]);
      expect(result.installed.record.previous).toEqual(result.previousRegistrations);
      expect(result.afterUninstall).toEqual([
        result.previousRegistrations[0], { path: registryPaths[1], value: null }
      ]);
      for (const registration of result.previousRegistrations) {
        assertTemporaryPath(temporaryRoot, registration.value!);
      }
      expect(result.retained).toEqual(result.installed);
    });
  }, 60_000);

  it('preserves both browser registrations taken over by another installation and unrelated host keys', async () => {
    await runLifecycle<ForeignResult>('foreign-current', (result, temporaryRoot) => {
      expect(result.afterUninstall).toEqual(result.previousRegistrations);
      expect(result.afterUninstall.map(registration => registration.value))
        .not.toContain(result.installed.manifestPath);
      for (const registration of result.afterUninstall) {
        assertTemporaryPath(temporaryRoot, registration.value!);
      }
      expect(result.unrelatedBefore).toHaveLength(2);
      expect(result.unrelatedBefore.map(registration => registration.path)).toEqual(
        registryPaths.map(path => path.replace('com.siftmark.bridge', 'com.example.unrelated'))
      );
      for (const registration of result.unrelatedBefore) {
        expect(registration.marker).toBe('preserve-this-value');
      }
      expect(result.unrelatedAfter).toEqual(result.unrelatedBefore);
      expect(result.retained).toEqual(result.installed);
    });
  }, 60_000);

  it('rejects an installation record for a different directory before changing either browser registration', async () => {
    await runLifecycle<RejectedResult>('wrong-directory', result => {
      expect(result.rejection).toBe('Installation record does not match this directory.');
      expect(result.afterUninstall).toEqual(result.registrations);
      expect(result.registrations).toEqual(registryPaths.map(path => ({
        path, value: result.installed.manifestPath
      })));
    });
  }, 60_000);

  it('rejects an unexpected registry path without changing browser registrations or unrelated hosts', async () => {
    await runLifecycle<RejectedResult & Pick<ForeignResult, 'unrelatedBefore' | 'unrelatedAfter'>>(
      'wrong-registry', result => {
        expect(result.rejection).toBe('Unexpected registry path in installation record.');
        expect(result.afterUninstall).toEqual(result.registrations);
        expect(result.registrations).toEqual(registryPaths.map(path => ({
          path, value: result.installed.manifestPath
        })));
        expect(result.unrelatedBefore).toHaveLength(2);
        expect(result.unrelatedAfter).toEqual(result.unrelatedBefore);
      }
    );
  }, 60_000);
});
