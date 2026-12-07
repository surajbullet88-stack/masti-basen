import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import app from '../app';
import { db } from '../db';
import { handleLegacy, proxyStorageObject } from '../handler';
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

        const tamperedTokenV1 = await handleLegacy(
          new Request('https://test.local/uploads/priv_a_secret_test.mp4?st=9999999999.1.deadbeef')
        );
        expect(tamperedTokenV1.status).toBe(403);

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

      // Unauthenticated and cross-user access to user likes is blocked; self sees only non-private liked IDs
      const tokenC = signUserToken({ id: USER_C_ID, email: USER_C_EMAIL, role: 'user' });
      const authC = { Authorization: `Bearer ${tokenC}` };
      expect((await callApp('GET', `/api/v1/social/likes/user/${USER_B_ID}`)).status).toBe(401);
      expect((await callApp('GET', `/api/v1/social/likes/user/${USER_B_ID}`, authC)).status).toBe(403);

      const userBLikesForPublic = await callApp('GET', `/api/v1/social/likes/user/${USER_B_ID}`, authB);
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
        [{ filename: 'seg_0000.ts', bytes: new Uint8Array([0x47, 2, 3, 4]) }],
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

  it('records video views without automatic credits and preserves explicit admin earnings credits', async () => {
    await withIsolatedDb(async () => {
      const tokenAdmin = signUserToken({ id: ADMIN_ID, email: ADMIN_EMAIL, role: 'admin' });
      const tokenA = signUserToken({ id: USER_A_ID, email: USER_A_EMAIL, role: 'user' });
      const tokenB = signUserToken({ id: USER_B_ID, email: USER_B_EMAIL, role: 'user' });
      const authAdmin = { Authorization: `Bearer ${tokenAdmin}` };

      // Direct earn routes forbidden for non-admin
      expect((await callApp('POST', '/api/v1/social/monetization/earn', { Authorization: `Bearer ${tokenA}` }, { amount: 5000 })).status).toBe(403);
      expect((await callApp('POST', '/api/videos/social/monetization/earn', { Authorization: `Bearer ${tokenA}` }, { amount: 5000 })).status).toBe(403);

      // Anonymous view increments view count without minting money
      const anonView = await callApp('POST', '/api/v1/social/view', {}, { mediaId: 'med_pub_a', viewerId: 'spoof_viewer' });
      expect(anonView.status).toBe(401);
      expect(db.getMonetizationData(USER_A_ID).walletBalance).toBe(500);

      // Views from every supported endpoint update view counts but never creator earnings.
      const selfView = await callApp('POST', '/api/v1/social/view', { Authorization: `Bearer ${tokenA}` }, { mediaId: 'med_pub_a' });
      expect(selfView.status).toBe(200);
      expect(selfView.body.earningsEarned).toBe(0);

      const validView1 = await callApp('POST', '/api/v1/social/view', { Authorization: `Bearer ${tokenB}` }, { mediaId: 'med_pub_a' });
      expect(validView1.status).toBe(200);
      expect(validView1.body.earningsEarned).toBe(0);
      expect(db.getMonetizationData(USER_A_ID).walletBalance).toBe(500);

      const videosView = await callApp('POST', '/api/videos/view', { Authorization: `Bearer ${tokenB}` }, { mediaId: 'med_pub_a' });
      expect(videosView.status).toBe(200);
      expect(videosView.body.earningsEarned).toBe(0);
      expect(db.getMonetizationData(USER_A_ID).walletBalance).toBe(500);

      const socialVideoView = await callApp('POST', '/api/videos/social/videos/med_pub_a/view', { Authorization: `Bearer ${tokenB}` });
      expect(socialVideoView.status).toBe(200);
      expect(socialVideoView.body.earningsEarned).toBe(0);
      expect(db.getMonetizationData(USER_A_ID).walletBalance).toBe(500);

      // Reloading persisted state cannot restore automatic per-view credits.
      db.__hydrate(db.__snapshot());
      const afterReload = await callApp('POST', '/api/v1/social/view', { Authorization: `Bearer ${tokenB}` }, { mediaId: 'med_pub_a' });
      expect(afterReload.status).toBe(200);
      expect(afterReload.body.earningsEarned).toBe(0);
      expect(db.getMonetizationData(USER_A_ID).walletBalance).toBe(500);

      // A regular viewer cannot use a caller-supplied ID to impersonate the creator.
      const tokenC = signUserToken({ id: USER_C_ID, email: USER_C_EMAIL, role: 'user' });
      const spoofedViewer = await callApp('POST', '/api/v1/social/view', {
        Authorization: `Bearer ${tokenC}`,
      }, { mediaId: 'med_pub_a', viewerId: USER_A_ID });
      expect(spoofedViewer.status).toBe(200);
      expect(spoofedViewer.body.earningsEarned).toBe(0);
      expect(db.getMonetizationData(USER_A_ID).walletBalance).toBe(500);

      // The owner can still add earnings manually through the admin-only route.
      const manualCredit = await callApp('POST', '/api/v1/social/monetization/earn', authAdmin, {
        targetUserId: USER_A_ID,
        amount: 2.5,
      });
      expect(manualCredit.status).toBe(200);
      expect(manualCredit.body.credited).toBe(2.5);
      expect(db.getMonetizationData(USER_A_ID).walletBalance).toBe(502.5);
    });
  });

  it('prevents account snapshot loads before authentication and makes recovery responses non-enumerable', async () => {
    await withIsolatedDb(async () => {
      const hydrateSpy = vi.spyOn(db, '__hydrate');
      const requests = [
        new Request('https://test.local/api/v1/admin/overview'),
        new Request('https://test.local/api/v1/admin/payouts/example', { method: 'POST' }),
        new Request('https://test.local/api/v1/videos/med_pub_a', { method: 'PUT' }),
        new Request('https://test.local/api/v1/videos/med_pub_a', { method: 'PATCH' }),
      ];
      const responses = await Promise.all(requests.map((request) => handleLegacy(request)));
      expect(responses.map((response) => response.status)).toEqual([401, 401, 401, 401]);

      const headApi = await handleLegacy(new Request('https://test.local/api/v1/admin/overview', { method: 'HEAD' }));
      const headUpload = await handleLegacy(new Request('https://test.local/uploads/private.mp4', { method: 'HEAD' }));
      expect([headApi.status, headUpload.status]).toEqual([405, 405]);

      const emailLookupSpy = vi.spyOn(db, 'findUserByEmail');
      const recoveryResponse = await handleLegacy(new Request('https://test.local/api/auth/check-recovery', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: USER_A_EMAIL }),
      }));
      expect(recoveryResponse.status).toBe(200);
      expect(await recoveryResponse.json()).toEqual({
        success: true,
        message: 'If this email has saved app data, signing in with Firebase using it will reconnect that data.',
      });
      expect(emailLookupSpy).not.toHaveBeenCalled();
      expect(hydrateSpy).not.toHaveBeenCalled();
      emailLookupSpy.mockRestore();
      hydrateSpy.mockRestore();
    });
  });

  it('revokes an internal session token when the user signs out', async () => {
    await withIsolatedDb(async () => {
      const token = signUserToken({ id: USER_A_ID, email: USER_A_EMAIL, role: 'user' });
      const headers = { Authorization: `Bearer ${token}` };
      const beforeLogout = await callApp('GET', '/api/auth/me', headers);
      expect(beforeLogout.status).toBe(200);

      const logout = await callApp('POST', '/api/auth/logout', headers);
      expect(logout.status).toBe(200);
      expect(logout.body.success).toBe(true);
      expect(db.isInternalSessionTokenRevoked(token)).toBe(true);

      const afterLogout = await callApp('GET', '/api/auth/me', headers);
      expect(afterLogout.status).toBe(401);
    });
  });

  it('deletes only media-owned files, never caller-selected poster or soundtrack files', async () => {
    await withIsolatedDb(async () => {
      db.consumeDeletedUploadKeys();
      const updated = db.updateMediaFile('med_pub_a', {
        posterUrl: '/uploads/priv_a_secret_test.mp4',
        thumbnailUrl: '/uploads/priv_a_secret_test.mp4',
        music: { title: 'Untrusted reference', url: '/uploads/priv_a_secret_test.mp4' },
        qualityFiles: { '360p': 'qualities/med_pub_a_360p.mp4' },
        hlsFiles: {
          '360p': {
            playlist: 'hls/med_pub_a/360p/index.m3u8',
            segments: ['hls/med_pub_a/360p/seg_0000.ts'],
          },
        },
      } as any);
      expect(updated).toBeTruthy();
      expect(db.deleteMediaFile('med_pub_a')).toBe(true);
      const removedKeys = db.consumeDeletedUploadKeys();
      expect(removedKeys).toContain('pub_a_dance_test.mp4');
      expect(removedKeys).toContain('qualities/med_pub_a_360p.mp4');
      expect(removedKeys).toContain('hls/med_pub_a/360p/index.m3u8');
      expect(removedKeys).not.toContain('priv_a_secret_test.mp4');
    });
  });

  it('credits only another explicit creator and rejects unsupported advertising settings', async () => {
    await withIsolatedDb(async () => {
      const adminToken = signUserToken({ id: ADMIN_ID, email: ADMIN_EMAIL, role: 'admin' });
      const adminAuth = { Authorization: `Bearer ${adminToken}` };
      const adminBefore = db.getMonetizationData(ADMIN_ID).walletBalance;

      const selfVideoCredit = await callApp('POST', '/api/v1/videos/social/monetization/earn', adminAuth, {
        amount: 25,
        targetUserId: ADMIN_ID,
      });
      const selfSocialCredit = await callApp('POST', '/api/v1/social/monetization/earn', adminAuth, {
        amount: 25,
        targetUserId: ADMIN_ID,
      });
      expect([selfVideoCredit.status, selfSocialCredit.status]).toEqual([403, 403]);
      expect(db.getMonetizationData(ADMIN_ID).walletBalance).toBe(adminBefore);

      const otherCreatorCredit = await callApp('POST', '/api/v1/videos/social/monetization/earn', adminAuth, {
        amount: 20,
        targetUserId: USER_A_ID,
      });
      expect(otherCreatorCredit.status).toBe(200);
      expect(db.getMonetizationData(USER_A_ID).walletBalance).toBe(520);

      const originalConfig = { ...db.getAdMobConfig() };
      const unknownSettings = await callApp('POST', '/api/videos/admob', adminAuth, {
        unsupportedSetting: true,
      });
      const unknownAliasSettings = await callApp('POST', '/api/admob', adminAuth, {
        unsupportedSetting: true,
      });
      expect([unknownSettings.status, unknownAliasSettings.status]).toEqual([400, 400]);
      expect(db.getAdMobConfig()).toEqual(originalConfig);
    });
  });

  it('streams storage bytes through the app without returning signed storage links', async () => {
    let forwardedRange = '';
    const fetcher: typeof fetch = async (_input, init) => {
      forwardedRange = new Headers(init?.headers).get('range') || '';
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 206,
        headers: {
          'Content-Length': '3',
          'Content-Range': 'bytes 0-2/9',
          'Location': 'https://storage.example/private-signed-link',
        },
      });
    };
    const response = await proxyStorageObject(
      new Request('https://app.example/uploads/clip.mp4', { headers: { Range: 'bytes=0-2' } }),
      'https://storage.example/object/sign/uploads/clip.mp4?token=internal',
      'https://storage.example',
      'video/mp4',
      fetcher,
    );

    expect(response.status).toBe(206);
    expect(response.headers.get('Location')).toBeNull();
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('Content-Range')).toBe('bytes 0-2/9');
    expect(forwardedRange).toBe('bytes=0-2');
    expect(Array.from(new Uint8Array(await response.arrayBuffer()))).toEqual([1, 2, 3]);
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

      // Registration returns uniform 202 with NO token/apiKey/account for both existing and non-existing emails
      const regExisting = await callApp('POST', '/api/auth/register', {}, {
        name: 'Existing Check',
        email: USER_A_EMAIL,
        password: 'password123',
      });
      const regNew = await callApp('POST', '/api/auth/register', {}, {
        name: 'Brand New',
        email: 'brand_new_check@example.com',
        password: 'password123',
      });
      expect(regExisting.status).toBe(202);
      expect(regNew.status).toBe(202);
      expect(regExisting.body).toEqual(regNew.body);
      expect(regExisting.body.token).toBeUndefined();
      expect(regExisting.body.user).toBeUndefined();
      expect(db.findUserByEmail('brand_new_check@example.com')).toBeUndefined();

      // Unverified Firebase email cannot link/take over existing account AND returns uniform 403 for existing vs non-existing
      vi.spyOn(firebaseVerify, 'verifyFirebaseIdToken').mockResolvedValueOnce({
        user_id: 'fb_attacker_unverified',
        sub: 'fb_attacker_unverified',
        email: USER_A_EMAIL,
        email_verified: false,
        name: 'Unverified Attacker',
      } as any);
      const unverifiedExisting = await callApp('POST', '/api/auth/firebase-login', {}, {
        firebaseIdToken: 'unverified_fb_token_existing',
      });

      vi.spyOn(firebaseVerify, 'verifyFirebaseIdToken').mockResolvedValueOnce({
        user_id: 'fb_attacker_unverified_2',
        sub: 'fb_attacker_unverified_2',
        email: 'nonexistent_probe@example.com',
        email_verified: false,
        name: 'Unverified Probe',
      } as any);
      const unverifiedMissing = await callApp('POST', '/api/auth/firebase-login', {}, {
        firebaseIdToken: 'unverified_fb_token_missing',
      });

      expect(unverifiedExisting.status).toBe(403);
      expect(unverifiedMissing.status).toBe(403);
      expect(unverifiedExisting.body).toEqual(unverifiedMissing.body);
      expect(db.findUserById(USER_A_ID)?.firebaseUid).toBe('fb_hard_a');

      vi.spyOn(firebaseVerify, 'verifyFirebaseIdToken').mockResolvedValueOnce({
        user_id: 'fb_sync_unverified_1',
        sub: 'fb_sync_unverified_1',
        email: USER_A_EMAIL,
        email_verified: false,
      } as any);
      const syncExisting = await callApp('POST', '/api/auth/email-sync', {}, { firebaseIdToken: 't1' });
      vi.spyOn(firebaseVerify, 'verifyFirebaseIdToken').mockResolvedValueOnce({
        user_id: 'fb_sync_unverified_2',
        sub: 'fb_sync_unverified_2',
        email: 'nonexistent_sync@example.com',
        email_verified: false,
      } as any);
      const syncMissing = await callApp('POST', '/api/auth/email-sync', {}, { firebaseIdToken: 't2' });
      expect(syncExisting.status).toBe(403);
      expect(syncMissing.status).toBe(403);
      expect(syncExisting.body).toEqual(syncMissing.body);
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

      const boolFreq = await callApp('POST', '/api/admob', adminAuth, { adFrequency: true });
      expect(boolFreq.status).toBe(400);

      const extraCustomUnitKey = await callApp('POST', '/api/admob', adminAuth, {
        customAdUnits: [{ id: 'cu_1', name: 'Banner', adType: 'banner', unitId: 'ca-app-pub-1/2', enabled: true, extraProp: 'evil' }],
      });
      expect(extraCustomUnitKey.status).toBe(400);

      const callerUpdatedAt = await callApp('POST', '/api/admob', adminAuth, { updatedAt: '1999-01-01T00:00:00Z' });
      expect(callerUpdatedAt.status).toBe(400);

      const badUrl = await callApp('POST', '/api/admob', adminAuth, { updateUrl: 'http://127.0.0.1/evil.apk' });
      expect(badUrl.status).toBe(400);

      const validUpdate = await callApp('POST', '/api/admob', adminAuth, { adFrequency: 5, testMode: true });
      expect(validUpdate.status).toBe(200);
      expect(validUpdate.body.adFrequency).toBe(5);
    });
  });

  it('requires auth and ownership on all account, follower, stats, updates, and monetization endpoints without loading full private synced profiles', async () => {
    await withIsolatedDb(async () => {
      const tokenA = signUserToken({ id: USER_A_ID, email: USER_A_EMAIL, role: 'user' });
      const tokenB = signUserToken({ id: USER_B_ID, email: USER_B_EMAIL, role: 'user' });
      const authA = { Authorization: `Bearer ${tokenA}` };
      const authB = { Authorization: `Bearer ${tokenB}` };

      // 1. Sensitive endpoints require authentication (401 without credentials)
      for (const ep of [
        '/api/download-updates',
        '/api/v1/download-updates',
        '/api/updated-files',
        '/api/v1/updated-files',
        '/api/v1/social/stats',
        `/api/v1/social/followers/${USER_A_ID}`,
        `/api/v1/social/following/${USER_A_ID}`,
        `/api/v1/social/user/${USER_A_ID}/synced-profile`,
        `/api/v1/social/monetization/${USER_A_ID}`,
        `/api/v1/media/user/by-email/${encodeURIComponent(USER_A_EMAIL)}`,
        '/api/v1/media/stats/overview',
        '/api/v1/media/folders',
        `/api/videos/social/profile/${USER_A_ID}`,
        `/api/videos/social/users/${USER_A_ID}/followers`,
        `/api/videos/social/users/${USER_A_ID}/following`,
      ]) {
        expect((await callApp('GET', ep)).status).toBe(401);
      }

      // 2. Non-admin other users receive 403 on private/admin endpoints
      for (const ep of [
        '/api/download-updates',
        '/api/updated-files',
        '/api/v1/social/stats',
        `/api/v1/social/followers/${USER_A_ID}`,
        `/api/v1/social/following/${USER_A_ID}`,
        `/api/v1/social/user/${USER_A_ID}/synced-profile`,
        `/api/v1/social/monetization/${USER_A_ID}`,
        `/api/v1/media/user/by-email/${encodeURIComponent(USER_A_EMAIL)}`,
        `/api/videos/social/users/${USER_A_ID}/followers`,
        `/api/videos/social/users/${USER_A_ID}/following`,
      ]) {
        expect((await callApp('GET', ep, authB)).status).toBe(403);
      }

      // 3. Cross-user creator summary view uses lightweight public summary and NEVER loads getUserSyncedProfile
      const syncedSpy = vi.spyOn(db, 'getUserSyncedProfile');
      const pubSocialView = await callApp('GET', `/api/v1/social/user/${USER_A_ID}`, authB);
      expect(pubSocialView.status).toBe(200);
      expect(pubSocialView.body.data.user.email).toBeUndefined();
      expect(pubSocialView.body.data.user.apiKey).toBeUndefined();
      expect(pubSocialView.body.data.monetization).toBeUndefined();
      expect(pubSocialView.body.data.uploadedMedia.some((m: any) => m.id === 'med_priv_a')).toBe(false);

      const pubVideosView = await callApp('GET', `/api/videos/social/profile/${USER_A_ID}`, authB);
      expect(pubVideosView.status).toBe(200);
      expect(pubVideosView.body.data.user.email).toBeUndefined();
      expect(pubVideosView.body.data.monetization).toBeUndefined();
      expect(syncedSpy).not.toHaveBeenCalled();

      // Self view succeeds
      const selfSynced = await callApp('GET', `/api/v1/social/user/${USER_A_ID}/synced-profile`, authA);
      expect(selfSynced.status).toBe(200);
    });
  });

  it('invalidates old signed URLs on visibility rotation and deletes physical files when media is deleted', async () => {
    await withIsolatedDb(async () => {
      fs.mkdirSync(path.join(LOCAL_UPLOADS_DIR, 'hls', 'med_priv_a', '360p'), { recursive: true });
      fs.mkdirSync(path.join(LOCAL_UPLOADS_DIR, 'qualities'), { recursive: true });
      const privFile = path.join(LOCAL_UPLOADS_DIR, 'priv_a_secret_test.mp4');
      const qualFile = path.join(LOCAL_UPLOADS_DIR, 'qualities', 'med_priv_a_360p.mp4');
      const segFile = path.join(LOCAL_UPLOADS_DIR, 'hls', 'med_priv_a', '360p', 'seg_0000.ts');
      const m3u8File = path.join(LOCAL_UPLOADS_DIR, 'hls', 'med_priv_a', '360p', 'index.m3u8');
      fs.writeFileSync(privFile, Buffer.from('00000018ftypmp42private', 'utf-8'));
      fs.writeFileSync(qualFile, Buffer.from('00000018ftypmp42qual', 'utf-8'));
      fs.writeFileSync(segFile, Buffer.from('ts-seg', 'utf-8'));
      fs.writeFileSync(m3u8File, Buffer.from('#EXTM3U\n#EXT-X-ENDLIST', 'utf-8'));

      const stateFile = '/tmp/mastibase_state.json';
      const hadState = fs.existsSync(stateFile);
      const prevDisk = hadState ? fs.readFileSync(stateFile, 'utf-8') : null;
      fs.writeFileSync(stateFile, JSON.stringify(db.__snapshot()));

      try {
        const tokenA = signUserToken({ id: USER_A_ID, email: USER_A_EMAIL, role: 'user' });
        const tokenB = signUserToken({ id: USER_B_ID, email: USER_B_EMAIL, role: 'user' });
        const authA = { Authorization: `Bearer ${tokenA}` };
        const authB = { Authorization: `Bearer ${tokenB}` };

        // Issue signed URL at tokenVersion 1
        const detail1 = await callApp('GET', '/api/videos/med_priv_a', authA);
        const signedUrlV1: string = detail1.body.data.videoUrl;
        expect(signedUrlV1).toContain('?st=');
        expect((await handleLegacy(new Request(signedUrlV1))).status).toBe(200);

        // Rotating visibility (private -> public -> private) increments tokenVersion and invalidates old link
        expect((await callApp('PUT', '/api/videos/med_priv_a', authA, { visibility: 'public' })).status).toBe(200);
        expect((await callApp('PUT', '/api/videos/med_priv_a', authA, { visibility: 'private' })).status).toBe(200);
        fs.writeFileSync(stateFile, JSON.stringify(db.__snapshot()));

        const staleAfterRotation = await handleLegacy(new Request(signedUrlV1));
        expect(staleAfterRotation.status).toBe(403);

        // Fresh signed URL at new tokenVersion works
        const detail2 = await callApp('GET', '/api/videos/med_priv_a', authA);
        const signedUrlV3: string = detail2.body.data.videoUrl;
        expect((await handleLegacy(new Request(signedUrlV3))).status).toBe(200);

        const transferred = db.updateMediaFile('med_priv_a', { userId: USER_B_ID });
        expect(transferred?.tokenVersion).toBe(4);
        fs.writeFileSync(stateFile, JSON.stringify(db.__snapshot()));
        expect((await handleLegacy(new Request(signedUrlV3))).status).toBe(403);

        const detailForNewOwner = await callApp('GET', '/api/videos/med_priv_a', authB);
        expect(detailForNewOwner.status).toBe(200);
        const newOwnerUrl: string = detailForNewOwner.body.data.videoUrl;
        expect((await handleLegacy(new Request(newOwnerUrl))).status).toBe(200);

        // Delete media -> physical files are deleted from disk and old/new signed links return 404
        const delRes = await callApp('DELETE', '/api/v1/media/med_priv_a', authB);
        expect(delRes.status).toBe(200);
        fs.writeFileSync(stateFile, JSON.stringify(db.__snapshot()));

        expect(fs.existsSync(privFile)).toBe(false);
        expect(fs.existsSync(qualFile)).toBe(false);
        expect(fs.existsSync(segFile)).toBe(false);
        expect(fs.existsSync(m3u8File)).toBe(false);
        expect((await handleLegacy(new Request(newOwnerUrl))).status).toBe(404);
      } finally {
        for (const f of [privFile, qualFile, segFile, m3u8File]) {
          if (fs.existsSync(f)) fs.unlinkSync(f);
        }
        if (prevDisk !== null) fs.writeFileSync(stateFile, prevDisk);
        else if (fs.existsSync(stateFile)) fs.unlinkSync(stateFile);
      }
    });
  });

  it('ignores X-Forwarded-Host header injection, blocks open external redirects, disables outbound admin HEAD probes, enforces upload magic bytes, and caps HLS segment sizes', async () => {
    await withIsolatedDb(async () => {
      const tokenA = signUserToken({ id: USER_A_ID, email: USER_A_EMAIL, role: 'user' });
      const adminToken = signUserToken({ id: ADMIN_ID, email: ADMIN_EMAIL, role: 'admin' });
      const authA = { Authorization: `Bearer ${tokenA}` };
      const adminAuth = { Authorization: `Bearer ${adminToken}` };

      // 1. X-Forwarded-Host ignored in /api/v1/media/stream/:id and /api/auth/quick-key
      const streamRes = await handleLegacy(
        new Request('https://test.local/api/v1/media/stream/med_pub_a', {
          headers: { 'x-forwarded-host': 'evil.attacker' },
        })
      );
      expect(streamRes.status).toBe(302);
      const streamLoc = streamRes.headers.get('Location') || '';
      expect(streamLoc.startsWith('/uploads/')).toBe(true);
      expect(streamLoc).not.toContain('evil.attacker');

      const quickKeyRes = await callApp('GET', '/api/auth/quick-key', {
        ...authA,
        'x-forwarded-host': 'evil.attacker',
      });
      expect(quickKeyRes.status).toBe(200);
      expect(quickKeyRes.body.baseUrl).not.toContain('evil.attacker');

      // Unsafe protocol-relative redirect blocked directly
      const fakeRes = createRes();
      fakeRes.redirect('//evil.attacker/phish');
      expect(fakeRes.statusCode).toBe(400);

      // External video stream returns JSON instead of open third-party redirect
      const extMedia = db.getMediaById('med_pub_a')!;
      extMedia.fileUrl = 'https://cdn.example.com/reel.mp4';
      extMedia.storedName = 'external_123_reel.mp4';
      const extStream = await callApp('GET', '/api/v1/media/stream/med_pub_a', authA);
      expect(extStream.status).toBe(200);
      expect(extStream.body.external).toBe(true);
      expect(extStream.body.streamUrl).toBe('https://cdn.example.com/reel.mp4');

      // 2. Admin URL upload triggers zero outbound fetch probes
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const importRes = await callApp('POST', '/api/v1/media/upload', adminAuth, {
        videoUrl: 'https://cdn.example.com/admin-clip.mp4',
        title: 'Safe Import',
      });
      expect(importRes.status).toBe(201);
      expect(fetchSpy).not.toHaveBeenCalled();

      const makeMultipartRequest = (
        url: string,
        headers: Record<string, string>,
        parts: Array<{ name: string; filename?: string; contentType?: string; data: Uint8Array | string }>
      ) => {
        const boundary = '----MastiBaseTestBoundary987654321';
        const chunks: Buffer[] = [];
        for (const part of parts) {
          const disp = part.filename
            ? `Content-Disposition: form-data; name="${part.name}"; filename="${part.filename}"\r\n`
            : `Content-Disposition: form-data; name="${part.name}"\r\n`;
          const ctLine = part.contentType ? `Content-Type: ${part.contentType}\r\n` : '';
          chunks.push(Buffer.from(`--${boundary}\r\n${disp}${ctLine}\r\n`, 'utf-8'));
          chunks.push(typeof part.data === 'string' ? Buffer.from(part.data, 'utf-8') : Buffer.from(part.data));
          chunks.push(Buffer.from('\r\n', 'utf-8'));
        }
        chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf-8'));
        return new Request(url, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
          body: Buffer.concat(chunks),
        });
      };

      // 3. Disguised script/HTML payloads with .mp4 / .jpg extensions are rejected for invalid content/signature
      const disguisedRes = await handleLegacy(
        makeMultipartRequest(
          'https://test.local/api/v1/media/upload',
          { Authorization: `Bearer ${tokenA}` },
          [{ name: 'file', filename: 'shell_disguised.mp4', contentType: 'video/mp4', data: '#!/bin/sh\necho pwned\n' }]
        )
      );
      expect(disguisedRes.status).toBe(400);
      expect((await disguisedRes.json()).error).toMatch(/executable|script|markup|not match/i);

      const disguisedImgRes = await handleLegacy(
        makeMultipartRequest(
          'https://test.local/api/v1/media/upload',
          { Authorization: `Bearer ${tokenA}` },
          [{ name: 'file', filename: 'xss.jpg', contentType: 'image/jpeg', data: '<html><script>alert(1)</script></html>' }]
        )
      );
      expect(disguisedImgRes.status).toBe(400);
      expect((await disguisedImgRes.json()).error).toMatch(/executable|script|markup|not match/i);

      // Real MP4 magic bytes succeed
      const validMp4Bytes = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(64)]);
      const validUpload = await handleLegacy(
        makeMultipartRequest(
          'https://test.local/api/v1/media/upload',
          { Authorization: `Bearer ${tokenA}` },
          [{ name: 'file', filename: 'valid_clip.mp4', contentType: 'video/mp4', data: validMp4Bytes }]
        )
      );
      const validUploadJson = await validUpload.json();
      expect({ status: validUpload.status, error: validUploadJson?.error }).toEqual({ status: 201, error: undefined });
      const uploadedStored = validUploadJson?.data?.storedName;
      if (uploadedStored) {
        const uploadedPath = path.join(LOCAL_UPLOADS_DIR, uploadedStored);
        if (fs.existsSync(uploadedPath)) fs.unlinkSync(uploadedPath);
      }

      // 4. Oversized HLS playlist (> 512 KB) and segment (> 16 MB) return 413
      const bigPlaylist = '#EXTM3U\n' + '#EXTINF:2.0,\nseg_0000.ts\n'.repeat(30000);
      const bigPlRes = await handleLegacy(
        makeMultipartRequest(
          'https://test.local/api/v1/media/med_pub_a/hls/360p',
          { Authorization: `Bearer ${tokenA}` },
          [{ name: 'playlist', filename: 'index.m3u8', contentType: 'application/vnd.apple.mpegurl', data: bigPlaylist }]
        )
      );
      expect(bigPlRes.status).toBe(413);

      const bigSegRes = await handleLegacy(
        makeMultipartRequest(
          'https://test.local/api/videos/med_pub_a/hls/360p',
          { Authorization: `Bearer ${tokenA}` },
          [
            { name: 'playlist', data: '#EXTM3U\n#EXTINF:2.0,\nseg_0000.ts\n#EXT-X-ENDLIST' },
            { name: 'seg', filename: 'seg_0000.ts', contentType: 'video/mp2t', data: new Uint8Array(17 * 1024 * 1024) },
          ]
        )
      );
      expect(bigSegRes.status).toBe(413);
    });
  });

  it('emits relative streaming, quality, and HLS URLs instead of http://localhost when called via localhost', async () => {
    await withIsolatedDb(async () => {
      const legacyMedia = db.getMediaById('med_pub_a') as any;
      legacyMedia.fileUrl = 'http://localhost:3000/uploads/pub_a_dance_test.mp4';
      legacyMedia.posterUrl = 'http://localhost/uploads/pub_a_poster.jpg';
      legacyMedia.qualityFiles = {
        '360p': 'qualities/pub_a_360p.mp4',
        '720p': 'qualities/pub_a_720p.mp4',
        '1080p': 'qualities/pub_a_1080p.mp4',
      };
      legacyMedia.hlsFiles = {
        '360p': { playlist: 'hls/med_pub_a/360p/index.m3u8', segments: ['hls/med_pub_a/360p/seg_0000.ts'] },
      };

      const mediaRes = await handleLegacy(new Request('http://localhost:3000/api/v1/media/med_pub_a'));
      const mediaJson = await mediaRes.json();
      expect(mediaRes.status).toBe(200);
      expect(mediaJson.data.fileUrl).toBe('/uploads/pub_a_dance_test.mp4');
      expect(mediaJson.data.posterUrl).toBe('/uploads/pub_a_poster.jpg');
      expect(mediaJson.data.qualityUrls['360p']).toBe('/api/v1/media/stream/med_pub_a?quality=360p');
      expect(mediaJson.data.qualityUrls['720p']).toBe('/api/v1/media/stream/med_pub_a?quality=720p');
      expect(mediaJson.data.qualityUrls['1080p']).toBe('/api/v1/media/stream/med_pub_a?quality=1080p');
      expect(mediaJson.data.hlsMasterUrl).toBe('/api/v1/hls/med_pub_a/master.m3u8');
      expect(JSON.stringify(mediaJson.data)).not.toContain('localhost');

      const feedRes = await handleLegacy(new Request('http://localhost/api/videos/feed'));
      const feedJson = await feedRes.json();
      expect(feedRes.status).toBe(200);
      const feedVideo = (feedJson.videos || feedJson.data || []).find((v: any) => v.id === 'med_pub_a');
      expect(feedVideo).toBeTruthy();
      expect(feedVideo.videoUrl).toBe('/uploads/pub_a_dance_test.mp4');
      expect(feedVideo.qualityUrls['720p']).toBe('/api/v1/media/stream/med_pub_a?quality=720p');
      expect(JSON.stringify(feedVideo)).not.toContain('localhost');
    });
  });

  it('revokes previously issued private-video signed links via revoke-links, DELETE /links, and private save', async () => {
    await withIsolatedDb(async () => {
      fs.mkdirSync(LOCAL_UPLOADS_DIR, { recursive: true });
      const privFile = path.join(LOCAL_UPLOADS_DIR, 'priv_a_secret_test.mp4');
      fs.writeFileSync(privFile, Buffer.from('00000018ftypmp42private', 'utf-8'));

      const stateFile = '/tmp/mastibase_state.json';
      const hadState = fs.existsSync(stateFile);
      const prevDisk = hadState ? fs.readFileSync(stateFile, 'utf-8') : null;
      fs.writeFileSync(stateFile, JSON.stringify(db.__snapshot()));

      try {
        const tokenA = signUserToken({ id: USER_A_ID, email: USER_A_EMAIL, role: 'user' });
        const tokenB = signUserToken({ id: USER_B_ID, email: USER_B_EMAIL, role: 'user' });
        const authA = { Authorization: `Bearer ${tokenA}` };
        const authB = { Authorization: `Bearer ${tokenB}` };

        // Non-owner cannot revoke another user's private video links
        expect((await callApp('POST', '/api/v1/media/med_priv_a/revoke-links', authB)).status).toBe(403);
        expect((await callApp('POST', '/api/videos/med_priv_a/revoke-links', authB)).status).toBe(403);

        const toAbs = (u: string) => (u.startsWith('http') ? u : `https://test.local${u}`);

        // 1. Fetch signed URL -> works initially (200)
        const d1 = await callApp('GET', '/api/v1/media/med_priv_a', authA);
        expect(d1.status).toBe(200);
        const link1: string = d1.body.data.videoUrl;
        expect(link1).toContain('?st=');
        expect((await handleLegacy(new Request(toAbs(link1)))).status).toBe(200);

        // 2. POST /api/v1/media/:id/revoke-links -> invalidates link1 (403), issues working link2 (200)
        const rev1 = await callApp('POST', '/api/v1/media/med_priv_a/revoke-links', authA);
        expect(rev1.status).toBe(200);
        expect(rev1.body.tokenVersion).toBe(2);
        const link2: string = rev1.body.data.videoUrl;
        fs.writeFileSync(stateFile, JSON.stringify(db.__snapshot()));

        expect((await handleLegacy(new Request(toAbs(link1)))).status).toBe(403);
        expect((await handleLegacy(new Request(toAbs(link2)))).status).toBe(200);

        // 3. DELETE /api/v1/media/:id/links -> invalidates link2 (403), issues working link3 (200)
        const rev2 = await callApp('DELETE', '/api/v1/media/med_priv_a/links', authA);
        expect(rev2.status).toBe(200);
        expect(rev2.body.tokenVersion).toBe(3);
        const link3: string = rev2.body.data.videoUrl;
        fs.writeFileSync(stateFile, JSON.stringify(db.__snapshot()));

        expect((await handleLegacy(new Request(toAbs(link2)))).status).toBe(403);
        expect((await handleLegacy(new Request(toAbs(link3)))).status).toBe(200);

        // 4. POST /api/videos/:id/revoke-links -> invalidates link3 (403), issues working link4 (200)
        const rev3 = await callApp('POST', '/api/videos/med_priv_a/revoke-links', authA);
        expect(rev3.status).toBe(200);
        expect(rev3.body.tokenVersion).toBe(4);
        const link4: string = rev3.body.data.videoUrl;
        fs.writeFileSync(stateFile, JSON.stringify(db.__snapshot()));

        expect((await handleLegacy(new Request(toAbs(link3)))).status).toBe(403);
        expect((await handleLegacy(new Request(toAbs(link4)))).status).toBe(200);

        // 5. Saving private settings via PUT /api/v1/media/:id rotates tokenVersion automatically too
        const rev4 = await callApp('PUT', '/api/v1/media/med_priv_a', authA, { visibility: 'private' });
        expect(rev4.status).toBe(200);
        const link5: string = rev4.body.data.videoUrl;
        fs.writeFileSync(stateFile, JSON.stringify(db.__snapshot()));

        expect((await handleLegacy(new Request(toAbs(link4)))).status).toBe(403);
        expect((await handleLegacy(new Request(toAbs(link5)))).status).toBe(200);
      } finally {
        if (fs.existsSync(privFile)) fs.unlinkSync(privFile);
        if (prevDisk !== null) fs.writeFileSync(stateFile, prevDisk);
        else if (fs.existsSync(stateFile)) fs.unlinkSync(stateFile);
      }
    });
  });
});
