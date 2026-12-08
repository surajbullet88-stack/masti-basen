import path from 'pathe';

export const MAX_UPLOAD_FILE_BYTES = 100 * 1024 * 1024 * 1024; // 100 GB per file (effectively unlimited)
export const MAX_UPLOAD_FILES = 10;
export const MAX_HLS_SEGMENT_BYTES = 16 * 1024 * 1024; // 16 MB per HLS segment
export const MAX_HLS_PLAYLIST_BYTES = 512 * 1024; // 512 KB per HLS playlist
export const MAX_HLS_SEGMENTS_COUNT = 20_000; // supports 11+ hours at 2s segments
export const MAX_HLS_TOTAL_BYTES = 20 * 1024 * 1024 * 1024; // 20 GB max per HLS variant upload

export const IMAGE_MIME_ALLOWLIST: Record<string, readonly string[]> = {
  '.jpg': ['image/jpeg', 'image/jpg'],
  '.jpeg': ['image/jpeg', 'image/jpg'],
  '.png': ['image/png'],
  '.webp': ['image/webp'],
  '.gif': ['image/gif'],
  '.avif': ['image/avif'],
};

export const VIDEO_MIME_ALLOWLIST: Record<string, readonly string[]> = {
  '.mp4': ['video/mp4'],
  '.m4v': ['video/mp4', 'video/x-m4v'],
  '.webm': ['video/webm'],
  '.mov': ['video/quicktime'],
  '.mkv': ['video/x-matroska'],
  '.avi': ['video/x-msvideo'],
  '.ogv': ['video/ogg'],
};

export const AUDIO_MIME_ALLOWLIST: Record<string, readonly string[]> = {
  '.mp3': ['audio/mpeg', 'audio/mp3'],
  '.wav': ['audio/wav', 'audio/wave', 'audio/x-wav'],
  '.ogg': ['audio/ogg', 'video/ogg'],
  '.oga': ['audio/ogg'],
  '.opus': ['audio/opus', 'audio/ogg'],
  '.m4a': ['audio/m4a', 'audio/x-m4a', 'audio/mp4'],
  '.aac': ['audio/aac', 'audio/x-aac', 'audio/mp4'],
  '.flac': ['audio/flac', 'audio/x-flac'],
  '.weba': ['audio/webm'],
};

export const MEDIA_MIME_ALLOWLIST: Record<string, readonly string[]> = {
  ...IMAGE_MIME_ALLOWLIST,
  ...VIDEO_MIME_ALLOWLIST,
  ...AUDIO_MIME_ALLOWLIST,
};

export const SERVE_MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.ogv': 'video/ogg',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
  '.m4s': 'video/iso.segment',
  '.aac': 'audio/aac',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/opus',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.weba': 'audio/webm',
};

export type UploadCategory = 'media' | 'video' | 'image' | 'audio';

function getAllowlist(category: UploadCategory): Record<string, readonly string[]> {
  if (category === 'image') return IMAGE_MIME_ALLOWLIST;
  if (category === 'video') return VIDEO_MIME_ALLOWLIST;
  if (category === 'audio') return AUDIO_MIME_ALLOWLIST;
  return MEDIA_MIME_ALLOWLIST;
}

export function normalizeUploadedMime(mimetype?: string): string {
  return (String(mimetype || '').split(';')[0] ?? '').trim().toLowerCase();
}

export function isSupportedServeKey(storageKey: string): boolean {
  const ext = path.posix.extname(storageKey).toLowerCase();
  return Boolean(ext && Object.hasOwn(SERVE_MIME_BY_EXT, ext));
}

export function getSafeServeMimeType(filename: string): string | null {
  const ext = path.posix.extname(filename).toLowerCase();
  return Object.hasOwn(SERVE_MIME_BY_EXT, ext) ? (SERVE_MIME_BY_EXT[ext] ?? null) : null;
}

function matchAsciiAt(bytes: Uint8Array, offset: number, token: string): boolean {
  if (bytes.length < offset + token.length) return false;
  for (let i = 0; i < token.length; i++) {
    if (bytes[offset + i] !== token.charCodeAt(i)) return false;
  }
  return true;
}

