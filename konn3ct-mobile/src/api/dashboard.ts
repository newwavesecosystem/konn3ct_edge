import { apiClient } from './client';

export interface DashboardStats {
  rooms: number;
  upcoming_meetings: number;
  streaming: number;
  recordings: number;
  [key: string]: any;
}

export interface TodayMeeting {
  id: number | string;
  topic?: string;
  title?: string;
  name?: string;
  room_id?: string;
  roomId?: string;
  start_time?: string;
  startTime?: string;
  duration?: string | number;
  host_name?: string;
  host?: string;
  [key: string]: any;
}

export interface AiSummaryInsight {
  id: string;
  roomId: string;
  roomName?: string;
  title?: string;
  ownerEmail?: string | null;
  meetingInstanceId?: string | null;
  externalMeetingId?: string | null;
  startedAt?: string | null;
  endedAt?: string | null;
  generatedAt?: string | null;
  createdAt?: string | null;
  minutes?: string | null;
  highlights?: string[];
  summary?: string | null;
  actionPoints?: string[];
  [key: string]: any;
}

/**
 * GET /dashboard/stats
 * [DEV ENDPOINT] Fetch high-level statistics for the user dashboard.
 * Note: Found in the new Postman dev collection.
 */
export async function fetchDashboardStats(): Promise<DashboardStats | null> {
  const res = await apiClient.get('/dashboard/stats');
  if (res.data?.data) {
    return res.data.data;
  }
  if (res.data) {
    return res.data;
  }
  return null;
}

/**
 * GET /dashboard/today-meeting
 * [DEV ENDPOINT] Fetch the list of meetings scheduled for today.
 * Note: Found in the new Postman dev collection.
 */
export async function fetchTodayMeetings(): Promise<TodayMeeting[]> {
  const res = await apiClient.get('/dashboard/today-meeting');
  const data = res.data;
  
  if (Array.isArray(data)) return data;
  if (data?.data && Array.isArray(data.data)) return data.data;
  if (data?.meetings && Array.isArray(data.meetings)) return data.meetings;
  if (data?.data?.data && Array.isArray(data.data.data)) return data.data.data;

  if (data && typeof data === 'object') {
    const arrayValues = Object.values(data).find((v: any) => Array.isArray(v));
    if (arrayValues) return arrayValues as TodayMeeting[];
  }
  return [];
}

/**
 * GET /upcoming-meetings (api/app/upcoming-meetings)
 * Fetch upcoming scheduled meetings (handles Laravel simplePaginate `data.data` shape).
 */
export async function fetchUpcomingMeetings(): Promise<TodayMeeting[]> {
  const res = await apiClient.get('/upcoming-meetings');
  const data = res.data;

  if (Array.isArray(data)) return data;
  if (data?.data?.data && Array.isArray(data.data.data)) return data.data.data;
  if (data?.data && Array.isArray(data.data)) return data.data;
  if (data?.meetings && Array.isArray(data.meetings)) return data.meetings;

  if (data && typeof data === 'object') {
    const arrayValues = Object.values(data).find((v: any) => Array.isArray(v));
    if (arrayValues) return arrayValues as TodayMeeting[];
  }
  return [];
}

/**
 * GET /ai-summaries (api/app/ai-summaries)
 * Fetch AI-generated meeting summaries/insights (`data.insights`).
 */
export async function fetchAiSummaries(): Promise<AiSummaryInsight[]> {
  const res = await apiClient.get('/ai-summaries');
  const data = res.data;

  if (Array.isArray(data?.data?.insights)) return data.data.insights;
  if (Array.isArray(data?.insights)) return data.insights;
  if (Array.isArray(data?.data)) return data.data;
  if (Array.isArray(data)) return data;
  return [];
}
