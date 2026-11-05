import { apiClient } from './client';
import { getPlanLabel, toSafeText } from './payments';

export interface RefereeItem {
  id?: string | number;
  firstname?: string;
  lastname?: string;
  email?: string;
  plan?: string | Record<string, any>;
  created_at?: string;
  [key: string]: any;
}

export function normalizeRefereeItem(raw: any): RefereeItem {
  if (!raw || typeof raw !== 'object') {
    return { id: String(raw ?? '') };
  }
  const planStr = raw.plan ? getPlanLabel(raw.plan, '') : '';
  return {
    ...raw,
    firstname: toSafeText(raw.firstname, ''),
    lastname: toSafeText(raw.lastname, ''),
    email: toSafeText(raw.email, ''),
    plan: planStr || undefined,
    created_at: toSafeText(raw.created_at, ''),
  };
}

/**
 * GET /referee
 * Fetch paginated list of referees
 */
export async function fetchReferees(): Promise<RefereeItem[]> {
  const res = await apiClient.get('/referee');
  // API returns paginated data: res.data.data.data
  const rawData =
    res.data?.data?.data ??
    res.data?.data?.referees?.data ??
    res.data?.data?.referees ??
    res.data?.data ??
    [];
  const list = Array.isArray(rawData) ? rawData : [];
  return list.filter((item) => item && typeof item === 'object').map(normalizeRefereeItem);
}
