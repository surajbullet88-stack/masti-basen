import path from 'pathe';
import { db } from '../db';
import { MAX_UPLOAD_FILE_BYTES } from './uploadSafety';
import {
  isSafeHlsSegmentFilename,
  REAL_QUALITY_LEVELS,
  saveHlsVariantAssets,
} from './videoQuality';

export interface ServerStorageBridge {
  readUploadBuffer: (key: string) => Promise<Uint8Array>;
  saveUploadBuffer: (key: string, value: Uint8Array | string, contentType: string) => Promise<void>;
  resolveLocalUploadPath?: (key: string) => string | null;
  saveUploadFile?: (key: string, sourceFilePath: string, contentType: string) => Promise<number>;
  patchMediaRecord: (mediaId: string, patch: Record<string, unknown>) => Promise<unknown>;
}

type RealQuality = (typeof REAL_QUALITY_LEVELS)[number];

interface QualityEncodeSpec {
  shortSide: number;
  vBitrate: string;
  vMaxRate: string;
  vBufSize: string;
  aBitrate: string;
  bandwidthBps: number;
}

const QUALITY_SPECS: Record<RealQuality, QualityEncodeSpec> = {
  '260p': { shortSide: 260, vBitrate: '260k', vMaxRate: '340k', vBufSize: '600k', aBitrate: '64k', bandwidthBps: 300_000 },
  '360p': { shortSide: 360, vBitrate: '450k', vMaxRate: '560k', vBufSize: '960k', aBitrate: '64k', bandwidthBps: 520_000 },
  '460p': { shortSide: 460, vBitrate: '750k', vMaxRate: '920k', vBufSize: '1500k', aBitrate: '96k', bandwidthBps: 850_000 },
  '720p': { shortSide: 720, vBitrate: '1300k', vMaxRate: '1650k', vBufSize: '2600k', aBitrate: '96k', bandwidthBps: 1_400_000 },
  '1080p': { shortSide: 1080, vBitrate: '2500k', vMaxRate: '3100k', vBufSize: '5000k', aBitrate: '128k', bandwidthBps: 2_800_000 },
};

function getBuiltin(name: string): any | null {
  try {
    const getter = (process as any)?.getBuiltinModule;
    return typeof getter === 'function' ? getter(name) : null;
  } catch {
    return null;
  }
}

let cachedFfmpegAvailable: boolean | null = null;

export function isServerFfmpegAvailable(): boolean {
  if (cachedFfmpegAvailable !== null) return cachedFfmpegAvailable;
  const cp = getBuiltin('node:child_process');
  const fs = getBuiltin('node:fs');
  const os = getBuiltin('node:os');
  if (!cp || !fs || !os || typeof cp.execFileSync !== 'function') {
    cachedFfmpegAvailable = false;
    return false;
  }
  try {
    cp.execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 4000 });
    cp.execFileSync('ffprobe', ['-version'], { stdio: 'ignore', timeout: 4000 });
    cachedFfmpegAvailable = true;
  } catch {
    cachedFfmpegAvailable = false;
  }
  return cachedFfmpegAvailable;
}

function isTestRuntime(): boolean {
  return process.env['VITEST'] === 'true' || process.env['NODE_ENV'] === 'test';
}

