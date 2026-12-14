import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { markSlow, markSlowDone } from './connection';
import { TimeoutError, fetchWithTimeout } from './http';
import type { Violation } from './types';

// Where the API lives:
//  - EXPO_PUBLIC_API_URL wins when set (set it as an EAS environment variable for preview and production builds; on a real phone in
//    development set it to your computer's LAN address, e.g. http://192.168.1.5:3001).
//  - In development without it: the Android emulator reaches this computer at 10.0.2.2, iOS at localhost.
//  - In a release build without it: fail closed. There is deliberately no built-in production address, so a
//    corporate build can never silently talk to another deployment. (Never localhost either.)
function resolveApiUrl(): string {
  const configured = process.env.EXPO_PUBLIC_API_URL;
  if (configured) return configured;
  if (__DEV__) return Platform.OS === 'android' ? 'http://10.0.2.2:3001' : 'http://localhost:3001';
  throw new Error('EXPO_PUBLIC_API_URL is not set. Set it to the corporate API address for this build.');
}
export const API_URL = resolveApiUrl();

/** The free hosting plan can need about a minute to wake up, so allow for that before giving up. */
const REQUEST_TIMEOUT_MS = 45_000;

const KEY = 'fet_token';
let token: string | null = null;
let onUnauthorized: (() => void) | null = null;

export const getAuthToken = () => token;

export const setUnauthorizedHandler = (fn: (() => void) | null) => {
  onUnauthorized = fn;
};

export async function loadToken(): Promise<string | null> {
  try {
    token = await SecureStore.getItemAsync(KEY);
  } catch {
    token = null;
  }
  return token;
}

export async function saveToken(next: string | null) {
  token = next;
  try {
    if (next) await SecureStore.setItemAsync(KEY, next);
    else await SecureStore.deleteItemAsync(KEY);
  } catch {
    /* secure storage unavailable */
  }
}

export interface ApiErrorData {
  message?: string;
  code?: string;
  problems?: { line: number; message: string }[];
  details?: { violations?: Violation[] };
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public data?: ApiErrorData | null,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  // Remember whether THIS request carried a token. The saved login loads in the background at start-up, so
  // the global token can appear while a token-less request is still in flight; that request's 401 must not log the user out.
  const sentToken = token;
  let res: Response;
  try {
    let slowReported = false;
    res = await fetchWithTimeout(
      API_URL + path,
      {
        method,
        headers: {
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(sentToken ? { authorization: `Bearer ${sentToken}` } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      },
      {
        timeoutMs: REQUEST_TIMEOUT_MS,
        onSlow: () => {
          slowReported = true;
          markSlow();
        },
        onDone: () => {
          if (slowReported) markSlowDone();
        },
      },
    );
  } catch (e) {
    if (e instanceof TimeoutError) throw new ApiError(0, 'The server is taking too long to answer. Please try again in a moment.');
    throw new ApiError(0, 'Cannot reach the server. Check your internet connection and try again.');
  }
  // The server hands active users a fresh token about once a day (sliding session).
  const refreshed = res.headers.get('x-refresh-token');
  if (refreshed) await saveToken(refreshed);
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => null)) as ApiErrorData | null;
  // Only our own API's "session expired" answer logs the user out.
  if (res.status === 401 && sentToken && sentToken === token && data?.code === 'SESSION_EXPIRED') onUnauthorized?.();
  if (!res.ok) throw new ApiError(res.status, data?.message ?? 'Request failed', data);
  return data as T;
}

/** Uploads a multipart FormData payload (e.g. receipt image or PDF) with the current bearer token. */
export async function apiUpload<T = unknown>(path: string, formData: FormData): Promise<T> {
  const sentToken = token;
  let res: Response;
  try {
    let slowReported = false;
    res = await fetchWithTimeout(
      API_URL + path,
      {
        method: 'POST',
        headers: {
          ...(sentToken ? { authorization: `Bearer ${sentToken}` } : {}),
        },
        body: formData,
      },
      {
        timeoutMs: REQUEST_TIMEOUT_MS,
        onSlow: () => {
          slowReported = true;
          markSlow();
        },
        onDone: () => {
          if (slowReported) markSlowDone();
        },
      },
    );
  } catch (e) {
    if (e instanceof TimeoutError) throw new ApiError(0, 'Uploading took too long. Please try again.');
    if (__DEV__) console.warn('[upload] failed:', API_URL + path, String(e));
    throw new ApiError(0, 'Cannot reach the server. Check your internet connection and try again.');
  }
  const refreshed = res.headers.get('x-refresh-token');
  if (refreshed) await saveToken(refreshed);
  const data = (await res.json().catch(() => null)) as ApiErrorData | null;
  if (res.status === 401 && sentToken && sentToken === token && data?.code === 'SESSION_EXPIRED') onUnauthorized?.();
  if (!res.ok) throw new ApiError(res.status, data?.message ?? 'Upload failed', data);
  return data as T;
}

/** Downloads an authenticated plain-text or CSV response (e.g. reimbursement export). */
export async function apiText(path: string): Promise<string> {
  const sentToken = token;
  let res: Response;
  try {
    let slowReported = false;
    res = await fetchWithTimeout(
      API_URL + path,
      {
        method: 'GET',
        headers: {
          ...(sentToken ? { authorization: `Bearer ${sentToken}` } : {}),
        },
      },
      {
        timeoutMs: REQUEST_TIMEOUT_MS,
        onSlow: () => {
          slowReported = true;
          markSlow();
        },
        onDone: () => {
          if (slowReported) markSlowDone();
        },
      },
    );
  } catch (e) {
    if (e instanceof TimeoutError) throw new ApiError(0, 'The server is taking too long to answer. Please try again in a moment.');
    throw new ApiError(0, 'Cannot reach the server. Check your internet connection and try again.');
  }
  const refreshed = res.headers.get('x-refresh-token');
  if (refreshed) await saveToken(refreshed);
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as ApiErrorData | null;
    if (res.status === 401 && sentToken && sentToken === token && data?.code === 'SESSION_EXPIRED') onUnauthorized?.();
    throw new ApiError(res.status, data?.message ?? 'Export failed', data);
  }
  return res.text();
}
