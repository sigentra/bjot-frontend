type QuizReference = { id?: string; _id?: string; title?: string; settings?: { title: string } };
type StudentReference = { id?: string; _id?: string; name?: string; email?: string; accessCode?: string | null; accountType?: string };
type SubjectScore = { questionSetOrder: number; questionSetId?: string | null; questionSetTitle?: string | null;
  submittedAt: string; score: number; percentage: number };

export interface AdminSubmission {
  _id: string;
  quizId: { _id: string; settings: { title: string } };
  quizTakerId: { _id: string; name?: string; email?: string; accessCode: string; accountType?: string };
  source: 'assigned' | 'public';
  countsForGrade: boolean;
  status: string;
  score: number;
  totalPoints: number;
  percentage: number;
  submittedAt: string;
  timeTaken?: number;
  answers?: { questionId: string; answer: string | string[] | boolean; isCorrect: boolean }[];
  questionSetSubmissions?: SubjectScore[];
}

type RawSubmission = Omit<Partial<AdminSubmission>, 'quizId' | 'quizTakerId' | 'percentage' | 'timeTaken'> & {
  id?: string;
  quizId?: string | QuizReference;
  quiz?: QuizReference;
  quizTakerId?: string | StudentReference;
  quizTaker?: StudentReference;
  percentage?: number | string;
  timeTaken?: number | string | null;
};

export function normalizeAdminSubmission(value: RawSubmission): AdminSubmission {
  const quiz = value.quiz || (typeof value.quizId === 'object' ? value.quizId : undefined);
  const student = value.quizTaker || (typeof value.quizTakerId === 'object' ? value.quizTakerId : undefined);
  const timeTaken = value.timeTaken === null || value.timeTaken === undefined || String(value.timeTaken).trim() === ''
    ? undefined : Number(value.timeTaken);
  return {
    ...value,
    _id: value._id || value.id || '',
    quizId: { _id: quiz?._id || quiz?.id || (typeof value.quizId === 'string' ? value.quizId : ''),
      settings: { title: quiz?.settings?.title || quiz?.title || 'Untitled exam' } },
    quizTakerId: { _id: student?._id || student?.id || (typeof value.quizTakerId === 'string' ? value.quizTakerId : ''),
      name: student?.name, email: student?.email, accessCode: student?.accessCode || '', accountType: student?.accountType },
    source: value.source || 'assigned',
    countsForGrade: value.countsForGrade !== false && value.status !== 'in-progress',
    status: value.status || '',
    score: Number(value.score) || 0,
    totalPoints: Number(value.totalPoints) || 0,
    percentage: Number(value.percentage) || 0,
    submittedAt: value.submittedAt || '',
    timeTaken: timeTaken !== undefined && Number.isFinite(timeTaken) && timeTaken >= 0 ? timeTaken : undefined,
    questionSetSubmissions: value.questionSetSubmissions?.map((set) => ({ ...set,
      score: Number(set.score) || 0, percentage: Number(set.percentage) || 0 })),
  };
}

export function formatExamTime(seconds: number | undefined): string {
  if (seconds === undefined) return 'Unavailable';
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return hours ? `${hours}h ${minutes}m ${total % 60}s`
    : minutes ? `${minutes}m ${total % 60}s` : `${total}s`;
}

export function normalizeAdminQuizzes(values: QuizReference[]) {
  return values.map((quiz) => ({ _id: quiz._id || quiz.id || '',
    settings: { title: quiz.settings?.title || quiz.title || 'Untitled exam' } }));
}

export function isLeaderboardSubmission(submission: AdminSubmission): boolean {
  return submission.countsForGrade && submission.status !== 'in-progress';
}

export function matchesLeaderboardCohort(submission: AdminSubmission, cohort: 'premium' | 'public'): boolean {
  return cohort === 'public' ? submission.source === 'public'
    : submission.source === 'assigned' && submission.quizTakerId.accountType === 'premium';
}

export function leaderboardSubjectKey(subject: SubjectScore, quizId: string): string {
  // A subject may occupy different positions in different exams. Historical
  // records without subject IDs stay scoped to their exam instead of mixing sets.
  return subject.questionSetId ? `subject:${subject.questionSetId}` : `exam:${quizId}:subject:${subject.questionSetOrder}`;
}

export function leaderboardSubjects(submissions: AdminSubmission[]): { id: string; title: string }[] {
  const subjects = new Map<string, string>();
  for (const submission of submissions) {
    for (const subject of submission.questionSetSubmissions || []) {
      subjects.set(leaderboardSubjectKey(subject, submission.quizId._id), subject.questionSetTitle?.trim() || 'Unknown subject');
    }
  }
  return [...subjects].map(([id, title]) => ({ id, title })).sort((a, b) => a.title.localeCompare(b.title));
}

// Percentages keep marks comparable when exam subjects have different question
// counts. Average only attempts that actually contain the subject.
export function leaderboardSubjectAverages(submissions: AdminSubmission[]): Record<string, number> {
  const subjects = new Map<string, { total: number; attempts: number }>();
  for (const submission of submissions) {
    for (const subject of submission.questionSetSubmissions || []) {
      const key = leaderboardSubjectKey(subject, submission.quizId._id);
      const current = subjects.get(key) || { total: 0, attempts: 0 };
      current.total += subject.percentage;
      current.attempts++;
      subjects.set(key, current);
    }
  }
  return Object.fromEntries([...subjects].map(([key, value]) => [key, value.total / value.attempts]));
}

export function formatLeaderboardMarks(percentage: number, maximum: 100 | 400): string {
  const marks = Number(((percentage / 100) * maximum).toFixed(1));
  return `${marks}/${maximum}`;
}

export class AdminSubmissionsError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function fetchAllAdminSubmissions(baseUrl: string, token: string, fetcher: typeof fetch = fetch): Promise<AdminSubmission[]> {
  const submissions = new Map<string, AdminSubmission>();
  let pages = 1;
  for (let page = 1; page <= pages; page++) {
    const response = await fetcher(`${baseUrl.replace(/\/$/, '')}/admin/submissions?page=${page}&limit=200`, {
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, cache: 'no-store',
    });
    const data = await response.json();
    if (!response.ok || data.success === false || !Array.isArray(data.submissions)) {
      throw new AdminSubmissionsError(data.message || 'Unable to load submissions', response.ok ? 502 : response.status);
    }
    if (page === 1) {
      const count = Number(data.pages);
      pages = Number.isSafeInteger(count) && count > 0 ? count : 1;
    }
    for (const row of data.submissions) {
      const submission = normalizeAdminSubmission(row);
      if (submission._id) submissions.set(submission._id, submission);
    }
  }
  return [...submissions.values()];
}
