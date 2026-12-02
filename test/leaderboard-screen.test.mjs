import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as submissions from '../app/lib/admin-submissions.ts';

const require = createRequire(import.meta.url);
const source = readFileSync(new URL('../app/leaderboard/LeaderboardClient.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
} }).outputText;
const rows = [95, 90, 0].map((percentage, index) => submissions.normalizeAdminSubmission({
  id: `attempt-${index}`, quizId: { id: 'mock', title: 'Test mock' },
  quizTakerId: { id: `student-${index}`, name: `Student ${index}`, accountType: 'premium', accessCode: `PRIVATE-CODE-${index}` },
  score: percentage, totalPoints: 100, percentage, status: 'auto-graded',
  questionSetSubmissions: [{ questionSetOrder: 1, questionSetId: 'english', questionSetTitle: 'English', score: percentage / 5, percentage },
    ...(index === 0 ? [{ questionSetOrder: 2, questionSetId: 'physics', questionSetTitle: 'Physics', score: 0, percentage: 0 }] : [])],
}));

function render(selectedSubject = null, records = rows, { view = 'global', exam = '', range = 'all', cohort = 'premium' } = {}) {
  const states = [false, records, '', [], view, exam, selectedSubject, range, '', cohort];
  let next = 0;
  const exports = {};
  new Function('require', 'exports', compiled)((name) => {
    if (name === 'react') return { ...React, useEffect() {}, useMemo: (compute) => compute(), useState: () => [states[next++], () => {}] };
    if (name === '../lib/admin-submissions') return submissions;
    if (name.includes('/dashboard/')) return { default: () => null };
    return require(name);
  }, exports);
  return renderToStaticMarkup(React.createElement(exports.default));
}

test('table and podium render marks with percentages and never render student access codes', () => {
  const html = render();
  assert.match(html, /380\/400/);
  assert.match(html, /95\.0%/);
  assert.match(html, /English \/ 100/);
  assert.match(html, /Physics \/ 100/);
  assert.match(html, /95\/100/);
  assert.match(html, /0\/100/);
  assert.match(html, /Subject not taken/);
  assert.doesNotMatch(html, /PRIVATE-CODE|access code|candidate or code/i);
});

test('subject standings render normalized average and best marks out of 100', () => {
  const html = render('subject:english');
  assert.match(html, /Average score \/ 100/);
  assert.match(html, /Best score \/ 100/);
  assert.match(html, /95\/100/);
  assert.doesNotMatch(html, /380\/400|Physics \/ 100|PRIVATE-CODE/);
});

const attempt = (id, percentage, date, extra = {}) => submissions.normalizeAdminSubmission({
  id, quizId: { id: 'mock', title: 'Repeated mock' },
  quizTakerId: { id: 'student-1', name: 'Repeat Student', accountType: 'premium', accessCode: 'PRIVATE-CODE-REPEAT' },
  score: percentage / 5, totalPoints: 20, percentage, status: 'auto-graded',
  submittedAt: date, timeTaken: percentage === 80 ? 125 : 180,
  questionSetSubmissions: [{ questionSetOrder: 1, questionSetId: 'english', questionSetTitle: 'English', score: percentage / 5, percentage }],
  ...extra,
});

test('individual scores retain multiple attempts, dates, subject marks, and times alongside the ranked average', () => {
  const html = render(null, [
    attempt('first', 80, '2026-11-30T10:00:00Z'),
    attempt('second', 95, '2026-12-01T10:00:00Z'),
    attempt('replay', 100, '2026-12-02T10:00:00Z', { source: 'public', countsForGrade: false }),
    attempt('unfinished', 10, '2026-12-03T10:00:00Z', { status: 'in-progress' }),
  ].map((row) => ({ ...row, source: 'public' })), { cohort: 'public' });
  assert.match(html, /350\/400/); // Only the two eligible scores contribute to the average.
  assert.match(html, /View 3 attempts/);
  assert.match(html, /320\/400/);
  assert.match(html, /380\/400/);
  assert.match(html, /400\/400/);
  assert.match(html, /80\/100/);
  assert.match(html, /Raw marks: 16\/20/);
  assert.match(html, /2m 5s/);
  assert.match(html, /30 Nov 2026, 11:00 \(Lagos\)/);
  assert.match(html, /Practice replay · excluded from ranking/);
  assert(html.indexOf('Attempt 3') < html.indexOf('Attempt 2'));
  assert(html.indexOf('Attempt 2') < html.indexOf('Attempt 1'));
  assert.doesNotMatch(html, /PRIVATE-CODE|40\/400/);
});

