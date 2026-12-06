// @ts-nocheck
import path from 'pathe';
import { MediaFile, VideoQualityOption, VideoQualityLevel } from '@/legacy-app/types';
import {
  MAX_HLS_PLAYLIST_BYTES,
  MAX_HLS_SEGMENT_BYTES,
  MAX_HLS_SEGMENTS_COUNT,
  MAX_HLS_TOTAL_BYTES,
  validateUploadedFileBytes,
} from './uploadSafety';

export const REAL_QUALITY_LEVELS = ['260p', '360p', '460p', '720p', '1080p'] as const;

export interface QualityPreset {
  quality: VideoQualityLevel;
  height: number;
  width: number;
  label: string;
  resolution: string;
  bitrate: string;
  bandwidthBps: number;
  averageBandwidthBps: number;
  codecs: string;
}

export const QUALITY_PRESETS: QualityPreset[] = [
  {
    quality: '1080p',
    height: 1080,
    width: 1920,
    label: '1080p (Full HD)',
    resolution: '1920x1080',
    bitrate: '2500k',
    bandwidthBps: 2800000,
    averageBandwidthBps: 2400000,
    codecs: 'avc1.640028,mp4a.40.2',
  },
  {
    quality: '720p',
    height: 720,
    width: 1280,
    label: '720p (HD High Quality)',
    resolution: '1280x720',
    bitrate: '1200k',
    bandwidthBps: 1400000,
    averageBandwidthBps: 1150000,
    codecs: 'avc1.4d401f,mp4a.40.2',
  },
  {
    quality: '460p',
    height: 460,
    width: 854,
    label: '460p (Standard / 480p)',
    resolution: '854x460',
    bitrate: '750k',
    bandwidthBps: 850000,
    averageBandwidthBps: 700000,
    codecs: 'avc1.4d401e,mp4a.40.2',
  },
  {
    quality: '360p',
    height: 360,
    width: 640,
    label: '360p (Data Saver)',
    resolution: '640x360',
    bitrate: '450k',
    bandwidthBps: 520000,
    averageBandwidthBps: 420000,
    codecs: 'avc1.42e01e,mp4a.40.2',
  },
  {
    quality: '260p',
    height: 260,
    width: 426,
    label: '260p (Super Saver / 240p)',
    resolution: '426x260',
    bitrate: '250k',
    bandwidthBps: 300000,
    averageBandwidthBps: 240000,
    codecs: 'avc1.42e015,mp4a.40.2',
  },
];

export const ADAPTIVE_TIERS = {
  dataSaver: { maxHeight: 360, qualities: ['260p', '360p'] },
  slow: { maxMbps: 1.5, qualities: ['260p', '360p'] },
  normal: { minMbps: 1.5, maxMbps: 8.0, qualities: ['260p', '360p'] },
  fourG: { minMbps: 1.5, maxMbps: 8.0, qualities: ['260p', '360p'] },
  fast: { minMbps: 8.0, fullHdMinMbps: 8.0, minBufferSec: 2.0, qualities: ['1080p', '720p'] },
  fiveG: { minMbps: 8.0, fullHdMinMbps: 8.0, minBufferSec: 2.0, qualities: ['1080p', '720p'] },
};

const SAFE_SEGMENT_NAME_RE = /^[a-zA-Z0-9._-]+$/;

export function isSafeHlsSegmentFilename(name: string): boolean {
  return Boolean(
    name &&
      SAFE_SEGMENT_NAME_RE.test(name) &&
      !name.includes('..') &&
      (name.endsWith('.ts') || name.endsWith('.m4s') || name.endsWith('.mp4') || name.endsWith('.aac'))
  );
}

/**
 * Computes actual WxH resolution string preserving portrait vs landscape aspect ratio.
 */
export function resolveVariantResolution(
  preset: QualityPreset,
  originalWidth?: number,
  originalHeight?: number
): string {
  if (originalWidth && originalHeight && originalWidth > 0 && originalHeight > 0) {
    const shortSide = parseInt(preset.quality, 10);
    const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
    if (originalWidth >= originalHeight) {
      return `${even((originalWidth / originalHeight) * shortSide)}x${shortSide}`;
    }
    return `${shortSide}x${even((originalHeight / originalWidth) * shortSide)}`;
  }
  return preset.resolution;
}

