import net from 'node:net';

export interface ScanResult {
  clean: boolean;
  engine: string;
  threat?: string;
}

const EXECUTABLE_MAGIC: Array<{ name: string; bytes: number[] }> = [
  { name: 'Windows PE executable (MZ)', bytes: [0x4d, 0x5a] },
  { name: 'Linux ELF binary', bytes: [0x7f, 0x45, 0x4c, 0x46] },
  { name: 'Mach-O 32-bit binary', bytes: [0xfe, 0xed, 0xfa, 0xce] },
  { name: 'Mach-O 64-bit binary', bytes: [0xfe, 0xed, 0xfa, 0xcf] },
  { name: 'Mach-O LE 32-bit binary', bytes: [0xce, 0xfa, 0xed, 0xfe] },
  { name: 'Mach-O LE 64-bit binary', bytes: [0xcf, 0xfa, 0xed, 0xfe] },
  { name: 'Mach-O Universal binary', bytes: [0xca, 0xfe, 0xba, 0xbe] },
];

export function detectDangerousPayload(buffer: Buffer, mimeType: string, filename: string): string | null {
  for (const sig of EXECUTABLE_MAGIC) {
    if (buffer.length >= sig.bytes.length && sig.bytes.every((b, idx) => buffer[idx] === b)) {
      return `Blocked: executable binary signature detected (${sig.name}).`;
    }
  }

  const lowerName = filename.toLowerCase();
  const lowerMime = mimeType.toLowerCase();
  const isMarkupLike =
    lowerMime.includes('svg') ||
    lowerMime.includes('html') ||
    lowerMime.includes('xml') ||
    lowerName.endsWith('.svg') ||
    lowerName.endsWith('.html') ||
    lowerName.endsWith('.htm') ||
    lowerName.endsWith('.xml');

  if (isMarkupLike) {
    const sample = buffer.subarray(0, 65536).toString('utf8');
    if (/<script[\s>]|on\w+\s*=|javascript:|<foreignObject[\s>]/i.test(sample)) {
      return 'Blocked: active script or XSS payload detected inside markup attachment.';
    }
  }

  return null;
}

async function scanWithClamdIfConfigured(buffer: Buffer): Promise<{ ok: boolean; threat?: string } | null> {
  const host = process.env.CLAMAV_HOST?.trim();
  const port = Number(process.env.CLAMAV_PORT || 3310);
  if (!host) return null;

  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let response = '';
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(null);
    }, 3000);

    socket.on('connect', () => {
      socket.write('zINSTREAM\0');
      const lenBuf = Buffer.alloc(4);
      lenBuf.writeUInt32BE(buffer.length, 0);
      socket.write(lenBuf);
      socket.write(buffer);
      const endBuf = Buffer.alloc(4);
      endBuf.writeUInt32BE(0, 0);
      socket.write(endBuf);
    });

    socket.on('data', (chunk) => {
      response += chunk.toString('utf8');
    });

    socket.on('end', () => {
      clearTimeout(timer);
      if (response.includes('FOUND')) {
        resolve({ ok: false, threat: response.trim() });
      } else {
        resolve({ ok: true });
      }
    });

    socket.on('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
  });
}

export async function scanAttachmentBuffer(params: {
  buffer: Buffer;
  mimeType: string;
  filename: string;
  sha256: string;
  isQuarantinedHash: (sha256: string) => string | null;
}): Promise<ScanResult> {
  const quarantineReason = params.isQuarantinedHash(params.sha256);
  if (quarantineReason) {
    return {
      clean: false,
      engine: 'quarantine_hash_index',
      threat: `Blocked: attachment matches quarantined signature (${quarantineReason}).`,
    };
  }

  const staticThreat = detectDangerousPayload(params.buffer, params.mimeType, params.filename);
  if (staticThreat) {
    return {
      clean: false,
      engine: 'magic_byte_and_markup_scanner',
      threat: staticThreat,
    };
  }

  const clamd = await scanWithClamdIfConfigured(params.buffer);
  if (clamd && !clamd.ok) {
    return {
      clean: false,
      engine: 'clamav_instream',
      threat: clamd.threat || 'Blocked by ClamAV malware engine.',
    };
  }

  return {
    clean: true,
    engine: clamd ? 'clamav_instream+builtin' : 'builtin_magic_xss_sha256',
  };
}
