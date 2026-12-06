import { it, expect } from 'vitest';
import {
  buildQualityOptions,
  normalizeQuality,
  verifyAndSaveQualityMp4,
  buildMasterM3u8,
  rewriteVariantPlaylistUrls,
  isSafeHlsSegmentFilename,
  buildAdaptiveStreamMeta,
  parseByteRange,
  normalizeStorageKey,
  saveHlsVariantAssets,
} from './videoQuality';
import { getTrustedBaseUrl, normalizeMediaBaseUrl } from '../middleware/auth';
import { normalizeClientMediaUrl, toAbsoluteShareUrl } from '@/legacy-app/utils/apiUrl';

it('advertises only saved separate quality files', () => {
  const result = buildQualityOptions('video', '', 1920, 1080, {
    '260p': 'qualities/test_260p.mp4',
    '720p': 'qualities/test_720p.mp4',
  });
  expect(result.qualities.map(q => q.quality)).toEqual(['auto', '720p', '260p']);
  expect(result.qualityUrls['1080p']).toBeUndefined();
  expect(result.qualityUrls['360p']).toBeUndefined();
  expect(result.qualityUrls['720p']).toBe('/api/v1/media/stream/video?quality=720p');
  expect(result.qualityUrls['260p']).toBe('/api/v1/media/stream/video?quality=260p');

  const hlsOnly = buildQualityOptions('hls-only', '', 1920, 1080, {}, { '1080p': { playlist: 'hls/video/1080p/index.m3u8' } });
  expect(hlsOnly.qualities.map(q => q.quality)).toEqual(['auto']);
});

it('normalizes requested quality aliases cleanly', () => {
  expect(normalizeQuality('1080')).toBe('1080p');
  expect(normalizeQuality('480p')).toBe('460p');
  expect(normalizeQuality('240p')).toBe('260p');
  expect(normalizeQuality('unknown')).toBe('auto');
});

it('rejects invalid quality or missing MP4 file before saving', async () => {
  const noopSave = async () => {};
  const invalid = await verifyAndSaveQualityMp4({ id: 'v1' }, '999p', undefined, noopSave);
  expect(invalid).toEqual({ ok: false, status: 400, error: 'Invalid quality' });

  const missing = await verifyAndSaveQualityMp4({ id: 'v1' }, '360p', undefined, noopSave);
  expect(missing).toEqual({ ok: false, status: 400, error: 'Quality file missing' });
});

