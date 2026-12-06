import { describe, expect, it } from 'vitest';
import jwt from '../shims/jsonwebtoken';
import app from '../app';
import { db } from '../db';
import { getJwtSecret } from '../middleware/auth';
import { createRes } from '../shims/express';

const ADMIN_ID = 'usr_rajkali_owner';
const ADMIN_EMAIL = 'rajkalikumar8789@gmail.com';
const ADMIN_API_KEY = 'mb_live_rajkali_8789_7b31a6fe89d24643';

const CREATOR_A_ID = 'usr_chg_creator_a';
const CREATOR_A_EMAIL = 'chg_creator_a@gmail.com';
const CREATOR_A_KEY = 'mb_live_chg_creator_a_key_123';

const CREATOR_B_ID = 'usr_chg_creator_b';
const CREATOR_B_EMAIL = 'chg_creator_b@gmail.com';
const CREATOR_B_KEY = 'mb_live_chg_creator_b_key_456';

function withIsolatedDb<T>(fn: () => Promise<T> | T): Promise<T> {
  const prev = JSON.parse(JSON.stringify(db.__snapshot()));
  db.__hydrate({
    users: [
      {
        id: ADMIN_ID,
        name: 'Admin Owner',
        email: ADMIN_EMAIL,
        role: 'admin',
        apiKey: ADMIN_API_KEY,
        monetizationStatus: 'active',
        monetizationSettings: { isEnabled: true, monetizationStatus: 'active', walletBalance: 5000, totalEarnings: 5000 },
      },
      {
        id: CREATOR_A_ID,
        name: 'Creator A',
        email: CREATOR_A_EMAIL,
        role: 'user',
        apiKey: CREATOR_A_KEY,
        monetizationStatus: 'active',
        monetizationSettings: { isEnabled: true, monetizationStatus: 'active', walletBalance: 100, totalEarnings: 100, rpm: 0 },
      },
      {
        id: CREATOR_B_ID,
        name: 'Creator B',
        email: CREATOR_B_EMAIL,
        role: 'user',
        apiKey: CREATOR_B_KEY,
        monetizationStatus: 'active',
        monetizationSettings: { isEnabled: true, monetizationStatus: 'active', walletBalance: 50, totalEarnings: 50, rpm: 0 },
      },
    ],
    api_keys: [
      { id: 'key_admin', userId: ADMIN_ID, keyName: 'Admin Key', key: ADMIN_API_KEY, createdAt: new Date().toISOString() },
      { id: 'key_a', userId: CREATOR_A_ID, keyName: 'Creator A Key', key: CREATOR_A_KEY, createdAt: new Date().toISOString() },
      { id: 'key_b', userId: CREATOR_B_ID, keyName: 'Creator B Key', key: CREATOR_B_KEY, createdAt: new Date().toISOString() },
    ],
    media_files: [],
    payouts: [],
    notifications: [],
    creator_challenges: [],
    creator_challenge_progress: [],
    challenge_view_events: [],
    wallet_transactions: [],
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

async function invoke(method: string, reqPath: string, opts?: { headers?: Record<string, string>; body?: any }) {
  const [pathname, qs] = reqPath.split('?');
  const query: Record<string, string> = {};
  if (qs) {
    new URLSearchParams(qs).forEach((v, k) => {
      query[k] = v;
    });
  }
  const normalizedHeaders: Record<string, string> = {};
  Object.entries(opts?.headers || {}).forEach(([k, v]) => {
    normalizedHeaders[k.toLowerCase()] = v;
  });

  const req: any = {
    method: method.toUpperCase(),
    url: reqPath,
    originalUrl: reqPath,
    path: pathname,
    baseUrl: '',
    query,
    params: {},
    body: opts?.body || {},
    headers: normalizedHeaders,
    protocol: 'http',
    hostname: 'localhost',
    ip: '127.0.0.1',
    get(n: string) {
      return normalizedHeaders[n.toLowerCase()];
    },
    header(n: string) {
      return normalizedHeaders[n.toLowerCase()];
    },
  };
  const res = createRes();
  await (app as any).handle(req, res);
  return {
    status: res.statusCode,
    body: typeof res.body === 'string' ? JSON.parse(res.body) : res.body,
  };
}

const adminBearer = () =>
  jwt.sign({ id: ADMIN_ID, email: ADMIN_EMAIL, role: 'admin' }, getJwtSecret(), { expiresIn: '1h' });

const creatorBearer = (id: string, email: string) =>
  jwt.sign({ id, email, role: 'user' }, getJwtSecret(), { expiresIn: '1h' });

describe('Facebook-style Creator Challenge & Extra Bonus System', () => {
  it('blocks non-admin callers from creating, editing, pausing, or cancelling challenges', async () => {
    await withIsolatedDb(async () => {
      const now = Date.now();
      const future = now + 86_400_000;
      const createPayload = {
        challengeName: 'Test Bonus',
        targetMode: 'all',
        originalVideosTarget: 2,
        viewsPerVideoTarget: 100,
        totalViewsTarget: 250,
        startsAt: new Date(now - 60_000).toISOString(),
        expiresAt: new Date(future).toISOString(),
        bonusAmount: 200,
        status: 'active',
      };

      const unauth = await invoke('POST', '/api/v1/challenges', { body: createPayload });
      expect(unauth.status).toBe(401);

      const nonAdmin = await invoke('POST', '/api/v1/challenges', {
        headers: { authorization: `Bearer ${creatorBearer(CREATOR_A_ID, CREATOR_A_EMAIL)}` },
        body: createPayload,
      });
      expect(nonAdmin.status).toBe(403);

      const adminRes = await invoke('POST', '/api/v1/challenges', {
        headers: { authorization: `Bearer ${adminBearer()}` },
        body: createPayload,
      });
      expect(adminRes.status).toBe(201);
      expect(adminRes.body.challenge.challengeName).toBe('Test Bonus');

      const pauseForbidden = await invoke('POST', `/api/v1/challenges/${adminRes.body.challenge.id}/pause`, {
        headers: { authorization: `Bearer ${creatorBearer(CREATOR_A_ID, CREATOR_A_EMAIL)}` },
      });
      expect(pauseForbidden.status).toBe(403);
    });
  });

  it('enforces original-only videos, per-video min views, total views, single bonus payout, notification, and ledger entry', async () => {
    await withIsolatedDb(async () => {
      const now = Date.now();
      const startsAt = new Date(now - 60_000).toISOString();
      const expiresAt = new Date(now + 86_400_000).toISOString();

      const createRes = await invoke('POST', '/api/v1/challenges', {
        headers: { authorization: `Bearer ${adminBearer()}` },
        body: {
          challengeName: 'Diwali Creator Bonus',
          targetMode: 'single',
          targetUserId: CREATOR_A_ID,
          originalVideosTarget: 2,
          viewsPerVideoTarget: 3,
          totalViewsTarget: 8,
          startsAt,
          expiresAt,
          bonusAmount: 250,
          status: 'active',
        },
      });
      expect(createRes.status).toBe(201);
      const challengeId = createRes.body.challenge.id;

      // Activation notification sent to Creator A
      const initialNotifs = db.getUserNotifications(CREATOR_A_ID);
      expect(initialNotifs.some(n => n.title.includes('New Creator Challenge'))).toBe(true);

      // URL-imported / reposted video MUST NOT count as an original video
      const nonOriginal = db.addMediaFile({
        userId: CREATOR_A_ID,
        userEmail: CREATOR_A_EMAIL,
        userName: 'Creator A',
        originalName: 'repost.mp4',
        storedName: 'external_123_repost.mp4',
        mediaType: 'video',
        mimeType: 'video/mp4',
        fileSize: 1024,
        fileUrl: 'https://cdn.example.com/repost.mp4',
        tags: ['url_import'],
        folder: 'Creator_A',
        isOriginal: false,
      });
      for (let i = 0; i < 10; i++) {
        db.recordMediaView(nonOriginal.id, `viewer_${i}`);
      }

      // 2 Original videos uploaded inside active window
      const vid1 = db.addMediaFile({
        userId: CREATOR_A_ID,
        userEmail: CREATOR_A_EMAIL,
        userName: 'Creator A',
        originalName: 'orig_1.mp4',
        storedName: 'orig_1.mp4',
        mediaType: 'video',
        mimeType: 'video/mp4',
        fileSize: 2048,
        fileUrl: '/uploads/orig_1.mp4',
        tags: ['mastivideo', 'short'],
        folder: 'Creator_A',
        isOriginal: true,
      });
      const vid2 = db.addMediaFile({
        userId: CREATOR_A_ID,
        userEmail: CREATOR_A_EMAIL,
        userName: 'Creator A',
        originalName: 'orig_2.mp4',
        storedName: 'orig_2.mp4',
        mediaType: 'video',
        mimeType: 'video/mp4',
        fileSize: 2048,
        fileUrl: '/uploads/orig_2.mp4',
        tags: ['mastivideo', 'short'],
        folder: 'Creator_A',
        isOriginal: true,
      });

      // Give vid1 = 7 views, vid2 = 2 views (Total = 9 >= 8, BUT vid2 < 3 viewsPerVideoTarget!)
      for (let i = 0; i < 7; i++) db.recordMediaView(vid1.id, `v1_${i}`);
      for (let i = 0; i < 2; i++) db.recordMediaView(vid2.id, `v2_${i}`);

      const midStatus = await invoke('GET', '/api/v1/challenges/my', {
        headers: { authorization: `Bearer ${creatorBearer(CREATOR_A_ID, CREATOR_A_EMAIL)}` },
      });
      expect(midStatus.status).toBe(200);
      expect(midStatus.body.challenges[0].progress.originalVideosCount).toBe(2);
      expect(midStatus.body.challenges[0].progress.qualifyingVideosCount).toBe(1);
      expect(midStatus.body.challenges[0].progress.totalValidViews).toBe(9);
      expect(midStatus.body.challenges[0].progress.bonusCredited).toBe(false);
      const balanceBeforeBonus = Number(midStatus.body.walletBalance);
      expect(balanceBeforeBonus).toBeLessThan(101);

      // Creator B cannot view Creator A's challenge route
      const crossUser = await invoke('GET', `/api/v1/challenges/user/${CREATOR_A_ID}`, {
        headers: { authorization: `Bearer ${creatorBearer(CREATOR_B_ID, CREATOR_B_EMAIL)}` },
      });
      expect(crossUser.status).toBe(403);

      // 3rd view on vid2 satisfies BOTH per-video target (>=3) and total target (>=8) -> auto credits ₹250!
      db.recordMediaView(vid2.id, 'v2_3');

      // Further views + manual verify MUST NOT double-credit!
      db.recordMediaView(vid2.id, 'v2_4');
      const dupVerify = await invoke('POST', `/api/v1/challenges/${challengeId}/verify`, {
        headers: { authorization: `Bearer ${creatorBearer(CREATOR_A_ID, CREATOR_A_EMAIL)}` },
      });
      expect(dupVerify.status).toBe(200);
      expect(dupVerify.body.bonusCredited).toBe(true);
      expect(dupVerify.body.newlyCredited).toBe(false);
      expect(dupVerify.body.walletBalance - balanceBeforeBonus).toBeCloseTo(250, 1); // +250 once only!
      expect(dupVerify.body.totalEarnings - balanceBeforeBonus).toBeCloseTo(250, 1);

      // Wallet transaction history shows exact "Creator Challenge Bonus" entry only once
      const txRes = await invoke('GET', '/api/v1/challenges/wallet/transactions', {
        headers: { authorization: `Bearer ${creatorBearer(CREATOR_A_ID, CREATOR_A_EMAIL)}` },
      });
      expect(txRes.status).toBe(200);
      expect(txRes.body.transactions).toHaveLength(1);
      expect(txRes.body.transactions[0].title).toBe('Creator Challenge Bonus');
      expect(txRes.body.transactions[0].amount).toBe(250);

      // Completion notification sent
      const afterNotifs = db.getUserNotifications(CREATOR_A_ID);
      expect(afterNotifs.some(n => n.title.includes('Creator Challenge Bonus Credited'))).toBe(true);
    });
  });

  it('ignores views when paused or after expiry and rejects pre-start videos', async () => {
    await withIsolatedDb(async () => {
      const now = Date.now();
      const ch = db.createChallenge({
        challengeName: 'Pause & Expiry Check',
        targetMode: 'all',
        originalVideosTarget: 1,
        viewsPerVideoTarget: 2,
        totalViewsTarget: 2,
        startsAt: new Date(now - 60_000).toISOString(),
        expiresAt: new Date(now + 3600_000).toISOString(),
        bonusAmount: 150,
        status: 'active',
      });

      // Video uploaded BEFORE start time must NOT count
      const oldVid = db.addMediaFile({
        userId: CREATOR_A_ID,
        userEmail: CREATOR_A_EMAIL,
        userName: 'Creator A',
        originalName: 'old.mp4',
        storedName: 'old.mp4',
        mediaType: 'video',
        mimeType: 'video/mp4',
        fileSize: 1000,
        fileUrl: '/uploads/old.mp4',
        tags: ['short'],
        folder: 'Creator_A',
        isOriginal: true,
      });
      oldVid.createdAt = new Date(now - 3600_000).toISOString();

      // Pause challenge
      db.updateChallengeStatus(ch.id, 'paused');

      // New video uploaded while paused + views
      const freshVid = db.addMediaFile({
        userId: CREATOR_A_ID,
        userEmail: CREATOR_A_EMAIL,
        userName: 'Creator A',
        originalName: 'fresh.mp4',
        storedName: 'fresh.mp4',
        mediaType: 'video',
        mimeType: 'video/mp4',
        fileSize: 1000,
        fileUrl: '/uploads/fresh.mp4',
        tags: ['short'],
        folder: 'Creator_A',
        isOriginal: true,
      });
      db.recordMediaView(freshVid.id, 'u1');
      db.recordMediaView(freshVid.id, 'u2');

      expect(db.getMonetizationData(CREATOR_A_ID).walletBalance).toBe(100);

      // Force expire by moving expiresAt into the past and evaluating
      const rawCh = db.__snapshot().creator_challenges.find(c => c.id === ch.id)!;
      rawCh.expiresAt = new Date(Date.now() - 10_000).toISOString();
      const evalAfterExpiry = db.evaluateChallengeForUser(ch.id, CREATOR_A_ID);
      expect(evalAfterExpiry.challenge.status).toBe('expired');
      expect(evalAfterExpiry.progress.bonusCredited).toBe(false);
      expect(db.getMonetizationData(CREATOR_A_ID).walletBalance).toBe(100);
    });
  });

  it('gives Challenge Bonus ONLY to Monetize-enabled users and unlocks when Admin turns Monetize ON', async () => {
    await withIsolatedDb(async () => {
      // Disable Creator B monetization
      db.updateUserMonetization(CREATOR_B_ID, { isEnabled: false, monetizationStatus: 'disabled' });

      const now = Date.now();
      const createRes = await invoke('POST', '/api/v1/challenges', {
        headers: { authorization: `Bearer ${adminBearer()}` },
        body: {
          challengeName: 'Monetized Only Challenge',
          targetMode: 'all',
          originalVideosTarget: 1,
          viewsPerVideoTarget: 2,
          totalViewsTarget: 2,
          startsAt: new Date(now - 60_000).toISOString(),
          expiresAt: new Date(now + 86_400_000).toISOString(),
          bonusAmount: 300,
          status: 'active',
        },
      });
      expect(createRes.status).toBe(201);
      const chId = createRes.body.challenge.id;

      // Monetized Creator A sees the challenge; non-monetized Creator B does NOT
      const listA = await invoke('GET', '/api/v1/challenges/my', {
        headers: { authorization: `Bearer ${creatorBearer(CREATOR_A_ID, CREATOR_A_EMAIL)}` },
      });
      const listB = await invoke('GET', '/api/v1/challenges/my', {
        headers: { authorization: `Bearer ${creatorBearer(CREATOR_B_ID, CREATOR_B_EMAIL)}` },
      });
      expect(listA.body.challenges).toHaveLength(1);
      expect(listB.body.challenges).toHaveLength(0);

      // Creator B uploads original video and gets 3 views while Monetize OFF -> no bonus
      const vidB = db.addMediaFile({
        userId: CREATOR_B_ID,
        userEmail: CREATOR_B_EMAIL,
        userName: 'Creator B',
        originalName: 'b_orig.mp4',
        storedName: 'b_orig.mp4',
        mediaType: 'video',
        mimeType: 'video/mp4',
        fileSize: 2048,
        fileUrl: '/uploads/b_orig.mp4',
        tags: ['short'],
        folder: 'Creator_B',
        isOriginal: true,
      });
      db.recordMediaView(vidB.id, 'vb_1');
      db.recordMediaView(vidB.id, 'vb_2');
      db.recordMediaView(vidB.id, 'vb_3');
      expect(db.getMonetizationData(CREATOR_B_ID).walletBalance).toBe(50);

      // Even direct /verify must reject non-monetized user
      const blockedVerify = await invoke('POST', `/api/v1/challenges/${chId}/verify`, {
        headers: { authorization: `Bearer ${creatorBearer(CREATOR_B_ID, CREATOR_B_EMAIL)}` },
      });
      expect(blockedVerify.status).toBe(400);
      expect(db.getMonetizationData(CREATOR_B_ID).walletBalance).toBe(50);

      // Admin turns Monetize ON for Creator B -> active challenge syncs & qualifies immediately
      db.updateUserMonetization(CREATOR_B_ID, { isEnabled: true, monetizationStatus: 'active' });
      const listBAfter = await invoke('GET', '/api/v1/challenges/my', {
        headers: { authorization: `Bearer ${creatorBearer(CREATOR_B_ID, CREATOR_B_EMAIL)}` },
      });
      expect(listBAfter.body.challenges).toHaveLength(1);
      expect(db.getMonetizationData(CREATOR_B_ID).walletBalance).toBe(350);
    });
  });

  it('supports admin bulk Monetize settings while keeping view credits manual', async () => {
    await withIsolatedDb(async () => {
      // Non-admin caller blocked from bulk monetization route
      const forbiddenRes = await invoke('POST', '/api/admin/users/bulk-monetization', {
        headers: { authorization: `Bearer ${creatorBearer(CREATOR_A_ID, CREATOR_A_EMAIL)}` },
        body: { applyToAll: true, isEnabled: true },
      });
      expect(forbiddenRes.status).toBe(403);

      // Admin can retain the displayed rate settings without automatic wallet credits.
      const bulkRateRes = await invoke('POST', '/api/admin/users/bulk-monetization', {
        headers: { authorization: `Bearer ${adminBearer()}` },
        body: {
          applyToAll: true,
          isEnabled: true,
          monetizationStatus: 'active',
          rewardViewsTarget: 100,
          rewardAmount: 10,
        },
      });
      expect(bulkRateRes.status).toBe(200);
      expect(bulkRateRes.body.updatedCount).toBe(2);
      expect(bulkRateRes.body.rateSummary.perViewEarning).toBeCloseTo(0.1, 4);

      const vidA = db.addMediaFile({
        userId: CREATOR_A_ID,
        userEmail: CREATOR_A_EMAIL,
        userName: 'Creator A',
        originalName: 'reel_a.mp4',
        storedName: 'reel_a.mp4',
        mediaType: 'video',
        mimeType: 'video/mp4',
        fileSize: 2048,
        fileUrl: '/uploads/reel_a.mp4',
        tags: ['short'],
        folder: 'Creator_A',
        isOriginal: true,
      });
      const vidB = db.addMediaFile({
        userId: CREATOR_B_ID,
        userEmail: CREATOR_B_EMAIL,
        userName: 'Creator B',
        originalName: 'reel_b.mp4',
        storedName: 'reel_b.mp4',
        mediaType: 'video',
        mimeType: 'video/mp4',
        fileSize: 2048,
        fileUrl: '/uploads/reel_b.mp4',
        tags: ['short'],
        folder: 'Creator_B',
        isOriginal: true,
      });

      // Five views remain visible in metrics but do not change payable earnings.
      for (let i = 0; i < 5; i++) {
        const viewer = db.createUser({
          name: `Viewer ${i}`,
          email: `viewer_${i}@example.com`,
          password: 'viewer-password',
          role: 'user',
        });
        db.recordMediaView(vidA.id, viewer.id);
      }
      const monA = db.getMonetizationData(CREATOR_A_ID);
      expect(monA.rewardViewsTarget).toBe(100);
      expect(monA.rewardAmount).toBe(10);
      expect(db.getMediaById(vidA.id)?.viewsCount).toBe(5);
      expect(monA.totalEarnings).toBe(100);
      expect(monA.walletBalance).toBe(100);

      // Admin selects Creator B only and turns Monetize OFF in bulk endpoint
      const disableB = await invoke('POST', '/api/admin/users/bulk-monetization', {
        headers: { authorization: `Bearer ${adminBearer()}` },
        body: {
          userIds: [CREATOR_B_ID],
          isEnabled: false,
          monetizationStatus: 'disabled',
        },
      });
      expect(disableB.status).toBe(200);
      expect(disableB.body.updatedCount).toBe(1);

      // Views on Creator B's video are also counted without automatic earnings.
      for (let i = 0; i < 5; i++) {
        db.recordMediaView(vidB.id, `viewer_b_${i}`);
      }
      const monB = db.getMonetizationData(CREATOR_B_ID);
      expect(monB.isEnabled).toBe(false);
      expect(monB.totalEarnings).toBe(50);
      expect(monB.walletBalance).toBe(50);
    });
  });
});
