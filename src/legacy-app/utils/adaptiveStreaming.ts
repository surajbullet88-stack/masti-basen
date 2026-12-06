import type { MediaFile, VideoQualityLevel } from '../types';
import { apiUrl, normalizeClientMediaUrl } from '../utils/apiUrl';

export type NetworkTier = 'slow' | 'normal' | 'fast';

export interface NetworkSnapshot {
  effectiveType: string;
  networkLabel: '2G/3G' | '4G' | '5G' | 'Weak 5G';
  downlinkMbps: number;
  rttMs: number;
  saveData: boolean;
  bufferHealthSec: number;
  stallCount: number;
  tier: NetworkTier;
}

const DATA_SAVER_STORAGE_KEY = 'masti_data_saver_enabled';
const PREFERRED_QUALITY_KEY = 'masti_preferred_video_quality';

const ORDERED_ASC: Array<'260p' | '360p' | '460p' | '720p' | '1080p'> = [
  '260p',
  '360p',
  '460p',
  '720p',
  '1080p',
];

export function getSavedDataSaverEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  return localStorage.getItem(DATA_SAVER_STORAGE_KEY) === 'true';
}

export function setSavedDataSaverEnabled(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(DATA_SAVER_STORAGE_KEY, enabled ? 'true' : 'false');
}

export function getSavedPreferredQuality(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(PREFERRED_QUALITY_KEY);
}

export function setSavedPreferredQuality(quality: VideoQualityLevel | 'auto'): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(PREFERRED_QUALITY_KEY, quality);
}

export function classifyNetworkTier(
  downlinkMbps: number,
  effectiveType: string = '4g',
  options?: { rttMs?: number; bufferHealthSec?: number; stallCount?: number }
): NetworkTier {
  const et = effectiveType.toLowerCase();
  const rtt = options?.rttMs ?? 80;
  const bufferSec = options?.bufferHealthSec;
  const stalls = options?.stallCount ?? 0;

  // Rule 1 & 5: Slow 2G/3G or severely degraded speed/buffer -> slow (260p-360p)
  if (et === 'slow-2g' || et === '2g' || et === '3g' || downlinkMbps < 1.5) {
    return 'slow';
  }
  if (typeof bufferSec === 'number' && bufferSec >= 0 && bufferSec < 1.0 && stalls >= 2) {
    return 'slow';
  }

  // Rule 2 & 5: 5G / ultra-high speed only when real throughput >= 8 Mbps AND latency/buffer healthy
  const hasHealthyBuffer = bufferSec === undefined || bufferSec >= 2.0;
  if (
    (et === '5g' || et === 'wifi' || et === '4g') &&
    downlinkMbps >= 8.0 &&
    rtt <= 140 &&
    hasHealthyBuffer &&
    stalls < 2
  ) {
    return 'fast';
  }

  // Rule 1: 4G Network (and Weak 5G fallback) -> 360p-480p (460p)
  return 'normal';
}

export function computeBufferHealthSeconds(videoEl: HTMLVideoElement | null | undefined): number {
  if (!videoEl || !videoEl.buffered || videoEl.buffered.length === 0) return 0;
  const now = videoEl.currentTime || 0;
  for (let i = 0; i < videoEl.buffered.length; i += 1) {
    const start = videoEl.buffered.start(i);
    const end = videoEl.buffered.end(i);
    if (now >= start - 0.1 && now <= end) {
      return Number(Math.max(0, end - now).toFixed(2));
    }
  }
  return 0;
}

export function readBrowserNetworkSnapshot(
  measuredThroughputMbps?: number,
  bufferHealthSec: number = 4.0,
  stallCount: number = 0
): NetworkSnapshot {
  const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
  const conn = nav?.connection || nav?.mozConnection || nav?.webkitConnection;

  const connDownlink = typeof conn?.downlink === 'number' && Number.isFinite(conn.downlink) && conn.downlink > 0
    ? conn.downlink
    : 4.5;
  const rawType = typeof conn?.type === 'string' ? conn.type.toLowerCase() : '';
  const effectiveType = typeof conn?.effectiveType === 'string' && conn.effectiveType
    ? conn.effectiveType
    : (rawType === 'wifi' ? 'wifi' : '4g');
  const rttMs = typeof conn?.rtt === 'number' && Number.isFinite(conn.rtt) ? conn.rtt : 75;
  const saveData = Boolean(conn?.saveData);

  const downlinkMbps = typeof measuredThroughputMbps === 'number' && Number.isFinite(measuredThroughputMbps) && measuredThroughputMbps > 0
    ? Number(((connDownlink * 0.35) + (measuredThroughputMbps * 0.65)).toFixed(2))
    : Number(connDownlink.toFixed(2));

  const tier = saveData
    ? 'slow'
    : classifyNetworkTier(downlinkMbps, effectiveType, { rttMs, bufferHealthSec, stallCount });

  let networkLabel: NetworkSnapshot['networkLabel'] = '4G';
  if (tier === 'slow') {
    networkLabel = '2G/3G';
  } else if (tier === 'fast') {
    networkLabel = '5G';
  } else if (effectiveType.toLowerCase() === '5g' || connDownlink >= 8.0) {
    networkLabel = 'Weak 5G';
  }

  return {
    effectiveType,
    networkLabel,
    downlinkMbps,
    rttMs,
    saveData,
    bufferHealthSec,
    stallCount,
    tier,
  };
}

