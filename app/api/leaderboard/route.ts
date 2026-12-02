import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

export async function GET(request: Request) {
  const token = (await cookies()).get('auth-token')?.value;
  if (!token) return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
  try {
    const baseUrl = process.env.BACKEND_URL;
    if (!baseUrl) throw new Error('Backend is not configured');
    const input = new URL(request.url).searchParams;
    const params = new URLSearchParams();
    for (const key of ['cohort', 'exam', 'range', 'subject', 'student']) {
      const value = input.get(key);
      if (value !== null) params.set(key, value);
    }
    const path = input.has('student') ? 'leaderboard/attempts' : 'leaderboard';
    const response = await fetch(`${baseUrl.replace(/\/$/, '')}/admin/${path}?${params}`, {
      headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: request.signal,
    });
    return NextResponse.json(await response.json(), { status: response.status, headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ success: false, message: 'Unable to load leaderboard' }, { status: 502 });
  }
}