/**
 * Builds the complete list of video quality options with stream URLs and aliases
 * strictly from persisted qualityFiles (never theoretical presets or HLS-only entries).
 */
export function buildQualityOptions(
  mediaId: string,
  baseUrl: string,
  _originalWidth?: number,
  _originalHeight?: number,
  qualityFiles: Record<string, string> = {},
  _hlsFiles: Record<string, any> = {}
): { qualities: VideoQualityOption[]; qualityUrls: Record<string, string> } {
  const qualities: VideoQualityOption[] = QUALITY_PRESETS.filter(
    preset => Boolean(qualityFiles?.[preset.quality])
  ).map(preset => ({
    quality: preset.quality,
    label: preset.label,
    resolution: resolveVariantResolution(preset, _originalWidth, _originalHeight),
    height: preset.height,
    bitrate: preset.bitrate,
    url: `${baseUrl}/api/v1/media/stream/${mediaId}?quality=${preset.quality}`,
  }));

  qualities.unshift({
    quality: 'auto',
    label: 'Auto (Adaptive ABR / Original)',
    resolution: 'Auto Adaptive',
    height: 0,
    url: `${baseUrl}/api/v1/media/stream/${mediaId}?quality=auto`,
  });

  const qualityUrls: Record<string, string> = Object.fromEntries(qualities.map(p => [p.quality, p.url]));
  for (const [alias, target] of Object.entries({ high: '1080p', medium: '460p', low: '360p', '480p': '460p', '240p': '260p' })) {
    if (qualityUrls[target]) qualityUrls[alias] = qualityUrls[target];
  }

  return { qualities, qualityUrls };
}

/**
 * Builds adaptive HLS & Data Saver metadata for feed/search/media responses.
 */
export function buildAdaptiveStreamMeta(item: Partial<MediaFile>, baseUrl: string) {
  const qualityFiles = item.qualityFiles || {};
  const hlsFiles = item.hlsFiles || {};
  const persistedLevels = REAL_QUALITY_LEVELS.filter(q => Boolean(qualityFiles[q]));
  const lowestPersisted = persistedLevels[0];

  const hasStoredHls = Boolean(
    (hlsFiles.original?.playlist && hlsFiles.original?.segments?.length) ||
    REAL_QUALITY_LEVELS.some(quality => qualityFiles[quality] && hlsFiles[quality]?.playlist && hlsFiles[quality]?.segments?.length)
  );
  const hlsMasterUrl = hasStoredHls ? `${baseUrl}/api/v1/hls/${item.id}/master.m3u8` : undefined;
  const dataSaverMasterUrl = hasStoredHls ? `${baseUrl}/api/v1/hls/${item.id}/master.m3u8?dataSaver=1` : undefined;

  let originalUrl = item.fileUrl || '';
  try {
    if (/^https?:\/\//i.test(originalUrl)) {
      const parsedOrig = new URL(originalUrl);
      const h = parsedOrig.hostname.toLowerCase();
      if (h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0' || h === '::1' || h.endsWith('.localhost')) {
        originalUrl = `${parsedOrig.pathname}${parsedOrig.search}${parsedOrig.hash}`;
      }
    }
  } catch {
    // keep raw
  }
  if (originalUrl.startsWith('/') && baseUrl) {
    originalUrl = `${baseUrl}${originalUrl}`;
  }
  const dataSaverUrl = lowestPersisted
    ? `${baseUrl}/api/v1/media/stream/${item.id}?quality=${lowestPersisted}`
    : dataSaverMasterUrl || originalUrl;

  return {
    ...(hlsMasterUrl ? { hlsUrl: hlsMasterUrl, hlsMasterUrl } : {}),
    dataSaverUrl,
    availableQualities: persistedLevels,
    qualitySizes: item.qualitySizes || {},
    ...(hlsMasterUrl && dataSaverMasterUrl ? { adaptiveConfig: {
      hlsMasterUrl,
      dataSaverMasterUrl,
      dataSaverStreamUrl: dataSaverUrl,
      originalUrl,
      targetSegmentDuration: 2,
      preloadNextBytes: 524288,
      tiers: ADAPTIVE_TIERS,
      networkRules: {
        dataSaver: { minQuality: '260p', maxQuality: '360p', overridesAllNetworks: true },
        '4g': { minQuality: '260p', maxQuality: '360p' },
        '5g': { minQuality: '1080p', maxQuality: '1080p', weak5gFallback: '360p', requireHealthyBufferSec: 2.0 },
      },
      storageCompatible: ['supabase', 'local'],
      expoSdk: 54,
    } } : {}),
  };
}

