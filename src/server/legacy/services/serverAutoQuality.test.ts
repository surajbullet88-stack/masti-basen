import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { db } from '../db';
import {
  isServerFfmpegAvailable,
  processPendingMediaQualitiesNow,
  schedulePendingVideosSweep,
  scheduleServerAutoQuality,
  type ServerStorageBridge,
} from './serverAutoQuality';

describe('server automatic quality encoding without opening UI', () => {
  it('skips implicit background scheduling inside unit test runs unless forced and ignores external URLs', async () => {
    const storage: ServerStorageBridge = {
      readUploadBuffer: vi.fn(async () => new Uint8Array()),
      saveUploadBuffer: vi.fn(async () => undefined),
      patchMediaRecord: vi.fn(async () => null),
    };

    expect(scheduleServerAutoQuality('video-123', storage)).toBe(false);
    expect(schedulePendingVideosSweep(storage)).toBe(false);
    expect(storage.readUploadBuffer).not.toHaveBeenCalled();

    const prev = JSON.parse(JSON.stringify(db.__snapshot()));
    try {
      db.__hydrate({
        users: prev.users || [],
        media_files: [
          {
            id: 'ext_vid_1',
            userId: 'u1',
            originalName: 'ext.mp4',
            storedName: 'external_123_ext.mp4',
            mediaType: 'video',
            mimeType: 'video/mp4',
            fileSize: 1000,
            fileUrl: 'https://cdn.example.com/ext.mp4',
            createdAt: new Date().toISOString(),
            viewsCount: 0,
            likesCount: 0,
            commentsCount: 0,
            sharesCount: 0,
            savesCount: 0,
          } as any,
        ],
      });
      const processedExt = await processPendingMediaQualitiesNow('ext_vid_1', storage);
      expect(processedExt).toBe(false);
      expect(storage.readUploadBuffer).not.toHaveBeenCalled();
    } finally {
      db.__hydrate(prev);
    }
  });

  it('encodes all eligible MP4 qualities (260p-720p) and HLS segments automatically via FFmpeg on the server', async () => {
    if (!isServerFfmpegAvailable()) {
      return;
    }

    const prev = JSON.parse(JSON.stringify(db.__snapshot()));
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-test-src-'));
    const sampleMp4Path = path.join(tmpDir, 'source_720p.mp4');

    try {
      execFileSync(
        'ffmpeg',
        [
          '-y',
          '-f',
          'lavfi',
          '-i',
          'testsrc=size=720x1280:rate=24:duration=1',
          '-f',
          'lavfi',
          '-i',
          'sine=frequency=440:duration=1',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          '-shortest',
          sampleMp4Path,
        ],
        { stdio: 'ignore', timeout: 30_000 }
      );
      const sourceBytes = new Uint8Array(fs.readFileSync(sampleMp4Path));

      const store = new Map<string, Uint8Array | string>();
      store.set('test_720p_src.mp4', sourceBytes);

      db.__hydrate({
        users: prev.users || [],
        media_files: [
          {
            id: 'srv_auto_vid_1',
            userId: 'u1',
            originalName: 'test_720p_src.mp4',
            storedName: 'test_720p_src.mp4',
            mediaType: 'video',
            mimeType: 'video/mp4',
            fileSize: sourceBytes.byteLength,
            fileUrl: '/uploads/test_720p_src.mp4',
            qualityFiles: {},
            qualityStatus: 'pending',
            createdAt: new Date().toISOString(),
            viewsCount: 0,
            likesCount: 0,
            commentsCount: 0,
            sharesCount: 0,
            savesCount: 0,
          } as any,
        ],
      });

      const storage: ServerStorageBridge = {
        readUploadBuffer: async (key) => {
          const val = store.get(key);
          if (!val) throw new Error(`Missing key: ${key}`);
          return typeof val === 'string' ? new TextEncoder().encode(val) : val;
        },
        saveUploadBuffer: async (key, value) => {
          store.set(key, value);
        },
        patchMediaRecord: async (mediaId, patch) => {
          const cur = db.getMediaById(mediaId);
          if (!cur) return null;
          const merged: Record<string, any> = { ...patch };
          if (patch['qualityFiles']) {
            merged['qualityFiles'] = { ...(cur.qualityFiles || {}), ...(patch['qualityFiles'] as any) };
          }
          if (patch['qualitySizes']) {
            merged['qualitySizes'] = { ...(cur.qualitySizes || {}), ...(patch['qualitySizes'] as any) };
          }
          if (patch['hlsFiles']) {
            merged['hlsFiles'] = { ...(cur.hlsFiles || {}), ...(patch['hlsFiles'] as any) };
          }
          return db.updateMediaFile(mediaId, merged as any);
        },
      };

      const ok = await processPendingMediaQualitiesNow('srv_auto_vid_1', storage);
      expect(ok).toBe(true);

      const updated = db.getMediaById('srv_auto_vid_1')!;
      expect(updated.qualityStatus).toBe('ready');
      expect(updated.hlsStatus).toBe('ready');
      expect(updated.sourceShortSide).toBe(720);
      expect(Object.keys(updated.qualityFiles || {}).sort()).toEqual(['260p', '360p', '460p', '720p']);
      expect(Object.keys(updated.hlsFiles || {}).sort()).toEqual(['260p', '360p', '460p', '720p']);
      expect(store.has('qualities/srv_auto_vid_1_360p.mp4')).toBe(true);
      expect(store.has('qualities/srv_auto_vid_1_720p.mp4')).toBe(true);
      expect(store.has('hls/srv_auto_vid_1/360p/index.m3u8')).toBe(true);
    } finally {
      db.__hydrate(prev);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 60_000);
});