function execFileAsync(cmd: string, args: string[], timeoutMs = 120_000): Promise<{ stdout: string; stderr: string }> {
  const cp = getBuiltin('node:child_process');
  if (!cp || typeof cp.execFile !== 'function') {
    return Promise.reject(new Error('node:child_process unavailable'));
  }
  return new Promise((resolve, reject) => {
    cp.execFile(
      cmd,
      args,
      { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (err: any, stdout: string, stderr: string) => {
        if (err) {
          const msg = (stderr || err?.message || `Failed to run ${cmd}`).trim();
          reject(new Error(msg));
        } else {
          resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
        }
      }
    );
  });
}

function computeVariantDimensions(width: number, height: number, quality: RealQuality): { width: number; height: number } | null {
  const size = QUALITY_SPECS[quality].shortSide;
  if (width <= 0 || height <= 0 || Math.min(width, height) < size) return null;
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  return width >= height
    ? { width: even((width / height) * size), height: size }
    : { width: size, height: even((height / width) * size) };
}

async function probeVideoWithFfprobe(filePath: string): Promise<{
  width?: number | undefined;
  height?: number | undefined;
  duration?: number | undefined;
  hasAudio: boolean;
}> {
  const { stdout } = await execFileAsync(
    'ffprobe',
    ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', filePath],
    20_000
  );
  const parsed = JSON.parse(stdout || '{}');
  const streams: any[] = Array.isArray(parsed.streams) ? parsed.streams : [];
  const videoStream = streams.find((s) => s?.codec_type === 'video');
  const hasAudio = streams.some((s) => s?.codec_type === 'audio');

  let width = Number(videoStream?.width) || 0;
  let height = Number(videoStream?.height) || 0;
  let rotate = Number(videoStream?.tags?.rotate || 0);
  if (!rotate && Array.isArray(videoStream?.side_data_list)) {
    const displayMatrix = videoStream.side_data_list.find((sd: any) => typeof sd?.rotation === 'number');
    if (displayMatrix) rotate = Number(displayMatrix.rotation) || 0;
  }
  if (Math.abs(rotate) % 180 === 90 && width > 0 && height > 0) {
    [width, height] = [height, width];
  }

  const rawDuration = Number(parsed?.format?.duration || videoStream?.duration || 0);
  const duration = Number.isFinite(rawDuration) && rawDuration > 0 ? Number(rawDuration.toFixed(2)) : undefined;

  return {
    width: width > 0 ? width : undefined,
    height: height > 0 ? height : undefined,
    duration,
    hasAudio,
  };
}

export async function processPendingMediaQualitiesNow(
  mediaId: string,
  storage: ServerStorageBridge
): Promise<boolean> {
  if (!isServerFfmpegAvailable()) return false;
  const fs = getBuiltin('node:fs');
  const os = getBuiltin('node:os');
  if (!fs || !os) return false;

  const initial = db.getMediaById(mediaId);
  if (!initial || initial.mediaType !== 'video' || !initial.storedName || initial.storedName.startsWith('external_')) {
    return false;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-autoq-'));
  try {
    const srcExt = path.posix.extname(initial.storedName) || '.mp4';
    const existingLocalPath = storage.resolveLocalUploadPath?.(initial.storedName) ?? null;
    const sourcePath = existingLocalPath || path.join(tmpDir, `source${srcExt}`);
    if (existingLocalPath) {
      const stat = fs.statSync(existingLocalPath);
      if (stat.size < 64 || stat.size > MAX_UPLOAD_FILE_BYTES) {
        await storage.patchMediaRecord(mediaId, { qualityStatus: 'failed' }).catch(() => undefined);
        return false;
      }
    } else {
      let sourceBytes: Uint8Array | null = null;
      try {
        sourceBytes = await storage.readUploadBuffer(initial.storedName);
      } catch {
        await storage.patchMediaRecord(mediaId, { qualityStatus: 'failed' }).catch(() => undefined);
        return false;
      }
      if (!sourceBytes || sourceBytes.byteLength < 64 || sourceBytes.byteLength > MAX_UPLOAD_FILE_BYTES) {
        await storage.patchMediaRecord(mediaId, { qualityStatus: 'failed' }).catch(() => undefined);
        return false;
      }
      fs.writeFileSync(sourcePath, Buffer.from(sourceBytes));
    }

    let probed: {
      width?: number | undefined;
      height?: number | undefined;
      duration?: number | undefined;
      hasAudio: boolean;
    } = { hasAudio: false };
    try {
      probed = await probeVideoWithFfprobe(sourcePath);
    } catch {
      // Fallback to stored metadata if ffprobe cannot inspect container
      probed = { width: initial.width, height: initial.height, duration: initial.duration, hasAudio: true };
    }

    const width = probed.width || initial.width || 0;
    const height = probed.height || initial.height || 0;
    const duration = probed.duration || initial.duration;
    const sourceShortSide = width > 0 && height > 0 ? Math.min(width, height) : initial.sourceShortSide;

    if (width <= 0 || height <= 0) {
      await storage.patchMediaRecord(mediaId, { qualityStatus: 'failed' });
      return false;
    }

    const eligible = REAL_QUALITY_LEVELS.filter((q) => Boolean(computeVariantDimensions(width, height, q)));
    if (eligible.length === 0) {
      await storage.patchMediaRecord(mediaId, {
        width,
        height,
        duration,
        sourceShortSide,
        qualityStatus: 'ready',
      });
      return true;
    }

    const safeBaseId = String(initial.id || 'media').replace(/[^a-zA-Z0-9._-]/g, '_') || 'media';
    let completedCount = 0;

    for (const quality of eligible) {
      const dims = computeVariantDimensions(width, height, quality);
      if (!dims) continue;

      const latest = db.getMediaById(mediaId) || initial;
      const existingMp4Key = latest.qualityFiles?.[quality];
      const existingHls = latest.hlsFiles?.[quality];
      const hasValidHls = Boolean(existingHls?.playlist && Array.isArray(existingHls?.segments) && existingHls.segments.length > 0);

      if (existingMp4Key && hasValidHls) {
        completedCount += 1;
        continue;
      }

      const spec = QUALITY_SPECS[quality];
      const mp4Key = existingMp4Key || `qualities/${safeBaseId}_${quality}.mp4`;
      const mp4TmpPath = path.join(tmpDir, `${quality}.mp4`);
      const hlsDir = path.join(tmpDir, `hls_${quality}`);

      try {
        let mp4Size = Number(latest.qualitySizes?.[quality] || 0);
        if (!existingMp4Key) {
          const ffmpegArgs = [
            '-y',
            '-i',
            sourcePath,
            '-vf',
            `scale=${dims.width}:${dims.height}:flags=lanczos`,
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-profile:v',
            quality === '1080p' ? 'high' : 'main',
            '-pix_fmt',
            'yuv420p',
            '-b:v',
            spec.vBitrate,
            '-maxrate',
            spec.vMaxRate,
            '-bufsize',
            spec.vBufSize,
            '-g',
            '60',
            '-keyint_min',
            '60',
            '-sc_threshold',
            '0',
            ...(probed.hasAudio ? ['-c:a', 'aac', '-b:a', spec.aBitrate, '-ac', '2', '-ar', '44100'] : ['-an']),
            '-movflags',
            '+faststart',
            mp4TmpPath,
          ];
          await execFileAsync('ffmpeg', ffmpegArgs, 1_800_000);
          const mp4Stat = fs.statSync(mp4TmpPath);
          if (mp4Stat.size < 1000) {
            throw new Error(`Encoded ${quality} MP4 is empty`);
          }
          if (typeof storage.saveUploadFile === 'function') {
            mp4Size = await storage.saveUploadFile(mp4Key, mp4TmpPath, 'video/mp4');
          } else {
            const mp4Bytes = new Uint8Array(fs.readFileSync(mp4TmpPath));
            await storage.saveUploadBuffer(mp4Key, mp4Bytes, 'video/mp4');
            mp4Size = mp4Bytes.byteLength;
          }
        } else {
          const existingLocalQuality = storage.resolveLocalUploadPath?.(existingMp4Key) ?? null;
          if (existingLocalQuality) {
            fs.copyFileSync(existingLocalQuality, mp4TmpPath);
            if (!mp4Size) mp4Size = fs.statSync(mp4TmpPath).size;
          } else {
            const existingBytes = await storage.readUploadBuffer(existingMp4Key);
            fs.writeFileSync(mp4TmpPath, Buffer.from(existingBytes));
            if (!mp4Size) mp4Size = existingBytes.byteLength;
          }
        }

        let hlsEntry = existingHls;
        if (!hasValidHls) {
          fs.mkdirSync(hlsDir, { recursive: true });
          const playlistTmpPath = path.join(hlsDir, 'index.m3u8');
          const segPattern = path.join(hlsDir, 'seg_%04d.ts');
          await execFileAsync(
            'ffmpeg',
            [
              '-y',
              '-i',
              mp4TmpPath,
              '-c',
              'copy',
              '-f',
              'hls',
              '-hls_time',
              '2',
              '-hls_playlist_type',
              'vod',
              '-hls_list_size',
              '0',
              '-hls_segment_filename',
              segPattern,
              playlistTmpPath,
            ],
            600_000
          );

          const playlistText = fs.readFileSync(playlistTmpPath, 'utf-8');
          const segmentFiles: Array<{ filename: string; bytes: Uint8Array }> = [];
          for (const fname of fs.readdirSync(hlsDir).sort()) {
            if (fname === 'index.m3u8' || !isSafeHlsSegmentFilename(fname)) continue;
            segmentFiles.push({
              filename: fname,
              bytes: new Uint8Array(fs.readFileSync(path.join(hlsDir, fname))),
            });
          }

          const savedHls = await saveHlsVariantAssets(
            latest,
            quality,
            playlistText,
            segmentFiles,
            storage.saveUploadBuffer,
            {
              format: 'mpegts',
              ...(typeof duration === 'number' ? { duration } : {}),
              bandwidth: spec.bandwidthBps,
            }
          );
          if (savedHls.ok) {
            hlsEntry = savedHls.hlsEntry;
          }
        }

        await storage.patchMediaRecord(mediaId, {
          width,
          height,
          duration,
          sourceShortSide,
          qualityFiles: { [quality]: mp4Key },
          qualitySizes: { [quality]: mp4Size },
          ...(hlsEntry ? { hlsFiles: { [quality]: hlsEntry }, hlsStatus: 'ready' } : {}),
        });
        completedCount += 1;
      } catch (err: any) {
        console.warn(`[MastiBase] Server quality generation skipped ${quality} for ${mediaId}:`, err?.message || err);
      } finally {
        try { if (fs.existsSync(mp4TmpPath)) fs.unlinkSync(mp4TmpPath); } catch {}
        try { if (fs.existsSync(hlsDir)) fs.rmSync(hlsDir, { recursive: true, force: true }); } catch {}
      }
    }

    await storage.patchMediaRecord(mediaId, {
      width,
      height,
      duration,
      sourceShortSide,
      qualityStatus: completedCount > 0 ? 'ready' : 'failed',
      ...(completedCount > 0 ? { hlsStatus: 'ready' } : {}),
    });

    return completedCount > 0;
  } catch (err: any) {
    console.warn(`[MastiBase] Server auto-quality job failed for ${mediaId}:`, err?.message || err);
    await storage.patchMediaRecord(mediaId, { qualityStatus: 'failed' }).catch(() => undefined);
    return false;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

const queuedOrActiveIds = new Set<string>();
const sweptMediaIds = new Set<string>();
const pendingQueue: Array<{ mediaId: string; storage: ServerStorageBridge }> = [];
let workerActive = false;
let lastSweepAt = 0;

function drainQueue(): void {
  if (workerActive) return;
  const next = pendingQueue.shift();
  if (!next) return;
  workerActive = true;
  void processPendingMediaQualitiesNow(next.mediaId, next.storage)
    .catch(() => false)
    .finally(() => {
      queuedOrActiveIds.delete(next.mediaId);
      workerActive = false;
      if (pendingQueue.length > 0) {
        setTimeout(drainQueue, 50);
      }
    });
}

export function scheduleServerAutoQuality(
  mediaId: string,
  storage: ServerStorageBridge,
  options?: { force?: boolean }
): boolean {
  if (!mediaId || !isServerFfmpegAvailable()) return false;
  if (isTestRuntime() && !options?.force) return false;
  sweptMediaIds.delete(mediaId);
  if (queuedOrActiveIds.has(mediaId)) return true;

  queuedOrActiveIds.add(mediaId);
  pendingQueue.push({ mediaId, storage });
  setTimeout(drainQueue, 150);
  return true;
}

export function schedulePendingVideosSweep(
  storage: ServerStorageBridge,
  options?: { force?: boolean }
): boolean {
  if (!isServerFfmpegAvailable()) return false;
  if (isTestRuntime() && !options?.force) return false;

  const now = Date.now();
  if (!options?.force && now - lastSweepAt < 30_000) {
    return false;
  }
  lastSweepAt = now;

  let scheduledAny = false;
  const videos = db.getAllMedia({ mediaType: 'video' });
  for (const item of videos) {
    if (!item || !item.storedName || item.storedName.startsWith('external_')) continue;
    if (!options?.force && sweptMediaIds.has(item.id)) continue;

    const eligible = item.width && item.height
      ? REAL_QUALITY_LEVELS.filter((q) => Boolean(computeVariantDimensions(item.width!, item.height!, q)))
      : [...REAL_QUALITY_LEVELS];
    const hasMissingQuality =
      eligible.length > 0 &&
      eligible.some((q) => !item.qualityFiles?.[q] || !item.hlsFiles?.[q]?.playlist);

    if (item.qualityStatus === 'failed' && typeof storage.resolveLocalUploadPath === 'function' && !storage.resolveLocalUploadPath(item.storedName)) {
      sweptMediaIds.add(item.id);
      continue;
    }

    if (item.qualityStatus === 'pending' || item.qualityStatus === 'failed' || !item.qualityStatus || hasMissingQuality) {
      if (scheduleServerAutoQuality(item.id, storage, options)) {
        sweptMediaIds.add(item.id);
        scheduledAny = true;
      }
    }
  }
  return scheduledAny;
}