export interface SupabaseStatus {
  configured: boolean;
  serviceRoleConfigured: boolean;
  projectHost?: string;
  reachable: boolean;
  authHealthy: boolean;
  authAdminReady: boolean;
  authUserCount?: number | null;
  restReachable: boolean;
  usersTableReady: boolean;
  profilesTableReady: boolean;
  profilesRowCount?: number | null;
  profilesColumns: string[];
  profilesStatusValues?: string[];
  profilesSchema?: Record<string, { type?: string; format?: string; description?: string }>;
  rlsStatus: {
    anonProfilesStatus: number | null;
    anonProfilesVisibleRows: number | null;
    anonOtpCodesStatus: number | null;
    anonOtpCodesVisibleRows: number | null;
    serviceProfilesStatus: number | null;
    enforcedForAnon: boolean;
  };
  publicTables: string[];
  latencyMs: number | null;
  error?: string;
}

export function isSupabaseConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.SUPABASE_URL?.trim() && env.SUPABASE_ANON_KEY?.trim());
}

export async function probeSupabaseHealth(env: Record<string, string | undefined> = process.env): Promise<SupabaseStatus> {
  const url = env.SUPABASE_URL?.trim()?.replace(/\/+$/, '');
  const anonKey = env.SUPABASE_ANON_KEY?.trim();
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const serviceRoleConfigured = Boolean(serviceKey && !serviceKey.startsWith('MY_'));

  const emptyRls = {
    anonProfilesStatus: null,
    anonProfilesVisibleRows: null,
    anonOtpCodesStatus: null,
    anonOtpCodesVisibleRows: null,
    serviceProfilesStatus: null,
    enforcedForAnon: false,
  };

  if (!url || !anonKey) {
    return {
      configured: false,
      serviceRoleConfigured,
      reachable: false,
      authHealthy: false,
      authAdminReady: false,
      restReachable: false,
      usersTableReady: false,
      profilesTableReady: false,
      profilesColumns: [],
      rlsStatus: emptyRls,
      publicTables: [],
      latencyMs: null,
      error: 'SUPABASE_URL or SUPABASE_ANON_KEY not set',
    };
  }

  let projectHost: string | undefined;
  try {
    projectHost = new URL(url).hostname;
  } catch {
    projectHost = undefined;
  }

  const started = Date.now();
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const activeKey = serviceKey || anonKey;
    const [authRes, adminAuthRes, restSchemaRes, restUsersRes, anonProfilesRes, anonOtpRes, serviceProfilesRes] = await Promise.all([
      fetch(`${url}/auth/v1/health`, {
        method: 'GET',
        headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
        signal: controller.signal,
      }),
      serviceRoleConfigured
        ? fetch(`${url}/auth/v1/admin/users?per_page=1`, {
            method: 'GET',
            headers: { apikey: activeKey, Authorization: `Bearer ${activeKey}` },
            signal: controller.signal,
          }).catch(() => null)
        : Promise.resolve(null),
      fetch(`${url}/rest/v1/`, {
        method: 'GET',
        headers: { apikey: activeKey, Authorization: `Bearer ${activeKey}`, Accept: 'application/openapi+json' },
        signal: controller.signal,
      }).catch(() => null),
      fetch(`${url}/rest/v1/users?select=id&limit=1`, {
        method: 'GET',
        headers: { apikey: activeKey, Authorization: `Bearer ${activeKey}` },
        signal: controller.signal,
      }).catch(() => null),
      fetch(`${url}/rest/v1/profiles?select=id&limit=5`, {
        method: 'GET',
        headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
        signal: controller.signal,
      }).catch(() => null),
      fetch(`${url}/rest/v1/otp_codes?select=id&limit=5`, {
        method: 'GET',
        headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
        signal: controller.signal,
      }).catch(() => null),
      serviceRoleConfigured
        ? fetch(`${url}/rest/v1/profiles?select=id,status`, {
            method: 'GET',
            headers: { apikey: activeKey, Authorization: `Bearer ${activeKey}`, Prefer: 'count=exact' },
            signal: controller.signal,
          }).catch(() => null)
        : Promise.resolve(null),
    ]);
    clearTimeout(timeout);
    const latencyMs = Date.now() - started;

    const restReachable = Boolean(restSchemaRes && restSchemaRes.status < 500);
    const authAdminReady = Boolean(adminAuthRes && adminAuthRes.ok);
    const usersTableReady = Boolean(restUsersRes && restUsersRes.ok);
    const profilesTableReady = Boolean(serviceProfilesRes && serviceProfilesRes.ok);

    let authUserCount: number | null = null;
    if (adminAuthRes && adminAuthRes.ok) {
      try {
        const authBody = (await adminAuthRes.json()) as { users?: unknown[]; total?: number };
        authUserCount = typeof authBody.total === 'number' ? authBody.total : Array.isArray(authBody.users) ? authBody.users.length : null;
      } catch {
        authUserCount = null;
      }
    }

    let profilesRowCount: number | null = null;
    let profilesStatusValues: string[] = [];
    if (serviceProfilesRes && serviceProfilesRes.ok) {
      try {
        const rows = (await serviceProfilesRes.json()) as Array<{ status?: string }>;
        profilesRowCount = Array.isArray(rows) ? rows.length : null;
        if (Array.isArray(rows)) {
          profilesStatusValues = Array.from(new Set(rows.map((r) => String(r.status || '')).filter(Boolean)));
        }
      } catch {
        profilesRowCount = null;
      }
    }

    let publicTables: string[] = [];
    let profilesColumns: string[] = [];
    let profilesSchema: Record<string, { type?: string; format?: string; description?: string }> | undefined;
    if (restSchemaRes && restSchemaRes.ok) {
      try {
        const spec = (await restSchemaRes.json()) as {
          paths?: Record<string, unknown>;
          definitions?: Record<string, { properties?: Record<string, { type?: string; format?: string; description?: string }> }>;
        };
        publicTables = Object.keys(spec.paths || {})
          .map((p) => p.replace(/^\//, ''))
          .filter((p) => p && !p.startsWith('rpc/'));
        const props = spec.definitions?.profiles?.properties || {};
        profilesColumns = Object.keys(props);
        profilesSchema = props;
      } catch {
        publicTables = [];
        profilesColumns = [];
      }
    }

    let anonProfilesVisibleRows: number | null = null;
    if (anonProfilesRes && anonProfilesRes.ok) {
      try {
        const rows = (await anonProfilesRes.json()) as unknown[];
        anonProfilesVisibleRows = Array.isArray(rows) ? rows.length : null;
      } catch {
        anonProfilesVisibleRows = null;
      }
    }

    let anonOtpCodesVisibleRows: number | null = null;
    if (anonOtpRes && anonOtpRes.ok) {
      try {
        const rows = (await anonOtpRes.json()) as unknown[];
        anonOtpCodesVisibleRows = Array.isArray(rows) ? rows.length : null;
      } catch {
        anonOtpCodesVisibleRows = null;
      }
    }

    const anonBlockedProfiles = Boolean(
      anonProfilesRes && (anonProfilesRes.status === 401 || anonProfilesRes.status === 403 || anonProfilesVisibleRows === 0)
    );
    const anonBlockedOtp = Boolean(
      !anonOtpRes || anonOtpRes.status === 401 || anonOtpRes.status === 403 || anonOtpRes.status === 404 || anonOtpCodesVisibleRows === 0
    );

    return {
      configured: true,
      serviceRoleConfigured,
      projectHost,
      reachable: true,
      authHealthy: authRes.ok,
      authAdminReady,
      authUserCount,
      restReachable,
      usersTableReady,
      profilesTableReady,
      profilesRowCount,
      profilesColumns,
      profilesStatusValues,
      profilesSchema,
      rlsStatus: {
        anonProfilesStatus: anonProfilesRes ? anonProfilesRes.status : null,
        anonProfilesVisibleRows,
        anonOtpCodesStatus: anonOtpRes ? anonOtpRes.status : null,
        anonOtpCodesVisibleRows,
        serviceProfilesStatus: serviceProfilesRes ? serviceProfilesRes.status : null,
        enforcedForAnon: anonBlockedProfiles && anonBlockedOtp,
      },
      publicTables,
      latencyMs,
      ...(!authRes.ok
        ? { error: `Auth HTTP ${authRes.status}` }
        : !profilesTableReady && !usersTableReady
          ? { error: 'Neither public.profiles nor public.users is accessible via PostgREST' }
          : {}),
    };
  } catch (err) {
    return {
      configured: true,
      serviceRoleConfigured,
      projectHost,
      reachable: false,
      authHealthy: false,
      authAdminReady: false,
      restReachable: false,
      usersTableReady: false,
      profilesTableReady: false,
      profilesColumns: [],
      rlsStatus: emptyRls,
      publicTables: [],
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

function getServiceConfig(env: Record<string, string | undefined> = process.env): {
  url: string;
  anonKey: string;
  serviceKey: string;
} | null {
  const url = env.SUPABASE_URL?.trim()?.replace(/\/+$/, '');
  const anonKey = env.SUPABASE_ANON_KEY?.trim();
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !anonKey || !serviceKey || serviceKey.startsWith('MY_')) {
    return null;
  }
  return { url, anonKey, serviceKey };
}

export interface SupabaseIdentityConflictResult {
  configured: boolean;
  phoneConflict: boolean;
  usernameConflict: boolean;
  existingProfileId?: string;
  existingStatus?: string;
  error?: string;
}

export async function checkSupabaseIdentityConflict(
  phoneE164: string,
  usernameLower: string,
  excludeProfileId?: string | null,
  env: Record<string, string | undefined> = process.env
): Promise<SupabaseIdentityConflictResult> {
  const cfg = getServiceConfig(env);
  if (!cfg) {
    return { configured: false, phoneConflict: false, usernameConflict: false };
  }

  try {
    const filter = `or=(phone.eq.${encodeURIComponent(phoneE164)},username_lower.eq.${encodeURIComponent(usernameLower)})`;
    const res = await fetch(`${cfg.url}/rest/v1/profiles?select=id,phone,username_lower,status&${filter}&limit=5`, {
      method: 'GET',
      headers: {
        apikey: cfg.serviceKey,
        Authorization: `Bearer ${cfg.serviceKey}`,
      },
    });
    if (!res.ok) {
      return { configured: true, phoneConflict: false, usernameConflict: false, error: `Supabase profile lookup HTTP ${res.status}` };
    }
    const rows = (await res.json()) as Array<{ id: string; phone?: string | null; username_lower?: string | null; status?: string | null }>;
    const filtered = excludeProfileId ? rows.filter((r) => r.id !== excludeProfileId) : rows;
    const phoneRow = filtered.find((r) => r.phone === phoneE164);
    const usernameRow = filtered.find((r) => (r.username_lower || '').toLowerCase() === usernameLower.toLowerCase());
    return {
      configured: true,
      phoneConflict: Boolean(phoneRow),
      usernameConflict: Boolean(usernameRow),
      existingProfileId: phoneRow?.id || usernameRow?.id,
      existingStatus: (phoneRow?.status || usernameRow?.status || undefined) ?? undefined,
    };
  } catch (err) {
    return { configured: true, phoneConflict: false, usernameConflict: false, error: (err as Error).message };
  }
}

export async function isSupabaseUsernameTaken(
  usernameLower: string,
  excludeProfileId?: string | null,
  env: Record<string, string | undefined> = process.env
): Promise<{ checked: boolean; taken: boolean }> {
  const cfg = getServiceConfig(env);
  if (!cfg) return { checked: false, taken: false };
  try {
    const res = await fetch(
      `${cfg.url}/rest/v1/profiles?select=id&username_lower=eq.${encodeURIComponent(usernameLower.toLowerCase())}&limit=2`,
      {
        method: 'GET',
        headers: {
          apikey: cfg.serviceKey,
          Authorization: `Bearer ${cfg.serviceKey}`,
        },
      }
    );
    if (!res.ok) return { checked: false, taken: false };
    const rows = (await res.json()) as Array<{ id: string }>;
    const taken = rows.some((r) => !excludeProfileId || r.id !== excludeProfileId);
    return { checked: true, taken };
  } catch {
    return { checked: false, taken: false };
  }
}

async function findSupabaseAuthUserByPhone(
  phoneE164: string,
  cfg: { url: string; serviceKey: string }
): Promise<{ id: string; phone?: string; phone_confirmed_at?: string | null; user_metadata?: Record<string, unknown> } | null> {
  const targetDigits = phoneE164.replace(/\D/g, '');
  for (let page = 1; page <= 5; page++) {
    const res = await fetch(`${cfg.url}/auth/v1/admin/users?page=${page}&per_page=100`, {
      method: 'GET',
      headers: { apikey: cfg.serviceKey, Authorization: `Bearer ${cfg.serviceKey}` },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      users?: Array<{ id: string; phone?: string; phone_confirmed_at?: string | null; user_metadata?: Record<string, unknown> }>;
    };
    const users = data.users || [];
    const match = users.find((u) => (u.phone || '').replace(/\D/g, '') === targetDigits);
    if (match) return match;
    if (users.length < 100) break;
  }
  return null;
}

export async function registerPendingSupabaseAccount(
  params: {
    localUserId: string;
    phoneE164: string;
    username: string;
    displayName: string;
    bio?: string;
    password: string;
  },
  env: Record<string, string | undefined> = process.env
): Promise<{ synced: boolean; supabaseUserId?: string; profileStatus?: string; error?: string }> {
  const cfg = getServiceConfig(env);
  if (!cfg) {
    return { synced: false, error: 'Supabase service role not configured' };
  }

  try {
    let supabaseUserId: string | undefined;
    const createRes = await fetch(`${cfg.url}/auth/v1/admin/users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: cfg.serviceKey,
        Authorization: `Bearer ${cfg.serviceKey}`,
      },
      body: JSON.stringify({
        phone: params.phoneE164,
        password: params.password,
        phone_confirm: false,
        user_metadata: {
          username: params.username,
          display_name: params.displayName,
          account_status: 'pending_verification',
          local_user_id: params.localUserId,
        },
      }),
    });

    if (createRes.ok) {
      const created = (await createRes.json()) as { id?: string };
      supabaseUserId = created.id;
    } else {
      const existingAuth = await findSupabaseAuthUserByPhone(params.phoneE164, cfg);
      if (existingAuth) {
        if (existingAuth.phone_confirmed_at) {
          return { synced: false, error: 'An active Supabase Auth account already exists for this phone number.' };
        }
        supabaseUserId = existingAuth.id;
        await fetch(`${cfg.url}/auth/v1/admin/users/${encodeURIComponent(supabaseUserId)}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            apikey: cfg.serviceKey,
            Authorization: `Bearer ${cfg.serviceKey}`,
          },
          body: JSON.stringify({
            password: params.password,
            phone_confirm: false,
            user_metadata: {
              ...(existingAuth.user_metadata || {}),
              username: params.username,
              display_name: params.displayName,
              account_status: 'pending_verification',
              local_user_id: params.localUserId,
            },
          }),
        });
      } else {
        const errText = await createRes.text().catch(() => '');
        return { synced: false, error: `Supabase Auth user creation failed (${createRes.status}): ${errText.slice(0, 160)}` };
      }
    }

    if (!supabaseUserId) {
      return { synced: false, error: 'Supabase Auth user ID missing after creation' };
    }

    const desiredStatuses = ['PENDING_VERIFICATION', 'pending_verification'];
    let lastProfileErr = '';
    for (const candidateStatus of desiredStatuses) {
      const profRes = await fetch(`${cfg.url}/rest/v1/profiles?on_conflict=id`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: cfg.serviceKey,
          Authorization: `Bearer ${cfg.serviceKey}`,
          Prefer: 'resolution=merge-duplicates,return=representation',
        },
        body: JSON.stringify({
          id: supabaseUserId,
          username: params.username,
          display_name: params.displayName,
          phone: params.phoneE164,
          bio: params.bio || '',
          status: candidateStatus,
        }),
      });
      if (profRes.ok) {
        return { synced: true, supabaseUserId, profileStatus: candidateStatus };
      }
      lastProfileErr = `profiles upsert HTTP ${profRes.status}: ${(await profRes.text().catch(() => '')).slice(0, 160)}`;
    }

    return { synced: false, supabaseUserId, error: lastProfileErr };
  } catch (err) {
    return { synced: false, error: (err as Error).message };
  }
}

