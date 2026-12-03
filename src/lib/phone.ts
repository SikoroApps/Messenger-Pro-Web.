export interface CountryCode {
  iso: string;
  name: string;
  dial: string;
  formatHint: string;
  minDigits: number;
  maxDigits: number;
}

export const COUNTRY_CODES: CountryCode[] = [
  { iso: 'US', name: 'United States', dial: '+1', formatHint: '(555) 010-1001', minDigits: 10, maxDigits: 10 },
  { iso: 'CA', name: 'Canada', dial: '+1', formatHint: '(416) 555-0192', minDigits: 10, maxDigits: 10 },
  { iso: 'GB', name: 'United Kingdom', dial: '+44', formatHint: '7700 900103', minDigits: 10, maxDigits: 10 },
  { iso: 'DE', name: 'Germany', dial: '+49', formatHint: '151 23456789', minDigits: 10, maxDigits: 11 },
  { iso: 'FR', name: 'France', dial: '+33', formatHint: '6 12 34 56 78', minDigits: 9, maxDigits: 9 },
  { iso: 'IN', name: 'India', dial: '+91', formatHint: '98765 43210', minDigits: 10, maxDigits: 10 },
  { iso: 'JP', name: 'Japan', dial: '+81', formatHint: '90 1234 5678', minDigits: 10, maxDigits: 10 },
  { iso: 'AU', name: 'Australia', dial: '+61', formatHint: '412 345 678', minDigits: 9, maxDigits: 9 },
  { iso: 'BR', name: 'Brazil', dial: '+55', formatHint: '11 91234 5678', minDigits: 10, maxDigits: 11 },
  { iso: 'NG', name: 'Nigeria', dial: '+234', formatHint: '802 345 6789', minDigits: 10, maxDigits: 10 },
  { iso: 'ZA', name: 'South Africa', dial: '+27', formatHint: '82 123 4567', minDigits: 9, maxDigits: 9 },
  { iso: 'SG', name: 'Singapore', dial: '+65', formatHint: '8123 4567', minDigits: 8, maxDigits: 8 },
  { iso: 'AE', name: 'United Arab Emirates', dial: '+971', formatHint: '50 123 4567', minDigits: 9, maxDigits: 9 },
  { iso: 'MX', name: 'Mexico', dial: '+52', formatHint: '55 1234 5678', minDigits: 10, maxDigits: 10 },
  { iso: 'ES', name: 'Spain', dial: '+34', formatHint: '612 34 56 78', minDigits: 9, maxDigits: 9 },
  { iso: 'IT', name: 'Italy', dial: '+39', formatHint: '312 345 6789', minDigits: 9, maxDigits: 10 },
  { iso: 'KR', name: 'South Korea', dial: '+82', formatHint: '10 1234 5678', minDigits: 9, maxDigits: 10 },
  { iso: 'NL', name: 'Netherlands', dial: '+31', formatHint: '6 12345678', minDigits: 9, maxDigits: 9 },
  { iso: 'SE', name: 'Sweden', dial: '+46', formatHint: '70 123 45 67', minDigits: 9, maxDigits: 9 },
  { iso: 'CH', name: 'Switzerland', dial: '+41', formatHint: '79 123 45 67', minDigits: 9, maxDigits: 9 },
  { iso: 'PL', name: 'Poland', dial: '+48', formatHint: '512 345 678', minDigits: 9, maxDigits: 9 },
  { iso: 'KE', name: 'Kenya', dial: '+254', formatHint: '712 345678', minDigits: 9, maxDigits: 9 },
  { iso: 'GH', name: 'Ghana', dial: '+233', formatHint: '24 123 4567', minDigits: 9, maxDigits: 9 },
  { iso: 'UG', name: 'Uganda', dial: '+256', formatHint: '772 123456', minDigits: 9, maxDigits: 9 },
  { iso: 'TZ', name: 'Tanzania', dial: '+255', formatHint: '712 345678', minDigits: 9, maxDigits: 9 },
  { iso: 'RW', name: 'Rwanda', dial: '+250', formatHint: '788 123 456', minDigits: 9, maxDigits: 9 },
  { iso: 'ET', name: 'Ethiopia', dial: '+251', formatHint: '91 123 4567', minDigits: 9, maxDigits: 9 },
  { iso: 'CM', name: 'Cameroon', dial: '+237', formatHint: '671 23 45 67', minDigits: 9, maxDigits: 9 },
  { iso: 'SN', name: 'Senegal', dial: '+221', formatHint: '77 123 45 67', minDigits: 9, maxDigits: 9 },
  { iso: 'CI', name: 'Cote d’Ivoire', dial: '+225', formatHint: '01 23 45 67 89', minDigits: 10, maxDigits: 10 },
  { iso: 'ZM', name: 'Zambia', dial: '+260', formatHint: '97 1234567', minDigits: 9, maxDigits: 9 },
  { iso: 'ZW', name: 'Zimbabwe', dial: '+263', formatHint: '71 234 5678', minDigits: 9, maxDigits: 9 },
  { iso: 'BW', name: 'Botswana', dial: '+267', formatHint: '71 234 567', minDigits: 8, maxDigits: 8 },
  { iso: 'SZ', name: 'Eswatini', dial: '+268', formatHint: '7612 3456', minDigits: 8, maxDigits: 8 },
  { iso: 'EG', name: 'Egypt', dial: '+20', formatHint: '10 1234 5678', minDigits: 10, maxDigits: 10 },
  { iso: 'MA', name: 'Morocco', dial: '+212', formatHint: '612 345678', minDigits: 9, maxDigits: 9 },
];

