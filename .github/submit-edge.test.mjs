/* global Response */
import assert from 'node:assert/strict';
import test from 'node:test';
import { submitEdge } from './submit-edge.mjs';

const env = { EDGE_CLIENT_ID: 'fixture', EDGE_API_KEY: 'fixture', SUBMIT: 'true' };
const zip = new Uint8Array([80, 75]);
const endpoint = 'https://api.addons.microsoftedge.microsoft.com/v1/products/8a5ae425-ec94-4f69-b028-44ff2b835009/submissions';
const accepted = () => new Response(null, { status: 202, headers: { Location: 'https://example.org/operations/op-1' } });
const wait = async () => {};

test('仅校验或缺少凭据时绝不上传', async () => {
  const unexpected = () => assert.fail('不应请求微软');
  await submitEdge({ ...env, SUBMIT: 'false' }, zip, 'notes', unexpected);
  await assert.rejects(submitEdge({ ...env, EDGE_API_KEY: '' }, zip, 'notes', unexpected), /凭据/);
});

test('只向页引商品发请求，上传成功后才提交，查询限流不重发写请求', async () => {
  const calls = [];
  const responses = [accepted(), new Response(null, { status: 429 }), Response.json({ status: 'InProgress' }),
    Response.json({ status: 'Succeeded' }), accepted(), Response.json({ status: 'InReview' })];
  await submitEdge(env, zip, 'notes', async (url, options) => {
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'ApiKey fixture');
    assert.equal(Reflect.get(options.headers, 'X-ClientID'), 'fixture');
    calls.push([url, options.body]);
    return responses.shift();
  }, wait);
  const upload = `${endpoint}/draft/package`;
  assert.deepEqual(calls, [
    [upload, zip], ...Array(3).fill([`${upload}/operations/op-1`, undefined]),
    [endpoint, 'notes'], [`${endpoint}/operations/op-1`, undefined]
  ]);
});

test('上传失败或写入状态不明时停止，不提交错误草稿', async () => {
  for (const response of [new Response(null, { status: 401 }), new Response(null, { status: 202 }), accepted()]) {
    let writes = 0;
    await assert.rejects(submitEdge(env, zip, 'notes', async (_, options) => {
      if (options.method === 'POST') { writes++; return response; }
      return Response.json({ status: 'Failed' });
    }, wait), /上传/);
    assert.equal(writes, 1);
  }
});