/**
 * Selects the optimal playback quality following network rules:
 * - Data Saver ON (priority over both 4G & 5G): strictly 260p (240p) - 360p
 * - 2G/3G / Slow (< 1.5 Mbps): 260p (240p) - 360p
 * - 4G Network (1.5 - 8.0 Mbps): strictly 260p - 360p
 * - 5G Network (>= 8.0 Mbps & healthy buffer >= 2s): 1080p Full HD (falls back to 720p only if unavailable/degraded)
 */
export function selectAdaptiveQuality(params: {
  availableQualities: string[];
  selectedQuality: VideoQualityLevel | 'auto';
  dataSaverEnabled: boolean;
  network: Pick<NetworkSnapshot, 'downlinkMbps' | 'effectiveType' | 'tier'> & {
    rttMs?: number;
    bufferHealthSec?: number;
    stallCount?: number;
  };
}): '260p' | '360p' | '460p' | '720p' | '1080p' | 'auto' {
  const { availableQualities, selectedQuality, dataSaverEnabled, network } = params;
  const persisted = ORDERED_ASC.filter(q => availableQualities.includes(q));

  if (selectedQuality !== 'auto') {
    const aliasMap: Record<string, string> = {
      high: '1080p',
      medium: '460p',
      low: '360p',
    };
    const resolved = (aliasMap[selectedQuality] || selectedQuality) as typeof ORDERED_ASC[number];
    if (persisted.includes(resolved)) {
      return resolved;
    }
    return 'auto';
  }

  if (persisted.length === 0) {
    return 'auto';
  }

  // Rule 3: Data Saver overrides BOTH 4G and 5G (strictly 240p/260p - 360p)
  if (dataSaverEnabled) {
    if (network.downlinkMbps < 1.0 && persisted.includes('260p')) return '260p';
    if (persisted.includes('360p')) return '360p';
    if (persisted.includes('260p')) return '260p';
    return persisted[0] || 'auto';
  }

  const bufferSec = network.bufferHealthSec ?? 4.0;
  const stalls = network.stallCount ?? 0;
  const rtt = network.rttMs ?? 75;

  // Re-evaluate effective tier using real speed + buffer health so weak 5G never forces 1080p
  const effectiveTier = network.tier === 'fast'
    ? classifyNetworkTier(network.downlinkMbps, network.effectiveType, {
        rttMs: rtt,
        bufferHealthSec: bufferSec,
        stallCount: stalls,
      })
    : network.tier;

  let targetPreference: Array<typeof ORDERED_ASC[number]>;
  if (effectiveTier === 'slow') {
    targetPreference = network.downlinkMbps < 0.8
      ? ['260p', '360p', '460p', '720p', '1080p']
      : ['360p', '260p', '460p', '720p', '1080p'];
  } else if (effectiveTier === 'normal') {
    // 4G network strictly operates between 260p and 360p
    targetPreference = (network.downlinkMbps >= 3.0 && bufferSec >= 1.0) || network.downlinkMbps >= 10.0
      ? ['360p', '260p', '460p', '720p', '1080p']
      : ['260p', '360p', '460p', '720p', '1080p'];
  } else {
    // 5G network targets 1080p Full HD directly when healthy
    const canFullHd = network.downlinkMbps >= 8.0 && bufferSec >= 2.0 && stalls < 2;
    targetPreference = canFullHd
      ? ['1080p', '720p', '460p', '360p', '260p']
      : ['720p', '460p', '1080p', '360p', '260p'];
  }

  for (const candidate of targetPreference) {
    if (persisted.includes(candidate)) return candidate;
  }
  return persisted[persisted.length - 1] || 'auto';
}

/**
 * Returns the maximum allowed HLS level index for hls.autoLevelCapping
 * so live 4G (260p-360p) <-> 5G (1080p) switching and Data Saver cap HLS ABR seamlessly without restarting playback.
 */
export function computeHlsAutoLevelCapIndex(
  levels: Array<{ height?: number }>,
  params: {
    dataSaverEnabled: boolean;
    network: Pick<NetworkSnapshot, 'tier' | 'downlinkMbps' | 'bufferHealthSec' | 'stallCount'>;
  }
): number {
  if (!levels || levels.length === 0) return -1;
  const { dataSaverEnabled, network } = params;

  let maxAllowedHeight = 1080;
  if (dataSaverEnabled || network.tier === 'slow' || network.tier === 'normal') {
    maxAllowedHeight = 360; // 4G, 2G/3G & Data Saver strictly 260p-360p
  } else {
    const canFullHd = network.downlinkMbps >= 8.0 && network.bufferHealthSec >= 2.0 && network.stallCount < 2;
    maxAllowedHeight = canFullHd ? 1080 : 720;
  }

  if (maxAllowedHeight >= 1080) {
    return -1;
  }

  let capIdx = 0;
  for (let i = 0; i < levels.length; i += 1) {
    const h = levels[i]?.height || 0;
    if (h > 0 && h <= maxAllowedHeight) {
      capIdx = i;
    }
  }
  return capIdx;
}

