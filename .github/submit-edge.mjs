/* global fetch, AbortSignal, console, process, URL */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const submissions = 'https://api.addons.microsoftedge.microsoft.com/v1/products/8a5ae425-ec94-4f69-b028-44ff2b835009/submissions';

export async function submitEdge(env, zip, notes, request = fetch, wait = delay) {
  if (!env.EDGE_CLIENT_ID?.trim() || !env.EDGE_API_KEY?.trim()) throw new Error('缺少 Edge 发布凭据');
  if (!zip.length || !notes.trim() || notes.length >= 2000) throw new Error('安装包或审核说明无效');
  if (env.SUBMIT !== 'true') {
    if (env.SUBMIT !== 'false') throw new Error('请明确指定提交或仅校验');
    console.log('仅校验。凭据已配置，未向微软发送请求。');
    return;
  }
  const headers = { Authorization: `ApiKey ${env.EDGE_API_KEY}`, 'X-ClientID': env.EDGE_CLIENT_ID };
  async function run(label, url, type, body) {
    // 写请求不能自动重试。响应丢失时先去 Partner Center 核对，避免重复提交。
    const response = await request(url, {
      method: 'POST', headers: { ...headers, 'Content-Type': type }, body,
      redirect: 'error', signal: AbortSignal.timeout(60_000)
    });
    const { headers: responseHeaders } = response;
    const id = responseHeaders.get('location')?.split('/').at(-1);
    if (response.status !== 202 || !id || !/^[a-z0-9_-]+$/i.test(id)) {
      throw new Error(`${label}未确认，HTTP ${response.status}，请检查 Partner Center`);
    }
    console.log(`${label}操作 ${id}`);
    // 只把操作编号拼到固定的微软地址上，不向响应头中的任意主机转发凭据。
    const deadline = Date.now() + 10 * 60_000;
    while (Date.now() < deadline) {
      await wait(10_000);
      const check = await request(`${url}/operations/${id}`, {
        headers, redirect: 'error', signal: AbortSignal.timeout(20_000)
      });
      if (check.status === 429 || check.status >= 500) continue;
      if (!check.ok) throw new Error(`查询${label}失败，HTTP ${check.status}`);
      const { status } = await check.json();
      if (['Succeeded', 'Published', 'InReview'].includes(status)) return;
      if (status === 'Failed') throw new Error(`${label}失败，请在 Partner Center 查看原因`);
      if (!status) throw new Error(`${label}状态缺失，请检查 Partner Center`);
    }
    throw new Error(`${label}状态未确认，请先核对 Partner Center`);
  }
  await run('上传', `${submissions}/draft/package`, 'application/zip', zip);
  await run('提审', submissions, 'text/plain; charset=utf-8', notes);
  console.log('微软已接收审核提交，最终结果以 Partner Center 为准。');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const zip = readFileSync(join(process.env.RUNNER_TEMP, `yein-${process.env.VERSION}-chromium.zip`));
  const notes = readFileSync(new URL('./edge-certification-notes.txt', import.meta.url), 'utf8');
  await submitEdge(process.env, zip, notes);
}
