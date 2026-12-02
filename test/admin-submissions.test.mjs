import test from 'node:test';
import assert from 'node:assert/strict';
import { AdminSubmissionsError, fetchAllAdminSubmissions, formatExamTime, formatLeaderboardMarks, isLeaderboardSubmission, leaderboardSubjectAverages, leaderboardSubjectKey, leaderboardSubjects, matchesLeaderboardCohort, normalizeAdminQuizzes, normalizeAdminSubmission } from '../app/lib/admin-submissions.ts';

const assigned = { id: 'submission-1', quizId: 'quiz-1', quiz: { id: 'quiz-1', title: 'Assigned mock' },
  quizTakerId: 'student-1', quizTaker: { id: 'student-1', name: 'Student', accessCode: 'ABC123456' },
  score: 3, totalPoints: 4, percentage: '75.00', status: 'auto-graded', submittedAt: '2026-11-05T10:00:00Z' };
const publicAttempt = { ...assigned, id: 'public-attempt-1', source: 'public', quizTakerId: 'public:guest@example.com',
  quizTaker: { id: 'public:guest@example.com', name: 'Guest', email: 'guest@example.com', accessCode: null }, countsForGrade: true };

test('current database records normalize to the IDs and numeric scores the leaderboard uses', () => {
  const row = normalizeAdminSubmission(assigned);
  assert.equal(row._id, 'submission-1');
  assert.equal(row.quizId._id, 'quiz-1');
  assert.equal(row.quizId.settings.title, 'Assigned mock');
  assert.equal(row.quizTakerId._id, 'student-1');
  assert.equal(row.percentage, 75);
  assert.equal(isLeaderboardSubmission(row), true);
});

test('legacy populated submissions remain readable', () => {
  const row = normalizeAdminSubmission({ _id: 'old-submission', quizId: { _id: 'old-quiz', settings: { title: 'Old mock' } },
    quizTakerId: { _id: 'old-student', name: 'Legacy', accessCode: 'OLD123456' }, percentage: 50, totalPoints: 4, score: 2 });
  assert.equal(row.quizId.settings.title, 'Old mock');
  assert.equal(row.quizTakerId._id, 'old-student');
  assert.equal(isLeaderboardSubmission(row), true);
});

test('public candidates have a stable identity and do not require an access code', () => {
  const row = normalizeAdminSubmission(publicAttempt);
  assert.equal(row.source, 'public');
  assert.equal(row.quizTakerId._id, 'public:guest@example.com');
  assert.equal(row.quizTakerId.accessCode, '');
  assert.equal(isLeaderboardSubmission(row), true);
});

test('assigned and public exam times retain seconds and distinguish missing durations from a completed zero-second attempt', () => {
  for (const source of [assigned, publicAttempt]) {
    assert.equal(formatExamTime(normalizeAdminSubmission({ ...source, timeTaken: 3723 }).timeTaken), '1h 2m 3s');
    assert.equal(formatExamTime(normalizeAdminSubmission({ ...source, timeTaken: '125' }).timeTaken), '2m 5s');
    assert.equal(formatExamTime(normalizeAdminSubmission({ ...source, timeTaken: 0 }).timeTaken), '0s');
    for (const timeTaken of [undefined, null, '', ' ', -1, Infinity, 'invalid']) {
      assert.equal(formatExamTime(normalizeAdminSubmission({ ...source, timeTaken }).timeTaken), 'Unavailable');
    }
  }
});

test('public replays and unfinished assigned attempts cannot inflate rankings', () => {
  assert.equal(isLeaderboardSubmission(normalizeAdminSubmission({ ...publicAttempt, countsForGrade: false })), false);
  assert.equal(isLeaderboardSubmission(normalizeAdminSubmission({ ...assigned, status: 'in-progress' })), false);
});

test('all submission pages are fetched fresh so an older first score is not hidden by recent replays', async () => {
  const requests = [];
  const rows = await fetchAllAdminSubmissions('https://backend.example/api/', 'test-token', async (url, options) => {
    const page = Number(new URL(url).searchParams.get('page'));
    requests.push(page);
    assert.equal(options.cache, 'no-store');
    assert.equal(options.headers.Authorization, 'Bearer test-token');
    return { ok: true, json: async () => ({ success: true, pages: 2, submissions: page === 1
      ? [{ ...publicAttempt, id: 'replay', countsForGrade: false }] : [publicAttempt, assigned] }) };
  });
  assert.deepEqual(requests, [1, 2]);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.filter(isLeaderboardSubmission).map((row) => row._id), ['public-attempt-1', 'submission-1']);
});

test('submission loading reports authorization and malformed responses as errors', async () => {
  await assert.rejects(fetchAllAdminSubmissions('https://backend.example/api', 'token', async () => ({
    ok: false, status: 401, json: async () => ({ message: 'Invalid token' }),
  })), (error) => error instanceof AdminSubmissionsError && error.status === 401);
  await assert.rejects(fetchAllAdminSubmissions('https://backend.example/api', 'token', async () => ({
    ok: true, json: async () => ({ success: true }),
  })), (error) => error.status === 502);
});

