import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchAllQuizTakers } from '../app/lib/admin-students.ts';

const students = Array.from({ length: 1205 }, (_, index) => ({ _id: `student-${index}`, email: `student${index}@example.com` }));
const subscriptionOptions = { proMaxExpiresAt: '2099-03-31T23:00:00.000Z' };
function pageResponse(rows, page, limit) {
  return { success: true, quizTakers: rows.slice((page - 1) * limit, page * limit),
    page, pages: Math.ceil(rows.length / limit), total: rows.length, subscriptionOptions };
}
function pagedFetcher(rows, calls = []) {
  return async (url, options) => {
    const params = new URL(url, 'https://admin.example').searchParams;
    const page = Number(params.get('page'));
    const limit = Number(params.get('limit'));
    calls.push(page);
    assert.equal(options.cache, 'no-store');
    assert.equal(limit, 500);
    return Response.json(pageResponse(rows, page, limit));
  };
}

test('loads all 1,205 students, including the last page, for directory filters and export', async () => {
  const calls = [], progress = [];
  const result = await fetchAllQuizTakers({ onProgress: (loaded, total) => progress.push([loaded, total]) }, pagedFetcher(students, calls));
  assert.deepEqual(calls, [1, 2, 3]);
  assert.deepEqual(progress, [[500, 1205], [1000, 1205], [1205, 1205]]);
  assert.deepEqual(result.quizTakers, students);
  assert.equal(result.total, 1205);
  assert.deepEqual(result.subscriptionOptions, subscriptionOptions);
  assert.equal(result.quizTakers.filter((student) => student.email === 'student1204@example.com').length, 1);
});

test('empty and single-page directories complete without unnecessary requests', async () => {
  for (const rows of [[], students.slice(0, 500)]) {
    const calls = [];
    assert.deepEqual((await fetchAllQuizTakers({}, pagedFetcher(rows, calls))).quizTakers, rows);
    assert.deepEqual(calls, [1]);
  }
});

test('a later-page failure rejects the load instead of returning the first 1,000 students', async () => {
  const fetchPage = pagedFetcher(students);
  await assert.rejects(fetchAllQuizTakers({}, async (url, options) => url.includes('page=3&')
    ? Response.json({ success: false, message: 'Directory unavailable' }, { status: 503 })
    : fetchPage(url, options)), /Directory unavailable/);
});

test('incomplete, duplicated, or changing pages cannot be presented as a complete directory', async () => {
  for (const mutate of [
    (data) => ({ ...data, quizTakers: [] }),
    (data) => ({ ...data, quizTakers: [students[0], ...data.quizTakers.slice(1)] }),
    (data) => ({ ...data, total: data.total + 1 }),
    (data) => ({ ...data, pages: 0 }),
    (data) => ({ ...data, page: 1 }),
  ]) {
    await assert.rejects(fetchAllQuizTakers({}, async (url) => {
      const page = Number(new URL(url, 'https://admin.example').searchParams.get('page'));
      const data = pageResponse(students, page, 500);
      return Response.json(page === 1 ? data : mutate(data));
    }), /retry/i);
  }
});

test('refresh starts a new complete load and includes newly added students', async () => {
  const before = await fetchAllQuizTakers({}, pagedFetcher(students));
  const added = { _id: 'new-student', email: 'new@example.com' };
  const after = await fetchAllQuizTakers({}, pagedFetcher([added, ...students]));
  assert.equal(before.quizTakers.length, 1205);
  assert.equal(after.quizTakers.length, 1206);
  assert.deepEqual(after.quizTakers[0], added);
});

test('cancelling a directory load stops before requesting more pages', async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(fetchAllQuizTakers({ signal: controller.signal }, async (_url, { signal }) => {
    calls++;
    assert.equal(signal, controller.signal);
    controller.abort();
    signal.throwIfAborted();
  }), { name: 'AbortError' });
  assert.equal(calls, 1);
});