it('builds HLS master.m3u8 from persisted qualities and enforces dataSaver & maxQuality caps', () => {
  const sampleItem: any = {
    id: 'vid_100',
    storedName: 'vid_100.mp4',
    width: 1080,
    height: 1920,
    fileSize: 5_000_000,
    duration: 15,
    qualityFiles: {
      '260p': 'qualities/vid_100_260p.mp4',
      '360p': 'qualities/vid_100_360p.mp4',
      '460p': 'qualities/vid_100_460p.mp4',
      '720p': 'qualities/vid_100_720p.mp4',
      '1080p': 'qualities/vid_100_1080p.mp4',
    },
    hlsFiles: {
      '260p': { playlist: 'hls/vid_100/260p/index.m3u8', segments: ['hls/vid_100/260p/seg_0000.ts'] },
      '360p': { playlist: 'hls/vid_100/360p/index.m3u8', segments: ['hls/vid_100/360p/seg_0000.ts'] },
      '460p': { playlist: 'hls/vid_100/460p/index.m3u8', segments: ['hls/vid_100/460p/seg_0000.ts'] },
      '720p': { playlist: 'hls/vid_100/720p/index.m3u8', segments: ['hls/vid_100/720p/seg_0000.ts'] },
      '1080p': { playlist: 'hls/vid_100/1080p/index.m3u8', segments: ['hls/vid_100/1080p/seg_0000.ts'] },
    },
  };

  const fullManifest = buildMasterM3u8({
    item: sampleItem,
    baseUrl: 'https://masti.example',
  });
  expect(fullManifest).toContain('#EXTM3U');
  expect(fullManifest).toContain('https://masti.example/api/v1/hls/vid_100/1080p/index.m3u8');
  expect(fullManifest).toContain('https://masti.example/api/v1/hls/vid_100/260p/index.m3u8');
  // Portrait resolution should be preserved (e.g. 1080x1920, not 1920x1080)
  expect(fullManifest).toContain('RESOLUTION=1080x1920');

  const saverManifest = buildMasterM3u8({
    item: sampleItem,
    baseUrl: 'https://masti.example',
    dataSaver: true,
  });
  expect(saverManifest).toContain('/260p/index.m3u8');
  expect(saverManifest).toContain('/360p/index.m3u8');
  expect(saverManifest).not.toContain('/720p/index.m3u8');
  expect(saverManifest).not.toContain('/1080p/index.m3u8');

  const max720Manifest = buildMasterM3u8({
    item: sampleItem,
    baseUrl: 'https://masti.example',
    maxQuality: '720p',
  });
  expect(max720Manifest).toContain('/720p/index.m3u8');
  expect(max720Manifest).not.toContain('/1080p/index.m3u8');

  // 4G Network -> capped strictly to 260p-360p
  const fourGManifest = buildMasterM3u8({
    item: sampleItem,
    baseUrl: 'https://masti.example',
    networkType: '4g',
    downlinkMbps: 5.0,
  });
  expect(fourGManifest).toContain('/260p/index.m3u8');
  expect(fourGManifest).toContain('/360p/index.m3u8');
  expect(fourGManifest).not.toContain('/460p/index.m3u8');
  expect(fourGManifest).not.toContain('/720p/index.m3u8');
  expect(fourGManifest).not.toContain('/1080p/index.m3u8');

  // Healthy 5G -> includes 1080p Full HD
  const fiveGManifest = buildMasterM3u8({
    item: sampleItem,
    baseUrl: 'https://masti.example',
    networkType: '5g',
    downlinkMbps: 10.0,
    bufferHealthSec: 3.0,
  });
  expect(fiveGManifest).toContain('/1080p/index.m3u8');

  // Weak 5G (slow throughput) -> caps at 360p instead of forcing 1080p
  const weak5gManifest = buildMasterM3u8({
    item: sampleItem,
    baseUrl: 'https://masti.example',
    networkType: '5g',
    downlinkMbps: 6.0,
    bufferHealthSec: 3.0,
  });
  expect(weak5gManifest).toContain('/360p/index.m3u8');
  expect(weak5gManifest).not.toContain('/720p/index.m3u8');
  expect(weak5gManifest).not.toContain('/1080p/index.m3u8');

  // Low-buffer 5G -> caps at 720p instead of forcing 1080p
  const lowBuffer5gManifest = buildMasterM3u8({
    item: sampleItem,
    baseUrl: 'https://masti.example',
    networkType: '5g',
    downlinkMbps: 15.0,
    bufferHealthSec: 1.5,
  });
  expect(lowBuffer5gManifest).toContain('/720p/index.m3u8');
  expect(lowBuffer5gManifest).not.toContain('/1080p/index.m3u8');
});

it('falls back cleanly to original HD HLS playlist when variants are pending', () => {
  const pendingItem: any = {
    id: 'vid_orig',
    storedName: 'vid_orig.mp4',
    width: 1080,
    height: 1920,
    fileSize: 4_000_000,
    duration: 10,
    qualityFiles: {},
  };

  const missingManifest = buildMasterM3u8({ item: pendingItem, baseUrl: 'https://masti.example' });
  expect(missingManifest).not.toContain('/original/index.m3u8');

  const manifest = buildMasterM3u8({
    item: { ...pendingItem, hlsFiles: { original: { playlist: 'hls/vid_orig/original/index.m3u8', segments: ['hls/vid_orig/original/seg_0000.ts'] } } },
    baseUrl: 'https://masti.example',
  });
  expect(manifest).toContain('NAME="original"');
  expect(manifest).toContain('https://masti.example/api/v1/hls/vid_orig/original/index.m3u8');
});

