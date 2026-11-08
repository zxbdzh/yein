import { build } from 'esbuild';
import process from 'node:process';
import JSZip from 'jszip';
import { getLoadablePath } from 'sqlite-vec';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, '.output', 'mcp');
await mkdir(output, { recursive: true });
const bundled = await build({
  absWorkingDir: root,
  entryPoints: ['scripts/mcp/main.ts'],
  outfile: path.join(output, 'server.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['node:sqlite'],
  legalComments: 'eof',
  metafile: true,
  logLevel: 'warning'
});
// 构建时固定 Windows x64 DLL；服务运行时不按客户端参数选择动态库。
if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('The Windows MCP package must be prepared on Windows x64.');
}
const vectorExtension = getLoadablePath();
if (path.basename(vectorExtension).toLowerCase() !== 'vec0.dll') throw new Error('Unexpected sqlite-vec extension.');
await copyFile(vectorExtension, path.join(output, 'vec0.dll'));
const packageFiles = ['server.cjs', 'vec0.dll'];
for (const name of ['NativeHost.cs', 'install.ps1', 'uninstall.ps1']) {
  await copyFile(path.join(root, 'scripts', 'mcp', name), path.join(output, name));
  packageFiles.push(name);
}
const packageRoots = new Set();
for (const input of Object.keys(bundled.metafile.inputs)) {
  const parts = input.replaceAll('\\', '/').split('/');
  const index = parts.lastIndexOf('node_modules');
  if (index < 0 || !parts[index + 1]) continue;
  const end = index + (parts[index + 1].startsWith('@') ? 3 : 2);
  packageRoots.add(path.resolve(root, ...parts.slice(0, end)));
}
packageRoots.add(path.dirname(fileURLToPath(import.meta.resolve('sqlite-vec'))));
// sqlite-vec@0.1.9 的 npm 包漏发许可文件，固定使用该版本上游的 MIT 选项。
// https://github.com/asg017/sqlite-vec/blob/v0.1.9/LICENSE-MIT
const sqliteVecLicense = `MIT License

Copyright (c) 2024 Alex Garcia

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;
const licenses = [];
for (const packageRoot of [...packageRoots].sort()) {
  const metadata = JSON.parse(await readFile(path.join(packageRoot, 'package.json'), 'utf8'));
  let licenseText;
  for (const name of ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE', 'LICENCE.md', 'COPYING']) {
    try {
      licenseText = await readFile(path.join(packageRoot, name), 'utf8');
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  if (!licenseText && metadata.name === 'sqlite-vec' && metadata.version === '0.1.9') licenseText = sqliteVecLicense;
  if (!licenseText) throw new Error(`Missing license text for bundled package: ${metadata.name}`);
  licenses.push(`${metadata.name}@${metadata.version} (${metadata.license ?? 'see text'})\n\n${licenseText}`);
}
await writeFile(path.join(output, 'THIRD-PARTY-LICENSES.txt'), licenses.join('\n\n--------------------\n\n'));
await copyFile(path.join(root, 'docs', 'mcp.md'), path.join(output, 'README.md'));
packageFiles.push('THIRD-PARTY-LICENSES.txt', 'README.md');
const archive = new JSZip();
for (const name of packageFiles) archive.file(name, await readFile(path.join(output, name)));
await mkdir(path.join(root, 'public'), { recursive: true });
await writeFile(
  path.join(root, 'public', 'siftmark-windows-mcp.zip'),
  await archive.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
);
