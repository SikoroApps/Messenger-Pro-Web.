export interface SupabaseStatus {
  configured: boolean;
  reachable: boolean;
  authHealthy: boolean;
  latencyMs: number | null;
  error?: string;
}

export function isSupabaseConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.SUPABASE_URL?.trim() && env.SUPABASE_ANON_KEY?.trim());
}

export async function probeSupabaseHealth(env: Record<string, string | undefined> = process.env): Promise<SupabaseStatus> {
  const url = env.SUPABASE_URL?.trim()?.replace(/\/+$/, '');
  const anonKey = env.SUPABASE_ANON_KEY?.trim();

  if (!url || !anonKey) {
    return {
      configured: false,
      reachable: false,
      authHealthy: false,
      latencyMs: null,
      error: 'SUPABASE_URL or SUPABASE_ANON_KEY not set',
    };
  }

  const started = Date.now();
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${url}/auth/v1/health`, {
      method: 'GET',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
      },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    const latencyMs = Date.now() - started;

    return {
      configured: true,
      reachable: true,
      authHealthy: res.ok,
      latencyMs,
      ...(!res.ok ? { error: `HTTP ${res.status}` } : {}),
    };
  } catch (err) {
    return {
      configured: true,
      reachable: false,
      authHealthy: false,
      latencyMs: Date.now() - started,
      error: (err as Error).message,
    };
  }
}

export async function verifySupabaseJwt(
  jwt: string,
  env: Record<string, string | undefined> = process.env
): Promise<{ valid: boolean; userId?: string; phone?: string }> {
  const url = env.SUPABASE_URL?.trim()?.replace(/\/+$/, '');
  const anonKey = env.SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey || !jwt) return { valid: false };

  try {
    const res = await fetch(`${url}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${jwt}`,
      },
    });
    if (!res.ok) return { valid: false };
    const user = (await res.json()) as { id?: string; phone?: string };
    return { valid: Boolean(user.id), userId: user.id, phone: user.phone };
  } catch {
    return { valid: false };
  }
}