test('exam selectors accept current and legacy quiz references', () => {
  assert.deepEqual(normalizeAdminQuizzes([{ id: 'new', title: 'New mock' }, { _id: 'old', settings: { title: 'Old mock' } }]), [
    { _id: 'new', settings: { title: 'New mock' } }, { _id: 'old', settings: { title: 'Old mock' } },
  ]);
});

test('leaderboard subject filters use real subject identities across exams and support subjects beyond the first four', () => {
  const rows = [normalizeAdminSubmission({ ...assigned, questionSetSubmissions: [
    { questionSetOrder: 1, questionSetId: 'english', questionSetTitle: 'Use of English', score: 8, percentage: 80 },
    { questionSetOrder: 5, questionSetId: 'physics', questionSetTitle: 'Physics', score: 7, percentage: 70 },
  ] }), normalizeAdminSubmission({ ...publicAttempt, quiz: { id: 'quiz-2', title: 'Different exam' }, questionSetSubmissions: [
    { questionSetOrder: 1, questionSetId: 'physics', questionSetTitle: 'Physics', score: 6, percentage: 60 },
    { questionSetOrder: 3, questionSetId: 'biology', questionSetTitle: 'Biology', score: 5, percentage: 50 },
  ] })];
  const subjects = leaderboardSubjects(rows);
  assert.deepEqual(subjects.map((subject) => subject.title), ['Biology', 'Physics', 'Use of English']);
  const physics = subjects.find((subject) => subject.title === 'Physics');
  assert.deepEqual(rows.flatMap((row) => row.questionSetSubmissions.filter((set) => leaderboardSubjectKey(set, row.quizId._id) === physics.id).map((set) => set.score)), [7, 6]);
  assert.deepEqual(leaderboardSubjects([rows[0]]).map((subject) => subject.title), ['Physics', 'Use of English']);
});

test('historical scores without a subject ID never combine unrelated exams by set position', () => {
  const score = { questionSetOrder: 1, score: 1, percentage: 10 };
  assert.notEqual(leaderboardSubjectKey(score, 'english-exam'), leaderboardSubjectKey(score, 'physics-exam'));
  const row = normalizeAdminSubmission({ ...assigned, questionSetSubmissions: [score] });
  assert.deepEqual(leaderboardSubjects([row]).map((subject) => subject.title), ['Unknown subject']);
});

test('leaderboard marks scale percentages to /100 and /400 without changing the earned result', () => {
  assert.equal(formatLeaderboardMarks(98.75, 400), '395/400');
  assert.equal(formatLeaderboardMarks(95, 100), '95/100');
  assert.equal(formatLeaderboardMarks(0, 100), '0/100');
  assert.equal(formatLeaderboardMarks(100, 400), '400/400');
  assert.equal(formatLeaderboardMarks(66.666666, 100), '66.7/100');
});

test('subject columns average normalized marks across exams, keep zero scores, and omit subjects not taken', () => {
  const rows = [normalizeAdminSubmission({ ...assigned, questionSetSubmissions: [
    { questionSetOrder: 1, questionSetId: 'english', score: 19, percentage: 95 },
    { questionSetOrder: 2, questionSetId: 'physics', score: 0, percentage: 0 },
  ] }), normalizeAdminSubmission({ ...assigned, id: 'second-exam', quiz: { id: 'quiz-2', title: 'Second mock' }, questionSetSubmissions: [
    { questionSetOrder: 4, questionSetId: 'english', score: 45, percentage: 90 },
    { questionSetOrder: 1, questionSetId: 'biology', score: 20, percentage: 100 },
  ] })];
  const scores = leaderboardSubjectAverages(rows);
  assert.deepEqual(scores, { 'subject:english': 92.5, 'subject:physics': 0, 'subject:biology': 100 });
  assert.equal(formatLeaderboardMarks(scores['subject:english'], 100), '92.5/100');
  assert.equal(scores['subject:chemistry'], undefined);
});

test('normalization preserves account types and premium membership is never inferred from an access code', () => {
  for (const accountType of ['premium', 'regular', undefined]) {
    const row = normalizeAdminSubmission({ ...assigned, quizTaker: { ...assigned.quizTaker, accountType } });
    assert.equal(row.quizTakerId.accountType, accountType);
    assert.equal(matchesLeaderboardCohort(row, 'premium'), accountType === 'premium');
    assert.equal(matchesLeaderboardCohort(row, 'public'), false);
  }
  const publicRow = normalizeAdminSubmission({ ...publicAttempt, quizTaker: { ...publicAttempt.quizTaker, accountType: 'premium' } });
  assert.equal(matchesLeaderboardCohort(publicRow, 'premium'), false);
  assert.equal(matchesLeaderboardCohort(publicRow, 'public'), true);
  const legacy = normalizeAdminSubmission({ _id: 'legacy', quizTakerId: { _id: 'old-student', accountType: 'premium' } });
  assert.equal(matchesLeaderboardCohort(legacy, 'premium'), true);
});
