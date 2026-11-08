// @vitest-environment node
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';

const execute = promisify(execFile);

describe.runIf(process.platform === 'win32')('MCP installation preview', () => {
  it('previews an isolated current-user install without changing browser registration', async () => {
    const { stdout } = await execute('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', 'scripts/mcp/install.ps1',
      '-ExtensionId', 'a'.repeat(32),
      '-PlanOnly'
    ]);
    const plan = JSON.parse(stdout.trim());

    expect(plan.host).toBe('com.siftmark.bridge');
    expect(plan.allowedOrigins).toEqual([`chrome-extension://${'a'.repeat(32)}/`]);
    expect(plan.registryPaths).toEqual([
      'HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.siftmark.bridge',
      'HKCU:\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.siftmark.bridge'
    ]);
    expect(plan.installDirectory.toLowerCase()).toContain('\\siftmark\\bridge\\');
    expect(plan.requiresAdministrator).toBe(false);
    expect(plan.minimumNodeVersion).toBe('22.13.0');
    expect(plan.vectorExtensionPath).toBe(join(plan.installDirectory, 'vec0.dll'));
  });

  it('builds a portable package and prepares a working host without registering a browser', async () => {
    const temporaryDirectory = await mkdtemp(join(tmpdir(), 'siftmark-mcp-install-'));
    const relativePath = relative(resolve(tmpdir()), resolve(temporaryDirectory));
    if (!relativePath || relativePath.startsWith('..')) throw new Error('Unexpected temporary path');
    try {
      await execute(process.execPath, ['scripts/prepare-mcp.mjs'], { timeout: 30_000 });
      const { stdout } = await execute('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', '.output/mcp/install.ps1', '-ExtensionId', 'a'.repeat(32), '-PrepareOnly'
      ], { env: { ...process.env, LOCALAPPDATA: temporaryDirectory }, timeout: 30_000 });
      const installation = JSON.parse(stdout.trim());
      expect(installation.registryChanged).toBe(false);
      expect(relative(temporaryDirectory, installation.manifestPath).startsWith('..')).toBe(false);
      const manifest = JSON.parse(await readFile(installation.manifestPath, 'utf8'));
      expect(manifest).toMatchObject({
        name: 'com.siftmark.bridge',
        type: 'stdio',
        path: installation.nativePath,
        allowed_origins: [`chrome-extension://${'a'.repeat(32)}/`]
      });
      expect((await stat(installation.nativePath)).size).toBeGreaterThan(0);
      expect((await stat(installation.serverPath)).size).toBeGreaterThan(0);
      expect((await stat(installation.vectorExtensionPath)).size).toBeGreaterThan(0);
      const archive = await JSZip.loadAsync(await readFile('public/siftmark-windows-mcp.zip'));
      expect(await archive.file('vec0.dll')?.async('uint8array')).toEqual(
        new Uint8Array(await readFile(installation.vectorExtensionPath))
      );
      expect(await archive.file('THIRD-PARTY-LICENSES.txt')?.async('string')).toContain('sqlite-vec@0.1.9');
      const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
      const database = new DatabaseSync(':memory:', { allowExtension: true });
      try {
        // 在独立安装目录实际执行 KNN，证明发布 DLL 可加载，而不只检查文件名。
        database.loadExtension(installation.vectorExtensionPath);
        database.exec('CREATE VIRTUAL TABLE vectors USING vec0(embedding float[3])');
        database.prepare('INSERT INTO vectors(rowid, embedding) VALUES (?, ?)').run(1n, '[1,0,0]');
        const hit = database.prepare(
          'SELECT rowid, distance FROM vectors WHERE embedding MATCH ? AND k = 1'
        ).get('[1,0,0]');
        expect(hit).toMatchObject({ rowid: 1, distance: 0 });
      } finally {
        database.close();
      }
      const child = await execute(process.execPath, [installation.serverPath], {
        env: { ...process.env, SIFTMARK_TOKEN: '', SIFTMARK_INSTANCE_ID: '', SIFTMARK_CLIENT_ID: '' }
      }).then(() => ({ code: 0 })).catch(error => error as { code: number });
      expect(child.code).toBe(1);
      const environment = Object.fromEntries(Object.entries(process.env)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
      const client = new Client({ name: 'packaged-mcp-test', version: '1' });
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [installation.serverPath],
        env: {
          ...environment,
          SIFTMARK_INSTANCE_ID: crypto.randomUUID(),
          SIFTMARK_CLIENT_ID: crypto.randomUUID(),
          SIFTMARK_TOKEN: 'a'.repeat(64)
        },
        stderr: 'pipe'
      });
      try {
        await client.connect(transport);
        expect((await client.listTools()).tools.map(tool => tool.name).sort()).toEqual([
          'siftmark_cancel_plan', 'siftmark_create_folder', 'siftmark_execute_plan',
          'siftmark_get_bookmark', 'siftmark_get_knowledge_chunk', 'siftmark_get_plan', 'siftmark_get_request',
          'siftmark_list_folder', 'siftmark_move_bookmark', 'siftmark_propose_plan', 'siftmark_rename_bookmark',
          'siftmark_save_bookmark', 'siftmark_search', 'siftmark_search_knowledge', 'siftmark_set_tags', 'siftmark_status',
          'siftmark_undo_operation', 'siftmark_undo_plan', 'siftmark_update_plan'
        ]);
        expect(await client.callTool({ name: 'siftmark_status', arguments: {} }))
          .toMatchObject({ isError: true, structuredContent: { ok: false, error: { code: 'unavailable' } } });
      } finally {
        await client.close();
        await transport.close();
      }
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  }, 45_000);
});