export async function activateSupabaseAccount(
  params: {
    supabaseUserId?: string | null;
    phoneE164: string;
    username: string;
    displayName: string;
  },
  env: Record<string, string | undefined> = process.env
): Promise<{ synced: boolean; supabaseUserId?: string; error?: string }> {
  const cfg = getServiceConfig(env);
  if (!cfg) return { synced: false, error: 'Supabase service role not configured' };

  try {
    let targetId = params.supabaseUserId || undefined;
    if (!targetId) {
      const existing = await findSupabaseAuthUserByPhone(params.phoneE164, cfg);
      targetId = existing?.id;
    }
    if (!targetId) {
      return { synced: false, error: 'Supabase user ID not found for activation' };
    }

    const authRes = await fetch(`${cfg.url}/auth/v1/admin/users/${encodeURIComponent(targetId)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        apikey: cfg.serviceKey,
        Authorization: `Bearer ${cfg.serviceKey}`,
      },
      body: JSON.stringify({
        phone_confirm: true,
        user_metadata: {
          username: params.username,
          display_name: params.displayName,
          account_status: 'active',
          verified: true,
        },
      }),
    });
    if (!authRes.ok) {
      return { synced: false, supabaseUserId: targetId, error: `Supabase Auth activation HTTP ${authRes.status}` };
    }

    const profRes = await fetch(`${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(targetId)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        apikey: cfg.serviceKey,
        Authorization: `Bearer ${cfg.serviceKey}`,
      },
      body: JSON.stringify({
        username: params.username,
        display_name: params.displayName,
        phone: params.phoneE164,
        status: 'ACTIVE',
      }),
    });
    if (!profRes.ok) {
      return { synced: false, supabaseUserId: targetId, error: `Supabase profile activation HTTP ${profRes.status}` };
    }

    return { synced: true, supabaseUserId: targetId };
  } catch (err) {
    return { synced: false, error: (err as Error).message };
  }
}