export function buildHlsMasterStreamUrl(
  mediaId: string,
  options: { dataSaverEnabled?: boolean; maxQuality?: string; networkType?: string; downlinkMbps?: number; bufferHealthSec?: number } = {}
): string {
  const params = new URLSearchParams();
  if (options.dataSaverEnabled) {
    params.set('dataSaver', '1');
  }
  if (options.maxQuality && options.maxQuality !== 'auto') {
    params.set('maxQuality', options.maxQuality);
  }
  if (options.networkType) {
    params.set('networkType', options.networkType);
  }
  if (typeof options.downlinkMbps === 'number' && Number.isFinite(options.downlinkMbps)) {
    params.set('downlinkMbps', String(options.downlinkMbps));
  }
  if (typeof options.bufferHealthSec === 'number' && Number.isFinite(options.bufferHealthSec)) {
    params.set('bufferHealthSec', String(options.bufferHealthSec));
  }
  const qs = params.toString();
  return apiUrl(`/api/v1/hls/${encodeURIComponent(mediaId)}/master.m3u8${qs ? `?${qs}` : ''}`);
}

const prebufferedVideoIds = new Set<string>();

/**
 * Prefetches the next video's HLS manifest + initial 2-second segment (or 512 KB range)
 * so swiping/advancing to the next video starts with minimal buffering.
 * Automatically skipped when Data Saver is enabled.
 */
export async function prebufferNextVideo(
  nextItem: (Partial<Pick<MediaFile, 'hlsMasterUrl' | 'hlsUrl' | 'fileUrl' | 'qualityUrls' | 'posterUrl' | 'thumbnailUrl'>> & { id: string }) | null | undefined,
  options: { dataSaverEnabled?: boolean; signal?: AbortSignal | undefined } = {}
): Promise<{ status: 'skipped_data_saver' | 'already_cached' | 'prefetched_hls' | 'prefetched_range' | 'noop'; bytesLoaded?: number }> {
  if (!nextItem || !nextItem.id || typeof fetch === 'undefined') {
    return { status: 'noop' };
  }

  if (options.dataSaverEnabled) {
    return { status: 'skipped_data_saver' };
  }

  if (prebufferedVideoIds.has(nextItem.id)) {
    return { status: 'already_cached' };
  }
  prebufferedVideoIds.add(nextItem.id);

  const signalInit: RequestInit = options.signal ? { signal: options.signal } : {};

  try {
    const directExternalHls = Boolean(
      nextItem.fileUrl?.startsWith('http') && nextItem.fileUrl.toLowerCase().includes('.m3u8')
    );
    const masterUrl = normalizeClientMediaUrl(
      nextItem.hlsMasterUrl || nextItem.hlsUrl || (directExternalHls ? nextItem.fileUrl : '')
    );
    if (masterUrl) {
      const masterRes = await fetch(masterUrl, signalInit);
      if (masterRes.ok) {
        const masterText = await masterRes.text();
        const variantLines = masterText
          .split(/\r?\n/)
          .map(l => l.trim())
          .filter(l => l && !l.startsWith('#'));

        const targetVariant = normalizeClientMediaUrl(variantLines[variantLines.length - 1]);
        if (targetVariant) {
          // Prefer the lowest saved variant so pre-buffering stays small.
          const variantRes = await fetch(targetVariant, signalInit);
          if (variantRes.ok) {
            const playlistText = await variantRes.text();
            const segLines = playlistText
              .split(/\r?\n/)
              .map(l => l.trim())
              .filter(l => l && !l.startsWith('#'));

            const firstSeg = normalizeClientMediaUrl(segLines[0]);
            if (firstSeg) {
              const firstSegRes = await fetch(firstSeg, signalInit);
              if (firstSegRes.ok) {
                const buf = await firstSegRes.arrayBuffer();
                return { status: 'prefetched_hls', bytesLoaded: buf.byteLength };
              }
            }
          }
        }
      }
    }
  } catch {
    // Fall back to tiny byte-range warm-up below
  }

  try {
    const fallbackUrl = normalizeClientMediaUrl(
      nextItem.qualityUrls?.['360p'] ||
      nextItem.qualityUrls?.['460p'] ||
      nextItem.qualityUrls?.['auto'] ||
      nextItem.fileUrl
    );
    if (fallbackUrl) {
      const res = await fetch(fallbackUrl, {
        headers: { Range: 'bytes=0-524287' },
        ...(options.signal ? { signal: options.signal } : {}),
      });
      if (res.ok || res.status === 206) {
        const buf = await res.arrayBuffer();
        return { status: 'prefetched_range', bytesLoaded: buf.byteLength };
      }
    }
  } catch {
    prebufferedVideoIds.delete(nextItem.id);
  }

  return { status: 'noop' };
}
