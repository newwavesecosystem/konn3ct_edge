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
  cloud_storage?: string | number;
  audio_video_preview?: number;
  screen_sharing?: number;
  whiteboard?: number;
  user_status?: number;
  admin_controls?: number;
  share_webcam?: number;
  shared_notes?: number;
  youtube_sharing?: number;
  attendance?: number;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface PricingPlansMeta {
  lite_monthly?: string;
  lite_yearly?: string;
  pro_monthly?: string;
  pro_yearly?: string;
  plans: PricingPlan[];
}

export interface CheckoutInitializePayload {
  item_type?: 'plan' | string;
  plan_id: number;
  plan_name: string;
  billing_cycle: 'monthly' | 'yearly';
  currency?: 'NGN' | 'USD' | string;
  provider?: 'paystack' | string;
}

export interface CheckoutInitializeResponse {
  payment_url: string;
  access_code: string;
  local_reference: string;
  ticket_number?: string;
  provider: string;
  item_type: string;
}

export interface CheckoutVerifyResponse {
  success: boolean;
  message: string;
  status: 'paid' | 'pending' | 'failed' | string;
  ticket_number?: string;
  reference: string;
  item_type?: string;
  item_id?: number;
  billing_cycle?: 'monthly' | 'yearly' | string;
  user?: {
    id: number;
    firstname?: string;
    lastname?: string;
    email?: string;
    phone?: string;
    country?: string;
    referral_code?: string;
    plan?: number;
    subscription?: string;
    freetrial?: number;
    type?: string;
    status?: string;
    room_bundles?: number;
    streaming_service?: string;
    profile_photo_url?: string;
    [key: string]: any;
  };
  user_plan?: PricingPlan;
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

export function isFreePlanUser(
  user?: {
    plan?: number | string | null;
    subscription?: string | null;
    user_plan?: { id?: number | string; name?: string; [key: string]: any } | null;
  } | null
): boolean {
  if (!user) return true;

  const userPlanId = Number(user.user_plan?.id);
  const directPlanId = Number(user.plan);
  if ((!isNaN(userPlanId) && userPlanId > 1) || (!isNaN(directPlanId) && directPlanId > 1)) {
    return false;
  }

  const rawPlanName = String(
    user.user_plan?.name ??
      (typeof user.plan === 'string' && isNaN(Number(user.plan)) ? user.plan : '')
  )
    .trim()
    .toLowerCase();

  if (rawPlanName) {
    const freeNames = new Set([
      'free',
      'free plan',
      'basic',
      'basic plan',
      'none',
      'default',
      'plan',
    ]);
    return freeNames.has(rawPlanName);
  }

  return true;
}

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

export const formatNumber = (numStr: string | number | null | undefined): string => {
  if (numStr === null || numStr === undefined || numStr === '') return '0';
  if (typeof numStr === 'object') {
    return formatNumber(toSafeText(numStr, '0'));
  }
  const cleaned = typeof numStr === 'string' ? numStr.replace(/,/g, '').trim() : numStr;
  const num = Number(cleaned);
  if (isNaN(num)) return String(numStr);
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.NumberFormat === 'function') {
      return new Intl.NumberFormat('en-NG').format(num);
    }
  } catch (_) {}
  return String(num);
};

export const formatPriceStr = (costStr: string | number | null | undefined): string => {
  if (costStr === null || costStr === undefined) return 'Free';
  const raw = toSafeText(costStr, '').trim();
  if (!raw || raw === '0') return 'Free';
  if (raw.toLowerCase() === 'custom') return 'Custom';
  const parts = raw.split('/');
  if (parts.length > 1) {
    const first = parts[0].trim();
    const second = parts[1].trim();
    if (first.startsWith('$') || second.startsWith('#')) {
      return `${first} / ${second.replace(/^#/, '₦')}`;
    }
    const ngn = formatNumber(first);
    const usd = formatNumber(second);
    return `NGN ${ngn} / $${usd}`;
  }
  const numericVal = Number(raw.replace(/,/g, ''));
  if (!isNaN(numericVal) && numericVal > 0) {
    return `₦${formatNumber(numericVal)}`;
  }
  return formatNumber(raw);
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
      cloud_storage: '0',
      audio_video_preview: 1,
      screen_sharing: 1,
      whiteboard: 1,
      user_status: 1,
      admin_controls: 0,
      share_webcam: 1,
      shared_notes: 1,
      youtube_sharing: 1,
      attendance: 0,
      status: 'active',
      created_at: '',
      updated_at: '',
    };
  }
  return {
    ...raw,
    id: Number(raw.id ?? 0),
    name: getPlanLabel(raw.name ?? raw, 'Plan'),
    monthly_cost: toSafeText(raw.monthly_cost, '0'),
    yearly_cost: toSafeText(raw.yearly_cost, '0'),
    recording: Number(raw.recording ?? 0),
    duration: Number(raw.duration ?? 0),
    participant: Number(raw.participant ?? 0),
    rooms: Number(raw.rooms ?? 0),
    customize_link: Number(raw.customize_link ?? 0),
    breakout_rooms: Number(raw.breakout_rooms ?? 0),
    access_code: Number(raw.access_code ?? 0),
    dialin: Number(raw.dialin ?? 0),
    cloud_storage: toSafeText(raw.cloud_storage, '0'),
    audio_video_preview: Number(raw.audio_video_preview ?? 1),
    screen_sharing: Number(raw.screen_sharing ?? 1),
    whiteboard: Number(raw.whiteboard ?? 1),
    user_status: Number(raw.user_status ?? 1),
    admin_controls: Number(raw.admin_controls ?? 0),
    share_webcam: Number(raw.share_webcam ?? 1),
    shared_notes: Number(raw.shared_notes ?? 1),
    youtube_sharing: Number(raw.youtube_sharing ?? 1),
    attendance: Number(raw.attendance ?? 0),
    status: toSafeText(raw.status, 'active'),
    created_at: toSafeText(raw.created_at, ''),
    updated_at: toSafeText(raw.updated_at, ''),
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
  const list = normalizeListResponse<PricingPlan>(res?.data, ['plan', 'plans', 'pricing_plans', 'data']);
  return list.filter((item) => item && typeof item === 'object').map(normalizePricingPlan);
}