test('attempt details respect exam, subject, and date filters', () => {
  const records = [
    attempt('english', 80, '2026-12-01T10:00:00Z'),
    attempt('other', 65, '2026-12-01T10:00:00Z', { quizId: { id: 'other', title: 'Other exam' }, questionSetSubmissions: [
      { questionSetOrder: 1, questionSetId: 'biology', questionSetTitle: 'Biology', score: 13, percentage: 65 },
    ] }),
    attempt('old', 90, '2000-01-01T10:00:00Z', { quizId: { id: 'old', title: 'Historical exam' } }),
  ];
  const examHtml = render(null, records, { view: 'exam', exam: 'mock' });
  assert.match(examHtml, /View 1 attempt/);
  assert.doesNotMatch(examHtml, /Other exam|Historical exam/);
  const subjectHtml = render('subject:biology', records);
  assert.match(subjectHtml, /65\/100/);
  assert.match(subjectHtml, /View 1 attempt/);
  assert.doesNotMatch(subjectHtml, /Repeated mock|Historical exam/);
  const dateHtml = render(null, [records[2], attempt('now', 80, new Date().toISOString())], { range: 'day' });
  assert.match(dateHtml, /View 1 attempt/);
  assert.doesNotMatch(dateHtml, /Historical exam/);
});

test('premium leaderboard includes every premium participant beyond rank 50 and excludes regular and public students', () => {
  const premium = Array.from({ length: 75 }, (_, index) => attempt(`premium-${index}`, 90 - index, '2026-12-01T10:00:00Z', {
    quizTakerId: { id: `premium-${index}`, name: `Premium Person ${index}`, accountType: 'premium' },
  }));
  const regular = attempt('regular', 100, '2026-12-01T10:00:00Z', { quizTakerId: { id: 'regular', name: 'Regular Person', accountType: 'regular' } });
  const publicRow = attempt('public', 100, '2026-12-01T10:00:00Z', { source: 'public', quizTakerId: { id: 'public', name: 'Public Person', accountType: 'public' } });
  const html = render(null, [...premium, regular, publicRow]);
  assert.match(html, /Premium Person 74/);
  assert.equal((html.match(/<summary/g) || []).length, 75);
  assert.doesNotMatch(html, /Regular Person|Public Person/);
  const searchedSubject = render('subject:english', premium);
  assert.equal((searchedSubject.match(/<summary/g) || []).length, 75);
});

test('public leaderboard caps ranked students at 50 independently of premium participants and keeps repeat attempts together', () => {
  const publicRows = Array.from({ length: 60 }, (_, index) => attempt(`public-${index}`, 100 - index, '2026-12-01T10:00:00Z', {
    source: 'public', quizTakerId: { id: `public-${index}`, name: `Guest Person ${index}`, accountType: 'public' },
  }));
  const replay = { ...publicRows[0], _id: 'guest-replay', countsForGrade: false };
  const html = render(null, [...rows, ...publicRows.reverse(), replay], { cohort: 'public' });
  assert.equal((html.match(/<summary/g) || []).length, 50);
  assert.match(html, /Guest Person 49/);
  assert.doesNotMatch(html, /Guest Person 50|Guest Person 59|Student 0/);
  assert.match(html, /View 2 attempts/);
});