/**
 * Normalize requested quality string
 */
export function normalizeQuality(raw?: string): VideoQualityLevel | 'auto' {
  if (!raw) return 'auto';
  const q = raw.toLowerCase().trim();
  if (q === 'high' || q === 'hd' || q === '1080p' || q === '1080') return '1080p';
  if (q === '720p' || q === '720') return '720p';
  if (q === 'medium' || q === 'med' || q === 'normal' || q === '460p' || q === '480p' || q === '460' || q === '480') return '460p';
  if (q === 'low' || q === 'saver' || q === 'data_saver' || q === '360p' || q === '360') return '360p';
  if (q === 'lowest' || q === 'super_saver' || q === '260p' || q === '240p' || q === '260' || q === '240') return '260p';
  return 'auto';
}

/**
 * Generate a standard RFC 8216 HLS Master Playlist (#EXTM3U) strictly from persisted variants
 * (or Original HD when variants haven't been created yet). Supports ?dataSaver=1 and ?maxQuality=...
 */
export function buildMasterM3u8(params: {
  item: MediaFile;
  baseUrl: string;
  dataSaver?: boolean;
  maxQuality?: string;
  networkType?: string;
  downlinkMbps?: number;
  bufferHealthSec?: number;
}): string {
  const { item, baseUrl, dataSaver = false, maxQuality, networkType, downlinkMbps, bufferHealthSec } = params;
  const qualityFiles = item.qualityFiles || {};
  const hlsFiles = item.hlsFiles || {};

  // Persisted quality presets from highest to lowest
  let availablePresets = QUALITY_PRESETS.filter(
    preset => Boolean(qualityFiles[preset.quality] && hlsFiles[preset.quality]?.playlist && hlsFiles[preset.quality]?.segments?.length)
  );

  // Enforce automatic network caps when explicit maxQuality isn't overriding
  if (!dataSaver && (!maxQuality || maxQuality === 'auto')) {
    const net = String(networkType || '').toLowerCase();
    const weakBuffer = typeof bufferHealthSec === 'number' && Number.isFinite(bufferHealthSec) && bufferHealthSec < 2.0;
    const weakSpeed = typeof downlinkMbps === 'number' && Number.isFinite(downlinkMbps) && downlinkMbps > 0 && downlinkMbps < 8.0;
    let derivedCapHeight: number | null = null;

    if (net === '2g' || net === '3g' || net === 'slow-2g' || net === 'slow') {
      derivedCapHeight = 360;
    } else if (net === '4g' || net === 'normal') {
      derivedCapHeight = 360;
    } else if (net === '5g' || net === 'wifi' || net === 'fast') {
      if (weakSpeed) {
        derivedCapHeight = 360;
      } else if (weakBuffer) {
        derivedCapHeight = 720;
      }
    }

    if (derivedCapHeight !== null) {
      const capped = availablePresets.filter(p => p.height <= derivedCapHeight!);
      if (capped.length > 0) availablePresets = capped;
    }
  }

  if (maxQuality && maxQuality !== 'auto') {
    const normalizedMax = normalizeQuality(maxQuality);
    if (normalizedMax !== 'auto') {
      const capHeight = parseInt(normalizedMax, 10);
      const filtered = availablePresets.filter(p => p.height <= capHeight);
      if (filtered.length > 0) availablePresets = filtered;
    }
  }

  if (dataSaver) {
    const saverOnly = availablePresets.filter(p => p.height <= 360);
    if (saverOnly.length > 0) {
      availablePresets = saverOnly;
    } else if (availablePresets.length > 0) {
      // Pick lowest saved resolution if 260p/360p aren't created yet
      availablePresets = [availablePresets[availablePresets.length - 1]];
    }
  }

  const lines: string[] = [
    '#EXTM3U',
    '#EXT-X-VERSION:6',
    '#EXT-X-INDEPENDENT-SEGMENTS',
  ];

  // Order lowest bitrate variant first in Saver mode so ABR players start instant & lightweight,
  // or highest->lowest when fast network/normal mode is active (while preserving bandwidth metadata).
  const ordered = dataSaver ? [...availablePresets].reverse() : availablePresets;

  for (const preset of ordered) {
    const hlsMeta = hlsFiles[preset.quality];
    const bandwidth = Math.max(128000, Number(hlsMeta?.bandwidth) || preset.bandwidthBps);
    const avgBandwidth = Math.min(bandwidth, preset.averageBandwidthBps);
    const resolution = resolveVariantResolution(preset, item.width, item.height);
    lines.push(
      `#EXT-X-STREAM-INF:BANDWIDTH=${bandwidth},AVERAGE-BANDWIDTH=${avgBandwidth},RESOLUTION=${resolution},CODECS="${preset.codecs}",FRAME-RATE=30.000,NAME="${preset.quality}"`
    );
    lines.push(`${baseUrl}/api/v1/hls/${item.id}/${preset.quality}/index.m3u8`);
  }

  // Use Original HD only when its own HLS playlist and segments were saved.
  if (ordered.length === 0 && hlsFiles.original?.playlist && hlsFiles.original?.segments?.length) {
    const w = item.width && item.width > 0 ? item.width : 1280;
    const h = item.height && item.height > 0 ? item.height : 720;
    const origBandwidth = item.duration && item.duration > 0 && item.fileSize > 0
      ? Math.max(350000, Math.min(8000000, Math.round((item.fileSize * 8) / item.duration)))
      : 1800000;
    lines.push(
      `#EXT-X-STREAM-INF:BANDWIDTH=${origBandwidth},AVERAGE-BANDWIDTH=${Math.round(origBandwidth * 0.85)},RESOLUTION=${w}x${h},CODECS="avc1.640028,mp4a.40.2",FRAME-RATE=30.000,NAME="original"`
    );
    lines.push(`${baseUrl}/api/v1/hls/${item.id}/original/index.m3u8`);
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Rewrites relative segment URIs and #EXT-X-MAP URIs inside a media playlist
 * to point to `/api/v1/hls/:id/:quality/segment/:file`.
 */
export function rewriteVariantPlaylistUrls(playlistText: string, segmentBaseUrl: string): string {
  const cleanBase = segmentBaseUrl.replace(/\/+$/, '');
  return playlistText
    .split(/\r?\n/)
    .map(line => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#EXT-X-MAP:')) {
        return trimmed.replace(/URI="([^"]+)"/, (_m, uri) => {
          const filename = path.posix.basename(String(uri).split('?')[0]);
          return `URI="${cleanBase}/${encodeURIComponent(filename)}"`;
        });
      }
      if (trimmed.startsWith('#')) return line;
      if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/api/v1/hls/')) {
        const filename = path.posix.basename(trimmed.split('?')[0]);
        return `${cleanBase}/${encodeURIComponent(filename)}`;
      }
      const filename = path.posix.basename(trimmed.split('?')[0]);
      return `${cleanBase}/${encodeURIComponent(filename)}`;
    })
    .join('\n');
}

