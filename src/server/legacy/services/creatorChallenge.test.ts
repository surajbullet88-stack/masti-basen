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
        emailVerified: true,
        role: 'admin',
        apiKey: ADMIN_API_KEY,
        monetizationStatus: 'active',
        monetizationSettings: { isEnabled: true, monetizationStatus: 'active', walletBalance: 5000, totalEarnings: 5000 },
      },
      {
        id: CREATOR_A_ID,
        name: 'Creator A',
        email: CREATOR_A_EMAIL,
        emailVerified: true,
        role: 'user',
        apiKey: CREATOR_A_KEY,
        monetizationStatus: 'active',
        monetizationSettings: { isEnabled: true, monetizationStatus: 'active', walletBalance: 100, totalEarnings: 100, rpm: 0 },
      },
      {
        id: CREATOR_B_ID,
        name: 'Creator B',
        email: CREATOR_B_EMAIL,
        emailVerified: true,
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

function createVerifiedViewer(idSuffix: string) {
  const email = `verified_${idSuffix}@example.com`;
  const user = db.createUser({
    name: `Verified Viewer ${idSuffix}`,
    email,
    password: 'verified-viewer-password',
    role: 'user',
  });
  const stored = db.findUserById(user.id) as any;
  if (stored) {
    stored.emailVerified = true;
    stored.authProvider = 'google';
  }
  return user;
}

function recordQualifiedView(mediaId: string, viewerId: string) {
  return db.recordMediaView(mediaId, viewerId, { watchTimeSec: 5, skipped: false }, 5);
}

async function completeServerTimedView(mediaId: string, viewerId: string, token: string, claimedWatchTimeSec = 5) {
  const headers = { authorization: `Bearer ${token}` };
  const started = await invoke('POST', '/api/v1/social/view/start', { headers, body: { mediaId } });
  const watchSessionId = started.body?.watchSessionId;
  if (!watchSessionId) return started;
  const snapshot = db.__snapshot();
  const session = [...(snapshot.verified_watch_sessions || [])]
    .reverse()
    .find((entry: any) => entry.mediaId === mediaId && entry.viewerId === viewerId);
  if (session) session.startedAt = Date.now() - 3_000;
  db.__hydrate(snapshot);
  return invoke('POST', '/api/v1/social/view/complete', {
    headers,
    body: { mediaId, watchSessionId, watchTimeSec: claimedWatchTimeSec },
  });
}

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
        recordQualifiedView(nonOriginal.id, createVerifiedViewer(`nonorig_${i}`).id);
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
      for (let i = 0; i < 7; i++) {
        recordQualifiedView(vid1.id, createVerifiedViewer(`v1_${i}`).id);
      }
      for (let i = 0; i < 2; i++) {
        recordQualifiedView(vid2.id, createVerifiedViewer(`v2_${i}`).id);
      }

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
      recordQualifiedView(vid2.id, createVerifiedViewer('v2_3').id);

      // Further views + manual verify MUST NOT double-credit!
      recordQualifiedView(vid2.id, createVerifiedViewer('v2_4').id);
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
      recordQualifiedView(freshVid.id, createVerifiedViewer('u1').id);
      recordQualifiedView(freshVid.id, createVerifiedViewer('u2').id);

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
      recordQualifiedView(vidB.id, createVerifiedViewer('vb_1').id);
      recordQualifiedView(vidB.id, createVerifiedViewer('vb_2').id);
      recordQualifiedView(vidB.id, createVerifiedViewer('vb_3').id);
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

  it('rejects self-views, early skips (<1.5s), duplicate 24h views, and admin beneficiaries in creator challenges', async () => {
    await withIsolatedDb(async () => {
      const now = Date.now();
      const startDate = new Date(now - 3 * 86_400_000).toISOString().slice(0, 10);
      const expiryDate = new Date(now + 7 * 86_400_000).toISOString().slice(0, 10);
      const expectedErr = 'Admins cannot modify, credit, bonus, or approve payouts for their own account';

      // 1. Admin cannot create a single-target challenge for themselves
      const selfChallengeRes = await invoke('POST', '/api/v1/challenges', {
        headers: { authorization: `Bearer ${adminBearer()}` },
        body: {
          challengeName: 'Admin Self Bonus',
          targetMode: 'single',
          targetUserId: ADMIN_ID,
          originalVideosTarget: 1,
          viewsPerVideoTarget: 1,
          totalViewsTarget: 1,
          bonusAmount: 1000,
          startDate,
          startTime: '00:00',
          expiryDate,
          expiryTime: '23:59',
          status: 'active',
        },
      });
      expect(selfChallengeRes.status).toBe(403);
      expect(selfChallengeRes.body.error).toBe(expectedErr);

      // 2. Create an active all-users challenge for non-admin creators
      const createRes = await invoke('POST', '/api/v1/challenges', {
        headers: { authorization: `Bearer ${adminBearer()}` },
        body: {
          challengeName: 'Genuine Views Challenge',
          targetMode: 'all',
          originalVideosTarget: 1,
          viewsPerVideoTarget: 2,
          totalViewsTarget: 2,
          bonusAmount: 250,
          startDate,
          startTime: '00:00',
          expiryDate,
          expiryTime: '23:59',
          status: 'active',
        },
      });
      expect(createRes.status).toBe(201);
      const challengeId = createRes.body.challenge.id;

      // Admin cannot be a beneficiary or verify self
      const adminVerifyRes = await invoke('POST', `/api/v1/challenges/${challengeId}/verify`, {
        headers: { authorization: `Bearer ${adminBearer()}` },
      });
      expect(adminVerifyRes.status).toBe(403);
      expect(adminVerifyRes.body.error).toBe(expectedErr);

      const vidA = db.addMediaFile({
        userId: CREATOR_A_ID,
        userEmail: CREATOR_A_EMAIL,
        userName: 'Creator A',
        originalName: 'challenge_reel.mp4',
        storedName: 'challenge_reel.mp4',
        mediaType: 'video',
        mimeType: 'video/mp4',
        fileSize: 4096,
        fileUrl: '/uploads/challenge_reel.mp4',
        tags: ['challenge'],
        folder: 'Creator_A',
        isOriginal: true,
      });

      const tokenA = creatorBearer(CREATOR_A_ID, CREATOR_A_EMAIL);
      const tokenB = creatorBearer(CREATOR_B_ID, CREATOR_B_EMAIL);

      // Self-view by Creator A -> rejected for challenge progress
      await invoke('POST', '/api/videos/view', {
        headers: { authorization: `Bearer ${tokenA}` },
        body: { mediaId: vidA.id, watchTimeSec: 8 },
      });

      // Early skip by Creator B (< 1.5s) via /api/social/view -> discarded completely
      await invoke('POST', '/api/social/view', {
        headers: { authorization: `Bearer ${tokenB}` },
        body: { mediaId: vidA.id, skipped: true, watchTimeSec: 1.1 },
      });

      // Client-supplied duration cannot qualify; a server-timed session must pass the two-second minimum.
      const shortWatchStart = await invoke('POST', '/api/v1/social/view/start', {
        headers: { authorization: `Bearer ${tokenB}` },
        body: { mediaId: vidA.id },
      });
      const shortWatchSessionId = shortWatchStart.body?.watchSessionId;
      expect(shortWatchSessionId).toBeTruthy();
      const tooSoonCompletion = await invoke('POST', '/api/v1/social/view/complete', {
        headers: { authorization: `Bearer ${tokenB}` },
        body: { mediaId: vidA.id, watchSessionId: shortWatchSessionId, watchTimeSec: 99999 },
      });
      expect(tooSoonCompletion.status).toBe(202);
      expect(db.__snapshot().challenge_view_events).toHaveLength(0);
      const snapshotForElapsedTime = db.__snapshot();
      const activeWatchSession = [...(snapshotForElapsedTime.verified_watch_sessions || [])]
        .reverse()
        .find((entry: any) => entry.mediaId === vidA.id && entry.viewerId === CREATOR_B_ID);
      if (activeWatchSession) activeWatchSession.startedAt = Date.now() - 3_000;
      db.__hydrate(snapshotForElapsedTime);
      const verifiedCompletion = await invoke('POST', '/api/v1/social/view/complete', {
        headers: { authorization: `Bearer ${tokenB}` },
        body: { mediaId: vidA.id, watchSessionId: shortWatchSessionId, watchTimeSec: 0 },
      });
      expect(verifiedCompletion.body.counted).toBe(true);

      // A repeated client-only claim by Creator B cannot add another challenge view.
      await invoke('POST', '/api/videos/view', {
        headers: { authorization: `Bearer ${tokenB}` },
        body: { mediaId: vidA.id, skipped: false, watchTimeSec: 500 },
      });
      expect(db.__snapshot().challenge_view_events).toHaveLength(1);

      // Duplicate verified view by Creator B within 24 hours is deduplicated.
      await completeServerTimedView(vidA.id, CREATOR_B_ID, tokenB);

      // Duplicate view by same Creator B within 24 hours -> deduplicated (still only 1 valid challenge view)
      await completeServerTimedView(vidA.id, CREATOR_B_ID, tokenB, 9999);

      const midProgress = await invoke('GET', '/api/v1/challenges/my', {
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(midProgress.status).toBe(200);
      expect(midProgress.body.challenges[0].progress.totalValidViews).toBe(1);
      expect(midProgress.body.challenges[0].progress.bonusCredited).toBe(false);
      expect(db.getMonetizationData(CREATOR_A_ID).walletBalance).toBe(100);

      // Backdate Creator B's first challenge event by >24h and simulate another view after 24h -> now 2 valid views!
      const snap = db.__snapshot();
      const firstEv = snap.challenge_view_events.find((e: any) => e.mediaId === vidA.id && e.viewerId === CREATOR_B_ID);
      expect(firstEv).toBeTruthy();
      if (firstEv) {
        firstEv.viewedAt = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
      }
      db.__hydrate(snap);

      await completeServerTimedView(vidA.id, CREATOR_B_ID, tokenB);

      const finalProgress = await invoke('GET', '/api/v1/challenges/my', {
        headers: { authorization: `Bearer ${tokenA}` },
      });
      expect(finalProgress.status).toBe(200);
      expect(finalProgress.body.challenges[0].progress.totalValidViews).toBe(2);
      expect(finalProgress.body.challenges[0].progress.bonusCredited).toBe(true);
      expect(db.getMonetizationData(CREATOR_A_ID).walletBalance).toBe(350);
      expect(db.getMonetizationData(ADMIN_ID).walletBalance).toBe(5000);
    });
  });

  it('blocks self-registered unverified accounts and blind/sub-2s /api/social/view pings from earning challenge views while allowing Firebase/phone-verified viewers', async () => {
    await withIsolatedDb(async () => {
      const now = Date.now();
      const createRes = await invoke('POST', '/api/v1/challenges', {
        headers: { authorization: `Bearer ${adminBearer()}` },
        body: {
          challengeName: 'Verified Viewers Only Challenge',
          targetMode: 'single',
          targetUserId: CREATOR_A_ID,
          originalVideosTarget: 1,
          viewsPerVideoTarget: 2,
          totalViewsTarget: 2,
          startsAt: new Date(now - 60_000).toISOString(),
          expiresAt: new Date(now + 86_400_000).toISOString(),
          bonusAmount: 250,
          status: 'active',
        },
      });
      expect(createRes.status).toBe(201);

      const vidA = db.addMediaFile({
        userId: CREATOR_A_ID,
        userEmail: CREATOR_A_EMAIL,
        userName: 'Creator A',
        originalName: 'verified_only.mp4',
        storedName: 'verified_only.mp4',
        mediaType: 'video',
        mimeType: 'video/mp4',
        fileSize: 2048,
        fileUrl: '/uploads/verified_only.mp4',
        tags: ['short'],
        folder: 'Creator_A',
        isOriginal: true,
      });

      // 1. Open registration does NOT create an account or mint token/apiKey
      const regRes = await invoke('POST', '/api/auth/register', {
        body: {
          name: 'Sybil Bot 1',
          email: 'sybil1@example.com',
          password: 'password123',
        },
      });
      expect(regRes.status).toBe(202);
      expect(regRes.body.verificationRequired).toBe(true);
      expect(regRes.body.token).toBeUndefined();
      expect(regRes.body.user).toBeUndefined();
      expect(db.findUserByEmail('sybil1@example.com')).toBeUndefined();

      // 2. Unverified account (emailVerified: false) CANNOT contribute challenge_view_events even with watchTimeSec >= 2
      const unverifiedUser = db.createUser({
        name: 'Unverified User',
        email: 'unverified_viewer@example.com',
        password: 'password123',
        role: 'user',
      });
      const unverifiedToken = creatorBearer(unverifiedUser.id, unverifiedUser.email);
      const unverifiedPing = await invoke('POST', '/api/social/view', {
        headers: { authorization: `Bearer ${unverifiedToken}` },
        body: { mediaId: vidA.id, watchTimeSec: 12, skipped: false },
      });
      expect(unverifiedPing.status).toBe(200);
      expect(db.__snapshot().challenge_view_events).toHaveLength(0);

      // 3. Unknown viewer string cannot record challenge view event
      db.recordMediaView(vidA.id, 'synthetic_unknown_viewer', { watchTimeSec: 10, skipped: false });
      expect(db.__snapshot().challenge_view_events).toHaveLength(0);

      // 4. Verified user submitting blind ping without watchTimeSec or < 2s watchTimeSec records 0 challenge_view_events
      const verifiedTokenB = creatorBearer(CREATOR_B_ID, CREATOR_B_EMAIL);
      await invoke('POST', '/api/social/view', {
        headers: { authorization: `Bearer ${verifiedTokenB}` },
        body: { mediaId: vidA.id },
      });
      await invoke('POST', '/api/social/view', {
        headers: { authorization: `Bearer ${verifiedTokenB}` },
        body: { mediaId: vidA.id, watchTimeSec: 1.8, skipped: false },
      });
      expect(db.__snapshot().challenge_view_events).toHaveLength(0);
      expect(db.getMonetizationData(CREATOR_A_ID).walletBalance).toBe(100);

      // Client-reported watch time alone must not qualify a reward.
      await invoke('POST', '/api/social/view', {
        headers: { authorization: `Bearer ${verifiedTokenB}` },
        body: { mediaId: vidA.id, watchTimeSec: 9999, skipped: false },
      });
      expect(db.__snapshot().challenge_view_events).toHaveLength(0);
      await completeServerTimedView(vidA.id, CREATOR_B_ID, verifiedTokenB, 9999);

      const phoneVerified = db.createUser({
        name: 'Phone Viewer',
        email: 'phone_919999888877@phone.mastibase.app',
        password: 'password123',
        phoneNumber: '+919999888877',
        role: 'user',
      });
      const phoneStored = db.findUserById(phoneVerified.id) as any;
      phoneStored.firebaseUid = 'fb_phone_viewer_1';
      phoneStored.authProvider = 'phone';
      const phoneToken = creatorBearer(phoneVerified.id, phoneVerified.email);
      await completeServerTimedView(vidA.id, phoneVerified.id, phoneToken, 9999);

      expect(db.__snapshot().challenge_view_events).toHaveLength(2);
      expect(db.getMonetizationData(CREATOR_A_ID).walletBalance).toBe(350);
    });
  });
});

