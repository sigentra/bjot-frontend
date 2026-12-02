export type LeaderboardEntry = {
  id: string;
  source: 'assigned' | 'public';
  rank: number;
  name: string;
  subjectScores: Record<string, number>;
  averageScore: number;
  totalQuizzes: number;
  totalPoints: number;
  averageTimeTaken?: number;
  timeCount: number;
  subject?: { best: number; average: number; attempts: number };
};

export type LeaderboardData = {
  entries: LeaderboardEntry[];
  subjects: { id: string; title: string }[];
  subject: string | null;
};
