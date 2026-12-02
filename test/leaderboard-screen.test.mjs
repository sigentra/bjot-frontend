import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as submissions from '../app/lib/admin-submissions.ts';

const require = createRequire(import.meta.url);
const compile = (file) => ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
} }).outputText;
const mainCode = compile('../app/leaderboard/LeaderboardClient.tsx');
const attemptCode = compile('../app/leaderboard/AttemptScores.tsx');
const subjects = [{ id: 'subject:english', title: 'English' }, { id: 'subject:physics', title: 'Physics' }];
const entries = [95, 90, 0].map((percentage, index) => ({ id: `student-${index}`, source: 'assigned', rank: index + 1,
  name: `Student ${index}`, averageScore: percentage, totalQuizzes: 1, totalPoints: percentage * 4,
  timeCount: 1, averageTimeTaken: 125, subjectScores: { 'subject:english': percentage, ...(index === 0 ? { 'subject:physics': 0 } : {}) },
  subject: { best: percentage, average: percentage, attempts: 1 } }));

function harness(code, initial, fetcher = () => { throw new Error('Unexpected fetch'); }) {
  const states = [...initial];
  let next = 0;
  const effects = [];
  const exports = {};
  new Function('require', 'exports', 'fetch', code)((name) => {
    if (name === 'react') return { ...React, useEffect: (effect) => effects.push(effect), useState: (initialValue) => {
      const index = next++;
      if (!(index in states)) states[index] = initialValue;
      return [states[index], (value) => { states[index] = typeof value === 'function' ? value(states[index]) : value; }];
    } };
    if (name === '../lib/admin-submissions') return submissions;
    if (name === './AttemptScores') return { default: () => React.createElement('details', null, React.createElement('summary', null, 'View attempts')) };
    if (name.includes('/dashboard/')) return { default: ({ label }) => React.createElement('p', null, label) };
    return require(name);
  }, exports, fetcher);
  return { states, effects, render(props) { next = 0; effects.length = 0; return exports.default(props); } };
}
const mainStates = (data = { entries, subjects, subject: null }, subject = null, cohort = 'premium') => {
  const query = new URLSearchParams({ cohort, range: 'all', ...(subject ? { subject } : {}) }).toString();
  return [{ key: `${query}&revision=0`, data }, null, [], '', 'global', '', subject, 'all', '', cohort, 0];
};
const html = (tree) => renderToStaticMarkup(tree);
const settle = () => new Promise((resolve) => setImmediate(resolve));
const response = (data, ok = true) => ({ ok, json: async () => data });

function elements(tree) {
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...React.Children.toArray(tree.props?.children).flatMap(elements)];
}

test('compact standings retain marks, missing vs zero subjects, podium, and no access codes', () => {
  const page = harness(mainCode, mainStates());
  const markup = html(page.render());
  for (const pattern of [/380\/400/, /95\.0%/, /English \/ 100/, /Physics \/ 100/, /95\/100/, /0\/100/, /Subject not taken/, /Refresh standings/]) assert.match(markup, pattern);
  assert.doesNotMatch(markup, /PRIVATE-CODE|access code|candidate or code/i);
  assert.equal((markup.match(/<summary/g) || []).length, 3);
});

test('subject results render normalized average and best marks out of 100', () => {
  const page = harness(mainCode, mainStates({ entries, subjects, subject: 'subject:english' }, 'subject:english'));
  const markup = html(page.render());
  assert.match(markup, /Average score \/ 100/);
  assert.match(markup, /Best score \/ 100/);
  assert.match(markup, /95\/100/);
  assert.doesNotMatch(markup, /380\/400|Physics \/ 100/);
});

test('the screen renders all premium rows returned by the server without reintroducing a top-50 cap', () => {
  const all = Array.from({ length: 1205 }, (_, index) => ({ ...entries[0], id: `student-${index}`, name: `Premium Person ${index}`, rank: index + 1 }));
  const page = harness(mainCode, mainStates({ entries: all, subjects, subject: null }));
  const markup = html(page.render());
  assert.match(markup, /Premium Person 1204/);
  assert.equal((markup.match(/<summary/g) || []).length, 1205);
});

test('standings use one compact request and render even while exam options are still loading', async () => {
  const calls = [];
  const page = harness(mainCode, [null, null, [], '', 'global', '', null, 'all', '', 'premium', 0], async (url) => {
    calls.push(url);
    if (url === '/api/quiz') return new Promise(() => {});
    assert.equal(url, '/api/leaderboard?cohort=premium&range=all');
    return response({ success: true, entries, subjects, subject: null });
  });
  assert.match(html(page.render()), /Loading leaderboard standings/);
  const cleanups = page.effects.map((effect) => effect());
  await settle();
  assert.match(html(page.render()), /380\/400/);
  assert.equal(calls.length, 2);
  assert(calls.every((url) => !url.includes('/submissions')));
  cleanups.forEach((cleanup) => cleanup());
});