function hasDangerousPayloadSignature(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return true;
  // Executable & script magic headers: shebang (#!), PE/MZ, ELF, Mach-O
  if (bytes[0] === 0x23 && bytes[1] === 0x21) return true; // #!
  if (bytes[0] === 0x4d && bytes[1] === 0x5a) return true; // MZ
  if (bytes.length >= 4) {
    if (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) return true; // ELF
    const u32 = ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0;
    if (u32 === 0xfeedface || u32 === 0xfeedfacf || u32 === 0xcefaedfe || u32 === 0xcffaedfe || u32 === 0xcafebabe) {
      return true;
    }
  }
  const headText = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.subarray(0, Math.min(bytes.length, 512)))
    .trimStart()
    .toLowerCase();
  const dangerousPrefixes = ['<script', '<svg', '<html', '<!doctype', '<?php', '<?xml', '<iframe', '<object', '<embed', '<body'];
  if (dangerousPrefixes.some((p) => headText.startsWith(p))) return true;
  if (headText.includes('<script') || headText.includes('<?php')) return true;
  return false;
}

export function validateUploadedFileBytes(
  filenameOrExt: string,
  bytes: Uint8Array
): { ok: true } | { ok: false; error: string } {
  const raw = String(filenameOrExt || '').trim().toLowerCase();
  const ext = raw.startsWith('.') ? raw : path.posix.extname(raw);

  if (!ext || !Object.hasOwn(SERVE_MIME_BY_EXT, ext)) {
    return { ok: false, error: 'Unsupported file extension.' };
  }
  if (!bytes || bytes.length < 4) {
    return { ok: false, error: 'Uploaded file is empty or corrupted.' };
  }
  if (hasDangerousPayloadSignature(bytes)) {
    return { ok: false, error: 'Executable, script, or markup content is not permitted in uploads.' };
  }

  // Positive format header verification per supported media type
  switch (ext) {
    case '.jpg':
    case '.jpeg':
      if (!(bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)) {
        return { ok: false, error: 'File contents do not match a valid JPEG image.' };
      }
      return { ok: true };
    case '.png':
      if (!(bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)) {
        return { ok: false, error: 'File contents do not match a valid PNG image.' };
      }
      return { ok: true };
    case '.gif':
      if (!(matchAsciiAt(bytes, 0, 'GIF87a') || matchAsciiAt(bytes, 0, 'GIF89a'))) {
        return { ok: false, error: 'File contents do not match a valid GIF image.' };
      }
      return { ok: true };
    case '.webp':
      if (!(matchAsciiAt(bytes, 0, 'RIFF') && matchAsciiAt(bytes, 8, 'WEBP'))) {
        return { ok: false, error: 'File contents do not match a valid WebP image.' };
      }
      return { ok: true };
    case '.avif':
      if (!matchAsciiAt(bytes, 4, 'ftyp')) {
        return { ok: false, error: 'File contents do not match a valid AVIF image.' };
      }
      return { ok: true };
    case '.mp4':
    case '.m4v':
    case '.mov':
    case '.m4a':
      if (
        !(
          matchAsciiAt(bytes, 4, 'ftyp') ||
          matchAsciiAt(bytes, 4, 'moov') ||
          matchAsciiAt(bytes, 4, 'mdat') ||
          matchAsciiAt(bytes, 4, 'wide') ||
          matchAsciiAt(bytes, 4, 'free')
        )
      ) {
        return { ok: false, error: 'File contents do not match a valid MP4/MOV/M4A media container.' };
      }
      return { ok: true };
    case '.webm':
    case '.mkv':
    case '.weba':
      if (!(bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3)) {
        return { ok: false, error: 'File contents do not match a valid WebM/MKV media container.' };
      }
      return { ok: true };
    case '.avi':
      if (!(matchAsciiAt(bytes, 0, 'RIFF') && matchAsciiAt(bytes, 8, 'AVI '))) {
        return { ok: false, error: 'File contents do not match a valid AVI video.' };
      }
      return { ok: true };
    case '.ogv':
    case '.ogg':
    case '.oga':
    case '.opus':
      if (!matchAsciiAt(bytes, 0, 'OggS')) {
        return { ok: false, error: 'File contents do not match a valid Ogg media stream.' };
      }
      return { ok: true };
    case '.wav':
      if (!(matchAsciiAt(bytes, 0, 'RIFF') && matchAsciiAt(bytes, 8, 'WAVE'))) {
        return { ok: false, error: 'File contents do not match a valid WAV audio file.' };
      }
      return { ok: true };
    case '.flac':
      if (!matchAsciiAt(bytes, 0, 'fLaC')) {
        return { ok: false, error: 'File contents do not match a valid FLAC audio file.' };
      }
      return { ok: true };
    case '.mp3':
      if (!(matchAsciiAt(bytes, 0, 'ID3') || (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0))) {
        return { ok: false, error: 'File contents do not match a valid MP3 audio stream.' };
      }
      return { ok: true };
    case '.aac':
      if (
        !(
          matchAsciiAt(bytes, 0, 'ADIF') ||
          matchAsciiAt(bytes, 4, 'ftyp') ||
          (bytes[0] === 0xff && (bytes[1]! & 0xf0) === 0xf0)
        )
      ) {
        return { ok: false, error: 'File contents do not match a valid AAC audio stream.' };
      }
      return { ok: true };
    case '.m3u8': {
      const txt = new TextDecoder('utf-8', { fatal: false })
        .decode(bytes.subarray(0, Math.min(bytes.length, 64)))
        .trimStart();
      if (!txt.startsWith('#EXTM3U')) {
        return { ok: false, error: 'File contents do not match a valid HLS playlist.' };
      }
      return { ok: true };
    }
    case '.ts':
      if (bytes[0] !== 0x47) {
        return { ok: false, error: 'File contents do not match a valid MPEG-TS segment.' };
      }
      return { ok: true };
    case '.m4s':
      if (
        !(
          matchAsciiAt(bytes, 4, 'styp') ||
          matchAsciiAt(bytes, 4, 'sidx') ||
          matchAsciiAt(bytes, 4, 'moof') ||
          matchAsciiAt(bytes, 4, 'mdat') ||
          matchAsciiAt(bytes, 4, 'ftyp')
        )
      ) {
        return { ok: false, error: 'File contents do not match a valid CMAF segment.' };
      }
      return { ok: true };
    default:
      return { ok: false, error: 'Unsupported file signature.' };
  }
}

