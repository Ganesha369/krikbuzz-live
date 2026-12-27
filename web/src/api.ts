export interface User { id: string; name: string; email: string; role: "fan" | "admin" }
export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

export const store = {
  get<T>(k: string): T | null { try { return JSON.parse(localStorage.getItem(k) ?? "null"); } catch { return null; } },
  set(k: string, v: unknown) { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } },
};
export async function api<T = any>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST"): Promise<T> {
  const token = store.get<{ token: string }>("kb.session")?.token;
  let res: Response;
  try { res = await fetch(`/api${path}`, { method, headers: { ...(body !== undefined && { "Content-Type": "application/json" }), ...(token && { Authorization: `Bearer ${token}` }) }, body: body === undefined ? undefined : JSON.stringify(body) }); }
  catch { throw new ApiError(0, "You're offline. Check your connection and try again."); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? "Something went wrong. Try again.");
  return data;
}