export function stripNonDigits(input: string): string {
  return input.replace(/\D/g, '');
}

export function normalizePhoneE164(dialCode: string, nationalNumber: string): string {
  const cleanDial = '+' + stripNonDigits(dialCode);
  let digits = stripNonDigits(nationalNumber);
  if (digits.startsWith('0') && cleanDial !== '+39') {
    digits = digits.replace(/^0+/, '');
  }
  return `${cleanDial}${digits}`;
}

export function validatePhoneNumber(dialCode: string, nationalNumber: string): {
  valid: boolean;
  e164: string;
  error?: string;
} {
  const country = COUNTRY_CODES.find((c) => c.dial === dialCode);
  let digits = stripNonDigits(nationalNumber);
  if (digits.startsWith('0') && dialCode !== '+39') {
    digits = digits.replace(/^0+/, '');
  }
  if (!digits) {
    return { valid: false, e164: '', error: 'Phone number is required.' };
  }
  const min = country ? country.minDigits : 7;
  const max = country ? country.maxDigits : 15;
  if (digits.length < min || digits.length > max) {
    return {
      valid: false,
      e164: '',
      error: country
        ? `${country.name} numbers must be ${min === max ? min : `${min}-${max}`} digits.`
        : 'Enter a valid international phone number (7-15 digits).',
    };
  }
  const e164 = `${dialCode}${digits}`;
  if (!/^\+[1-9]\d{6,14}$/.test(e164)) {
    return { valid: false, e164: '', error: 'Invalid E.164 phone format.' };
  }
  return { valid: true, e164 };
}

export function formatPhoneDisplay(e164: string): string {
  if (!e164) return '';
  if (e164.startsWith('+1') && e164.length === 12) {
    return `+1 (${e164.slice(2, 5)}) ${e164.slice(5, 8)}-${e164.slice(8)}`;
  }
  if (e164.startsWith('+44') && e164.length >= 12) {
    return `+44 ${e164.slice(3, 7)} ${e164.slice(7)}`;
  }
  const match = e164.match(/^(\+\d{1,3})(\d+)$/);
  if (!match) return e164;
  return `${match[1]} ${match[2].replace(/(\d{3,4})(?=\d)/g, '$1 ')}`.trim();
}

export function maskPhoneDisplay(e164: string): string {
  if (e164.length < 7) return e164;
  return `${e164.slice(0, 4)} •••• ${e164.slice(-4)}`;
}

export interface ParsedLoginIdentifier {
  raw: string;
  usernameLower: string | null;
  phoneE164: string | null;
  phoneDigits: string | null;
  explicitPhone: boolean;
}

/**
 * Normalize a sign-in identifier without guessing a user's country.
 *
 * Usernames are case-insensitive and an optional leading "@" is ignored.
 * Phone numbers may use spaces, dots, parentheses, or hyphens, may be written
 * with a leading "+" or "00", or may be supplied as bare digits with the
 * country code already included.
 */
