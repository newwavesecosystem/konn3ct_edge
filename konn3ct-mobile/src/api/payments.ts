import { apiClient } from './client';

export interface Addon {
  id: number;
  name: string;
  description: string;
  freetrial: number;
  price: number;
  status: number;
  created_at: string;
  updated_at: string;
}

export interface AddonsResponse {
  success: boolean;
  message: string;
  data: Addon[];
  current_status: Record<string, string>;
}

export const paymentsApi = {
  getAddons: async () => {
    const res = await apiClient.get<AddonsResponse>('/addons');
    return res.data;
  },
};

export interface PricingPlan {
  id: number;
  name: string;
  monthly_cost: string | number;
  yearly_cost: string | number;
  recording: number;
  duration: number;
  participant: number;
  rooms: number;
  customize_link: number;
  breakout_rooms: number;
  access_code: number;
  dialin: number;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface PaymentItem {
  id: string | number;
  [key: string]: any;
}

export const getPlanLabel = (planValue: any, fallback = 'Payment'): string => {
  if (planValue === null || planValue === undefined) return fallback;
  if (typeof planValue === 'string') return planValue.trim() || fallback;
  if (typeof planValue === 'number') return String(planValue);
  if (typeof planValue === 'object') {
    const candidate =
      planValue.name ??
      planValue.title ??
      planValue.plan_name ??
      (typeof planValue.plan === 'string' ? planValue.plan : planValue.plan?.name);
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
    if (typeof candidate === 'number') return String(candidate);
  }
  return fallback;
};

export const toSafeText = (val: any, fallback = ''): string => {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (typeof val === 'object') {
    const candidate =
      val.name ??
      val.title ??
      val.label ??
      val.email ??
      val.reference ??
      val.ref ??
      val.id;
    if (typeof candidate === 'string' || typeof candidate === 'number') {
      return String(candidate);
    }
    return fallback;
  }
  return fallback;
};

const isPlanObject = (obj: any): boolean => {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  return (
    'monthly_cost' in obj ||
    'yearly_cost' in obj ||
    ('name' in obj && ('duration' in obj || 'participant' in obj || 'rooms' in obj))
  );
};

const isPaymentObject = (obj: any): boolean => {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  if (isPlanObject(obj)) return false;
  if ('current_page' in obj && 'data' in obj) return false;
  return (
    'amount' in obj ||
    'reference' in obj ||
    'ref' in obj ||
    'payment_provider' in obj ||
    'provider' in obj ||
    ('id' in obj && ('plan' in obj || 'plan_id' in obj || 'created_at' in obj))
  );
};

export function normalizePaymentItem(raw: any): PaymentItem {
  if (!raw || typeof raw !== 'object') {
    return { id: String(raw ?? ''), plan: 'Payment', amount: '0' };
  }
  const normalizedPlan =
    raw.plan !== undefined && raw.plan !== null
      ? getPlanLabel(raw.plan, 'Payment')
      : getPlanLabel(raw.plan_name, 'Payment');

  return {
    ...raw,
    plan_details: typeof raw.plan === 'object' && raw.plan !== null ? raw.plan : undefined,
    plan: normalizedPlan,
    amount: toSafeText(raw.amount, '0'),
    created_at: toSafeText(raw.created_at ?? raw.date, ''),
    reference: toSafeText(raw.reference ?? raw.ref, ''),
  };
}

export function normalizePricingPlan(raw: any): PricingPlan {
  if (!raw || typeof raw !== 'object') {
    return {
      id: 0,
      name: getPlanLabel(raw, 'Plan'),
      monthly_cost: '0',
      yearly_cost: '0',
      recording: 0,
      duration: 0,
      participant: 0,
      rooms: 0,
      customize_link: 0,
      breakout_rooms: 0,
      access_code: 0,
      dialin: 0,
      status: 'active',
      created_at: '',
      updated_at: '',
    };
  }
  return {
    ...raw,
    name: getPlanLabel(raw.name ?? raw, 'Plan'),
  };
}

export function normalizeListResponse<T>(payload: any, candidateKeys: string[]): T[] {
  if (!payload) return [];
  if (Array.isArray(payload)) return payload;

  const isPricingLookup = candidateKeys.includes('plans') || candidateKeys.includes('plan');
  const itemPredicate = isPricingLookup ? isPlanObject : isPaymentObject;

  const containers = [payload?.data, payload].filter(
    (c) => c && typeof c === 'object'
  );

  for (const container of containers) {
    if (Array.isArray(container)) return container;
    for (const key of candidateKeys) {
      if (container === payload && key === 'data' && !Array.isArray(container.data) && !Array.isArray(container.data?.data)) {
        continue;
      }
      const target = container[key];
      if (!target) continue;
      if (Array.isArray(target)) return target;
      if (Array.isArray(target?.data)) return target.data;
      if (typeof target === 'object') {
        if (itemPredicate(target)) {
          return [target as T];
        }
        const vals = Object.values(target);
        if (
          vals.length > 0 &&
          vals.every((v) => itemPredicate(v))
        ) {
          return vals as T[];
        }
      }
    }
  }

  return [];
}

export async function fetchPayments(): Promise<PaymentItem[]> {
  const res = await apiClient.get('/payments');
  const list = normalizeListResponse<PaymentItem>(res?.data, ['payments', 'history', 'invoices', 'data']);
  return list.filter((item) => item && typeof item === 'object' && !isPlanObject(item)).map(normalizePaymentItem);
}

export async function fetchPricingPlans(): Promise<PricingPlan[]> {
  const res = await apiClient.get('/pricing-plans');
  const list = normalizeListResponse<PricingPlan>(res?.data, ['plans', 'plan', 'pricing_plans', 'data']);
  return list.filter((item) => item && typeof item === 'object').map(normalizePricingPlan);
}