/**
 * Safely parse video track dimensions & duration using pure JS mediabunny metadata reader.
 * Works on hosted runtime without native binaries.
 */
export async function extractVideoMetadata(file?: Blob): Promise<{
  width?: number;
  height?: number;
  duration?: number;
  sourceShortSide?: number;
}> {
  if (!file || typeof file.arrayBuffer !== 'function') return {};
  try {
    const { Input, BlobSource, ALL_FORMATS } = await import('mediabunny');
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    try {
      const track = await input.getPrimaryVideoTrack();
      if (!track) return {};
      const width = await track.getDisplayWidth();
      const height = await track.getDisplayHeight();
      const duration = await input.computeDuration().catch(() => undefined);
      const sourceShortSide = width && height ? Math.min(width, height) : undefined;
      return {
        width: width || undefined,
        height: height || undefined,
        duration: duration && Number.isFinite(duration) ? duration : undefined,
        sourceShortSide,
      };
    } finally {
      input.dispose();
    }
  } catch {
    return {};
  }
}

/**
 * Pure-JS packet-copy HLS segmenter powered by mediabunny (MPEG-TS with 2s keyframe target duration).
 * Runs in both browser and hosted server runtimes with zero native encoder binaries.
 */
export async function packageMp4ToHlsBuffers(mp4Data: Uint8Array | ArrayBuffer): Promise<{
  playlist: string;
  segments: Record<string, Uint8Array>;
  initSegmentName?: string;
  bandwidth?: number;
  duration?: number;
  format: 'mpegts' | 'cmaf';
}> {
  const bytes = mp4Data instanceof Uint8Array ? mp4Data : new Uint8Array(mp4Data);
  const {
    Input,
    BufferSource,
    ALL_FORMATS,
    Output,
    HlsOutputFormat,
    MpegTsOutputFormat,
    CmafOutputFormat,
    PathedTarget,
    BufferTarget,
    Conversion,
  } = await import('mediabunny');

  const trySegmentWith = async (formatKind: 'mpegts' | 'cmaf') => {
    const targets = new Map<string, InstanceType<typeof BufferTarget>>();
    let masterContent = '';
    let playlistContent = '';

    const input = new Input({ source: new BufferSource(bytes), formats: ALL_FORMATS });
    try {
      const duration = await input.computeDuration().catch(() => undefined);
      const hasInputAudio = Boolean(await input.getPrimaryAudioTrack().catch(() => null));
      const segFormat = formatKind === 'mpegts'
        ? new MpegTsOutputFormat()
        : new CmafOutputFormat();

      const hlsFormat = new HlsOutputFormat({
        segmentFormat: segFormat,
        targetDuration: 2,
        getPlaylistPath: () => 'index.m3u8',
        getSegmentPath: (info: any) => {
          const idx = String(info.n).padStart(4, '0');
          return formatKind === 'mpegts' ? `seg_${idx}.ts` : `seg_${idx}.m4s`;
        },
        getInitPath: () => 'init.mp4',
        onMaster: (content: string) => { masterContent = content; },
        onPlaylist: (content: string) => { playlistContent = content; },
      });

      const rootTarget = new PathedTarget('master.m3u8', (req: any) => {
        const cleanName = path.posix.basename(String(req.path));
        const bt = new BufferTarget();
        targets.set(cleanName, bt);
        return bt;
      });

      const output = new Output({ format: hlsFormat, target: rootTarget as any });
      const conversion = await Conversion.init({
        input,
        output,
        tracks: 'primary',
        // Pure packet-copy mode (no transcoding); fails cleanly if codec isn't supported or audio would be dropped
        copy: {},
        video: { allowTransformationMetadata: true },
        showWarnings: false,
      });

      const hasOutputAudio = conversion.utilizedTracks.some((t: any) => typeof t.isAudioTrack === 'function' && t.isAudioTrack());
      if (!conversion.isValid || (hasInputAudio && !hasOutputAudio)) {
        throw new Error(
          hasInputAudio && !hasOutputAudio
            ? 'HLS packet-copy muxer dropped audio track'
            : 'HLS packet-copy muxer could not initialize valid tracks'
        );
      }

      await conversion.execute();

      const decoder = new TextDecoder();
      if (!playlistContent && targets.has('index.m3u8') && targets.get('index.m3u8')!.buffer) {
        playlistContent = decoder.decode(targets.get('index.m3u8')!.buffer!);
      }
      if (!masterContent && targets.has('master.m3u8') && targets.get('master.m3u8')!.buffer) {
        masterContent = decoder.decode(targets.get('master.m3u8')!.buffer!);
      }

      const segments: Record<string, Uint8Array> = {};
      let initSegmentName: string | undefined;
      for (const [name, bt] of targets.entries()) {
        if (name === 'master.m3u8' || name === 'index.m3u8' || !bt.buffer) continue;
        if (isSafeHlsSegmentFilename(name)) {
          segments[name] = new Uint8Array(bt.buffer);
          if (name === 'init.mp4') initSegmentName = name;
        }
      }

      if (!playlistContent || Object.keys(segments).length === 0) {
        throw new Error('No HLS segments produced');
      }

      const bwMatch = masterContent.match(/BANDWIDTH=(\d+)/);
      const bandwidth = bwMatch ? parseInt(bwMatch[1], 10) : undefined;

      return {
        playlist: playlistContent,
        segments,
        initSegmentName,
        bandwidth,
        duration: duration && Number.isFinite(duration) ? duration : undefined,
        format: formatKind,
      };
    } finally {
      input.dispose();
    }
  };

  try {
    return await trySegmentWith('mpegts');
  } catch {
    return await trySegmentWith('cmaf');
  }
}