export async function syncSupabaseProfileUpdate(
  params: {
    supabaseUserId?: string | null;
    username?: string | null;
    displayName: string;
    bio?: string;
    status?: string;
  },
  env: Record<string, string | undefined> = process.env
): Promise<{ synced: boolean; error?: string }> {
  const cfg = getServiceConfig(env);
  if (!cfg || !params.supabaseUserId) return { synced: false };

  try {
    const patch: Record<string, unknown> = {
      display_name: params.displayName,
    };
    if (params.username) {
      patch.username = params.username;
    }
    if (params.bio !== undefined) patch.bio = params.bio;
    if (params.status !== undefined) patch.status = params.status;

    const res = await fetch(`${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(params.supabaseUserId)}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        apikey: cfg.serviceKey,
        Authorization: `Bearer ${cfg.serviceKey}`,
      },
      body: JSON.stringify(patch),
    });
    return { synced: res.ok, ...(!res.ok ? { error: `HTTP ${res.status}` } : {}) };
  } catch (err) {
    return { synced: false, error: (err as Error).message };
  }
}

export async function syncSupabasePasswordReset(
  supabaseUserId: string | null | undefined,
  newPassword: string,
  env: Record<string, string | undefined> = process.env
): Promise<{ synced: boolean; error?: string }> {
  const cfg = getServiceConfig(env);
  if (!cfg || !supabaseUserId) return { synced: false };

  try {
    const res = await fetch(`${cfg.url}/auth/v1/admin/users/${encodeURIComponent(supabaseUserId)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        apikey: cfg.serviceKey,
        Authorization: `Bearer ${cfg.serviceKey}`,
      },
      body: JSON.stringify({ password: newPassword }),
    });
    return { synced: res.ok, ...(!res.ok ? { error: `HTTP ${res.status}` } : {}) };
  } catch (err) {
    return { synced: false, error: (err as Error).message };
  }
}

