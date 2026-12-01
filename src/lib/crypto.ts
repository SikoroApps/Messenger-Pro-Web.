export interface FormattedSegment {
  type: 'text' | 'bold' | 'italic' | 'underline' | 'strike' | 'code' | 'link' | 'mention' | 'hashtag';
  value: string;
}

export function parseMessageFormatting(input: string): FormattedSegment[] {
  if (!input) return [];
  const tokenRegex = /(\*\*[^*]+\*\*|\*[^*]+\*|__[^_]+__|~~[^~]+~~|`[^`]+`|https?:\/\/[^\s<]+|@[a-zA-Z0-9_]{3,24}|#[a-zA-Z0-9_]{2,32})/g;
  const segments: FormattedSegment[] = [];
  let lastIndex = 0;

  for (const match of input.matchAll(tokenRegex)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      segments.push({ type: 'text', value: input.slice(lastIndex, idx) });
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      segments.push({ type: 'bold', value: token.slice(2, -2) });
    } else if (token.startsWith('*') && token.endsWith('*')) {
      segments.push({ type: 'italic', value: token.slice(1, -1) });
    } else if (token.startsWith('__') && token.endsWith('__')) {
      segments.push({ type: 'underline', value: token.slice(2, -2) });
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      segments.push({ type: 'strike', value: token.slice(2, -2) });
    } else if (token.startsWith('`') && token.endsWith('`')) {
      segments.push({ type: 'code', value: token.slice(1, -1) });
    } else if (token.startsWith('http://') || token.startsWith('https://')) {
      segments.push({ type: 'link', value: token });
    } else if (token.startsWith('@')) {
      segments.push({ type: 'mention', value: token });
    } else if (token.startsWith('#')) {
      segments.push({ type: 'hashtag', value: token });
    }
    lastIndex = idx + token.length;
  }

  if (lastIndex < input.length) {
    segments.push({ type: 'text', value: input.slice(lastIndex) });
  }
  return segments;
}

export function extractHashtags(input: string): string[] {
  const matches = input.match(/#[a-zA-Z0-9_]{2,32}/g) ?? [];
  return Array.from(new Set(matches.map((tag) => tag.toLowerCase())));
}

export function extractUrls(input: string): string[] {
  const matches = input.match(/https?:\/\/[^\s<]+/g) ?? [];
  return Array.from(new Set(matches));
}

export function isSuspiciousUrl(rawUrl: string): { suspicious: boolean; reason?: string } {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { suspicious: true, reason: 'Unsupported protocol scheme' };
    }
    const host = parsed.hostname.toLowerCase();
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
      return { suspicious: true, reason: 'Direct IP address link' };
    }
    if (host.includes('xn--')) {
      return { suspicious: true, reason: 'Punycode internationalized domain' };
    }
    return { suspicious: false };
  } catch {
    return { suspicious: true, reason: 'Malformed URL' };
  }
}

export function computeSafetyNumber(keyA: string, keyB: string): string {
  const pair = [keyA, keyB].sort().join(':');
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < pair.length; i++) {
    const c = pair.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = (Math.imul(h2 ^ c, 0x85ebca6b) + i) >>> 0;
  }
  const blocks: string[] = [];
  for (let b = 0; b < 6; b++) {
    const mixed = ((h1 >>> (b * 3)) ^ Math.imul(h2 + b * 7919, 0x27d4eb2d)) >>> 0;
    blocks.push(String(mixed % 100000).padStart(5, '0'));
  }
  return blocks.join(' ');
}

export function calculateSecurityScore(params: {
  totpEnabled: boolean;
  appLockEnabled: boolean;
  trustedDevicesCount: number;
  privacyStrictness: 'everyone' | 'contacts' | 'nobody';
  e2eeVerified: boolean;
}): { score: number; tier: 'Strong' | 'Moderate' | 'Needs Attention'; recommendations: string[] } {
  let score = 35;
  const recommendations: string[] = [];

  if (params.totpEnabled) {
    score += 25;
  } else {
    recommendations.push('Enable TOTP two-factor authentication');
  }

  if (params.appLockEnabled) {
    score += 15;
  } else {
    recommendations.push('Enable App Lock PIN protection');
  }

  if (params.e2eeVerified) {
    score += 15;
  } else {
    recommendations.push('Verify end-to-end safety numbers with key contacts');
  }

  if (params.privacyStrictness !== 'everyone') {
    score += 10;
  } else {
    recommendations.push('Restrict Last Seen & Profile Photo visibility to Contacts');
  }

  if (params.trustedDevicesCount > 4) {
    score -= 5;
    recommendations.push('Review active device sessions');
  }

  const bounded = Math.max(0, Math.min(100, score));
  const tier = bounded >= 80 ? 'Strong' : bounded >= 55 ? 'Moderate' : 'Needs Attention';
  return { score: bounded, tier, recommendations };
}

async function deriveAesKeyFromSafetyPair(keyA: string, keyB: string): Promise<CryptoKey> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('Web Crypto API unavailable');
  const material = new TextEncoder().encode([keyA, keyB].sort().join('::messenger-pro-e2ee-v1::'));
  const digest = await subtle.digest('SHA-256', material);
  return subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptE2eeMessage(plaintext: string, keyA: string, keyB: string): Promise<string> {
  const aesKey = await deriveAesKeyFromSafetyPair(keyA, keyB);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const cipherBuf = await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, encoded);
  const ivB64 = btoa(String.fromCharCode(...iv));
  const ctBytes = new Uint8Array(cipherBuf);
  let bin = '';
  for (let i = 0; i < ctBytes.length; i++) bin += String.fromCharCode(ctBytes[i]);
  return `[E2EE:AES-GCM:v1]${ivB64}.${btoa(bin)}`;
}

export async function decryptE2eeMessage(envelope: string, keyA: string, keyB: string): Promise<string> {
  const prefix = '[E2EE:AES-GCM:v1]';
  if (!envelope.startsWith(prefix)) return envelope;
  const payload = envelope.slice(prefix.length);
  const [ivB64, ctB64] = payload.split('.');
  if (!ivB64 || !ctB64) throw new Error('Malformed encrypted envelope');
  const iv = Uint8Array.from(atob(ivB64), (c) => c.charCodeAt(0));
  const ct = Uint8Array.from(atob(ctB64), (c) => c.charCodeAt(0));
  const aesKey = await deriveAesKeyFromSafetyPair(keyA, keyB);
  const plainBuf = await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, ct);
  return new TextDecoder().decode(plainBuf);
}

export function classifyCallQuality(rttMs: number, packetLossPct: number): {
  grade: 'Excellent' | 'Good' | 'Fair' | 'Poor';
  bars: 1 | 2 | 3 | 4;
} {
  if (rttMs <= 80 && packetLossPct <= 1) return { grade: 'Excellent', bars: 4 };
  if (rttMs <= 160 && packetLossPct <= 3) return { grade: 'Good', bars: 3 };
  if (rttMs <= 300 && packetLossPct <= 7) return { grade: 'Fair', bars: 2 };
  return { grade: 'Poor', bars: 1 };
}

export function generateCalendarIcs(event: {
  id: string;
  title: string;
  description?: string;
  starts_at: string;
  meeting_link?: string;
}): string {
  const dt = new Date(event.starts_at);
  const pad = (n: number) => String(n).padStart(2, '0');
  const formatUtc = (d: Date) =>
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
  const endDt = new Date(dt.getTime() + 30 * 60_000);
  const escapeIcs = (s: string) => s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Messenger Pro//Productivity Calendar//EN',
    'BEGIN:VEVENT',
    `UID:${event.id}@messenger.pro`,
    `DTSTAMP:${formatUtc(new Date())}`,
    `DTSTART:${formatUtc(dt)}`,
    `DTEND:${formatUtc(endDt)}`,
    `SUMMARY:${escapeIcs(event.title)}`,
    `DESCRIPTION:${escapeIcs(event.description || '')}${event.meeting_link ? `\\nJoin: ${escapeIcs(event.meeting_link)}` : ''}`,
    ...(event.meeting_link ? [`URL:${event.meeting_link}`] : []),
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

export function formatRegistryCsv(
  entries: Array<{ id: string; phase: number; phaseName: string; title: string; status: string; platformScope: string; evidence: string }>
): string {
  const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const header = ['ID', 'Phase', 'Phase Name', 'Title', 'Status', 'Platform Scope', 'Evidence'].join(',');
  const rows = entries.map((e) =>
    [esc(e.id), esc(e.phase), esc(e.phaseName), esc(e.title), esc(e.status), esc(e.platformScope), esc(e.evidence)].join(',')
  );
  return [header, ...rows].join('\n');
}

