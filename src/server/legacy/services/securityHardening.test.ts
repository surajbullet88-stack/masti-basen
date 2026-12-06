import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import app from '../app';
import { db } from '../db';
import { handleLegacy } from '../handler';
import jwt from '../shims/jsonwebtoken';
import { getJwtSecret } from '../middleware/auth';
import { createRes } from '../shims/express';
import * as firebaseVerify from './firebaseVerify';
import { isPrivateOrLoopbackIp, resolveAndValidateRemoteUrl } from './urlSafety';
import { REAL_QUALITY_LEVELS, saveHlsVariantAssets, verifyAndSaveQualityMp4 } from './videoQuality';

vi.mock('mediabunny', () => ({
  MP4: {},
  BlobSource: class BlobSource {},
  Input: class Input {
    async getPrimaryVideoTrack() {
      return {
        getDisplayWidth: async () => 640,
        getDisplayHeight: async () => 360,
      };
    }
    dispose() {}
  },
}));

const ADMIN_ID = 'usr_sec_hard_admin';
const ADMIN_EMAIL = 'rajkalikumar8789@gmail.com';
const ADMIN_KEY = 'mb_live_sec_hard_admin_key_998877';

const USER_A_ID = 'usr_sec_hard_a';
const USER_A_EMAIL = 'sec_a@example.com';
const USER_A_KEY = 'mb_live_sec_hard_a_key_112233';

const USER_B_ID = 'usr_sec_hard_b';
const USER_B_EMAIL = 'sec_b@example.com';
const USER_B_KEY = 'mb_live_sec_hard_b_key_445566';

const USER_C_ID = 'usr_sec_hard_c';
const USER_C_EMAIL = 'sec_c@example.com';
const USER_C_KEY = 'mb_live_sec_hard_c_key_778899';

const LOCAL_UPLOADS_DIR = '/tmp/mastibase-uploads';

