import path from 'pathe';
import { normalizeStorageKey } from './videoQuality';
import { isSupportedServeKey } from './uploadSafety';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  '0.0.0.0',
  '127.0.0.1',
  '::1',
  '[::1]',
  'metadata.google.internal',
  'metadata',
  '169.254.169.254',
]);

function isPrivateIpv4Tuple(nums: number[]): boolean {
  if (nums.length !== 4 || nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = nums;
  if (a === undefined || b === undefined) return true;
  if (a === 0 || a === 10 || a === 127) return true; // Current/RFC1918/Loopback
  if (a === 169 && b === 254) return true; // Link-local / Cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 192 && b === 0) return true; // IETF protocol / TEST-NET-1
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
  if (a >= 224) return true; // Multicast & Reserved
  return false;
}

function parseObfuscatedIpv4(host: string): number[] | null {
  // Single integer IP (e.g. 2130706433 or 0x7f000001)
  if (/^(0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(host)) {
    const num = host.toLowerCase().startsWith('0x')
      ? Number.parseInt(host.slice(2), 16)
      : host.startsWith('0') && host.length > 1
      ? Number.parseInt(host, 8)
      : Number.parseInt(host, 10);
    if (Number.isFinite(num) && num >= 0 && num <= 0xffffffff) {
      return [(num >>> 24) & 0xff, (num >>> 16) & 0xff, (num >>> 8) & 0xff, num & 0xff];
    }
    return [0, 0, 0, 0];
  }

  // Multi-part IPv4 (handles decimal, hex, octal, 2/3/4 part shorthands)
  const parts = host.split('.');
  if (parts.length >= 2 && parts.length <= 4 && parts.every((p) => /^(0x[0-9a-f]+|0[0-7]*|\d+)$/i.test(p))) {
    const vals = parts.map((p) => {
      if (p.toLowerCase().startsWith('0x')) return Number.parseInt(p.slice(2), 16);
      if (p.startsWith('0') && p.length > 1) return Number.parseInt(p, 8);
      return Number.parseInt(p, 10);
    });
    if (vals.some((v) => !Number.isFinite(v) || v < 0)) return [0, 0, 0, 0];
    if (parts.length === 4) return vals;
    if (parts.length === 2) {
      const a = vals[0];
      const last = vals[1];
      if (a === undefined || last === undefined) return [0, 0, 0, 0];
      return [a, (last >>> 16) & 0xff, (last >>> 8) & 0xff, last & 0xff];
    }
    if (parts.length === 3) {
      const a = vals[0];
      const b = vals[1];
      const last = vals[2];
      if (a === undefined || b === undefined || last === undefined) return [0, 0, 0, 0];
      return [a, b, (last >>> 8) & 0xff, last & 0xff];
    }
  }

  return null;
}

export function isPrivateOrLoopbackIp(hostname: string): boolean {
  const clean = (hostname.replace(/^\[|\]$/g, '').split('%')[0] ?? '').trim().toLowerCase();
  if (!clean) return true;
  if (BLOCKED_HOSTNAMES.has(clean)) return true;
  if (
    clean.endsWith('.local') ||
    clean.endsWith('.internal') ||
    clean.endsWith('.localhost') ||
    clean.endsWith('.arpa')
  ) {
    return true;
  }

  // IPv6 checks
  if (clean.includes(':')) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('ff')) {
      return true;
    }
    if (clean.startsWith('64:ff9b::') || clean.startsWith('100::')) {
      return true;
    }
    if (clean.startsWith('::ffff:')) {
      const mapped = clean.slice('::ffff:'.length);
      if (mapped.includes('.')) {
        return isPrivateOrLoopbackIp(mapped);
      }
      const hexParts = mapped.split(':').filter(Boolean);
      const p0 = hexParts[0];
      const p1 = hexParts[1];
      if (hexParts.length === 2 && p0 && p1) {
        const hi = Number.parseInt(p0, 16);
        const lo = Number.parseInt(p1, 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          return isPrivateIpv4Tuple([(hi >>> 8) & 0xff, hi & 0xff, (lo >>> 8) & 0xff, lo & 0xff]);
        }
      }
      return true;
    }
    return false;
  }

  const ipv4 = parseObfuscatedIpv4(clean);
  if (ipv4) {
    return isPrivateIpv4Tuple(ipv4);
  }

  return false;
}