/**
 * Verify a separately encoded MP4 variant matches the requested quality resolution,
 * persist it to storage, and return the storage key & size.
 */
export async function verifyAndSaveQualityMp4(
  item: any,
  quality: string,
  file: File | undefined,
  saveUpload: (name: string, file: File, mimeType: string) => Promise<void>
): Promise<{ ok: true; storedName: string; size: number; width: number; height: number } | { ok: false; status: number; error: string }> {
  if (!(REAL_QUALITY_LEVELS as readonly string[]).includes(quality)) {
    return { ok: false, status: 400, error: 'Invalid quality' };
  }
  if (!file || file.size < 1000) {
    return { ok: false, status: 400, error: 'Quality file missing' };
  }
  const { Input, BlobSource, MP4 } = await import('mediabunny');
  const input = new Input({ source: new BlobSource(file), formats: [MP4] });
  let dimensions: { width: number; height: number };
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return { ok: false, status: 400, error: 'MP4 video track missing' };
    dimensions = { width: await track.getDisplayWidth(), height: await track.getDisplayHeight() };
    if (Math.min(dimensions.width, dimensions.height) !== parseInt(quality, 10)) {
      return { ok: false, status: 400, error: 'File resolution does not match selected quality' };
    }
  } finally {
    input.dispose();
  }
  const baseId = String(item?.id || 'media').replace(/[^a-zA-Z0-9._-]/g, '_') || 'media';
  const name = `qualities/${baseId}_${quality}.mp4`;
  await saveUpload(name, file, 'video/mp4');
  return { ok: true, storedName: name, size: file.size, width: dimensions.width, height: dimensions.height };
}