export function parseLoginIdentifier(input: string): ParsedLoginIdentifier {
  const raw = String(input ?? '').trim();
  const withoutLeadingAt = raw.replace(/^@+/, '');
  const compact = raw.replace(/[\s().-]/g, '');
  const usernameLower = withoutLeadingAt ? withoutLeadingAt.toLowerCase() : null;

  let phoneE164: string | null = null;
  let phoneDigits: string | null = null;
  let explicitPhone = false;

  if (/^\+\d{7,15}$/.test(compact)) {
    phoneE164 = compact;
    phoneDigits = compact.slice(1);
    explicitPhone = true;
  } else if (/^00\d{7,15}$/.test(compact)) {
    phoneE164 = `+${compact.slice(2)}`;
    phoneDigits = compact.slice(2);
    explicitPhone = true;
  } else if (/^[1-9]\d{6,14}$/.test(compact) && !/[a-z_]/i.test(raw)) {
    phoneE164 = `+${compact}`;
    phoneDigits = compact;
    explicitPhone = /[\s().-]/.test(raw);
  }

  // A digits-only value can legitimately be a username too. Keep both
  // interpretations so callers can try username first, then phone.
  const hasUsernameShape = Boolean(usernameLower && /^[a-z0-9_]+$/i.test(usernameLower));

  return {
    raw,
    usernameLower: hasUsernameShape ? usernameLower : null,
    phoneE164,
    phoneDigits,
    explicitPhone,
  };
}

export function validateUsername(username: string): { valid: boolean; normalized: string; error?: string } {
  const normalized = username.trim().toLowerCase().replace(/^@/, '');
  if (normalized.length < 3 || normalized.length > 24) {
    return { valid: false, normalized, error: 'Username must be 3 to 24 characters.' };
  }
  if (!/^[a-z0-9_]+$/.test(normalized)) {
    return { valid: false, normalized, error: 'Username may only contain letters, numbers, and underscores.' };
  }
  return { valid: true, normalized };
}

export function validatePasswordStrength(password: string): { valid: boolean; error?: string; score: number } {
  if (!password || password.length < 10) {
    return { valid: false, error: 'Password must be at least 10 characters long.', score: 1 };
  }
  const lower = /[a-z]/.test(password);
  const upper = /[A-Z]/.test(password);
  const digit = /\d/.test(password);
  const symbol = /[^A-Za-z0-9]/.test(password);
  const classes = [lower, upper, digit, symbol].filter(Boolean).length;
  if (classes < 3 && password.length < 14) {
    return {
      valid: false,
      error: 'Include at least 3 of: uppercase, lowercase, number, and symbol (or use a 14+ char passphrase).',
      score: 2,
    };
  }
  const common = ['password1234', '1234567890', 'qwerty123456', 'messengerpro'];
  if (common.includes(password.toLowerCase())) {
    return { valid: false, error: 'Choose a less predictable password.', score: 1 };
  }
  return { valid: true, score: classes === 4 && password.length >= 12 ? 4 : 3 };
}

export async function hashContactPhoneClient(e164: string): Promise<string> {
  const input = new TextEncoder().encode(`mp:contact:v1:${e164.trim()}`);
  const digest = await crypto.subtle.digest('SHA-256', input);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function extractNormalizedPhonesFromText(rawText: string, defaultDial = '+1'): string[] {
  const found = new Set<string>();
  const lines = rawText.split(/[\r\n,;]+/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Match TEL lines in vCard or raw phone strings
    const telCandidate = trimmed.startsWith('TEL') ? trimmed.split(':').slice(1).join(':') : trimmed;
    const cleaned = telCandidate.replace(/[^\d+]/g, '');
    if (cleaned.startsWith('+') && /^\+[1-9]\d{6,14}$/.test(cleaned)) {
      found.add(cleaned);
    } else if (/^\d{7,14}$/.test(cleaned.replace(/^0+/, ''))) {
      const normalized = `${defaultDial}${cleaned.replace(/^0+/, '')}`;
      if (/^\+[1-9]\d{6,14}$/.test(normalized)) {
        found.add(normalized);
      }
    }
  }
  return Array.from(found).slice(0, 200);
}
