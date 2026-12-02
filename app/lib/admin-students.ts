type StudentRecord = { _id: string };
type DirectoryOptions = {
  signal?: AbortSignal;
  onProgress?: (loaded: number, total: number) => void;
};

// The directory filters, selections, and CSV export operate on the complete list.
// Fetch bounded API pages instead of treating the first page as the whole list.
export async function fetchAllQuizTakers<T extends StudentRecord>(
  { signal, onProgress }: DirectoryOptions = {},
  fetcher: typeof fetch = fetch,
): Promise<{ quizTakers: T[]; total: number; subscriptionOptions?: { proMaxExpiresAt?: string | null } }> {
  const students = new Map<string, T>();
  let pages = 1;
  let total = 0;
  let subscriptionOptions: { proMaxExpiresAt?: string | null } | undefined;
  for (let page = 1; page <= pages; page++) {
    const response = await fetcher(`/api/quiz-takers?page=${page}&limit=500`, { cache: 'no-store', signal });
    const data = await response.json().catch(() => null);
    if (!response.ok || data?.success !== true || !Array.isArray(data.quizTakers)) {
      throw new Error(data?.message || 'Unable to load students. Please retry.');
    }
    if (!Number.isSafeInteger(data.total) || data.total < 0 || !Number.isSafeInteger(data.pages) || data.pages < 0 ||
        data.page !== page || (data.total > 0 && data.pages < 1)) {
      throw new Error('The student directory returned invalid pagination. Please retry.');
    }
    if (page === 1) {
      pages = Math.max(1, data.pages);
      total = data.total;
      subscriptionOptions = data.subscriptionOptions;
    } else if (data.total !== total || data.pages !== pages) {
      throw new Error('The student directory changed while loading. Please retry.');
    }
    for (const student of data.quizTakers) {
      if (!student || typeof student._id !== 'string' || !student._id || students.has(student._id)) {
        throw new Error('The student directory changed while loading. Please retry.');
      }
      students.set(student._id, student);
    }
    if (page < pages && data.quizTakers.length === 0) {
      throw new Error('Some students could not be loaded. Please retry.');
    }
    onProgress?.(students.size, total);
  }
  if (students.size !== total) throw new Error('Some students could not be loaded. Please retry.');
  return { quizTakers: [...students.values()], total, subscriptionOptions };
}