export async function fetchPricingPlansWithMeta(): Promise<PricingPlansMeta> {
  const res = await apiClient.get('/pricing-plans');
  const rawData = res?.data?.data && typeof res.data.data === 'object' ? res.data.data : res?.data || {};
  const list = normalizeListResponse<PricingPlan>(res?.data, ['plan', 'plans', 'pricing_plans', 'data']);
  return {
    lite_monthly: toSafeText(rawData.lite_monthly, ''),
    lite_yearly: toSafeText(rawData.lite_yearly, ''),
    pro_monthly: toSafeText(rawData.pro_monthly, ''),
    pro_yearly: toSafeText(rawData.pro_yearly, ''),
    plans: list.filter((item) => item && typeof item === 'object').map(normalizePricingPlan),
  };
}

/**
 * Initialize a subscription plan checkout on the backend (`/checkout/initialize`).
 *
 * Example Payload:
 * `{"item_type":"plan","plan_id":2,"plan_name":"STARTER","billing_cycle":"yearly","currency":"NGN","provider":"paystack"}`
 *
 * Example Response:
 * `{"payment_url":"https://checkout.paystack.com/...","access_code":"...","local_reference":"KNT-...","ticket_number":"TICK-...","provider":"paystack","item_type":"plan"}`
 */
export async function initializeCheckout(
  payload: CheckoutInitializePayload
): Promise<CheckoutInitializeResponse> {
  const requestBody = {
    item_type: payload.item_type || 'plan',
    plan_id: Number(payload.plan_id),
    plan_name: String(payload.plan_name || '').trim().toUpperCase(),
    billing_cycle: payload.billing_cycle,
    currency: payload.currency || 'NGN',
    provider: payload.provider || 'paystack',
  };

  const res = await apiClient.post('/checkout/initialize', requestBody);
  const raw =
    res?.data?.payment_url
      ? res.data
      : res?.data?.data?.payment_url
      ? res.data.data
      : res?.data || {};

  return {
    payment_url: toSafeText(raw.payment_url ?? raw.authorization_url, ''),
    access_code: toSafeText(raw.access_code, ''),
    local_reference: toSafeText(raw.local_reference ?? raw.reference, ''),
    ticket_number: toSafeText(raw.ticket_number, ''),
    provider: toSafeText(raw.provider, requestBody.provider),
    item_type: toSafeText(raw.item_type, requestBody.item_type),
  };
}

/**
 * Verify a completed checkout payment on the backend (`/checkout/verify/{reference}`).
 *
 * Endpoint: `POST /checkout/verify/KNT-5PHYDCKMWITWBKAC`
 * Payload: `{"reference":"KNT-5PHYDCKMWITWBKAC"}`
 */
export async function verifyCheckoutPayment(
  reference: string
): Promise<CheckoutVerifyResponse> {
  const cleanRef = String(reference || '').trim();
  if (!cleanRef) {
    throw new Error('Payment reference is required for verification');
  }

  const res = await apiClient.post(`/checkout/verify/${encodeURIComponent(cleanRef)}`, {
    reference: cleanRef,
  });

  const raw =
    res?.data && ('status' in res.data || 'success' in res.data || 'user_plan' in res.data)
      ? res.data
      : res?.data?.data || res?.data || {};

  return {
    success: Boolean(raw.success ?? raw.status === 'paid'),
    message: toSafeText(raw.message, ''),
    status: toSafeText(raw.status, raw.success ? 'paid' : 'pending'),
    ticket_number: toSafeText(raw.ticket_number, ''),
    reference: toSafeText(raw.reference, cleanRef),
    item_type: toSafeText(raw.item_type, 'plan'),
    item_id: raw.item_id !== undefined ? Number(raw.item_id) : undefined,
    billing_cycle: toSafeText(raw.billing_cycle, ''),
    user: raw.user && typeof raw.user === 'object' ? raw.user : undefined,
    user_plan: raw.user_plan && typeof raw.user_plan === 'object' ? normalizePricingPlan(raw.user_plan) : undefined,
  };
}

export const paymentsApi = {
  getAddons: async () => {
    const res = await apiClient.get<AddonsResponse>('/addons');
    return res.data;
  },
  fetchPricingPlans,
  fetchPricingPlansWithMeta,
  fetchPayments,
  initializeCheckout,
  verifyCheckoutPayment,
};
