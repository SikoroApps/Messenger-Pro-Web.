import crypto from 'node:crypto';
import dgram from 'node:dgram';
import net from 'node:net';
import tls from 'node:tls';

export interface IceServerEntry {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface IceConfiguration {
  iceServers: IceServerEntry[];
  turnConfigured: boolean;
  mode: 'stun-only' | 'stun+turn';
}

export interface TurnEndpointProbe {
  scheme: 'turn' | 'turns';
  transport: 'udp' | 'tcp' | 'tls';
  port: number;
  reachable: boolean;
  turnResponding: boolean;
  authenticated: boolean;
  latencyMs: number | null;
  responseCode?: string;
  error?: string;
}

export interface TurnRelayProbeResult {
  configured: boolean;
  reachable: boolean;
  turnResponding: boolean;
  authenticated: boolean;
  latencyMs: number | null;
  endpointsTested: number;
  endpoints: TurnEndpointProbe[];
  error?: string;
}

const DEFAULT_STUN_URLS = [
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302',
];

const PLACEHOLDER_RE = /^(MY_|YOUR_|CHANGE_ME|REPLACE_|EXAMPLE_|<.*>)/i;
const TURN_URI_RE = /^turns?:(\[[0-9a-fA-F:]+\]|[a-zA-Z0-9.-]+)(:\d{1,5})?(\?transport=(udp|tcp|tls))?$/i;

function isValidSecretValue(val: string | undefined): val is string {
  if (!val) return false;
  const trimmed = val.trim();
  if (!trimmed) return false;
  return !PLACEHOLDER_RE.test(trimmed);
}

export function parseValidTurnUrls(rawUrl: string | undefined): string[] {
  if (!isValidSecretValue(rawUrl)) return [];
  const candidates = rawUrl
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

  const valid: string[] = [];
  for (const candidate of candidates) {
    if (!TURN_URI_RE.test(candidate)) continue;
    const portMatch = candidate.match(/:(\d{1,5})(?:\?|$)/);
    if (portMatch) {
      const port = Number(portMatch[1]);
      if (port < 1 || port > 65535) continue;
    }
    valid.push(candidate);
  }
  return valid;
}

export function buildIceConfiguration(env: Record<string, string | undefined>): IceConfiguration {
  const iceServers: IceServerEntry[] = [{ urls: [...DEFAULT_STUN_URLS] }];

  const turnUrls = parseValidTurnUrls(env.TURN_SERVER_URL);
  const usernameValid = isValidSecretValue(env.TURN_USERNAME);
  const credentialValid = isValidSecretValue(env.TURN_CREDENTIAL);

  if (turnUrls.length > 0 && usernameValid && credentialValid) {
    iceServers.push({
      urls: turnUrls.length === 1 ? turnUrls[0] : turnUrls,
      username: env.TURN_USERNAME!.trim(),
      credential: env.TURN_CREDENTIAL!.trim(),
    });
    return {
      iceServers,
      turnConfigured: true,
      mode: 'stun+turn',
    };
  }

  return {
    iceServers,
    turnConfigured: false,
    mode: 'stun-only',
  };
}

export function getSanitizedIceStatus(env: Record<string, string | undefined>): {
  turnConfigured: boolean;
  mode: 'stun-only' | 'stun+turn';
} {
  const cfg = buildIceConfiguration(env);
  return {
    turnConfigured: cfg.turnConfigured,
    mode: cfg.mode,
  };
}

export function parseTurnEndpoint(uri: string): {
  scheme: 'turn' | 'turns';
  host: string;
  port: number;
  transport: 'udp' | 'tcp' | 'tls';
} | null {
  const m = uri.trim().match(/^(turns?):(\[[0-9a-fA-F:]+\]|[a-zA-Z0-9.-]+)(?::(\d{1,5}))?(?:\?transport=(udp|tcp|tls))?$/i);
  if (!m) return null;
  const scheme = m[1].toLowerCase() as 'turn' | 'turns';
  const host = m[2].replace(/^\[|\]$/g, '');
  const transportParam = m[4]?.toLowerCase() as 'udp' | 'tcp' | 'tls' | undefined;
  const transport: 'udp' | 'tcp' | 'tls' =
    transportParam || (scheme === 'turns' ? 'tls' : 'udp');
  const port = m[3] ? Number(m[3]) : scheme === 'turns' ? 5349 : 3478;
  return { scheme, host, port, transport };
}

export function buildTurnAllocateProbePacket(): { packet: Buffer; txId: Buffer } {
  // RFC 5766 Allocate Request (0x0003) with REQUESTED-TRANSPORT (0x0019 -> UDP 17)
  const txId = crypto.randomBytes(12);
  const packet = Buffer.alloc(28);
  packet.writeUInt16BE(0x0003, 0); // Allocate Request
  packet.writeUInt16BE(8, 2); // Length of attributes
  packet.writeUInt32BE(0x2112a442, 4); // STUN Magic Cookie
  txId.copy(packet, 8);
  packet.writeUInt16BE(0x0019, 20); // REQUESTED-TRANSPORT
  packet.writeUInt16BE(4, 22); // Attribute length
  packet[24] = 17; // UDP protocol number
  return { packet, txId };
}

function encodeStunAttr(type: number, value: Buffer): Buffer {
  const padLen = (4 - (value.length % 4)) % 4;
  const attr = Buffer.alloc(4 + value.length + padLen);
  attr.writeUInt16BE(type, 0);
  attr.writeUInt16BE(value.length, 2);
  value.copy(attr, 4);
  return attr;
}

function parseStunAttributes(buf: Buffer): { realm?: string; nonce?: string; errorCode?: number; errorReason?: string } {
  const msgLen = buf.readUInt16BE(2);
  const end = Math.min(buf.length, 20 + msgLen);
  let offset = 20;
  let realm: string | undefined;
  let nonce: string | undefined;
  let errorCode: number | undefined;
  let errorReason: string | undefined;
  while (offset + 4 <= end) {
    const attrType = buf.readUInt16BE(offset);
    const attrLen = buf.readUInt16BE(offset + 2);
    const valStart = offset + 4;
    if (valStart + attrLen > end) break;
    const val = buf.subarray(valStart, valStart + attrLen);
    if (attrType === 0x0014) realm = val.toString('utf8');
    else if (attrType === 0x0015) nonce = val.toString('utf8');
    else if (attrType === 0x0009 && attrLen >= 4) {
      errorCode = (val[2] & 0x07) * 100 + val[3];
      if (attrLen > 4) errorReason = val.subarray(4).toString('utf8');
    }
    offset += 4 + ((attrLen + 3) & ~3);
  }
  return { realm, nonce, errorCode, errorReason };
}

export function buildAuthenticatedTurnAllocatePacket(params: {
  username: string;
  credential: string;
  realm: string;
  nonce: string;
}): { packet: Buffer; txId: Buffer } {
  const txId = crypto.randomBytes(12);
  const reqTransport = encodeStunAttr(0x0019, Buffer.from([17, 0, 0, 0]));
  const userAttr = encodeStunAttr(0x0006, Buffer.from(params.username, 'utf8'));
  const realmAttr = encodeStunAttr(0x0014, Buffer.from(params.realm, 'utf8'));
  const nonceAttr = encodeStunAttr(0x0015, Buffer.from(params.nonce, 'utf8'));
  const attrs = Buffer.concat([reqTransport, userAttr, realmAttr, nonceAttr]);

  const headerForHmac = Buffer.alloc(20);
  headerForHmac.writeUInt16BE(0x0003, 0);
  headerForHmac.writeUInt16BE(attrs.length + 24, 2); // include MESSAGE-INTEGRITY (4 + 20)
  headerForHmac.writeUInt32BE(0x2112a442, 4);
  txId.copy(headerForHmac, 8);

  const preIntegrity = Buffer.concat([headerForHmac, attrs]);
  const key = crypto
    .createHash('md5')
    .update(`${params.username}:${params.realm}:${params.credential}`, 'utf8')
    .digest();
  const hmac = crypto.createHmac('sha1', key).update(preIntegrity).digest();
  const integrityAttr = encodeStunAttr(0x0008, hmac);
  return { packet: Buffer.concat([preIntegrity, integrityAttr]), txId };
}

function isMatchingStunResponse(buf: Buffer, txId: Buffer): { valid: boolean; msgType?: number; msgTypeHex?: string } {
  if (buf.length < 20) return { valid: false };
  if (buf.readUInt32BE(4) !== 0x2112a442) return { valid: false };
  if (!buf.subarray(8, 20).equals(txId)) return { valid: false };
  const msgType = buf.readUInt16BE(0);
  return { valid: true, msgType, msgTypeHex: `0x${msgType.toString(16).padStart(4, '0')}` };
}

async function probeSingleTurnEndpoint(
  uri: string,
  creds: { username: string; credential: string }
): Promise<TurnEndpointProbe> {
  const parsed = parseTurnEndpoint(uri);
  if (!parsed) {
    return {
      scheme: 'turn',
      transport: 'udp',
      port: 3478,
      reachable: false,
      turnResponding: false,
      authenticated: false,
      latencyMs: null,
      error: 'Invalid TURN URI format',
    };
  }

  const started = Date.now();
  const initial = buildTurnAllocateProbePacket();
  let activeTxId = initial.txId;
  let stage: 'challenge' | 'auth' = 'challenge';

  if (parsed.transport === 'udp') {
    return new Promise((resolve) => {
      const sockType = net.isIPv6(parsed.host) ? 'udp6' : 'udp4';
      const socket = dgram.createSocket(sockType);
      let settled = false;
      const done = (result: TurnEndpointProbe) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { socket.close(); } catch { /* ignore */ }
        resolve(result);
      };

      const timer = setTimeout(() => {
        done({
          scheme: parsed.scheme,
          transport: 'udp',
          port: parsed.port,
          reachable: false,
          turnResponding: false,
          authenticated: false,
          latencyMs: Date.now() - started,
          error: 'UDP TURN probe timed out',
        });
      }, 4500);

      socket.on('message', (msg) => {
        const check = isMatchingStunResponse(msg, activeTxId);
        if (!check.valid) return;

        if (stage === 'challenge' && check.msgType === 0x0113) {
          const attrs = parseStunAttributes(msg);
          if (attrs.realm && attrs.nonce) {
            stage = 'auth';
            const authReq = buildAuthenticatedTurnAllocatePacket({
              username: creds.username,
              credential: creds.credential,
              realm: attrs.realm,
              nonce: attrs.nonce,
            });
            activeTxId = authReq.txId;
            socket.send(authReq.packet, parsed.port, parsed.host);
            return;
          }
        }

        const isAuthSuccess = check.msgType === 0x0103;
        const respAttrs = !isAuthSuccess ? parseStunAttributes(msg) : {};
        done({
          scheme: parsed.scheme,
          transport: 'udp',
          port: parsed.port,
          reachable: true,
          turnResponding: true,
          authenticated: isAuthSuccess,
          latencyMs: Date.now() - started,
          responseCode: check.msgTypeHex,
          ...(!isAuthSuccess && stage === 'auth'
            ? {
                error: `TURN authentication rejected${respAttrs.errorCode ? ` (STUN ${respAttrs.errorCode}${respAttrs.errorReason ? `: ${respAttrs.errorReason}` : ''})` : ''}`,
              }
            : {}),
        });
      });

      socket.on('error', (err) => {
        done({
          scheme: parsed.scheme,
          transport: 'udp',
          port: parsed.port,
          reachable: false,
          turnResponding: false,
          authenticated: false,
          latencyMs: Date.now() - started,
          error: err.message,
        });
      });

      socket.send(initial.packet, parsed.port, parsed.host);
    });
  }