export async function verifySupabasePasswordAuth(
  phoneE164: string,
  password: string,
  env: Record<string, string | undefined> = process.env
): Promise<{ ok: boolean; userId?: string; status?: number; error?: string }> {
  const url = env.SUPABASE_URL?.trim()?.replace(/\/+$/, '');
  const anonKey = env.SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey) return { ok: false, error: 'Supabase not configured' };

  try {
    const res = await fetch(`${url}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
      },
      body: JSON.stringify({ phone: phoneE164, password }),
    });
    const body = (await res.json().catch(() => ({}))) as { user?: { id?: string }; error_description?: string; msg?: string };
    if (!res.ok) {
      return { ok: false, status: res.status, error: body.error_description || body.msg || `HTTP ${res.status}` };
    }
    return { ok: true, status: res.status, userId: body.user?.id };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export async function deleteSupabaseAccount(
  supabaseUserId: string,
  env: Record<string, string | undefined> = process.env
): Promise<{ deleted: boolean; error?: string }> {
  const cfg = getServiceConfig(env);
  if (!cfg || !supabaseUserId) return { deleted: false, error: 'Missing Supabase config or ID' };

  try {
    await fetch(`${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(supabaseUserId)}`, {
      method: 'DELETE',
      headers: {
        apikey: cfg.serviceKey,
        Authorization: `Bearer ${cfg.serviceKey}`,
      },
    });
    const res = await fetch(`${cfg.url}/auth/v1/admin/users/${encodeURIComponent(supabaseUserId)}`, {
      method: 'DELETE',
      headers: {
        apikey: cfg.serviceKey,
        Authorization: `Bearer ${cfg.serviceKey}`,
      },
    });
    return { deleted: res.ok, ...(!res.ok ? { error: `HTTP ${res.status}` } : {}) };
  } catch (err) {
    return { deleted: false, error: (err as Error).message };
  }
}
