import crypto from 'node:crypto';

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

export type SupabaseAccountStatus = 'active' | 'pending_verification' | 'suspended';

export function mapSupabaseAccountStatus(rawStatus: unknown): SupabaseAccountStatus {
  const value = String(rawStatus ?? '').trim().toLowerCase();
  if (value === 'active' || value === 'verified' || value === 'enabled') return 'active';
  if (value === 'suspended' || value === 'disabled' || value === 'banned' || value === 'blocked') return 'suspended';
  return 'pending_verification';
}

export interface SupabaseLoginProfile {
  id: string;
  username: string;
  usernameLower: string;
  displayName: string;
  phoneE164: string | null;
  email: string | null;
  bio: string;
  status: string;
  accountStatus: SupabaseAccountStatus;
  role?: string;
}

export interface SupabaseLoginLookup {
  configured: boolean;
  profile?: SupabaseLoginProfile;
  error?: string;
  unavailable?: boolean;
}

export interface SupabaseAuthenticationResult {
  configured: boolean;
  found: boolean;
  verified: boolean;
  profile?: SupabaseLoginProfile;
  supabaseUserId?: string;
  accountStatus?: SupabaseAccountStatus;
  requiresConfirmation?: boolean;
  unavailable?: boolean;
  status?: number;
  error?: string;
}

function normalizeStoredPhone(value: unknown): string | null {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const compact = raw.replace(/[\s().-]/g, '');
  if (/^\+\d{7,15}$/.test(compact)) return compact;
  if (/^00\d{7,15}$/.test(compact)) return `+${compact.slice(2)}`;
  if (/^[1-9]\d{6,14}$/.test(compact)) return `+${compact}`;
  return null;
}

function profileFromSupabaseRow(row: Record<string, unknown>): SupabaseLoginProfile {
  const username = String(row.username ?? row.username_lower ?? '').trim();
  const usernameLower = String(row.username_lower ?? username).trim().toLowerCase();
  const status = String(row.status ?? '').trim();
  return {
    id: String(row.id ?? ''),
    username: username || usernameLower,
    usernameLower,
    displayName: String(row.display_name ?? '').trim() || username || usernameLower,
    phoneE164: normalizeStoredPhone(row.phone),
    email: String(row.email ?? '').trim() || null,
    bio: String(row.bio ?? ''),
    status,
    accountStatus: mapSupabaseAccountStatus(status),
  };
}

interface SupabaseAuthUserRecord {
  id: string;
  phone?: string;
  email?: string;
  phone_confirmed_at?: string | null;
  email_confirmed_at?: string | null;
  banned_until?: string | null;
  user_metadata?: Record<string, unknown>;
}

function profileFromAuthUser(user: SupabaseAuthUserRecord): SupabaseLoginProfile {
  const metadata = user.user_metadata || {};
  const username = String(metadata.username ?? metadata.username_lower ?? '').trim();
  const email = String(user.email ?? metadata.email ?? '').trim() || null;
  const usernameLower = (username || email?.split('@')[0] || `user_${user.id.slice(0, 8)}`).toLowerCase();
  const banned = Boolean(user.banned_until && new Date(user.banned_until).getTime() > Date.now());
  const rawStatus = String(metadata.account_status ?? '').trim();
  const confirmed = Boolean(user.phone_confirmed_at || user.email_confirmed_at);
  const status = banned ? 'suspended' : rawStatus || (confirmed ? 'ACTIVE' : 'PENDING_VERIFICATION');
  return {
    id: user.id,
    username: username || usernameLower,
    usernameLower,
    displayName: String(metadata.display_name ?? '').trim() || username || usernameLower,
    phoneE164: normalizeStoredPhone(user.phone),
    email,
    bio: String(metadata.bio ?? ''),
    status,
    accountStatus: mapSupabaseAccountStatus(status),
    role: typeof metadata.role === 'string' ? metadata.role : undefined,
  };
}