export function validateUploadFile(
  file: { originalname?: string; mimetype?: string; size?: number },
  category: UploadCategory = 'media'
): { ok: true; ext: string; mimetype: string } | { ok: false; error: string } {
  const name = String(file?.originalname || '').trim();
  const ext = path.posix.extname(name).toLowerCase();
  const mimetype = normalizeUploadedMime(file?.mimetype);

  if (typeof file?.size === 'number' && file.size > MAX_UPLOAD_FILE_BYTES) {
    return {
      ok: false,
      error: `File exceeds the maximum allowed size of ${Math.round(MAX_UPLOAD_FILE_BYTES / (1024 * 1024))} MB.`,
    };
  }

  if (!ext) {
    return { ok: false, error: 'Uploaded file must include a valid file extension.' };
  }

  if (!mimetype || mimetype === 'application/octet-stream') {
    return { ok: false, error: 'Generic binary or empty MIME types are not allowed.' };
  }

  const allowlist = getAllowlist(category);
  const allowedMimes = Object.hasOwn(allowlist, ext) ? allowlist[ext] : undefined;
  if (!allowedMimes || !allowedMimes.includes(mimetype)) {
    return {
      ok: false,
      error: `Unsupported or mismatched file type (${ext || 'unknown'} / ${mimetype || 'unknown'}).`,
    };
  }

  return { ok: true, ext, mimetype };
}

export function sanitizeFolderName(rawFolder: unknown, fallback = 'General'): string {
  const cleanFallback = String(fallback || 'General')
    .replace(/\.\.+/g, '_')
    .replace(/[/\\:*?"<>|]/g, '_')
    .replace(/^\.+|\.+$/g, '')
    .trim()
    .slice(0, 64) || 'General';

  if (typeof rawFolder !== 'string') return cleanFallback;
  const trimmed = rawFolder.trim();
  if (!trimmed) return cleanFallback;

  const sanitized = trimmed
    .replace(/\.\.+/g, '_')
    .replace(/[/\\:*?"<>|\x00-\x1f]/g, '_')
    .replace(/^\.+|\.+$/g, '')
    .trim()
    .slice(0, 64);

  return sanitized || cleanFallback;
}

export function sanitizeUploadFilename(originalname: string, prefix = 'mb', fallbackExt = ''): string {
  const ext = path.posix.extname(originalname || '').toLowerCase() || fallbackExt;
  const rawBase = path.posix.basename(originalname || 'file', path.posix.extname(originalname || ''));
  const cleanBase = rawBase.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/^_+|_+$/g, '').slice(0, 30) || 'media';
  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${cleanBase}_${suffix}${ext}`;
}

export function resolveContainedPath(baseDir: string, unsafeRelativeKey: string): string | null {
  if (!unsafeRelativeKey || typeof unsafeRelativeKey !== 'string') return null;
  if (unsafeRelativeKey.includes('\0') || unsafeRelativeKey.includes('\\')) return null;

  const cleaned = unsafeRelativeKey.replace(/^\/+/, '');
  if (!cleaned) return null;
  const segments = cleaned.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) return null;

  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, cleaned);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) return null;
  return resolvedTarget;
}