  return new Promise((resolve) => {
    let settled = false;
    let buffer = Buffer.alloc(0);
    const socket =
      parsed.transport === 'tls' || parsed.scheme === 'turns'
        ? tls.connect({ host: parsed.host, port: parsed.port, servername: net.isIP(parsed.host) ? undefined : parsed.host })
        : net.createConnection({ host: parsed.host, port: parsed.port });

    const done = (result: TurnEndpointProbe) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch { /* ignore */ }
      resolve(result);
    };

    const timer = setTimeout(() => {
      done({
        scheme: parsed.scheme,
        transport: parsed.transport,
        port: parsed.port,
        reachable: socket.writable,
        turnResponding: false,
        authenticated: false,
        latencyMs: Date.now() - started,
        error: 'TCP/TLS TURN response timed out',
      });
    }, 4500);

    const onReady = () => {
      socket.write(initial.packet);
    };
    socket.on(parsed.transport === 'tls' || parsed.scheme === 'turns' ? 'secureConnect' : 'connect', onReady);

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, Buffer.from(chunk)]);
      const check = isMatchingStunResponse(buffer, activeTxId);
      if (!check.valid) return;

      if (stage === 'challenge' && check.msgType === 0x0113) {
        const attrs = parseStunAttributes(buffer);
        if (attrs.realm && attrs.nonce) {
          stage = 'auth';
          buffer = Buffer.alloc(0);
          const authReq = buildAuthenticatedTurnAllocatePacket({
            username: creds.username,
            credential: creds.credential,
            realm: attrs.realm,
            nonce: attrs.nonce,
          });
          activeTxId = authReq.txId;
          socket.write(authReq.packet);
          return;
        }
      }

      const isAuthSuccess = check.msgType === 0x0103;
      done({
        scheme: parsed.scheme,
        transport: parsed.transport,
        port: parsed.port,
        reachable: true,
        turnResponding: true,
        authenticated: isAuthSuccess,
        latencyMs: Date.now() - started,
        responseCode: check.msgTypeHex,
        ...(!isAuthSuccess && stage === 'auth' ? { error: 'TURN authentication rejected' } : {}),
      });
    });

    socket.on('error', (err) => {
      done({
        scheme: parsed.scheme,
        transport: parsed.transport,
        port: parsed.port,
        reachable: false,
        turnResponding: false,
        authenticated: false,
        latencyMs: Date.now() - started,
        error: err.message,
      });
    });
  });
}

