import { afterEach, describe, expect, it, vi } from 'vitest';
import app from '../app';
import { db } from '../db';
import jwt from '../shims/jsonwebtoken';
import { getJwtSecret } from '../middleware/auth';
import { createRes } from '../shims/express';
import { validateRemoteMediaUrl } from './urlSafety';

const CREATOR_ID = 'usr_url_test_creator';
const CREATOR_EMAIL = 'urltester@gmail.com';
const CREATOR_KEY = 'mb_live_url_test_creator_key_123456';

function withIsolatedDb<T>(fn: () => Promise<T> | T): Promise<T> {
  const prev = JSON.parse(JSON.stringify(db.__snapshot()));
  db.__hydrate({
    users: [
      {
        id: CREATOR_ID,
        firebaseUid: 'fb_url_test_1',
        name: 'URL Tester',
        email: CREATOR_EMAIL,
        role: 'user',
        apiKey: CREATOR_KEY,
        monetizationStatus: 'active',
      },
    ],
    api_keys: [
      {
        id: 'key_url_test',
        userId: CREATOR_ID,
        keyName: 'URL Test Key',
        key: CREATOR_KEY,
        createdAt: new Date().toISOString(),
      },
    ],
    media_files: [],
  });
  db.__dirty = false;

  const restore = () => {
    db.__dirty = false;
    db.__hydrate(prev);
    db.__dirty = false;
  };

  return Promise.resolve()
    .then(fn)
    .then(
      (res) => {
        restore();
        return res;
      },
      (err) => {
        restore();
        throw err;
      }
    );
}

async function callApp(method: string, path: string, headers: Record<string, string> = {}, body?: any) {
  const req: any = {
    method,
    url: path,
    originalUrl: path,
    path: path.split('?')[0],
    baseUrl: '',
    query: {},
    params: {},
    body: body || {},
    headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
    protocol: 'https',
    hostname: 'test.local',
    ip: '127.0.0.1',
    get(n: string) {
      return this.headers[n.toLowerCase()];
    },
    header(n: string) {
      return this.headers[n.toLowerCase()];
    },
  };
  const res = createRes();
  await (app as any).handle(req, res);
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}

function signUserToken(user: { id: string; email: string; role: string }) {
  return jwt.sign(user, getJwtSecret(), { expiresIn: '1h' });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('validateRemoteMediaUrl & URL upload endpoints', () => {
  it('accepts valid http/https MP4 and HLS URLs and auto-prefixes bare domains with https://', () => {
    const mp4 = validateRemoteMediaUrl('https://cdn.example.com/videos/dance_clip.mp4?v=1');
    expect(mp4.ok).toBe(true);
    if (mp4.ok) {
      expect(mp4.url).toBe('https://cdn.example.com/videos/dance_clip.mp4?v=1');
      expect(mp4.filename).toBe('dance_clip.mp4');
      expect(mp4.mimeType).toBe('video/mp4');
      expect(mp4.isHls).toBe(false);
    }

    const hls = validateRemoteMediaUrl('http://stream.example.org/live/master.m3u8');
    expect(hls.ok).toBe(true);
    if (hls.ok) {
      expect(hls.isHls).toBe(true);
      expect(hls.mimeType).toBe('application/vnd.apple.mpegurl');
      expect(hls.filename).toBe('master.m3u8');
    }

    const bareDomain = validateRemoteMediaUrl('media.example.net/reel.mov');
    expect(bareDomain.ok).toBe(true);
    if (bareDomain.ok) {
      expect(bareDomain.url).toBe('https://media.example.net/reel.mov');
      expect(bareDomain.mimeType).toBe('video/quicktime');
    }
  });

  it('rejects non-http schemes, credentials in URL, and local/private network hosts', () => {
    const unsafeInputs = [
      '',
      'javascript:alert(1)',
      'data:video/mp4;base64,AAAA',
      'file:///etc/passwd',
      'https://user:pass@cdn.example.com/video.mp4',
      'http://localhost:3000/uploads/video.mp4',
      'http://127.0.0.1/admin.mp4',
      'http://169.254.169.254/latest/meta-data',
      'http://10.0.0.5/internal.mp4',
      'http://192.168.1.10/cam.mp4',
      'http://172.16.0.1/feed.mp4',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://video.local/clip.mp4',
      'http://[::1]/clip.mp4',
    ];

    for (const input of unsafeInputs) {
      const res = validateRemoteMediaUrl(input);
      expect(res.ok).toBe(false);
    }
  });

  it('uploads a valid video URL via POST /api/v1/media/upload without triggering outbound fetch for non-admin and persists metadata', async () => {
    await withIsolatedDb(async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(null, {
          status: 200,
          headers: {
            'content-length': '424242',
            'content-type': 'video/mp4',
          },
        })
      );

      const token = signUserToken({ id: CREATOR_ID, email: CREATOR_EMAIL, role: 'user' });
      const res = await callApp(
        'POST',
        '/api/v1/media/upload',
        { Authorization: `Bearer ${token}` },
        {
          videoUrl: 'https://cdn.example.com/reels/summer_vibe.mp4',
          fileSize: 424242,
          title: 'Summer Vibe #dance',
          caption: 'Beach sunset @friend',
          tags: 'dance,summer',
          folder: 'Reels 2026',
          soundtrackTitle: 'Sunset Beat',
          duration: 18.5,
          width: 1080,
          height: 1920,
        }
      );

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(res.status).toBe(201);
      expect(res.body?.success).toBe(true);
      expect(res.body?.url).toBe('https://cdn.example.com/reels/summer_vibe.mp4');
      expect(res.body?.data?.folder).toBe('Reels 2026');
      expect(res.body?.data?.fileSize).toBe(424242);
      expect(res.body?.data?.soundtrackTitle).toBe('Sunset Beat');
      expect(res.body?.data?.tags).toEqual(expect.arrayContaining(['dance', 'summer', 'video', 'url_import']));
      expect(res.body?.data?.hashtags).toContain('dance');
      expect(res.body?.data?.mentions).toContain('friend');
    });
  });

  it('rejects unauthenticated or unsafe URL uploads via POST /api/v1/media/upload and POST /api/videos/upload', async () => {
    await withIsolatedDb(async () => {
      const unauth = await callApp('POST', '/api/v1/media/upload', {}, { videoUrl: 'https://cdn.example.com/a.mp4' });
      expect(unauth.status).toBe(401);

      const token = signUserToken({ id: CREATOR_ID, email: CREATOR_EMAIL, role: 'user' });
      const unsafeV1 = await callApp(
        'POST',
        '/api/v1/media/upload',
        { Authorization: `Bearer ${token}` },
        { videoUrl: 'http://127.0.0.1:3000/secret.mp4' }
      );
      expect(unsafeV1.status).toBe(400);
      expect(unsafeV1.body?.success).toBe(false);

      const unsafeVideos = await callApp(
        'POST',
        '/api/videos/upload',
        { Authorization: `Bearer ${token}` },
        { videoUrl: 'javascript:alert(1)' }
      );
      expect(unsafeVideos.status).toBe(400);
      expect(unsafeVideos.body?.success).toBe(false);
    });
  });
});