export function validateRemoteMediaUrl(rawInput: unknown):
  | { ok: true; url: string; filename: string; mimeType: string; isHls: boolean }
  | { ok: false; error: string } {
  if (typeof rawInput !== 'string') {
    return { ok: false, error: 'Please provide a valid media URL.' };
  }
  let candidate = rawInput.trim();
  if (!candidate) {
    return { ok: false, error: 'Media URL cannot be empty.' };
  }

  if (candidate.startsWith('//')) {
    return { ok: false, error: 'Protocol-relative URLs are not allowed.' };
  }

  // Auto-add https:// if user entered a domain/path without scheme (avoid breaking explicit schemes like javascript:/data:)
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate)) {
    if (/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(:\d+)?(\/|$|\?|#)/.test(candidate)) {
      candidate = `https://${candidate}`;
    } else {
      return { ok: false, error: 'URL must start with https:// or http://' };
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: 'Invalid URL format.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only http:// and https:// URLs are allowed.' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URLs with embedded credentials are not allowed.' };
  }

  if (isPrivateOrLoopbackIp(parsed.hostname)) {
    return { ok: false, error: 'Private, loopback, or local network URLs are not allowed.' };
  }

  const pathname = parsed.pathname || '';
  let decodedBase = '';
  try {
    const rawBase = path.posix.basename(pathname);
    decodedBase = rawBase ? decodeURIComponent(rawBase).replace(/[^a-zA-Z0-9._-]/g, '_') : '';
  } catch {
    decodedBase = '';
  }
  const ext = path.posix.extname(decodedBase).toLowerCase();
  const isHls = ext === '.m3u8' || parsed.pathname.toLowerCase().includes('.m3u8');

  let mimeType = 'video/mp4';
  if (isHls) mimeType = 'application/vnd.apple.mpegurl';
  else if (ext === '.webm') mimeType = 'video/webm';
  else if (ext === '.mov') mimeType = 'video/quicktime';
  else if (ext === '.mkv') mimeType = 'video/x-matroska';
  else if (ext === '.avi') mimeType = 'video/x-msvideo';
  else if (ext === '.ogv') mimeType = 'video/ogg';

  const filename = decodedBase && ext ? decodedBase : `imported_video${isHls ? '.m3u8' : '.mp4'}`;

  return {
    ok: true,
    url: parsed.toString(),
    filename,
    mimeType,
    isHls,
  };
}

export function validateSafeAssetUrl(rawInput: unknown):
  | { ok: true; url: string }
  | { ok: false; error: string } {
  if (typeof rawInput !== 'string') {
    return { ok: false, error: 'Asset URL must be a string.' };
  }
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: 'Asset URL cannot be empty.' };
  }
  if (trimmed.startsWith('/uploads/')) {
    const afterPrefix = trimmed.slice('/uploads/'.length);
    const withoutQuery = ((afterPrefix.split('?')[0] ?? '').split('#')[0] ?? '');
    let decoded = withoutQuery;
    try {
      decoded = decodeURIComponent(withoutQuery);
    } catch {
      return { ok: false, error: 'Malformed local asset URL.' };
    }
    const safeKey = normalizeStorageKey(decoded);
    if (!safeKey || !isSupportedServeKey(safeKey)) {
      return { ok: false, error: 'Invalid local asset path.' };
    }
    return { ok: true, url: trimmed };
  }
  const remote = validateRemoteMediaUrl(trimmed);
  if (!remote.ok) {
    return { ok: false, error: remote.error };
  }
  return { ok: true, url: remote.url };
}

export async function resolveAndValidateRemoteUrl(
  rawInput: unknown,
  lookupFn?: (hostname: string, opts: { all: true }) => Promise<Array<{ address: string }>>
): Promise<
  | { ok: true; url: string; filename: string; mimeType: string; isHls: boolean }
  | { ok: false; error: string }
> {
  const checked = validateRemoteMediaUrl(rawInput);
  if (!checked.ok) return checked;

  const parsed = new URL(checked.url);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');

  // If literal IP already validated by validateRemoteMediaUrl, skip DNS lookup
  if (parseObfuscatedIpv4(host) || host.includes(':')) {
    return checked;
  }

  let lookup = lookupFn;
  if (!lookup) {
    try {
      const dns = await import('node:dns/promises');
      lookup = (h, opts) => dns.lookup(h, opts);
    } catch {
      return { ok: false, error: 'DNS resolution is unavailable in this environment.' };
    }
  }

  try {
    const addresses = await lookup(host, { all: true });
    if (!Array.isArray(addresses) || addresses.length === 0) {
      return { ok: false, error: 'Hostname did not resolve to any IP address.' };
    }
    for (const entry of addresses) {
      if (!entry?.address || isPrivateOrLoopbackIp(entry.address)) {
        return { ok: false, error: 'Resolved IP address belongs to a private or loopback network.' };
      }
    }
  } catch {
    return { ok: false, error: 'Failed to resolve remote hostname safely.' };
  }

  return checked;
}