/**
 * Validate and persist an HLS media playlist + its segments to storage under `hls/<baseName>/<quality>/...`.
 */
export async function saveHlsVariantAssets(
  item: any,
  quality: string,
  playlistText: string,
  segments: Array<{ filename: string; bytes: Uint8Array }>,
  saveUploadBuffer: (name: string, data: Uint8Array | Buffer | string, mimeType: string) => Promise<void>,
  extraMeta?: { bandwidth?: number; duration?: number; format?: 'mpegts' | 'cmaf'; initSegment?: string }
): Promise<
  | {
      ok: true;
      hlsEntry: {
        playlist: string;
        segments: string[];
        initSegment?: string;
        bandwidth?: number;
        duration?: number;
        totalSize: number;
        format: 'mpegts' | 'cmaf';
      };
    }
  | { ok: false; status: number; error: string }
> {
  const allowedQualities = [...REAL_QUALITY_LEVELS, 'original'];
  if (!allowedQualities.includes(quality)) {
    return { ok: false, status: 400, error: 'Invalid HLS quality' };
  }
  if (!playlistText || !playlistText.includes('#EXTM3U')) {
    return { ok: false, status: 400, error: 'Invalid or empty HLS playlist (#EXTM3U missing)' };
  }
  if (Buffer.byteLength(playlistText, 'utf-8') > MAX_HLS_PLAYLIST_BYTES) {
    return { ok: false, status: 413, error: 'HLS playlist exceeds maximum allowed size (512 KB)' };
  }
  if (!segments || segments.length === 0) {
    return { ok: false, status: 400, error: 'HLS segments missing' };
  }
  if (segments.length > MAX_HLS_SEGMENTS_COUNT) {
    return { ok: false, status: 400, error: `Too many HLS segments (maximum ${MAX_HLS_SEGMENTS_COUNT})` };
  }
  let incomingTotalBytes = 0;
  for (const seg of segments) {
    const segLen = seg?.bytes?.byteLength ?? 0;
    if (segLen > MAX_HLS_SEGMENT_BYTES) {
      return { ok: false, status: 413, error: 'HLS segment exceeds maximum allowed size (16 MB)' };
    }
    incomingTotalBytes += segLen;
    if (incomingTotalBytes > MAX_HLS_TOTAL_BYTES) {
      return { ok: false, status: 413, error: 'Total HLS upload exceeds maximum allowed size (100 MB)' };
    }
  }

  const playlistReferences: string[] = [];
  let hasMediaSegmentReference = false;
  for (const rawLine of playlistText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-MAP:')) {
        const mapUri = /\bURI="([^"]+)"/.exec(line)?.[1];
        if (mapUri) playlistReferences.push(mapUri);
      } else if (/\bURI=/i.test(line)) {
        return { ok: false, status: 400, error: 'HLS playlist references an unsupported external asset' };
      }
      continue;
    }
    hasMediaSegmentReference = true;
    playlistReferences.push(line);
  }

  const providedSegmentNames = new Set(segments.map(segment => path.posix.basename(segment.filename)));
  const referencedSegmentNames = playlistReferences.map(uri => path.posix.basename(uri.split('?')[0].split('#')[0]));
  if (
    !hasMediaSegmentReference ||
    referencedSegmentNames.some(name => !isSafeHlsSegmentFilename(name) || !providedSegmentNames.has(name))
  ) {
    return { ok: false, status: 400, error: 'HLS playlist references a segment that was not uploaded' };
  }

  const baseId = String(item?.id || 'media').replace(/[^a-zA-Z0-9._-]/g, '_') || 'media';
  const dirKey = `hls/${baseId}/${quality}`;

  const savedSegmentKeys: string[] = [];
  let totalSize = 0;
  let detectedInitSegment: string | undefined = extraMeta?.initSegment;

  for (const seg of segments) {
    const cleanFile = path.posix.basename(seg.filename);
    if (!isSafeHlsSegmentFilename(cleanFile)) {
      return { ok: false, status: 400, error: `Invalid segment filename: ${seg.filename}` };
    }
    const signatureCheck = validateUploadedFileBytes(cleanFile, seg.bytes);
    if (!signatureCheck.ok) {
      return { ok: false, status: 400, error: `Invalid HLS segment: ${signatureCheck.error}` };
    }
    const segKey = `${dirKey}/${cleanFile}`;
    const mime = cleanFile.endsWith('.ts')
      ? 'video/mp2t'
      : cleanFile.endsWith('.m4s')
      ? 'video/iso.segment'
      : cleanFile.endsWith('.mp4')
      ? 'video/mp4'
      : 'audio/aac';
    await saveUploadBuffer(segKey, seg.bytes, mime);
    savedSegmentKeys.push(segKey);
    totalSize += seg.bytes.byteLength;
    if (cleanFile === 'init.mp4') {
      detectedInitSegment = segKey;
    }
  }

  const playlistKey = `${dirKey}/index.m3u8`;
  await saveUploadBuffer(playlistKey, playlistText, 'application/vnd.apple.mpegurl');

  const preset = QUALITY_PRESETS.find(p => p.quality === quality);
  return {
    ok: true,
    hlsEntry: {
      playlist: playlistKey,
      segments: savedSegmentKeys,
      initSegment: detectedInitSegment,
      bandwidth: extraMeta?.bandwidth || preset?.bandwidthBps || 1200000,
      duration: extraMeta?.duration || item.duration,
      totalSize,
      format: extraMeta?.format || (savedSegmentKeys.some(s => s.endsWith('.m4s')) ? 'cmaf' : 'mpegts'),
    },
  };
}

