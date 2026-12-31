import { API_URL } from "../constants";
import { getAuthHeaders } from "../lib/supabase";

export type UserActivityType = "logout" | "password_updated" | "profile_updated" | "avatar_uploaded" | "avatar_removed";

export async function trackActivity(type: UserActivityType, accessToken?: string) {
  try {
    const headers = accessToken ? { Authorization: `Bearer ${accessToken}` } : await getAuthHeaders();
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 2500);
    try {
      await fetch(`${API_URL}/api/activity`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ type }),
        signal: controller.signal,
      });
    } finally {
      window.clearTimeout(timeout);
    }
  } catch {
    // Activity history is best effort and must not interrupt account actions.
  }
}
