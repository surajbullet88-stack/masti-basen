import path from 'pathe';

export const MAX_UPLOAD_FILE_BYTES = 100 * 1024 * 1024; // 100 MB per file
export const MAX_UPLOAD_FILES = 10;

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
