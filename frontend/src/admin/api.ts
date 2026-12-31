import { API_URL } from "../constants";
import { getAuthHeaders } from "../lib/supabase";

export interface AdminAccount {
  id: string;
  email: string | null;
  username: string | null;
  display_name: string;
  account_status: "active" | "suspended";
  created_at: string;
  last_login_at: string | null;
}

export interface AdminStats {
  totalAccounts: number;
  verifiedAccounts: number;
  unverifiedAccounts: number;
  activeAccounts: number;
  suspendedAccounts: number;
  totalLogins: number;
  totalConversations: number;
  totalMessages: number;
  totalGeneratedImages: number;
  totalTemporaryChats: number;
  createdLast30Days: number;
  loggedInLast30Days: number;
}

export interface AIProviderUsage {
  provider: string;
  model: string | null;
  configured: boolean;
  health: string;
  lastStatus: number | null;
  requests: number;
  successfulRequests: number;
  failedRequests: number;
  rateLimitErrors: number;
  inputTokens: number;
  outputTokens: number;
  averageResponseTimeMs: number;
  lastSeenAt: string | null;
  lastSuccessfulAt: string | null;
}

export interface AdminAIUsage {
  usage: {
    scope: string;
    startedAt: string;
    generatedAt: string;
    requests: number;
    successfulRequests: number;
    failedRequests: number;
    rateLimitErrors: number;
    inputTokens: number;
    outputTokens: number;
    averageResponseTimeMs: number;
    quotaStatus: string;
    activeProvider: string | null;
    activeProviders: string[];
    providers: AIProviderUsage[];
  };
  providerStatus: Array<{
    provider: string;
    model: string;
    configured: boolean;
    health: string;
    averageFirstTokenMs: number | null;
    cooldownRemainingMs: number;
    consecutiveFailures?: number;
    lastSuccessAt?: number | null;
    lastFailureAt?: number | null;
  }>;
  requestGates: Array<{
    provider: string;
    requestsPerMinute: number | null;
    active: number;
    queued: number;
  }>;
}

export interface SearchHistoryItem {
  id: string;
  user_id?: string;
  query: string;
  search_type: string;
  created_at: string;
}

export interface ActivityItem {
  id: number;
  user_id?: string;
  actor_user_id?: string | null;
  activity_type: string;
  details: Record<string, unknown>;
  created_at: string;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const authHeaders = await getAuthHeaders();
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      ...authHeaders,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.error || `Request failed with status ${response.status}.`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export async function verifyAdminAccess() {
  return request<{ id: string; email: string | null; role: "admin" }>("/api/admin/me");
}

export async function loadAdminOverview() {
  const [stats, accounts, aiUsage] = await Promise.all([
    request<AdminStats>("/api/admin/stats"),
    request<{ items: AdminAccount[] }>("/api/admin/accounts"),
    request<AdminAIUsage>("/api/admin/ai-usage"),
  ]);
  return { stats, accounts: accounts.items, aiUsage };
}

export function searchAdminAccounts(query: string) {
  const params = new URLSearchParams({ q: query });
  return request<{ items: AdminAccount[] }>(`/api/admin/accounts?${params}`).then((result) => result.items);
}

export async function loadAdminAccountDetail(userId: string) {
  const [searchHistory, activity] = await Promise.all([
    request<{ items: SearchHistoryItem[] }>(`/api/admin/accounts/${userId}/search-history`),
    request<{ items: ActivityItem[] }>(`/api/admin/accounts/${userId}/activity`),
  ]);
  return { searchHistory: searchHistory.items, activity: activity.items };
}

export function setAccountStatus(userId: string, status: "active" | "suspended") {
  return request<{ ok: boolean; status: string }>(`/api/admin/accounts/${userId}/status`, {
    method: "PATCH",
    body: JSON.stringify({ status }),
  });
}

export function loadOwnSearchHistory() {
  return request<{ items: SearchHistoryItem[] }>("/api/search-history").then((result) => result.items);
}

export function deleteOwnSearchHistory(searchId: string) {
  return request<void>(`/api/search-history/${searchId}`, { method: "DELETE" });
}
