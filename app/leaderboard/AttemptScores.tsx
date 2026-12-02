"use client";

import { useEffect, useState } from 'react';
import { formatExamTime, formatLeaderboardMarks, isLeaderboardSubmission, leaderboardSubjectKey, normalizeAdminSubmission, type AdminSubmission } from '../lib/admin-submissions';

export default function AttemptScores({ student, query, subject }: { student: string; query: string; subject: string | null }) {
  const [open, setOpen] = useState(false);
  const [attempts, setAttempts] = useState<AdminSubmission[] | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!open || attempts !== null) return;
    const controller = new AbortController();
    const params = new URLSearchParams(query);
    params.set('student', student);
    if (subject) params.set('subject', subject);
    else params.delete('subject');
    void (async () => {
      try {
        const response = await fetch(`/api/leaderboard?${params}`, { cache: 'no-store', signal: controller.signal });
        const data = await response.json();
        if (!response.ok || data.success === false || !Array.isArray(data.submissions)) throw new Error(data.message || 'Unable to load attempts');
        if (!controller.signal.aborted) { setAttempts(data.submissions.map(normalizeAdminSubmission)); setError(''); }
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Unable to load attempts');
      }
    })();
    return () => controller.abort();
  }, [open, attempts, query, student, subject, retry]);
  return (
    <details className="min-w-[230px] text-xs" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-semibold text-[#004b37]">
        {attempts ? `View ${attempts.length} attempt${attempts.length === 1 ? '' : 's'}` : 'View attempts'}
      </summary>
      {open && !attempts && !error && <p role="status" className="mt-3 text-slate-500">Loading attempt scores…</p>}
      {error && <div role="alert" className="mt-3 text-orange-800">{error} <button type="button" className="underline" onClick={() => { setError(''); setRetry((value) => value + 1); }}>Retry</button></div>}
      {attempts?.length === 0 && <p className="mt-3 text-slate-500">No attempts match this view.</p>}
      {open && attempts && <ol className="mt-3 space-y-3" aria-label="Individual attempt scores">
        {attempts.map((attempt, index) => {
          const subjectScores = (attempt.questionSetSubmissions || []).filter((set) => subject === null || leaderboardSubjectKey(set, attempt.quizId._id) === subject);
          const percentage = subject === null ? attempt.percentage : subjectScores[0]?.percentage ?? 0;
          const submittedAt = Date.parse(attempt.submittedAt);
          return <li key={attempt._id} className="rounded-lg border border-[#dce5df] bg-[#f9fbfa] p-3">
            <p className="font-bold text-[#14251e]">Attempt {attempts.length - index} · {attempt.quizId.settings.title}</p>
            <p className="mt-1 text-[11px] text-slate-500">
              {Number.isFinite(submittedAt) ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' }).format(submittedAt) + ' (Lagos)' : 'Submission date unavailable'}
            </p>
            <p className="mt-2 font-bold text-[#004b37]">{formatLeaderboardMarks(percentage, subject === null ? 400 : 100)} · {percentage.toFixed(1)}%</p>
            {subject === null && <p className="mt-1 text-[11px] text-slate-500">Raw marks: {attempt.score}/{attempt.totalPoints}</p>}
            <dl className="mt-2 space-y-1">
              {subjectScores.map((set) => <div key={leaderboardSubjectKey(set, attempt.quizId._id)} className="flex justify-between gap-3">
                <dt className="text-slate-500">{set.questionSetTitle || 'Unknown subject'}</dt>
                <dd className="font-semibold text-slate-700">{formatLeaderboardMarks(set.percentage, 100)}</dd>
              </div>)}
            </dl>
            <p className="mt-2 text-slate-500">Time taken: {formatExamTime(attempt.timeTaken)}</p>
            {!isLeaderboardSubmission(attempt) && <p className="mt-2 font-medium text-[#a4440a]">Practice replay · excluded from ranking</p>}
          </li>;
        })}
      </ol>}
    </details>
  );
}