export function parseByteRange(
  rangeHeader: string | null | undefined,
  totalSize: number
): { status: 200 | 206 | 416; start: number; end: number } {
  if (!Number.isSafeInteger(totalSize) || totalSize < 0) {
    return { status: 416, start: 0, end: 0 };
  }
  if (!rangeHeader) {
    return { status: 200, start: 0, end: Math.max(0, totalSize - 1) };
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match || totalSize === 0 || (!match[1] && !match[2])) {
    return { status: 416, start: 0, end: 0 };
  }

  let start: number;
  let end: number;
  if (!match[1]) {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return { status: 416, start: 0, end: 0 };
    }
    start = Math.max(0, totalSize - suffixLength);
    end = totalSize - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : totalSize - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= totalSize || end < start) {
      return { status: 416, start: 0, end: 0 };
    }
    end = Math.min(end, totalSize - 1);
  }

  return { status: 206, start, end };
}

export function normalizeStorageKey(value: string): string | null {
  if (!value || value.includes('\0')) return null;

  let decoded: string;
  try {
    decoded = decodeURIComponent(value.trim());
  } catch {
    return null;
  }

  const slashed = decoded.replace(/\\/g, '/');
  if (!slashed || slashed.startsWith('/') || /^[a-zA-Z]:/.test(slashed)) return null;
  if (slashed.split('/').some(segment => segment === '..')) return null;

  const normalized = path.posix.normalize(slashed);
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) {
    return null;
  }
  return normalized;
}
