import { apiClient } from './client';
import { toSafeText } from './payments';

export interface DonationStats {
  donation_sum: number | string;
  donation_count: number;
  settlement_sum: number | string;
  settlement_count: number;
  pending_sum: number | string;
  pending_count: number;
  [key: string]: any;
}

export interface DonationItem {
  id: number | string;
  ref?: string;
  reference?: string;
  date?: string;
  created_at?: string;
  donor_name?: string;
  donor?: string;
  desc?: string;
  description?: string;
  provider?: string;
  payment_provider?: string;
  amount?: string | number;
  currency?: string;
  status?: string;
  [key: string]: any;
}

export function normalizeDonationStats(raw: any): DonationStats | null {
  if (!raw || typeof raw !== 'object') return null;
  const source = raw.stats && typeof raw.stats === 'object' ? raw.stats : raw;
  return {
    ...source,
    donation_sum: toSafeText(source.donation_sum, '0'),
    donation_count: Number(toSafeText(source.donation_count, '0')) || 0,
    settlement_sum: toSafeText(source.settlement_sum, '0'),
    settlement_count: Number(toSafeText(source.settlement_count, '0')) || 0,
    pending_sum: toSafeText(source.pending_sum, '0'),
    pending_count: Number(toSafeText(source.pending_count, '0')) || 0,
  };
}

export function normalizeDonationItem(raw: any): DonationItem {
  if (!raw || typeof raw !== 'object') {
    return { id: String(raw ?? '') };
  }
  return {
    ...raw,
    id: toSafeText(raw.id ?? raw.reference ?? raw.ref, ''),
    donor: toSafeText(raw.donor ?? raw.donor_name, 'Anonymous'),
    donor_name: toSafeText(raw.donor_name ?? raw.donor, 'Anonymous'),
    amount: toSafeText(raw.amount, '0'),
    desc: toSafeText(raw.desc ?? raw.description ?? raw.topic, 'Donation'),
    description: toSafeText(raw.description ?? raw.desc ?? raw.topic, 'Donation'),
    provider: toSafeText(raw.provider ?? raw.payment_provider, 'N/A'),
    payment_provider: toSafeText(raw.payment_provider ?? raw.provider, 'N/A'),
    status: toSafeText(raw.status, 'successful'),
    date: toSafeText(raw.date ?? raw.created_at, ''),
    created_at: toSafeText(raw.created_at ?? raw.date, ''),
    ref: toSafeText(raw.ref ?? raw.reference ?? raw.id, 'N/A'),
    reference: toSafeText(raw.reference ?? raw.ref ?? raw.id, 'N/A'),
  };
}

/**
 * GET /donation/stats
 * Fetch stats for incoming donations.
 */
export async function fetchDonationStats(): Promise<DonationStats | null> {
  const res = await apiClient.get('/donation/stats');
  if (res.data?.data) {
    return normalizeDonationStats(res.data.data);
  }
  if (res.data) {
    return normalizeDonationStats(res.data);
  }
  return null;
}

/**
 * GET /donation/in
 * Fetch list of incoming donations.
 */
export async function fetchDonationsIn(): Promise<DonationItem[]> {
  const res = await apiClient.get('/donation/in');
  const data = res.data;

  const extractArray = (payload: any): any[] => {
    if (!payload) return [];
    if (Array.isArray(payload)) return payload;
    if (Array.isArray(payload?.data)) return payload.data;
    if (Array.isArray(payload?.donations)) return payload.donations;
    if (Array.isArray(payload?.donations?.data)) return payload.donations.data;
    if (Array.isArray(payload?.data?.data)) return payload.data.data;
    if (Array.isArray(payload?.data?.donations)) return payload.data.donations;
    if (Array.isArray(payload?.data?.donations?.data)) return payload.data.donations.data;
    if (payload && typeof payload === 'object') {
      const arrayValues = Object.values(payload).find((v: any) => Array.isArray(v));
      if (Array.isArray(arrayValues)) return arrayValues;
    }
    return [];
  };

  return extractArray(data)
    .filter((item) => item && typeof item === 'object')
    .map(normalizeDonationItem);
}