export async function probeTurnRelay(env: Record<string, string | undefined>): Promise<TurnRelayProbeResult> {
  const cfg = buildIceConfiguration(env);
  const urls = parseValidTurnUrls(env.TURN_SERVER_URL);

  if (!cfg.turnConfigured || urls.length === 0) {
    return {
      configured: false,
      reachable: false,
      turnResponding: false,
      authenticated: false,
      latencyMs: null,
      endpointsTested: 0,
      endpoints: [],
      error: 'TURN_SERVER_URL, TURN_USERNAME, or TURN_CREDENTIAL not configured',
    };
  }

  const creds = {
    username: env.TURN_USERNAME!.trim(),
    credential: env.TURN_CREDENTIAL!.trim(),
  };
  const endpoints = await Promise.all(urls.slice(0, 4).map((u) => probeSingleTurnEndpoint(u, creds)));
  const responding = endpoints.filter((e) => e.turnResponding);
  const authenticated = endpoints.some((e) => e.authenticated);
  const reachable = endpoints.some((e) => e.reachable);
  const fastest = responding.length > 0
    ? Math.min(...responding.map((e) => e.latencyMs ?? 9999))
    : endpoints[0]?.latencyMs ?? null;

  return {
    configured: true,
    reachable,
    turnResponding: responding.length > 0,
    authenticated,
    latencyMs: fastest,
    endpointsTested: endpoints.length,
    endpoints,
    ...(responding.length === 0 ? { error: endpoints.map((e) => e.error).filter(Boolean).join('; ') || 'No TURN response' } : {}),
  };
}