it('rewrites variant HLS segment & EXT-X-MAP URIs safely and rejects traversal filenames', () => {
  const rawPlaylist = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-TARGETDURATION:2',
    '#EXT-X-MAP:URI="init.mp4"',
    '#EXTINF:2.000,',
    'seg_0000.ts',
    '#EXTINF:2.000,',
    'seg_0001.m4s',
    '#EXT-X-ENDLIST',
  ].join('\n');

  const rewritten = rewriteVariantPlaylistUrls(rawPlaylist, 'https://cdn.masti/api/v1/hls/v1/720p/segment/');
  expect(rewritten).toContain('#EXT-X-MAP:URI="https://cdn.masti/api/v1/hls/v1/720p/segment/init.mp4"');
  expect(rewritten).toContain('https://cdn.masti/api/v1/hls/v1/720p/segment/seg_0000.ts');
  expect(rewritten).toContain('https://cdn.masti/api/v1/hls/v1/720p/segment/seg_0001.m4s');

  expect(isSafeHlsSegmentFilename('seg_0001.ts')).toBe(true);
  expect(isSafeHlsSegmentFilename('init.mp4')).toBe(true);
  expect(isSafeHlsSegmentFilename('../secret.ts')).toBe(false);
  expect(isSafeHlsSegmentFilename('folder/seg.ts')).toBe(false);
  expect(isSafeHlsSegmentFilename('shell.sh')).toBe(false);
});

it('builds adaptive stream metadata and validates byte-range & storage key helpers', () => {
  const meta = buildAdaptiveStreamMeta(
    {
      id: 'v99',
      fileUrl: '/api/v1/media/stream/v99',
      qualityFiles: { '360p': 'q/360.mp4', '720p': 'q/720.mp4' },
    },
    'https://masti.example'
  );
  expect(meta.hlsMasterUrl).toBeUndefined();
  expect(meta.dataSaverUrl).toBe('https://masti.example/api/v1/media/stream/v99?quality=360p');
  expect(meta.availableQualities).toEqual(['360p', '720p']);
  expect(meta.adaptiveConfig).toBeUndefined();

  const hlsMeta = buildAdaptiveStreamMeta(
    {
      id: 'v99',
      qualityFiles: { '360p': 'q/360.mp4' },
      hlsFiles: { '360p': { playlist: 'hls/v99/360p/index.m3u8', segments: ['hls/v99/360p/seg_0000.ts'] } },
    },
    'https://masti.example'
  );
  expect(hlsMeta.hlsMasterUrl).toBe('https://masti.example/api/v1/hls/v99/master.m3u8');
  expect(hlsMeta.adaptiveConfig?.targetSegmentDuration).toBe(2);

  expect(parseByteRange('bytes=0-1023', 4096)).toEqual({ status: 206, start: 0, end: 1023 });
  expect(parseByteRange('bytes=5000-6000', 4096)).toEqual({ status: 416, start: 0, end: 0 });
  expect(parseByteRange(null, 4096)).toEqual({ status: 200, start: 0, end: 4095 });

  expect(normalizeStorageKey('hls/vid_1/720p/seg_0000.ts')).toBe('hls/vid_1/720p/seg_0000.ts');
  expect(normalizeStorageKey('../../etc/passwd')).toBeNull();
});

it('rejects HLS playlists that reference segments which were not uploaded', async () => {
  const savedNames: string[] = [];
  const save = async (name: string) => { savedNames.push(name); };
  const item = { id: 'vid_hls', storedName: 'vid_hls.mp4' };
  const result = await saveHlsVariantAssets(
    item,
    '360p',
    '#EXTM3U\n#EXTINF:2.0,\nmissing.ts\n#EXT-X-ENDLIST',
    [{ filename: 'seg_0000.ts', bytes: new Uint8Array([1]) }],
    save
  );

  expect(result).toEqual({ ok: false, status: 400, error: 'HLS playlist references a segment that was not uploaded' });
  expect(savedNames).toEqual([]);
});

it('rejects HLS segment bytes that do not match the declared format', async () => {
  const savedNames: string[] = [];
  const result = await saveHlsVariantAssets(
    { id: 'vid_hls_invalid', storedName: 'vid_hls_invalid.mp4' },
    '360p',
    '#EXTM3U\n#EXTINF:2.0,\nseg_0000.ts\n#EXT-X-ENDLIST',
    [{ filename: 'seg_0000.ts', bytes: new TextEncoder().encode('<html>not a video segment</html>') }],
    async name => { savedNames.push(name); }
  );

  expect(result).toMatchObject({ ok: false, status: 400 });
  expect(savedNames).toEqual([]);
});