function withIsolatedDb<T>(fn: () => Promise<T> | T): Promise<T> {
  const prev = JSON.parse(JSON.stringify(db.__snapshot()));
  db.__hydrate({
    users: [
      {
        id: ADMIN_ID,
        firebaseUid: 'fb_hard_admin',
        name: 'Admin User',
        username: 'adminowner',
        email: ADMIN_EMAIL,
        phoneNumber: '+919999990000',
        role: 'admin',
        apiKey: ADMIN_KEY,
        monetizationStatus: 'active',
        monetizationSettings: { isEnabled: true, monetizationStatus: 'active', walletBalance: 1000, totalEarnings: 1000 },
      },
      {
        id: USER_A_ID,
        firebaseUid: 'fb_hard_a',
        name: 'Creator Alpha',
        username: 'creatoralpha',
        email: USER_A_EMAIL,
        phoneNumber: '+919876543210',
        role: 'user',
        apiKey: USER_A_KEY,
        monetizationStatus: 'active',
        monetizationSettings: { isEnabled: true, monetizationStatus: 'active', walletBalance: 500, totalEarnings: 500, rewardAmount: 15, rewardViewsTarget: 10 },
      },
      {
        id: USER_B_ID,
        firebaseUid: 'fb_hard_b',
        name: 'Viewer Beta',
        username: 'viewerbeta',
        email: USER_B_EMAIL,
        phoneNumber: '+919123456780',
        role: 'user',
        apiKey: USER_B_KEY,
        monetizationStatus: 'active',
        monetizationSettings: { isEnabled: true, monetizationStatus: 'active', walletBalance: 100, totalEarnings: 100 },
      },
      {
        id: USER_C_ID,
        firebaseUid: 'fb_hard_c',
        name: 'Stranger Charlie',
        username: 'strangercharlie',
        email: USER_C_EMAIL,
        phoneNumber: '+919000000003',
        role: 'user',
        apiKey: USER_C_KEY,
      },
    ],
    api_keys: [
      { id: 'key_hard_admin', userId: ADMIN_ID, keyName: 'Admin', key: ADMIN_KEY, createdAt: new Date().toISOString() },
      { id: 'key_hard_a', userId: USER_A_ID, keyName: 'User A', key: USER_A_KEY, createdAt: new Date().toISOString() },
      { id: 'key_hard_b', userId: USER_B_ID, keyName: 'User B', key: USER_B_KEY, createdAt: new Date().toISOString() },
      { id: 'key_hard_c', userId: USER_C_ID, keyName: 'User C', key: USER_C_KEY, createdAt: new Date().toISOString() },
    ],
    revoked_api_keys: [],
    media_files: [
      {
        id: 'med_priv_a',
        userId: USER_A_ID,
        userEmail: USER_A_EMAIL,
        userName: 'Creator Alpha',
        mediaType: 'video',
        originalName: 'secretpriv_clip.mp4',
        storedName: 'priv_a_secret_test.mp4',
        fileUrl: '/uploads/priv_a_secret_test.mp4',
        videoUrl: '/uploads/priv_a_secret_test.mp4',
        title: 'SecretPriv Diary #secretprivtag',
        caption: 'Only owner can watch #secretprivtag',
        tags: ['secretprivtag'],
        visibility: 'private',
        qualityFiles: { '360p': 'qualities/med_priv_a_360p.mp4' },
        hlsFiles: {
          '360p': {
            playlist: 'hls/med_priv_a/360p/index.m3u8',
            segments: ['hls/med_priv_a/360p/seg_0000.ts'],
          },
        },
        createdAt: new Date().toISOString(),
      },
      {
        id: 'med_pub_a',
        userId: USER_A_ID,
        userEmail: USER_A_EMAIL,
        userName: 'Creator Alpha',
        mediaType: 'video',
        originalName: 'public_dance.mp4',
        storedName: 'pub_a_dance_test.mp4',
        fileUrl: '/uploads/pub_a_dance_test.mp4',
        videoUrl: '/uploads/pub_a_dance_test.mp4',
        title: 'Public Dance #danceopen',
        caption: 'Open reel #danceopen',
        tags: ['danceopen'],
        visibility: 'public',
        viewsCount: 0,
        createdAt: new Date().toISOString(),
      },
    ],
    likes: [{ id: 'lk_b_priv', mediaId: 'med_priv_a', userId: USER_B_ID, createdAt: new Date().toISOString() }],
    comments: [],
    shares: [],
    saves: [{ id: 'sv_a_priv', mediaId: 'med_priv_a', userId: USER_B_ID, createdAt: new Date().toISOString() }],
    follows: [],
    notifications: [],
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

async function callApp(method: string, reqPath: string, headers: Record<string, string> = {}, body?: any) {
  const [pathname, rawQuery = ''] = reqPath.split('?', 2);
  const query: Record<string, string> = {};
  if (rawQuery) {
    new URLSearchParams(rawQuery).forEach((v, k) => {
      query[k] = v;
    });
  }
  const req: any = {
    method,
    url: reqPath,
    originalUrl: reqPath,
    path: pathname,
    baseUrl: '',
    query,
    params: {},
    body: body || {},
    headers: { host: 'test.local', ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])) },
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
  return { status: res.statusCode, headers: res.headers, body: res.body ? JSON.parse(res.body) : null };
}

function signUserToken(user: { id: string; email: string; role: string }) {
  return jwt.sign(user, getJwtSecret(), { expiresIn: '1h' });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Full Security Hardening Verification Suite', () => {
  it('blocks unauthenticated and unauthorized /uploads/* access for private files while allowing signed owner/HLS URLs with security headers', async () => {
    await withIsolatedDb(async () => {
      fs.mkdirSync(path.join(LOCAL_UPLOADS_DIR, 'hls', 'med_priv_a', '360p'), { recursive: true });
      fs.mkdirSync(path.join(LOCAL_UPLOADS_DIR, 'qualities'), { recursive: true });
      const pubFile = path.join(LOCAL_UPLOADS_DIR, 'pub_a_dance_test.mp4');
      const privFile = path.join(LOCAL_UPLOADS_DIR, 'priv_a_secret_test.mp4');
      const privSeg = path.join(LOCAL_UPLOADS_DIR, 'hls', 'med_priv_a', '360p', 'seg_0000.ts');
      fs.writeFileSync(pubFile, Buffer.from('00000018ftypmp42public', 'utf-8'));
      fs.writeFileSync(privFile, Buffer.from('00000018ftypmp42private', 'utf-8'));
      fs.writeFileSync(privSeg, Buffer.from('ts-segment-bytes', 'utf-8'));

      // Point handleLegacy state file cleanup cleanly: ensure handler uses current db without stale disk overwrite
      const stateFile = '/tmp/mastibase_state.json';
      const hadState = fs.existsSync(stateFile);
      const prevDisk = hadState ? fs.readFileSync(stateFile, 'utf-8') : null;
      fs.writeFileSync(stateFile, JSON.stringify(db.__snapshot()));

      try {
        // 1. Public asset is served with nosniff + sandbox CSP headers
        const pubRes = await handleLegacy(new Request('https://test.local/uploads/pub_a_dance_test.mp4'));
        expect(pubRes.status).toBe(200);
        expect(pubRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
        expect(pubRes.headers.get('Content-Security-Policy')).toBe('sandbox');

        // 2. Private raw file, private HLS segment, and tampered signed token return 403
        const unauthPriv = await handleLegacy(new Request('https://test.local/uploads/priv_a_secret_test.mp4'));
        expect(unauthPriv.status).toBe(403);

        const userBPriv = await handleLegacy(
          new Request('https://test.local/uploads/priv_a_secret_test.mp4', {
            headers: { 'x-api-key': USER_B_KEY },
          })
        );
        expect(userBPriv.status).toBe(403);

        const tamperedToken = await handleLegacy(
          new Request('https://test.local/uploads/priv_a_secret_test.mp4?st=9999999999.deadbeef')
        );
        expect(tamperedToken.status).toBe(403);

        const unauthSeg = await handleLegacy(
          new Request('https://test.local/uploads/hls/med_priv_a/360p/seg_0000.ts')
        );
        expect(unauthSeg.status).toBe(403);

        // 3. Owner fetches metadata -> gets signed ?st= URL -> succeeds with Cache-Control: private, no-store
        const tokenA = signUserToken({ id: USER_A_ID, email: USER_A_EMAIL, role: 'user' });
        const detailRes = await callApp('GET', '/api/videos/med_priv_a', { Authorization: `Bearer ${tokenA}` });
        expect(detailRes.status).toBe(200);
        const signedVideoUrl: string = detailRes.body.data.videoUrl;
        expect(signedVideoUrl).toContain('?st=');

        const signedReq = new Request(signedVideoUrl);
        const ownerSignedFetch = await handleLegacy(signedReq);
        expect(ownerSignedFetch.status).toBe(200);
        expect(ownerSignedFetch.headers.get('Cache-Control')).toBe('private, no-store');

        // 4. HLS segment endpoint redirects authorized owner with signed token ?st=
        const hlsSegRes = await handleLegacy(
          new Request('https://test.local/api/v1/hls/med_priv_a/360p/segment/seg_0000.ts', {
            headers: { Authorization: `Bearer ${tokenA}` },
          })
        );
        expect(hlsSegRes.status).toBe(302);
        const loc = hlsSegRes.headers.get('Location') || '';
        expect(loc).toContain('?st=');
        const segRes = await handleLegacy(new Request(`https://test.local${loc}`));
        expect(segRes.status).toBe(200);
      } finally {
        for (const f of [pubFile, privFile, privSeg]) {
          if (fs.existsSync(f)) fs.unlinkSync(f);
        }
        if (prevDisk !== null) fs.writeFileSync(stateFile, prevDisk);
        else if (fs.existsSync(stateFile)) fs.unlinkSync(stateFile);
      }
    });
  });

  it('prevents private video, playlist, search, hashtag, and email leakage to unauthorized users', async () => {
    await withIsolatedDb(async () => {
      const tokenB = signUserToken({ id: USER_B_ID, email: USER_B_EMAIL, role: 'user' });
      const authB = { Authorization: `Bearer ${tokenB}` };

      // Global search omits private video, private hashtag, and user email
      const searchRes = await callApp('GET', '/api/v1/search?query=secretpriv', authB);
      expect(searchRes.status).toBe(200);
      expect(searchRes.body.videos).toHaveLength(0);
      expect(searchRes.body.hashtags).toHaveLength(0);

      const userSearch = await callApp('GET', '/api/v1/search?query=Alpha&type=users', authB);
      expect(userSearch.status).toBe(200);
      expect(userSearch.body.users[0].email).toBeUndefined();

      // Unauthorized user cannot interact with or inspect private media
      expect((await callApp('POST', '/api/v1/social/like', authB, { mediaId: 'med_priv_a' })).status).toBe(403);
      expect((await callApp('GET', '/api/v1/social/likes/med_priv_a', authB)).status).toBe(403);
      expect((await callApp('POST', '/api/v1/social/comment', authB, { mediaId: 'med_priv_a', comment: 'peek' })).status).toBe(403);
      expect((await callApp('GET', '/api/v1/social/comments/med_priv_a', authB)).status).toBe(403);
      expect((await callApp('POST', '/api/v1/social/bookmark', authB, { mediaId: 'med_priv_a' })).status).toBe(403);
      expect((await callApp('POST', '/api/videos/social/videos/med_priv_a/like', authB)).status).toBe(403);
      expect((await callApp('GET', '/api/videos/social/videos/med_priv_a/comments', authB)).status).toBe(403);
      expect((await callApp('POST', '/api/v1/social/view', authB, { mediaId: 'med_priv_a' })).status).toBe(403);

      // Even if User B previously saved/liked med_priv_a, private items are excluded from bookmarks & public likedMediaIds
      const userBLikesForPublic = await callApp('GET', `/api/v1/social/likes/user/${USER_B_ID}`);
      expect(userBLikesForPublic.status).toBe(200);
      expect(userBLikesForPublic.body.likedMediaIds).not.toContain('med_priv_a');

      const userBSaves = await callApp('GET', '/api/videos/social/saves', authB);
      expect(userBSaves.status).toBe(200);
      expect(userBSaves.body.data).toHaveLength(0);
    });
  });

  it('keys quality/HLS assets uniquely by immutable media ID and rejects unsupported qualities early', async () => {
    await withIsolatedDb(async () => {
      const savedKeys: string[] = [];
      const noopSave = async (name: string) => {
        savedKeys.push(name);
      };

      await verifyAndSaveQualityMp4(
        { id: 'vid_one', storedName: 'shared_clip.mp4' },
        '360p',
        new File([new Uint8Array(2048)], '360p.mp4', { type: 'video/mp4' }),
        noopSave
      );
      await verifyAndSaveQualityMp4(
        { id: 'vid_two', storedName: 'shared_clip.mp4' },
        '360p',
        new File([new Uint8Array(2048)], '360p.mp4', { type: 'video/mp4' }),
        noopSave
      );
      expect(savedKeys[0]).not.toBe(savedKeys[1]);
      expect(savedKeys[0]).toContain('vid_one');
      expect(savedKeys[1]).toContain('vid_two');

      const hls1 = await saveHlsVariantAssets(
        { id: 'vid_one', storedName: 'shared_clip.mp4' },
        '360p',
        '#EXTM3U\n#EXTINF:2.0,\nseg_0000.ts\n#EXT-X-ENDLIST',
        [{ filename: 'seg_0000.ts', bytes: new Uint8Array([1, 2, 3]) }],
        noopSave
      );
      expect(hls1.ok && hls1.hlsEntry.playlist).toContain('vid_one');

      // Early rejection on invalid :quality parameter
      const tokenA = signUserToken({ id: USER_A_ID, email: USER_A_EMAIL, role: 'user' });
      const badQ = await callApp('POST', '/api/v1/media/med_pub_a/quality/999p', { Authorization: `Bearer ${tokenA}` });
      expect(badQ.status).toBe(400);
      expect(badQ.body.error).toBe('Invalid quality');

      const badHlsQ = await callApp('POST', '/api/videos/med_pub_a/hls/invalidQ', { Authorization: `Bearer ${tokenA}` });
      expect(badHlsQ.status).toBe(400);
      expect(REAL_QUALITY_LEVELS).not.toContain('invalidQ');

      // db.updateMediaFile keeps immutable id & createdAt
      const orig = db.getMediaById('med_pub_a')!;
      const updated = db.updateMediaFile('med_pub_a', { id: 'hijacked', createdAt: '1990-01-01', title: 'Renamed Safely' } as any);
      expect(updated?.id).toBe('med_pub_a');
      expect(updated?.createdAt).toBe(orig.createdAt);
      expect(updated?.title).toBe('Renamed Safely');
    });
  });

  it('prevents unearned earnings from anonymous, self, or duplicate views and locks /monetization/earn to admins', async () => {
    await withIsolatedDb(async () => {
      const tokenA = signUserToken({ id: USER_A_ID, email: USER_A_EMAIL, role: 'user' });
      const tokenB = signUserToken({ id: USER_B_ID, email: USER_B_EMAIL, role: 'user' });

      // Direct earn routes forbidden for non-admin
      expect((await callApp('POST', '/api/v1/social/monetization/earn', { Authorization: `Bearer ${tokenA}` }, { amount: 5000 })).status).toBe(403);
      expect((await callApp('POST', '/api/videos/social/monetization/earn', { Authorization: `Bearer ${tokenA}` }, { amount: 5000 })).status).toBe(403);

      // Anonymous view increments view count without minting money
      const anonView = await callApp('POST', '/api/v1/social/view', {}, { mediaId: 'med_pub_a', viewerId: 'spoof_viewer' });
      expect(anonView.status).toBe(200);
      expect(anonView.body.earningsEarned).toBe(0);
      expect(db.getMonetizationData(USER_A_ID).walletBalance).toBe(500);

      // Owner self-view earns 0
      const selfView = await callApp('POST', '/api/v1/social/view', { Authorization: `Bearer ${tokenA}` }, { mediaId: 'med_pub_a' });
      expect(selfView.status).toBe(200);
      expect(selfView.body.earningsEarned).toBe(0);

      // Valid third-party viewer earns once, duplicate view within 24h earns 0
      const validView1 = await callApp('POST', '/api/v1/social/view', { Authorization: `Bearer ${tokenB}` }, { mediaId: 'med_pub_a' });
      expect(validView1.status).toBe(200);
      expect(validView1.body.earningsEarned).toBe(1.5);
      expect(db.getMonetizationData(USER_A_ID).walletBalance).toBe(501.5);

      const dupView2 = await callApp('POST', '/api/v1/social/view', { Authorization: `Bearer ${tokenB}` }, { mediaId: 'med_pub_a' });
      expect(dupView2.status).toBe(200);
      expect(dupView2.body.earningsEarned).toBe(0);
      expect(db.getMonetizationData(USER_A_ID).walletBalance).toBe(501.5);
    });
  });

  it('eliminates static admin key, dead legacy social router, and enforces call participant authorization on /call/status', async () => {
    expect(fs.existsSync(path.resolve(process.cwd(), 'src/server/legacy/social.ts'))).toBe(false);

    await withIsolatedDb(async () => {
      // Static hardcoded key is rejected
      const staleRes = await callApp('GET', '/api/admin/users', {
        'x-api-key': 'mb_live_rajkali_8789_7b31a6fe89d24643',
      });
      expect(staleRes.status).toBe(401);

      const tokenA = signUserToken({ id: USER_A_ID, email: USER_A_EMAIL, role: 'user' });
      const tokenB = signUserToken({ id: USER_B_ID, email: USER_B_EMAIL, role: 'user' });
      const tokenC = signUserToken({ id: USER_C_ID, email: USER_C_EMAIL, role: 'user' });

      const callInit = await callApp('POST', '/api/v1/social/call', { Authorization: `Bearer ${tokenA}` }, {
        receiverId: USER_B_ID,
        callType: 'video',
      });
      expect(callInit.status).toBe(201);
      const callId = callInit.body.data.callId || callInit.body.data.id;

      // Stranger User C blocked
      const intruder = await callApp('POST', '/api/v1/social/call/status', { Authorization: `Bearer ${tokenC}` }, {
        callId,
        status: 'ended',
      });
      expect(intruder.status).toBe(403);

      // Invalid status blocked
      const badStatus = await callApp('POST', '/api/v1/social/call/status', { Authorization: `Bearer ${tokenB}` }, {
        callId,
        status: 'hijacked',
      });
      expect(badStatus.status).toBe(400);

      // Participant User B allowed
      const validEnd = await callApp('POST', '/api/v1/social/call/status', { Authorization: `Bearer ${tokenB}` }, {
        callId,
        status: 'connected',
      });
      expect(validEnd.status).toBe(200);
      expect(validEnd.body.data.status).toBe('connected');
    });
  });

  it('enforces username and phoneNumber uniqueness and blocks unverified Firebase email linking', async () => {
    await withIsolatedDb(async () => {
      // Duplicate username registration returns 409
      const dupUsername = await callApp('POST', '/api/auth/register', {}, {
        name: 'Clone',
        email: 'clone1@example.com',
        password: 'password123',
        username: 'creatoralpha',
      });
      expect(dupUsername.status).toBe(409);

      // Duplicate phone number registration returns 409
      const dupPhone = await callApp('POST', '/api/auth/register', {}, {
        name: 'Clone 2',
        email: 'clone2@example.com',
        password: 'password123',
        phoneNumber: '+91 98765-43210',
      });
      expect(dupPhone.status).toBe(409);

      // Unverified Firebase email cannot link/take over existing account
      vi.spyOn(firebaseVerify, 'verifyFirebaseIdToken').mockResolvedValueOnce({
        user_id: 'fb_attacker_unverified',
        sub: 'fb_attacker_unverified',
        email: USER_A_EMAIL,
        email_verified: false,
        name: 'Unverified Attacker',
      } as any);

      const unverifiedRes = await callApp('POST', '/api/auth/firebase-login', {}, {
        firebaseIdToken: 'unverified_fb_token',
      });
      if (unverifiedRes.status === 200) {
        expect(unverifiedRes.body.user.id).not.toBe(USER_A_ID);
        expect(unverifiedRes.body.user.apiKey).not.toBe(USER_A_KEY);
      } else {
        expect([401, 403, 409]).toContain(unverifiedRes.status);
      }
      expect(db.findUserById(USER_A_ID)?.firebaseUid).toBe('fb_hard_a');
    });
  });

  it('blocks SVG/executable uploads, path traversal, open redirects, unsafe URL schemes, and obfuscated SSRF hosts', async () => {
    await withIsolatedDb(async () => {
      const tokenA = signUserToken({ id: USER_A_ID, email: USER_A_EMAIL, role: 'user' });
      const authA = { Authorization: `Bearer ${tokenA}` };

      // 1. SVG & executable uploads blocked with 400
      const svgFd = new FormData();
      svgFd.append('file', new File(['<svg onload="alert(1)"/>'], 'xss.svg', { type: 'image/svg+xml' }));
      const svgRes = await handleLegacy(
        new Request('https://test.local/api/v1/media/upload', {
          method: 'POST',
          headers: { Authorization: `Bearer ${tokenA}` },
          body: svgFd,
        })
      );
      expect(svgRes.status).toBe(400);

      const exeFd = new FormData();
      exeFd.append('file', new File(['#!/bin/sh\nid'], 'exploit.sh', { type: 'video/mp4' }));
      const exeRes = await handleLegacy(
        new Request('https://test.local/api/videos/upload', {
          method: 'POST',
          headers: { Authorization: `Bearer ${tokenA}` },
          body: exeFd,
        })
      );
      expect(exeRes.status).toBe(400);

      // 2. Traversal / unsupported extension blocked on /uploads/*
      const travRes = await handleLegacy(new Request('https://test.local/uploads/..%2f..%2fetc%2fpasswd'));
      expect([400, 403]).toContain(travRes.status);

      const svgServeRes = await handleLegacy(new Request('https://test.local/uploads/payload.svg'));
      expect(svgServeRes.status).toBe(403);

      // 3. Poster endpoint rejects video upload with 400
      const badPosterFd = new FormData();
      badPosterFd.append('poster', new File([new Uint8Array(64)], 'vid.mp4', { type: 'video/mp4' }));
      const posterRes = await handleLegacy(
        new Request('https://test.local/api/v1/media/med_pub_a/poster', {
          method: 'POST',
          headers: { Authorization: `Bearer ${tokenA}` },
          body: badPosterFd,
        })
      );
      expect(posterRes.status).toBe(400);

      // 4. Open redirect / unsafe asset URL schemes blocked
      expect((await callApp('PUT', '/api/v1/media/med_pub_a', authA, { posterUrl: 'javascript:alert(1)' })).status).toBe(400);
      expect((await callApp('POST', '/api/v1/social/share', authA, { mediaId: 'med_pub_a', shareUrl: 'javascript:alert(1)' })).status).toBe(400);

      expect(() =>
        db.updateMediaFile('med_pub_a', { fileUrl: 'javascript:alert(1)', storedName: undefined } as any)
      ).toThrow();
      const poisonedMedia = db.getMediaById('med_pub_a')!;
      poisonedMedia.fileUrl = 'javascript:alert(1)';
      poisonedMedia.storedName = '';
      const streamRedirect = await callApp('GET', '/api/v1/media/stream/med_pub_a', authA);
      expect(streamRedirect.status).toBe(400);

      // 5. Obfuscated SSRF IPs & DNS rebinding blocked
      expect(isPrivateOrLoopbackIp('2130706433')).toBe(true);
      expect(isPrivateOrLoopbackIp('0x7f000001')).toBe(true);
      expect(isPrivateOrLoopbackIp('0177.0.0.1')).toBe(true);
      expect(isPrivateOrLoopbackIp('127.1')).toBe(true);
      expect(isPrivateOrLoopbackIp('::ffff:7f00:1')).toBe(true);
      expect(isPrivateOrLoopbackIp('internal.arpa')).toBe(true);

      const dnsRebind = await resolveAndValidateRemoteUrl('https://evil.example.com/v.mp4', async () => [{ address: '127.0.0.1' }]);
      expect(dnsRebind.ok).toBe(false);
      const dnsPublic = await resolveAndValidateRemoteUrl('https://cdn.example.com/v.mp4', async () => [{ address: '93.184.216.34' }]);
      expect(dnsPublic.ok).toBe(true);
    });
  });

  it('invalidates revoked API keys immediately and rejects unsupported AdMob settings', async () => {
    await withIsolatedDb(async () => {
      const tokenA = signUserToken({ id: USER_A_ID, email: USER_A_EMAIL, role: 'user' });
      const authA = { Authorization: `Bearer ${tokenA}` };

      // Create key -> use it -> revoke it -> confirm 401 immediately
      const created = await callApp('POST', '/api/v1/keys', authA, { keyName: 'Temp Integration Key' });
      expect(created.status).toBe(201);
      const tempKey = created.body.data.key;
      const tempId = created.body.data.id;

      expect((await callApp('GET', '/api/v1/keys', { 'x-api-key': tempKey })).status).toBe(200);
      expect((await callApp('DELETE', `/api/v1/keys/${tempId}`, authA)).status).toBe(200);
      expect((await callApp('GET', '/api/v1/keys', { 'x-api-key': tempKey })).status).toBe(401);

      // Legacy user.apiKey must also be cleared so revoked USER_A_KEY fails immediately
      expect((await callApp('DELETE', '/api/v1/keys/key_hard_a', authA)).status).toBe(200);
      expect((await callApp('GET', '/api/v1/keys', { 'x-api-key': USER_A_KEY })).status).toBe(401);

      // Admin unsupported AdMob settings rejected with 400
      const adminToken = signUserToken({ id: ADMIN_ID, email: ADMIN_EMAIL, role: 'admin' });
      const adminAuth = { Authorization: `Bearer ${adminToken}` };

      const unknownField = await callApp('POST', '/api/admob', adminAuth, { injectedScript: '<script>' });
      expect(unknownField.status).toBe(400);

      const badFreq = await callApp('POST', '/api/videos/admob', adminAuth, { adFrequency: 9999 });
      expect(badFreq.status).toBe(400);

      const badUrl = await callApp('POST', '/api/admob', adminAuth, { updateUrl: 'http://127.0.0.1/evil.apk' });
      expect(badUrl.status).toBe(400);

      const validUpdate = await callApp('POST', '/api/admob', adminAuth, { adFrequency: 5, testMode: true });
      expect(validUpdate.status).toBe(200);
      expect(validUpdate.body.adFrequency).toBe(5);
    });
  });
});
