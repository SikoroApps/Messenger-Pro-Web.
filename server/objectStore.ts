// Supabase Storage helper for attachment bytes.
//
// Metadata lives in PostgreSQL (mp_attachments). The bytes themselves live in a
// private Supabase Storage bucket so they survive Render Free restarts instead
// of disappearing with the ephemeral container filesystem. The service-role key
// stays server-side only.

export const ATTACHMENT_BUCKET = 'mp-attachments';
export const STORAGE_PATH_PREFIX = 'supabase:';

export interface ObjectStoreConfig {
  enabled: boolean;
  url: string;
  serviceKey: string;
  bucket: string;
  reason: string;
}

export function resolveObjectStoreConfig(
  env: Record<string, string | undefined> = process.env
): ObjectStoreConfig {
  const url = String(env.SUPABASE_URL ?? '').trim().replace(/\/+$/, '');
  const serviceKey = String(env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  if (!url || !serviceKey || /^MY_/i.test(serviceKey)) {
    return { enabled: false, url: '', serviceKey: '', bucket: ATTACHMENT_BUCKET, reason: 'Supabase service role not configured' };
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { enabled: false, url: '', serviceKey: '', bucket: ATTACHMENT_BUCKET, reason: 'SUPABASE_URL is not a valid URL' };
  }
  const localHost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1';
  if (parsed.protocol !== 'https:' && !localHost) {
    return {
      enabled: false,
      url,
      serviceKey: '',
      bucket: ATTACHMENT_BUCKET,
      reason: 'SUPABASE_URL must use https',
    };
  }
  return { enabled: true, url, serviceKey, bucket: ATTACHMENT_BUCKET, reason: '' };
}

export function storagePathForAttachment(attachmentId: string, safeName: string): string {
  return `${attachmentId}_${safeName}`;
}

export function isRemoteStoragePath(storagePath: string): boolean {
  return storagePath.startsWith(STORAGE_PATH_PREFIX);
}

export function objectPathFromStoragePath(storagePath: string): string {
  return storagePath.slice(STORAGE_PATH_PREFIX.length);
}

function objectUrl(config: ObjectStoreConfig, objectPath: string): string {
  const encoded = objectPath
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/');
  return `${config.url}/storage/v1/object/${encodeURIComponent(config.bucket)}/${encoded}`;
}

export async function putAttachmentObject(
  config: ObjectStoreConfig,
  objectPath: string,
  buffer: Buffer,
  mimeType: string
): Promise<void> {
  if (!config.enabled) throw new Error('Supabase Storage is not configured');
  const res = await fetch(objectUrl(config, objectPath), {
    method: 'POST',
    headers: {
      apikey: config.serviceKey,
      Authorization: `Bearer ${config.serviceKey}`,
      'Content-Type': mimeType || 'application/octet-stream',
      'x-upsert': 'true',
    },
    body: buffer as unknown as BodyInit,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Supabase Storage upload failed (${res.status}): ${text.slice(0, 200)}`);
  }
}

export async function getAttachmentObject(
  config: ObjectStoreConfig,
  objectPath: string
): Promise<Buffer | null> {
  if (!config.enabled) return null;
  const res = await fetch(objectUrl(config, objectPath), {
    headers: {
      apikey: config.serviceKey,
      Authorization: `Bearer ${config.serviceKey}`,
    },
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`Supabase Storage download failed (${res.status})`);
  }
  return Buffer.from(await res.arrayBuffer());
}

export async function deleteAttachmentObject(
  config: ObjectStoreConfig,
  objectPath: string
): Promise<void> {
  if (!config.enabled) return;
  await fetch(objectUrl(config, objectPath), {
    method: 'DELETE',
    headers: {
      apikey: config.serviceKey,
      Authorization: `Bearer ${config.serviceKey}`,
    },
  });
}
