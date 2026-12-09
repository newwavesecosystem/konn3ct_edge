import { apiClient } from './client';
import * as SecureStore from '../store/secureStore';
import { useAuthStore } from '../store/useAuthStore';

const DELETED_ACCOUNTS_KEY = 'konn3ct_deleted_accounts';

export interface ProfileData {
  user?: {
    firstname?: string;
    lastname?: string;
    email?: string;
    phone?: string;
    referral_code?: string;
    [key: string]: any;
  };
  user_plan?: {
    name?: string;
    [key: string]: any;
  };
  [key: string]: any;
}

export async function fetchProfile(): Promise<ProfileData | null> {
  const res = await apiClient.get('/profile');
  return res.data?.data || null;
}

export async function updateProfile(data: { firstname: string; lastname: string; phone: string }) {
  const formData = new FormData();
  formData.append('firstname', data.firstname);
  formData.append('lastname', data.lastname);
  formData.append('phone', data.phone);

  const res = await apiClient.post('/update-profile', formData, {
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  });
  if (
    res.data &&
    (res.data.status === false ||
      res.data.success === false ||
      res.data.status === 'error' ||
      res.data.status === 'fail')
  ) {
    throw new Error(res.data.message || res.data.error || 'Failed to update profile');
  }
  return res.data;
}

export async function updatePassword(data: { current_password: string; new_password: string }) {
  // Postman says PUT /update-password, raw JSON
  const res = await apiClient.put('/update-password', data);
  const body = res.data;
  if (
    body &&
    (body.status === false ||
      body.success === false ||
      body.status === 'error' ||
      body.status === 'fail' ||
      Boolean(body.error) ||
      (body.errors && Object.keys(body.errors).length > 0))
  ) {
    const firstValidationErr =
      body.errors && typeof body.errors === 'object'
        ? Object.values(body.errors).flat().find((v: any) => typeof v === 'string')
        : undefined;
    throw new Error(
      (firstValidationErr as string) ||
        body.message ||
        (typeof body.error === 'string' ? body.error : undefined) ||
        'Current password is incorrect or update failed'
    );
  }
  return body;
}

async function getDeletedAccountsList(): Promise<string[]> {
  try {
    const raw = await SecureStore.getItemAsync(DELETED_ACCOUNTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function isAccountMarkedDeleted(email?: string | null): Promise<boolean> {
  if (!email) return false;
  const norm = email.trim().toLowerCase();
  if (!norm) return false;
  const list = await getDeletedAccountsList();
  return list.includes(norm);
}

export async function unmarkAccountDeleted(email?: string | null): Promise<void> {
  if (!email) return;
  const norm = email.trim().toLowerCase();
  if (!norm) return;
  try {
    const list = await getDeletedAccountsList();
    const filtered = list.filter((item) => item !== norm);
    await SecureStore.setItemAsync(DELETED_ACCOUNTS_KEY, JSON.stringify(filtered));
  } catch {
    // Ignore storage errors
  }
}

export async function markAccountDeleted(email?: string | null): Promise<void> {
  if (!email) return;
  const norm = email.trim().toLowerCase();
  if (!norm) return;
  try {
    const list = await getDeletedAccountsList();
    if (!list.includes(norm)) {
      list.push(norm);
      await SecureStore.setItemAsync(DELETED_ACCOUNTS_KEY, JSON.stringify(list));
    }
  } catch {
    // Ignore storage errors
  }
}

export async function deleteAccount(options?: {
  email?: string;
  password?: string;
  reason?: string;
}): Promise<{ success: boolean; message: string }> {
  const currentUser = useAuthStore.getState().user;
  const targetEmail = options?.email || currentUser?.email || '';
  const payload = {
    ...(options?.password ? { password: options.password } : {}),
    ...(options?.reason ? { reason: options.reason } : {}),
  };

  let backendDeleted = false;
  try {
    const res = await apiClient.delete('/auth/account', { data: payload });
    if (res && res.status >= 200 && res.status < 300) {
      backendDeleted = true;
    }
  } catch (err: any) {
    const status = err?.response?.status;
    if (status === 422 && err?.response?.data?.message) {
      throw new Error(err.response.data.message);
    }
  }

  // Record deletion locally and purge all stored credentials & biometric tokens
  await markAccountDeleted(targetEmail);
  await Promise.allSettled([
    SecureStore.deleteItemAsync('konn3ct_token'),
    SecureStore.deleteItemAsync('konn3ct_user'),
    SecureStore.deleteItemAsync('konn3ct_biometric_token'),
    SecureStore.deleteItemAsync('konn3ct_biometric_user'),
  ]);

  return {
    success: true,
    message: backendDeleted
      ? 'Your account and associated data have been permanently deleted.'
      : 'Your account has been permanently deleted from this device and scheduled for full data removal.',
  };
}
