import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const code = ts.transpileModule(readFileSync(new URL('../app/api/leaderboard/route.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
function route(token, fetcher) {
  const exports = {};
  new Function('require', 'exports', 'fetch', 'process', code)((name) => {
    if (name === 'next/headers') return { cookies: async () => ({ get: () => token ? { value: token } : undefined }) };
    if (name === 'next/server') return { NextResponse: { json: (body, init) => ({ body, ...init }) } };
    throw new Error(`Unexpected module ${name}`);
  }, exports, fetcher, { env: { BACKEND_URL: 'https://backend.example/api/' } });
  return exports.GET;
}

test('the leaderboard proxy rejects unauthenticated requests before reaching the backend', async () => {
  const result = await route(null, () => { throw new Error('Must not fetch'); })(new Request('https://admin.example/api/leaderboard'));
  assert.equal(result.status, 401);
});

test('the proxy makes one authenticated request for compact standings and only forwards supported filters', async () => {
  let calls = 0;
  const get = route('admin-token', async (url, options) => {
    calls++;
    assert.equal(url, 'https://backend.example/api/admin/leaderboard?cohort=premium&exam=exam-id&range=week&subject=subject%3Aenglish');
    assert.equal(options.headers.Authorization, 'Bearer admin-token');
    assert.equal(options.cache, 'no-store');
    assert(options.signal);
    return { status: 200, json: async () => ({ success: true, entries: [] }) };
  });
  const result = await get(new Request('https://admin.example/api/leaderboard?cohort=premium&exam=exam-id&range=week&subject=subject:english&limit=1000&accountType=regular'));
  assert.equal(calls, 1);
  assert.equal(result.status, 200);
  assert.equal(result.headers['Cache-Control'], 'no-store');
});

test('student histories use the dedicated endpoint and preserve backend authorization failures', async () => {
  const get = route('admin-token', async (url) => {
    assert.equal(url, 'https://backend.example/api/admin/leaderboard/attempts?cohort=public&student=public%3Astudent%40example.com');
    return { status: 403, json: async () => ({ success: false, message: 'Forbidden' }) };
  });
  const result = await get(new Request('https://admin.example/api/leaderboard?cohort=public&student=public:student@example.com'));
  assert.equal(result.status, 403);
  assert.equal(result.body.message, 'Forbidden');
});

test('backend failures return an error without silently falling back to the slow submission crawl', async () => {
  let calls = 0;
  const get = route('admin-token', async () => { calls++; throw new Error('Offline'); });
  const result = await get(new Request('https://admin.example/api/leaderboard'));
  assert.equal(calls, 1);
  assert.equal(result.status, 502);
  assert.equal(result.body.success, false);
});