it('stores a valid HLS playlist and only its uploaded segments', async () => {
  const initMp4 = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
  const mediaSegment = new Uint8Array([0, 0, 0, 8, 0x6d, 0x6f, 0x6f, 0x66]);
  const savedNames: string[] = [];
  const result = await saveHlsVariantAssets(
    { id: 'vid_hls_saved', storedName: 'vid_hls_saved.mp4' },
    '360p',
    '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:2.0,\nseg_0000.m4s\n#EXT-X-ENDLIST',
    [
      { filename: 'init.mp4', bytes: initMp4 },
      { filename: 'seg_0000.m4s', bytes: mediaSegment },
    ],
    async name => { savedNames.push(name); },
    { format: 'cmaf' }
  );

  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error);
  expect(result.hlsEntry.playlist).toBe('hls/vid_hls_saved/360p/index.m3u8');
  expect(result.hlsEntry.segments).toEqual([
    'hls/vid_hls_saved/360p/init.mp4',
    'hls/vid_hls_saved/360p/seg_0000.m4s',
  ]);
  expect(savedNames).toHaveLength(3);
});

it('never emits localhost in getTrustedBaseUrl, normalizeMediaBaseUrl, or buildAdaptiveStreamMeta', () => {
  expect(getTrustedBaseUrl({ headers: { host: 'localhost:3000', 'x-forwarded-proto': 'http' } })).toBe('');
  expect(getTrustedBaseUrl({ headers: { host: '127.0.0.1:3000', 'x-forwarded-proto': 'http' } })).toBe('');
  expect(getTrustedBaseUrl({ headers: { host: 'localhost', 'x-forwarded-host': 'evil.attacker' } })).toBe('');
  expect(
    getTrustedBaseUrl({ headers: { host: 'masti-basen.lovable.app', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'evil.attacker' } })
  ).toBe('https://masti-basen.lovable.app');

  expect(normalizeMediaBaseUrl('http://localhost/uploads/video_20261205_225730.mp4', '')).toBe('/uploads/video_20261205_225730.mp4');
  expect(normalizeMediaBaseUrl('http://127.0.0.1:3000/api/v1/media/stream/v1?quality=720p', 'https://masti-basen.lovable.app')).toBe(
    'https://masti-basen.lovable.app/api/v1/media/stream/v1?quality=720p'
  );
  expect(normalizeMediaBaseUrl('https://cdn.example.com/clip.mp4', '')).toBe('https://cdn.example.com/clip.mp4');

  const localStoredMeta = buildAdaptiveStreamMeta(
    {
      id: 'v_local',
      fileUrl: 'http://localhost/uploads/video_20261205_225730.mp4',
      qualityFiles: { '360p': 'q/360.mp4', '720p': 'q/720.mp4', '1080p': 'q/1080.mp4' },
      hlsFiles: { '360p': { playlist: 'hls/v_local/360p/index.m3u8', segments: ['hls/v_local/360p/seg_0000.ts'] } },
    },
    ''
  );
  expect(localStoredMeta.dataSaverUrl).toBe('/api/v1/media/stream/v_local?quality=360p');
  expect(localStoredMeta.hlsMasterUrl).toBe('/api/v1/hls/v_local/master.m3u8');
  expect(JSON.stringify(localStoredMeta)).not.toContain('localhost');
});

it('normalizes client quality, HLS, and upload URLs without localhost while preserving external CDN URLs', () => {
  expect(normalizeClientMediaUrl('http://localhost/api/v1/media/stream/vid_1?quality=720p')).toBe(
    '/api/v1/media/stream/vid_1?quality=720p'
  );
  expect(normalizeClientMediaUrl('http://localhost:3000/api/v1/hls/vid_1/master.m3u8')).toBe(
    '/api/v1/hls/vid_1/master.m3u8'
  );
  expect(normalizeClientMediaUrl('http://127.0.0.1:3000/uploads/sample.mp4')).toBe('/uploads/sample.mp4');
  expect(normalizeClientMediaUrl('https://masti-basen.lovable.app/api/v1/media/stream/vid_1?quality=1080p')).toBe(
    'https://masti-basen.lovable.app/api/v1/media/stream/vid_1?quality=1080p'
  );
  expect(normalizeClientMediaUrl('https://cdn.example.com/public-video.mp4')).toBe(
    'https://cdn.example.com/public-video.mp4'
  );
  expect(toAbsoluteShareUrl('http://localhost/api/v1/media/stream/vid_1')).toBe(
    'https://masti-basen.lovable.app/api/v1/media/stream/vid_1'
  );
});