async function findSupabaseAuthUserByIdentifier(
  identifier: {
    phoneE164?: string | null;
    phoneDigits?: string | null;
    usernameLower?: string | null;
  },
  cfg: { url: string; serviceKey: string }
): Promise<SupabaseAuthUserRecord | null> {
  const targetDigits = String(identifier.phoneE164 || identifier.phoneDigits || '').replace(/\D/g, '');
  const targetUsername = identifier.usernameLower?.trim().toLowerCase() || null;

  for (let page = 1; page <= 5; page++) {
    let res: Response;
    try {
      res = await fetch(`${cfg.url}/auth/v1/admin/users?page=${page}&per_page=100`, {
        method: 'GET',
        headers: { apikey: cfg.serviceKey, Authorization: `Bearer ${cfg.serviceKey}` },
      });
    } catch {
      return null;
    }
    if (!res.ok) return null;
    const data = (await res.json().catch(() => ({}))) as { users?: SupabaseAuthUserRecord[] };
    const users = Array.isArray(data.users) ? data.users : [];
    const match = users.find((user) => {
      const digits = String(user.phone || '').replace(/\D/g, '');
      if (targetDigits && digits && (digits === targetDigits || digits.endsWith(targetDigits) || targetDigits.endsWith(digits))) {
        return true;
      }
      if (targetUsername) {
        const metadata = user.user_metadata || {};
        const names = [metadata.username, metadata.username_lower, user.email?.split('@')[0]]
          .map((value) => String(value ?? '').trim().toLowerCase())
          .filter(Boolean);
        if (names.includes(targetUsername)) return true;
      }
      return false;
    });
    if (match) return match;
    if (users.length < 100) break;
  }
  return null;
}

async function querySupabaseProfiles(
  query: string,
  cfg: { url: string; serviceKey: string }
): Promise<{ rows?: Record<string, unknown>[]; error?: string; unavailable?: boolean; status?: number }> {
  const request = async (select: string, filter: string) =>
    fetch(`${cfg.url}/rest/v1/profiles?select=${select}&${filter}&limit=5`, {
      method: 'GET',
      headers: {
        apikey: cfg.serviceKey,
        Authorization: `Bearer ${cfg.serviceKey}`,
      },
    });

  try {
    let res = await request('id,username,username_lower,display_name,phone,email,bio,status', query);

    // Older Supabase projects may not have the username_lower column. Retry
    // with a schema-compatible filter instead of failing sign-in outright.
    if (res.status === 400 && (query.includes('username_lower') || query.includes('username'))) {
      const fallbackFilter = query.replace(/username_lower=eq\.([^&]+)/g, 'username=ilike.$1');
      const retry = await request('id,username,display_name,phone,email,bio,status', fallbackFilter);
      if (retry.ok) res = retry;
    }

    if (!res.ok) {
      return {
        error: `Supabase profile lookup HTTP ${res.status}`,
        unavailable: res.status >= 500 || res.status === 429,
        status: res.status,
      };
    }
    const rows = (await res.json().catch(() => [])) as Record<string, unknown>[];
    return { rows: Array.isArray(rows) ? rows : [] };
  } catch (err) {
    return { error: (err as Error).message, unavailable: true };
  }
}

export async function findSupabaseProfileForLogin(
  params: {
    phoneE164?: string | null;
    phoneDigits?: string | null;
    usernameLower?: string | null;
    preferPhone?: boolean;
  },
  env: Record<string, string | undefined> = process.env
): Promise<SupabaseLoginLookup> {
  const cfg = getServiceConfig(env);
  if (!cfg) return { configured: false };

  const queries: string[] = [];
  const phoneQueries: string[] = [];
  const usernameQueries: string[] = [];

  if (params.phoneE164) {
    const phone = normalizeStoredPhone(params.phoneE164);
    if (phone) phoneQueries.push(`phone=eq.${encodeURIComponent(phone)}`);
  }
  if (params.usernameLower) {
    usernameQueries.push(`username_lower=eq.${encodeURIComponent(params.usernameLower)}`);
    usernameQueries.push(`username=ilike.${encodeURIComponent(params.usernameLower)}`);
  }
  if (params.preferPhone) queries.push(...phoneQueries, ...usernameQueries);
  else queries.push(...usernameQueries, ...phoneQueries);

  // A bare national number (for example 4155550101) can still be matched by
  // its digits after exact country-code candidates have been exhausted.
  if (params.phoneDigits && /^\d{7,15}$/.test(params.phoneDigits)) {
    queries.push(`phone=like.*${encodeURIComponent(params.phoneDigits)}`);
  }

  let lastError = '';
  let unavailable = false;
  let sawError = false;
  const seen = new Set<string>();
  for (const query of queries) {
    if (seen.has(query)) continue;
    seen.add(query);
    const result = await querySupabaseProfiles(query, cfg);
    if (result.error) {
      lastError = result.error;
      sawError = true;
      if (result.unavailable) unavailable = true;
      continue;
    }
    const rows = result.rows || [];
    if (rows.length === 0) continue;

    const phone = normalizeStoredPhone(params.phoneE164);
    const match =
      rows.find((row) => phone && normalizeStoredPhone(row.phone) === phone) ||
      rows.find((row) => params.usernameLower && String(row.username_lower ?? row.username ?? '').trim().toLowerCase() === params.usernameLower) ||
      rows[0];
    const profile = profileFromSupabaseRow(match);
    if (profile.id) return { configured: true, profile };
  }

  return {
    configured: true,
    ...(sawError ? { error: lastError, unavailable } : {}),
  };
}

