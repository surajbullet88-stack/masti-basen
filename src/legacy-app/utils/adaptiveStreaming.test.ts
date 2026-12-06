import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  classifyNetworkTier,
  selectAdaptiveQuality,
  computeHlsAutoLevelCapIndex,
  buildHlsMasterStreamUrl,
  prebufferNextVideo,
} from './adaptiveStreaming';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('adaptiveStreaming helpers', () => {
  it('classifies slow (2G/3G), 4G (normal), and 5G (fast with healthy buffer) accurately', () => {
    expect(classifyNetworkTier(0.4, '2g')).toBe('slow');
    expect(classifyNetworkTier(0.9, '3g')).toBe('slow');
    // 4G range (1.5 - 7.9 Mbps) -> normal tier (360p-480p)
    expect(classifyNetworkTier(4.5, '4g')).toBe('normal');
    // Weak 5G (< 8 Mbps or poor buffer health) -> downgrades to normal tier instead of forcing 1080p
    expect(classifyNetworkTier(5.0, '5g', { bufferHealthSec: 5 })).toBe('normal');
    expect(classifyNetworkTier(16.0, '5g', { bufferHealthSec: 1.0 })).toBe('normal');
    // Strong 5G (>= 8 Mbps & healthy buffer >= 2s) -> fast tier (720p-1080p)
    expect(classifyNetworkTier(15.0, '5g', { bufferHealthSec: 4.5, rttMs: 40 })).toBe('fast');
  });

  it('enforces 4G (260p-360p), 5G (1080p), Weak 5G fallback, and Data Saver ON override', () => {
    const allQualities = ['260p', '360p', '460p', '720p', '1080p'];

    // Slow 2G/3G -> 260p
    expect(
      selectAdaptiveQuality({
        availableQualities: allQualities,
        selectedQuality: 'auto',
        dataSaverEnabled: false,
        network: { downlinkMbps: 0.5, effectiveType: '2g', tier: 'slow', bufferHealthSec: 4 },
      })
    ).toBe('260p');

    // Congested 4G (< 3 Mbps) -> 260p
    expect(
      selectAdaptiveQuality({
        availableQualities: allQualities,
        selectedQuality: 'auto',
        dataSaverEnabled: false,
        network: { downlinkMbps: 2.0, effectiveType: '4g', tier: 'normal', bufferHealthSec: 4 },
      })
    ).toBe('260p');

    // 4G Network (4.5 Mbps) -> capped strictly between 260p and 360p
    expect(
      selectAdaptiveQuality({
        availableQualities: allQualities,
        selectedQuality: 'auto',
        dataSaverEnabled: false,
        network: { downlinkMbps: 4.5, effectiveType: '4g', tier: 'normal', bufferHealthSec: 4 },
      })
    ).toBe('360p');

    // Healthy 5G (10 Mbps & >= 2s buffer) -> 1080p Full HD
    expect(
      selectAdaptiveQuality({
        availableQualities: allQualities,
        selectedQuality: 'auto',
        dataSaverEnabled: false,
        network: { downlinkMbps: 10.0, effectiveType: '5g', tier: 'fast', bufferHealthSec: 3.0 },
      })
    ).toBe('1080p');

    // Strong 5G (18 Mbps & >= 4s buffer & 0 stalls) -> 1080p Full HD
    expect(
      selectAdaptiveQuality({
        availableQualities: allQualities,
        selectedQuality: 'auto',
        dataSaverEnabled: false,
        network: { downlinkMbps: 18.0, effectiveType: '5g', tier: 'fast', bufferHealthSec: 5.0, stallCount: 0 },
      })
    ).toBe('1080p');

    // 5G when source only has up to 720p -> falls back gracefully to 720p
    expect(
      selectAdaptiveQuality({
        availableQualities: ['260p', '360p', '460p', '720p'],
        selectedQuality: 'auto',
        dataSaverEnabled: false,
        network: { downlinkMbps: 15.0, effectiveType: '5g', tier: 'fast', bufferHealthSec: 4.0, stallCount: 0 },
      })
    ).toBe('720p');

    // Weak 5G by speed (5 Mbps, healthy buffer) -> downgrades to 360p instead of forcing 1080p
    expect(
      selectAdaptiveQuality({
        availableQualities: allQualities,
        selectedQuality: 'auto',
        dataSaverEnabled: false,
        network: { downlinkMbps: 5.0, effectiveType: '5g', tier: 'fast', bufferHealthSec: 3.5, stallCount: 0 },
      })
    ).toBe('360p');

    // Weak 5G by buffer health (18 Mbps but buffer < 2s) -> drops to 360p to recover buffer fast
    expect(
      selectAdaptiveQuality({
        availableQualities: allQualities,
        selectedQuality: 'auto',
        dataSaverEnabled: false,
        network: { downlinkMbps: 18.0, effectiveType: '5g', tier: 'fast', bufferHealthSec: 1.2, stallCount: 0 },
      })
    ).toBe('360p');

    // Data Saver ON overrides even fast 5G to 360p max
    expect(
      selectAdaptiveQuality({
        availableQualities: allQualities,
        selectedQuality: 'auto',
        dataSaverEnabled: true,
        network: { downlinkMbps: 25.0, effectiveType: '5g', tier: 'fast', bufferHealthSec: 6.0 },
      })
    ).toBe('360p');

    // Manual quality not persisted falls back explicitly to 'auto'
    expect(
      selectAdaptiveQuality({
        availableQualities: ['360p'],
        selectedQuality: '1080p',
        dataSaverEnabled: false,
        network: { downlinkMbps: 10.0, effectiveType: '4g', tier: 'fast' },
      })
    ).toBe('auto');
  });

  it('computes live HLS autoLevelCapping indices for seamless 4G <-> 5G switching and Data Saver', () => {
    const levels = [
      { height: 260 },
      { height: 360 },
      { height: 460 },
      { height: 720 },
      { height: 1080 },
    ];
    // Data Saver ON -> cap at index 1 (360p)
    expect(
      computeHlsAutoLevelCapIndex(levels, {
        dataSaverEnabled: true,
        network: { tier: 'fast', downlinkMbps: 20, bufferHealthSec: 6, stallCount: 0 },
      })
    ).toBe(1);
    // 4G -> cap at index 1 (360p max, strictly 260p-360p)
    expect(
      computeHlsAutoLevelCapIndex(levels, {
        dataSaverEnabled: false,
        network: { tier: 'normal', downlinkMbps: 5, bufferHealthSec: 4, stallCount: 0 },
      })
    ).toBe(1);
    // Degraded 5G (stalls >= 2 or low buffer) -> cap at index 3 (720p)
    expect(
      computeHlsAutoLevelCapIndex(levels, {
        dataSaverEnabled: false,
        network: { tier: 'fast', downlinkMbps: 11, bufferHealthSec: 1.5, stallCount: 2 },
      })
    ).toBe(3);
    // Healthy 5G -> uncapped (-1, allows 1080p)
    expect(
      computeHlsAutoLevelCapIndex(levels, {
        dataSaverEnabled: false,
        network: { tier: 'fast', downlinkMbps: 11, bufferHealthSec: 4, stallCount: 0 },
      })
    ).toBe(-1);
  });

  it('builds HLS master playlist URL with optional Data Saver & maxQuality query params', () => {
    expect(buildHlsMasterStreamUrl('vid_1')).toContain('/api/v1/hls/vid_1/master.m3u8');
    const saverUrl = buildHlsMasterStreamUrl('vid_1', {
      dataSaverEnabled: true,
      maxQuality: '360p',
      networkType: '4g',
      downlinkMbps: 4.5,
      bufferHealthSec: 3.5,
    });
    expect(saverUrl).toContain('dataSaver=1');
    expect(saverUrl).toContain('maxQuality=360p');
    expect(saverUrl).toContain('networkType=4g');
  });

  it('skips next-video prebuffering when Data Saver is ON and prefetches first HLS segment when OFF', async () => {
    const skipped = await prebufferNextVideo(
      { id: 'next_vid_saver' },
      { dataSaverEnabled: true }
    );
    expect(skipped).toEqual({ status: 'skipped_data_saver' });

    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('master.m3u8')) {
        return new Response('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=500000\n/api/v1/hls/next_vid_1/360p/index.m3u8\n', { status: 200 });
      }
      if (url.endsWith('index.m3u8')) {
        return new Response('#EXTM3U\n#EXTINF:2.0,\n/api/v1/hls/next_vid_1/360p/segment/seg_0000.ts\n', { status: 200 });
      }
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await prebufferNextVideo(
      { id: 'next_vid_1', hlsMasterUrl: 'https://masti.example/api/v1/hls/next_vid_1/master.m3u8' },
      { dataSaverEnabled: false }
    );
    expect(res).toEqual({ status: 'prefetched_hls', bytesLoaded: 4 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not request an HLS playlist unless the video has a saved HLS URL', async () => {
    const streamUrl = 'https://masti.example/api/v1/media/stream/next_mp4?quality=auto';
    const fetchMock = vi.fn(async (_url: string) => new Response(new Uint8Array([1, 2, 3]), { status: 206 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await prebufferNextVideo(
      { id: 'next_mp4', fileUrl: streamUrl },
      { dataSaverEnabled: false }
    );

    expect(result.status).toBe('prefetched_range');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(streamUrl);
  });
});