test('a stale response cannot overwrite a newer cohort and a failed request offers refresh', async () => {
  let finish;
  const page = harness(mainCode, [null, null, [], '', 'global', '', null, 'all', '', 'premium', 0], () => new Promise((resolve) => { finish = resolve; }));
  page.render();
  const cleanup = page.effects[0]();
  cleanup();
  finish(response({ success: true, entries, subjects, subject: null }));
  await settle();
  assert.equal(page.states[0], null);
  const failed = harness(mainCode, [null, null, [], '', 'global', '', null, 'all', '', 'premium', 0], async () => response({ message: 'Please retry' }, false));
  failed.render(); failed.effects[0](); await settle();
  const tree = failed.render();
  assert.match(html(tree), /Please retry/);
  const refresh = elements(tree).find((element) => element.type === 'button' && element.props.children === 'Refresh standings');
  assert.equal(refresh.props.disabled, false);
  refresh.props.onClick();
  assert.equal(failed.states[10], 1);
});

const attempt = (id, percentage, submittedAt, extra = {}) => submissions.normalizeAdminSubmission({
  id, quizId: { id: 'mock', title: 'Repeated mock' }, quizTakerId: { id: 'student-1' }, source: 'public',
  score: percentage / 5, totalPoints: 20, percentage, status: 'auto-graded', submittedAt, timeTaken: percentage === 80 ? 125 : 180,
  questionSetSubmissions: [{ questionSetOrder: 1, questionSetId: 'english', questionSetTitle: 'English', score: percentage / 5, percentage }], ...extra,
});
const attempts = [attempt('replay', 100, '2026-12-02T10:00:00Z', { countsForGrade: false }),
  attempt('second', 95, '2026-12-01T10:00:00Z'), attempt('first', 80, '2026-11-30T10:00:00Z')];
const attemptProps = { student: 'public:student@example.com', query: 'cohort=public&range=day&exam=mock', subject: null };

test('attempt histories make no request until expanded, then pass student and scope and cache loaded scores', async () => {
  const calls = [];
  const component = harness(attemptCode, [false, null, '', 0], async (url) => {
    calls.push(url); return response({ success: true, submissions: attempts });
  });
  const closed = component.render(attemptProps);
  component.effects[0](); await settle();
  assert.equal(calls.length, 0);
  assert.doesNotMatch(html(closed), /Repeated mock/);
  closed.props.onToggle({ currentTarget: { open: true } });
  component.render(attemptProps); component.effects[0](); await settle();
  assert.equal(calls.length, 1);
  const params = new URL(calls[0], 'http://localhost').searchParams;
  assert.equal(params.get('student'), attemptProps.student);
  assert.equal(params.get('exam'), 'mock');
  assert.equal(params.get('range'), 'day');
  const markup = html(component.render(attemptProps));
  for (const pattern of [/View 3 attempts/, /320\/400/, /380\/400/, /400\/400/, /80\/100/, /Raw marks: 16\/20/, /2m 5s/,
    /30 Nov 2026, 11:00 \(Lagos\)/, /Practice replay · excluded from ranking/]) assert.match(markup, pattern);
  assert(markup.indexOf('Attempt 3') < markup.indexOf('Attempt 2'));
  component.effects[0](); await settle();
  assert.equal(calls.length, 1);
});

test('attempt requests include the selected subject, recover from failure, and abort on cleanup', async () => {
  let call = 0;
  let signal;
  const component = harness(attemptCode, [true, null, '', 0], async (url, options) => {
    assert.equal(new URL(url, 'http://localhost').searchParams.get('subject'), 'subject:english');
    signal = options.signal;
    return ++call === 1 ? response({ message: 'Temporary failure' }, false) : response({ submissions: attempts });
  });
  const props = { ...attemptProps, subject: 'subject:english' };
  component.render(props); component.effects[0](); await settle();
  const tree = component.render(props);
  assert.match(html(tree), /Temporary failure/);
  elements(tree).find((element) => element.type === 'button').props.onClick();
  component.render(props); const cleanup = component.effects[0](); await settle();
  assert.match(html(component.render(props)), /100\/100/);
  assert.doesNotMatch(html(component.render(props)), /400\/400/);
  cleanup(); assert.equal(signal.aborted, true);
});