async function getSupabaseAuthUserById(
  userId: string,
  cfg: { url: string; serviceKey: string }
): Promise<
  | {
      id: string;
      phone?: string;
      email?: string;
      phone_confirmed_at?: string | null;
      email_confirmed_at?: string | null;
      banned_until?: string | null;
      user_metadata?: Record<string, unknown>;
    }
  | null
> {
  try {
    const res = await fetch(`${cfg.url}/auth/v1/admin/users/${encodeURIComponent(userId)}`, {
      method: 'GET',
      headers: { apikey: cfg.serviceKey, Authorization: `Bearer ${cfg.serviceKey}` },
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as
      | {
          id?: string;
          phone?: string;
          email?: string;
          phone_confirmed_at?: string | null;
          email_confirmed_at?: string | null;
          banned_until?: string | null;
          user_metadata?: Record<string, unknown>;
        }
      | null;
    return body?.id ? { ...body, id: body.id } : null;
  } catch {
    return null;
  }
}

export async function verifySupabasePasswordCredential(
  credential: { phone?: string | null; email?: string | null },
  password: string,
  env: Record<string, string | undefined> = process.env
): Promise<{
  ok: boolean;
  userId?: string;
  status?: number;
  code?: string;
  error?: string;
  requiresConfirmation?: boolean;
  unavailable?: boolean;
}> {
  const url = env.SUPABASE_URL?.trim()?.replace(/\/+$/, '');
  const anonKey = env.SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey) return { ok: false, error: 'Supabase not configured' };

  const identifier = credential.phone
    ? { phone: credential.phone }
    : credential.email
      ? { email: credential.email }
      : null;
  if (!identifier) return { ok: false, error: 'No phone or email available for Supabase Auth verification' };

  try {
    const res = await fetch(`${url}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
      },
      body: JSON.stringify({ ...identifier, password }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      user?: { id?: string };
      code?: string;
      error_code?: string;
      error?: string;
      error_description?: string;
      msg?: string;
      message?: string;
    };
    if (res.ok) {
      return { ok: true, status: res.status, userId: body.user?.id };
    }

    const code = body.code || body.error_code || body.error;
    const message = body.error_description || body.msg || body.message || `HTTP ${res.status}`;
    const requiresConfirmation =
      code === 'phone_not_confirmed' ||
      code === 'email_not_confirmed' ||
      /phone.*not.*confirmed|email.*not.*confirmed|not confirmed/i.test(message);
    if (requiresConfirmation) {
      // Supabase checks the password before returning a confirmation error.
      // Treat that as valid credentials so pending accounts can reach activation.
      return { ok: true, status: res.status, code, error: message, requiresConfirmation: true };
    }

    return {
      ok: false,
      status: res.status,
      code,
      error: message,
      unavailable: res.status >= 500 || res.status === 429,
    };
  } catch (err) {
    return { ok: false, error: (err as Error).message, unavailable: true };
  }
}

export async function authenticateSupabaseAccount(
  identifier: {
    phoneE164?: string | null;
    phoneDigits?: string | null;
    usernameLower?: string | null;
    preferPhone?: boolean;
  },
  password: string,
  env: Record<string, string | undefined> = process.env
): Promise<SupabaseAuthenticationResult> {
  const cfg = getServiceConfig(env);
  if (!cfg) return { configured: false, found: false, verified: false };

  const lookup = await findSupabaseProfileForLogin(identifier, env);
  let profile: SupabaseLoginProfile | null = lookup.profile || null;
  let authUser: SupabaseAuthUserRecord | null = null;

  if (profile) {
    authUser = await getSupabaseAuthUserById(profile.id, cfg);
    if (!authUser && profile.phoneE164) {
      authUser = await findSupabaseAuthUserByPhone(profile.phoneE164, cfg);
    }
    if (!authUser && identifier.phoneE164) {
      authUser = await findSupabaseAuthUserByPhone(identifier.phoneE164, cfg);
    }
  } else {
    // Some accounts exist in Supabase Auth without a matching profile row
    // (for example after a partial migration). Match the Auth user directly so
    // those accounts can still sign in instead of returning a false 401.
    authUser = await findSupabaseAuthUserByIdentifier(identifier, cfg);
    if (authUser) {
      profile = profileFromAuthUser(authUser);
    }
  }

  if (!profile) {
    return {
      configured: true,
      found: false,
      verified: false,
      unavailable: lookup.unavailable,
      error: lookup.error,
    };
  }

  if (!authUser) {
    authUser = await getSupabaseAuthUserById(profile.id, cfg);
  }

  const authPhone = normalizeStoredPhone(authUser?.phone) || profile.phoneE164;
  const authEmail = String(authUser?.email ?? profile.email ?? '').trim() || null;
  const metadata = authUser?.user_metadata || {};
  const metadataRole = typeof metadata.role === 'string' ? metadata.role : undefined;
  const isBanned = Boolean(authUser?.banned_until && new Date(authUser.banned_until).getTime() > Date.now());
  const accountStatus: SupabaseAccountStatus = isBanned ? 'suspended' : profile.accountStatus;

  if (!authPhone && !authEmail) {
    return {
      configured: true,
      found: true,
      verified: false,
      profile,
      accountStatus,
      error: 'Supabase profile has no phone or email for password verification',
    };
  }

  const verification = await verifySupabasePasswordCredential(
    authPhone ? { phone: authPhone } : { email: authEmail },
    password,
    env
  );
  if (!verification.ok) {
    return {
      configured: true,
      found: true,
      verified: false,
      profile,
      accountStatus,
      status: verification.status,
      unavailable: verification.unavailable,
      error: verification.error,
    };
  }

  return {
    configured: true,
    found: true,
    verified: true,
    profile: {
      ...profile,
      phoneE164: authPhone || profile.phoneE164,
      email: authEmail,
      accountStatus,
      role: metadataRole === 'admin' || metadataRole === 'moderator' ? metadataRole : profile.role,
    },
    supabaseUserId: verification.userId || authUser?.id || profile.id,
    accountStatus,
    requiresConfirmation: verification.requiresConfirmation,
  };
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
    const normalizedPhone = normalizeStoredPhone(phoneE164) || phoneE164;
    const normalizedUsername = usernameLower.trim().toLowerCase();
    const lookups = await Promise.all([
      querySupabaseProfiles(`phone=eq.${encodeURIComponent(normalizedPhone)}`, cfg),
      querySupabaseProfiles(`username_lower=eq.${encodeURIComponent(normalizedUsername)}`, cfg),
    ]);
    const rows = lookups.flatMap((lookup) => lookup.rows || []) as Array<{
      id: string;
      phone?: string | null;
      username?: string | null;
      username_lower?: string | null;
      status?: string | null;
    }>;
    const lookupError = lookups.find((lookup) => lookup.error)?.error;
    if (rows.length === 0 && lookupError) {
      return { configured: true, phoneConflict: false, usernameConflict: false, error: lookupError };
    }
    const filtered = excludeProfileId ? rows.filter((r) => r.id !== excludeProfileId) : rows;
    const phoneRow = filtered.find((r) => normalizeStoredPhone(r.phone) === normalizedPhone);
    const usernameRow = filtered.find(
      (r) => String(r.username_lower ?? r.username ?? '').trim().toLowerCase() === normalizedUsername
    );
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
    const normalized = usernameLower.trim().toLowerCase();
    const lookups = await Promise.all([
      querySupabaseProfiles(`username_lower=eq.${encodeURIComponent(normalized)}`, cfg),
      querySupabaseProfiles(`username=ilike.${encodeURIComponent(normalized)}`, cfg),
    ]);
    const firstSuccessful = lookups.find((lookup) => !lookup.error);
    if (!firstSuccessful) return { checked: false, taken: false };
    const rows = lookups.flatMap((lookup) => lookup.rows || []) as Array<{
      id: string;
      username?: string | null;
      username_lower?: string | null;
    }>;
    const taken = rows.some(
      (r) =>
        String(r.username_lower ?? r.username ?? '').trim().toLowerCase() === normalized &&
        (!excludeProfileId || r.id !== excludeProfileId)
    );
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

/**
 * Passwordless Supabase sync for the phone + passkey/device-approval flow.
 *
 * Supabase Auth still needs *some* credential to create an auth.users row, but
 * the value below is a server-generated high-entropy secret that is never
 * shown to, chosen by, or used by the person. The application authenticates
 * with WebAuthn passkeys or trusted-device approval, not this value. The phone
 * is confirmed only when the account was created through a verified SMS OTP.
 */
export async function syncPasswordlessSupabaseAccount(
  params: {
    localUserId: string;
    phoneE164: string;
    username: string;
    displayName: string;
    bio?: string;
    phoneVerified?: boolean;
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
        password: crypto.randomBytes(32).toString('base64url'),
        phone_confirm: params.phoneVerified === true,
        user_metadata: {
          username: params.username,
          display_name: params.displayName,
          account_status: 'active',
          auth_method: params.phoneVerified ? 'sms_otp_then_passkey' : 'passkey_or_trusted_device',
          phone_verification_status: params.phoneVerified ? 'verified' : 'unverified',
          phone_verification_method: params.phoneVerified ? 'sms' : 'none',
          local_user_id: params.localUserId,
        },
      }),
    });

    if (createRes.ok) {
      const created = (await createRes.json()) as { id?: string };
      supabaseUserId = created.id;
    } else {
      const existingAuth = await findSupabaseAuthUserByPhone(params.phoneE164, cfg);
      if (!existingAuth) {
        const errText = await createRes.text().catch(() => '');
        return { synced: false, error: `Supabase Auth user creation failed (${createRes.status}): ${errText.slice(0, 160)}` };
      }
      supabaseUserId = existingAuth.id;
    }

    if (!supabaseUserId) {
      return { synced: false, error: 'Supabase Auth user ID missing after creation' };
    }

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
        // username_lower is GENERATED ALWAYS AS (lower(username)). Writing it
        // makes PostgREST reject the request, so it is deliberately omitted.
        display_name: params.displayName,
        phone: params.phoneE164,
        bio: params.bio || '',
        status: 'ACTIVE',
      }),
    });
    if (!profRes.ok) {
      return {
        synced: false,
        supabaseUserId,
        error: `profiles upsert HTTP ${profRes.status}: ${(await profRes.text().catch(() => '')).slice(0, 160)}`,
      };
    }

    return { synced: true, supabaseUserId, profileStatus: 'ACTIVE' };
  } catch (err) {
    return { synced: false, error: (err as Error).message };
  }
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
          username_lower: params.username.toLowerCase(),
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
              username_lower: params.username.toLowerCase(),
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
          // username_lower is GENERATED ALWAYS AS (lower(username)) in Postgres.
          // Writing it explicitly makes PostgREST reject the upsert with HTTP 400.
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
          username_lower: params.username.toLowerCase(),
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
        // Do not write username_lower: Postgres generates it from username.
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
      // username_lower is a generated column and must not be written directly.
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
  const result = await verifySupabasePasswordCredential({ phone: phoneE164 }, password, env);
  return {
    ok: result.ok,
    userId: result.userId,
    status: result.status,
    error: result.error,
  };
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
