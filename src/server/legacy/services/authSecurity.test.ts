import { describe, expect, it, vi, afterEach } from 'vitest';
import jwt from '../shims/jsonwebtoken';
import app from '../app';
import { db } from '../db';
import { getJwtSecret } from '../middleware/auth';
import * as firebaseVerify from './firebaseVerify';
import { createRes } from '../shims/express';

const ADMIN_ID = 'usr_rajkali_owner';
const ADMIN_EMAIL = 'rajkalikumar8789@gmail.com';
const ADMIN_API_KEY = 'mb_live_rajkali_8789_7b31a6fe89d24643';

const CREATOR_A_ID = 'usr_sec_creator_a';
const CREATOR_A_EMAIL = 'creator_a@gmail.com';
const CREATOR_A_KEY = 'mb_live_sec_creator_a_key_123456';

const CREATOR_B_ID = 'usr_sec_creator_b';
const CREATOR_B_EMAIL = 'creator_b@gmail.com';
const CREATOR_B_KEY = 'mb_live_sec_creator_b_key_654321';

function withIsolatedDb<T>(fn: () => Promise<T> | T): Promise<T> {
  const prev = JSON.parse(JSON.stringify(db.__snapshot()));
  db.__hydrate({
    users: [
      {
        id: ADMIN_ID,
        firebaseUid: 'fb_admin_uid_1',
        name: 'Admin Owner',
        email: ADMIN_EMAIL,
        role: 'admin',
        apiKey: ADMIN_API_KEY,
        monetizationStatus: 'active',
        monetizationSettings: { isEnabled: true, monetizationStatus: 'active', walletBalance: 5000 },
      },
      {
        id: CREATOR_A_ID,
        firebaseUid: 'fb_creator_a_old_uid',
        name: 'Creator A',
        email: CREATOR_A_EMAIL,
        role: 'user',
        apiKey: CREATOR_A_KEY,
        monetizationStatus: 'active',
        monetizationSettings: { isEnabled: true, monetizationStatus: 'active', walletBalance: 1200 },
      },
      {
        id: CREATOR_B_ID,
        firebaseUid: 'fb_creator_b_uid',
        name: 'Creator B',
        email: CREATOR_B_EMAIL,
        role: 'user',
        apiKey: CREATOR_B_KEY,
        monetizationStatus: 'active',
        monetizationSettings: { isEnabled: true, monetizationStatus: 'active', walletBalance: 850 },
      },
    ],
    api_keys: [
      { id: 'key_admin', userId: ADMIN_ID, keyName: 'Admin Key', key: ADMIN_API_KEY, createdAt: new Date().toISOString() },
      { id: 'key_a', userId: CREATOR_A_ID, keyName: 'Creator A Key', key: CREATOR_A_KEY, createdAt: new Date().toISOString() },
      { id: 'key_b', userId: CREATOR_B_ID, keyName: 'Creator B Key', key: CREATOR_B_KEY, createdAt: new Date().toISOString() },
    ],
    media_files: [
      {
        id: 'med_admin_private',
        userId: ADMIN_ID,
        userEmail: ADMIN_EMAIL,
        originalName: 'Admin Secret Video',
        visibility: 'private',
      },
      {
        id: 'med_a_own',
        userId: CREATOR_A_ID,
        userEmail: CREATOR_A_EMAIL,
        originalName: 'Creator A Video',
        visibility: 'private',
      },
      {
        id: 'med_b_private',
        userId: CREATOR_B_ID,
        userEmail: CREATOR_B_EMAIL,
        originalName: 'Creator B Private Video',
        visibility: 'private',
      },
    ],
    payouts: [
      {
        id: 'pay_admin_1',
        userId: ADMIN_ID,
        amount: 2000,
        method: 'upi',
        accountInfo: 'admin@upi',
        status: 'pending',
        transactionRef: 'REF_ADMIN_1',
        createdAt: new Date().toISOString(),
      },
      {
        id: 'pay_a_1',
        userId: CREATOR_A_ID,
        amount: 300,
        method: 'upi',
        accountInfo: 'creator_a@upi',
        status: 'pending',
        transactionRef: 'REF_A_1',
        createdAt: new Date().toISOString(),
      },
      {
        id: 'pay_b_1',
        userId: CREATOR_B_ID,
        amount: 450,
        method: 'upi',
        accountInfo: 'creator_b@upi',
        status: 'pending',
        transactionRef: 'REF_B_1',
        createdAt: new Date().toISOString(),
      },
    ],
    comments: [
      {
        id: 'cmt_admin_1',
        mediaId: 'med_a_own',
        userId: ADMIN_ID,
        userName: 'Admin Owner',
        text: 'Admin comment',
        createdAt: new Date().toISOString(),
      },
    ],
    notifications: [
      { id: 'notif_admin_1', userId: ADMIN_ID, type: 'system', title: 'Admin Alert', message: 'Secret', read: false, createdAt: new Date().toISOString() },
    ],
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
    get(n: string) { return this.headers[n.toLowerCase()]; },
    header(n: string) { return this.headers[n.toLowerCase()]; },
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

describe('Security isolation, payout protection & Firebase deleted-account recovery', () => {
  it('blocks unauthenticated callers from admin, payouts, keys, quick-key, AdMob POST, and wallets', async () => {
    await withIsolatedDb(async () => {
      const checks = await Promise.all([
        callApp('GET', '/api/admin/overview'),
        callApp('GET', '/api/admin/users'),
        callApp('GET', '/api/admin/payouts'),
        callApp('POST', '/api/admin/payouts/pay_b_1/status', {}, { status: 'completed' }),
        callApp('DELETE', '/api/admin/payouts/pay_b_1'),
        callApp('POST', '/api/admin/users/' + CREATOR_A_ID + '/verification', {}, { isVerified: true }),
        callApp('POST', '/api/videos/admob', {}, { enabled: false }),
        callApp('POST', '/api/v1/social/monetization/control/' + CREATOR_B_ID, {}, { walletBalance: 99999 }),
        callApp('GET', '/api/v1/social/monetization/' + CREATOR_B_ID),
        callApp('GET', '/api/v1/keys'),
        callApp('GET', '/api/auth/quick-key'),
      ]);

      for (const res of checks) {
        expect(res.status).toBe(401);
        expect(res.body?.success).toBe(false);
      }
    });
  });

  it('rejects forged mb_live_ prefix keys and passwordless /api/auth/google spoofing', async () => {
    await withIsolatedDb(async () => {
      const forgedRes = await callApp('GET', '/api/v1/keys', { 'x-api-key': 'mb_live_forged_prefix_123456' });
      expect(forgedRes.status).toBe(401);

      const spoofGoogle = await callApp('POST', '/api/auth/google', {}, { email: ADMIN_EMAIL, name: 'Attacker' });
      expect(spoofGoogle.status).toBe(401);

      const legacyAdmin = await callApp('POST', '/api/auth/login', {}, { email: ADMIN_EMAIL, password: 'admin' + '123' });
      expect(legacyAdmin.status).toBe(401);
    });
  });

  it('prevents non-admin users from viewing, approving, rejecting, or deleting admin/other payouts or admin data', async () => {
    await withIsolatedDb(async () => {
      const tokenA = signUserToken({ id: CREATOR_A_ID, email: CREATOR_A_EMAIL, role: 'user' });
      const authA = { Authorization: `Bearer ${tokenA}` };
      const keyAuthA = { 'x-api-key': CREATOR_A_KEY };

      // Blocked from admin routes & controls
      expect((await callApp('GET', '/api/admin/overview', authA)).status).toBe(403);
      expect((await callApp('GET', '/api/admin/users', authA)).status).toBe(403);
      expect((await callApp('POST', '/api/admin/payouts/pay_b_1/status', authA, { status: 'completed' })).status).toBe(403);
      expect((await callApp('POST', '/api/admin/payouts/pay_a_1/status', keyAuthA, { status: 'completed' })).status).toBe(403);
      expect((await callApp('DELETE', '/api/admin/payouts/pay_admin_1', authA)).status).toBe(403);
      expect((await callApp('DELETE', '/api/admin/payouts/pay_a_1', authA)).status).toBe(403);
      expect((await callApp('POST', '/api/admin/users/' + CREATOR_B_ID + '/verification', authA, { isVerified: true })).status).toBe(403);
      expect((await callApp('POST', '/api/videos/admob', authA, { appId: 'hacked' })).status).toBe(403);
      expect((await callApp('POST', '/api/v1/social/monetization/control/' + ADMIN_ID, authA, { walletBalance: 0 })).status).toBe(403);

      // Cannot read another user's or admin's wallet
      expect((await callApp('GET', '/api/v1/social/monetization/' + ADMIN_ID, authA)).status).toBe(403);
      expect((await callApp('GET', '/api/v1/social/monetization/' + CREATOR_B_ID, keyAuthA)).status).toBe(403);

      // CAN read own wallet
      const ownWallet = await callApp('GET', '/api/v1/social/monetization/' + CREATOR_A_ID, authA);
      expect(ownWallet.status).toBe(200);
      expect(ownWallet.body?.data?.walletBalance).toBe(1200);

      // GET /api/admin/payouts only returns Creator A's own payout, never Admin or Creator B
      const payoutsA = await callApp('GET', '/api/admin/payouts', authA);
      expect(payoutsA.status).toBe(200);
      expect(payoutsA.body.data.map((p: any) => p.id)).toEqual(['pay_a_1']);

      // Cannot escalate comment deletion via { isAdmin: true } body flag
      const deleteAdminComment = await callApp('DELETE', '/api/v1/social/comment/cmt_admin_1', authA, {
        userId: CREATOR_A_ID,
        isAdmin: true,
      });
      expect([403, 404]).toContain(deleteAdminComment.status);
      expect(db.__snapshot().comments.some((c: any) => c.id === 'cmt_admin_1')).toBe(true);
    });
  });

  it('strictly isolates media, API keys, and distinct per-user API key generation', async () => {
    await withIsolatedDb(async () => {
      const tokenA = signUserToken({ id: CREATOR_A_ID, email: CREATOR_A_EMAIL, role: 'user' });
      const authA = { Authorization: `Bearer ${tokenA}` };

      // Creator A only sees their own media, never admin's or Creator B's private media
      const mediaA = await callApp('GET', '/api/v1/media', authA);
      expect(mediaA.status).toBe(200);
      expect(mediaA.body.data.map((m: any) => m.id)).toEqual(['med_a_own']);

      // Guest sees no private media
      const mediaGuest = await callApp('GET', '/api/v1/media');
      expect(mediaGuest.status).toBe(200);
      expect(mediaGuest.body.data).toEqual([]);

      // Creator A only sees their own API key and never admin's API key
      const keysA = await callApp('GET', '/api/v1/keys', authA);
      expect(keysA.status).toBe(200);
      expect(keysA.body.data.map((k: any) => k.key)).toEqual([CREATOR_A_KEY]);
      expect(keysA.body.data.some((k: any) => k.key === ADMIN_API_KEY)).toBe(false);

      // Direct media read of another user's private file is blocked
      const privateB = await callApp('GET', '/api/v1/media/med_b_private', authA);
      expect(privateB.status).toBe(403);

      // Public /api discovery must NOT leak admin apiKey or email
      const publicDiscovery = await callApp('GET', '/api');
      expect(publicDiscovery.status).toBe(200);
      expect(JSON.stringify(publicDiscovery.body)).not.toContain(ADMIN_API_KEY);
      expect(JSON.stringify(publicDiscovery.body)).not.toContain(ADMIN_EMAIL);
    });
  });

  it('saves new Firebase login on server with distinct API key and recovers all data if Firebase account was deleted & re-registered', async () => {
    await withIsolatedDb(async () => {
      // 1. New Firebase user logs in -> receives unique random mb_live_* API key != admin key
      vi.spyOn(firebaseVerify, 'verifyFirebaseIdToken').mockResolvedValueOnce({
        user_id: 'fb_brand_new_user',
        sub: 'fb_brand_new_user',
        email: 'newcreator@gmail.com',
        name: 'New Creator',
        email_verified: true,
      } as any);

      const firstLogin = await callApp('POST', '/api/auth/firebase-login', {}, {
        firebaseIdToken: 'mock_valid_firebase_id_token',
      });
      expect(firstLogin.status).toBe(200);
      expect(firstLogin.body.success).toBe(true);
      expect(firstLogin.body.recoveredAccount).toBe(false);
      expect(firstLogin.body.user.apiKey).toMatch(/^mb_live_[a-f0-9]+$/);
      expect(firstLogin.body.user.apiKey).not.toBe(ADMIN_API_KEY);
      expect(firstLogin.body.user.apiKey).not.toContain(firstLogin.body.user.id);

      // 2. Deleted Firebase account detection endpoint
      const recCheckExisting = await callApp('POST', '/api/auth/check-recovery', {}, { email: CREATOR_A_EMAIL });
      expect(recCheckExisting.status).toBe(200);
      expect(recCheckExisting.body).toEqual({
        success: true,
        message: 'If this email has saved app data, signing in with Firebase using it will reconnect that data.'
      });

      const recCheckUnknown = await callApp('POST', '/api/auth/check-recovery', {}, { email: 'doesnotexist@gmail.com' });
      expect(recCheckUnknown.status).toBe(200);
      expect(recCheckUnknown.body).toEqual(recCheckExisting.body);

      // 3. Creator A's Gmail was deleted from Firebase Console & re-registered with a new password -> new Firebase UID!
      vi.spyOn(firebaseVerify, 'verifyFirebaseIdToken').mockResolvedValueOnce({
        user_id: 'fb_creator_a_new_reregistered_uid',
        sub: 'fb_creator_a_new_reregistered_uid',
        email: CREATOR_A_EMAIL,
        name: 'Creator A',
        email_verified: true,
      } as any);

      const recoveredLogin = await callApp('POST', '/api/auth/firebase-login', {}, {
        firebaseIdToken: 'mock_reregistered_firebase_token',
      });
      expect(recoveredLogin.status).toBe(200);
      expect(recoveredLogin.body.success).toBe(true);
      expect(recoveredLogin.body.recoveredAccount).toBe(true);
      expect(recoveredLogin.body.user.id).toBe(CREATOR_A_ID);
      expect(recoveredLogin.body.user.firebaseUid).toBe('fb_creator_a_new_reregistered_uid');
      expect(recoveredLogin.body.user.apiKey).toBe(CREATOR_A_KEY);

      // Verify old media, wallet, and payouts remain intact under Creator A's recovered account
      const recoveredAuth = { Authorization: `Bearer ${recoveredLogin.body.token}` };
      const recoveredMedia = await callApp('GET', '/api/v1/media', recoveredAuth);
      expect(recoveredMedia.body.data.map((m: any) => m.id)).toEqual(['med_a_own']);

      const recoveredWallet = await callApp('GET', '/api/v1/social/monetization/' + CREATOR_A_ID, recoveredAuth);
      expect(recoveredWallet.body?.data?.walletBalance).toBe(1200);

      const recoveredPayouts = await callApp('GET', '/api/admin/payouts', recoveredAuth);
      expect(recoveredPayouts.body.data.map((p: any) => p.id)).toEqual(['pay_a_1']);

      const storedCreatorA = db.findUserById(CREATOR_A_ID) as any;
      expect(storedCreatorA.previousIds).toContain('fb_creator_a_old_uid');
    });
  });

  it('allows verified Admin to view all payouts and approve/reject payouts', async () => {
    await withIsolatedDb(async () => {
      const adminToken = signUserToken({ id: ADMIN_ID, email: ADMIN_EMAIL, role: 'admin' });
      const adminAuth = { Authorization: `Bearer ${adminToken}` };

      const allPayouts = await callApp('GET', '/api/admin/payouts', adminAuth);
      expect(allPayouts.status).toBe(200);
      expect(allPayouts.body.data.length).toBe(3);

      const approve = await callApp('POST', '/api/admin/payouts/pay_b_1/status', adminAuth, {
        status: 'completed',
        transactionRef: 'UTR_TEST_999',
      });
      expect(approve.status).toBe(200);
      expect(approve.body.data.status).toBe('completed');
    });
  });

  it('gives every signed-in Gmail its own isolated Personal Admin Console without leaking other users', async () => {
    await withIsolatedDb(async () => {
      const tokenA = signUserToken({ id: CREATOR_A_ID, email: CREATOR_A_EMAIL, role: 'user' });
      const authA = { Authorization: `Bearer ${tokenA}` };

      // Unauthenticated caller blocked
      expect((await callApp('GET', '/api/admin/my-console')).status).toBe(401);
      expect((await callApp('POST', '/api/admin/self-identity', {}, { name: 'Hacker' })).status).toBe(401);

      // Creator A opens their own Personal Admin Console -> sees ONLY themselves (totalUsers: 1) & own media
      const myConsole = await callApp('GET', '/api/admin/my-console', authA);
      expect(myConsole.status).toBe(200);
      expect(myConsole.body.success).toBe(true);
      expect(myConsole.body.data.stats.totalUsers).toBe(1);
      expect(myConsole.body.data.users.map((u: any) => u.id)).toEqual([CREATOR_A_ID]);
      expect(myConsole.body.data.recentMedia.map((m: any) => m.id)).toEqual(['med_a_own']);

      // Creator A can update ONLY their own identity via /self-identity and cannot escalate role
      const selfEdit = await callApp('POST', '/api/admin/self-identity', authA, {
        name: 'Creator A Verified Name',
        bio: 'My Own Channel',
        role: 'admin', // Must be ignored
      });
      expect(selfEdit.status).toBe(200);
      expect(selfEdit.body.user.id).toBe(CREATOR_A_ID);
      expect(selfEdit.body.user.name).toBe('Creator A Verified Name');
      expect(selfEdit.body.user.role).toBe('user');
    });
  });

  it('stores PAN card details on withdrawal requests, auto-records permanent Date/Month/Year transaction history on approval, and blocks deletion', async () => {
    await withIsolatedDb(async () => {
      const tokenA = signUserToken({ id: CREATOR_A_ID, email: CREATOR_A_EMAIL, role: 'user' });
      const tokenB = signUserToken({ id: CREATOR_B_ID, email: CREATOR_B_EMAIL, role: 'user' });
      const adminToken = signUserToken({ id: ADMIN_ID, email: ADMIN_EMAIL, role: 'admin' });
      const authA = { Authorization: `Bearer ${tokenA}` };
      const authB = { Authorization: `Bearer ${tokenB}` };
      const adminAuth = { Authorization: `Bearer ${adminToken}` };

      // Invalid PAN rejected
      const badPan = await callApp('POST', '/api/v1/social/monetization/payout', authA, {
        amount: 200,
        method: 'upi',
        upiId: 'creator_a@oksbi',
        accountHolderName: 'Rohan Kumar',
        panNumber: 'INVALID',
      });
      expect(badPan.status).toBe(400);

      // Valid PAN accepted and persisted on payout
      const payoutA = await callApp('POST', '/api/v1/social/monetization/payout', authA, {
        amount: 250,
        method: 'upi',
        upiId: 'rohan@oksbi',
        accountHolderName: 'Rohan Kumar',
        panNumber: 'abcde1234f',
        panHolderName: 'Rohan Kumar PAN',
      });
      expect(payoutA.status).toBe(201);
      expect(payoutA.body.payout.panNumber).toBe('ABCDE1234F');
      expect(payoutA.body.payout.panHolderName).toBe('Rohan Kumar PAN');

      const payoutB = await callApp('POST', '/api/v1/social/monetization/payout', authB, {
        amount: 150,
        method: 'bank_transfer',
        bankName: 'HDFC Bank',
        accountNumber: '123456789012',
        ifsc: 'HDFC0001234',
        accountHolderName: 'Priya Singh',
        panNumber: 'PQRSX5678L',
        panHolderName: 'Priya Singh',
      });
      expect(payoutB.status).toBe(201);
      expect(payoutB.body.payout.panNumber).toBe('PQRSX5678L');

      // Admin approves both payouts -> permanent Transaction History created for each user with Date, Month, Year
      const approveA = await callApp('POST', `/api/admin/payouts/${payoutA.body.payout.id}/status`, adminAuth, {
        status: 'completed',
        transactionRef: 'UTR_ROHAN_101',
      });
      expect(approveA.status).toBe(200);

      const approveB = await callApp('POST', `/api/admin/payouts/${payoutB.body.payout.id}/status`, adminAuth, {
        status: 'completed',
        transactionRef: 'UTR_PRIYA_202',
      });
      expect(approveB.status).toBe(200);

      // Admin views full transaction history -> contains both users with Date/Month/Year + PAN
      const adminHistory = await callApp('GET', '/api/admin/transaction-history', adminAuth);
      expect(adminHistory.status).toBe(200);
      expect(adminHistory.body.data.length).toBe(2);
      const rohanTx = adminHistory.body.data.find((t: any) => t.transactionRef === 'UTR_ROHAN_101');
      expect(rohanTx).toBeTruthy();
      expect(rohanTx.accountHolderName).toBe('Rohan Kumar');
      expect(rohanTx.panNumber).toBe('ABCDE1234F');
      expect(rohanTx.day).toMatch(/^\d{2}$/);
      expect(rohanTx.month).toBeTruthy();
      expect(rohanTx.year).toMatch(/^\d{4}$/);
      expect(rohanTx.immutable).toBe(true);

      // Non-admin Creator A sees ONLY their own transaction history, never Creator B's
      const historyA = await callApp('GET', '/api/admin/transaction-history', authA);
      expect(historyA.status).toBe(200);
      expect(historyA.body.data.map((t: any) => t.transactionRef)).toEqual(['UTR_ROHAN_101']);

      // Deleting transaction history is ALWAYS blocked (403) even for Admin
      const delHistAll = await callApp('DELETE', '/api/admin/transaction-history', adminAuth);
      expect(delHistAll.status).toBe(403);
      const delHistOne = await callApp('DELETE', `/api/admin/transaction-history/${rohanTx.id}`, adminAuth);
      expect(delHistOne.status).toBe(403);

      // Even if Admin deletes the payout row from requests queue, permanent transaction history stays intact!
      const delPayout = await callApp('DELETE', `/api/admin/payouts/${payoutA.body.payout.id}`, adminAuth);
      expect(delPayout.status).toBe(200);

      const historyAfterPayoutDelete = await callApp('GET', '/api/admin/transaction-history', adminAuth);
      expect(historyAfterPayoutDelete.body.data.some((t: any) => t.transactionRef === 'UTR_ROHAN_101')).toBe(true);
    });
  });

  it('keeps Account A repeat approvals in the same Masti App ID Name + DP list while separating Account B into its own list', async () => {
    await withIsolatedDb(async () => {
      const tokenA = signUserToken({ id: CREATOR_A_ID, email: CREATOR_A_EMAIL, role: 'user' });
      const tokenB = signUserToken({ id: CREATOR_B_ID, email: CREATOR_B_EMAIL, role: 'user' });
      const adminToken = signUserToken({ id: ADMIN_ID, email: ADMIN_EMAIL, role: 'admin' });
      const authA = { Authorization: `Bearer ${tokenA}` };
      const authB = { Authorization: `Bearer ${tokenB}` };
      const adminAuth = { Authorization: `Bearer ${adminToken}` };

      // Give Account A & Account B distinct Masti Video App DPs & ID names
      const userA = db.findUserById(CREATOR_A_ID) as any;
      userA.name = 'Masti Star A';
      userA.avatarUrl = 'https://cdn.example.com/dp-account-a.jpg';
      const userB = db.findUserById(CREATOR_B_ID) as any;
      userB.name = 'Masti Star B';
      userB.avatarUrl = 'https://cdn.example.com/dp-account-b.jpg';

      // Account A first withdrawal request
      const reqA1 = await callApp('POST', '/api/v1/social/monetization/payout', authA, {
        amount: 100,
        method: 'upi',
        upiId: 'stara@oksbi',
        accountHolderName: 'Rohan Kumar',
        panNumber: 'ABCDE1234F',
      });
      expect(reqA1.status).toBe(201);
      expect(reqA1.body.payout.userName).toBe('Masti Star A');
      expect(reqA1.body.payout.avatarUrl).toBe('https://cdn.example.com/dp-account-a.jpg');

      // Account B first withdrawal request
      const reqB1 = await callApp('POST', '/api/v1/social/monetization/payout', authB, {
        amount: 120,
        method: 'upi',
        upiId: 'starb@oksbi',
        accountHolderName: 'Priya Singh',
        panNumber: 'PQRSX5678L',
      });
      expect(reqB1.status).toBe(201);

      // Account A second withdrawal request (even with different bank holder name!)
      const reqA2 = await callApp('POST', '/api/v1/social/monetization/payout', authA, {
        amount: 150,
        method: 'upi',
        upiId: 'stara2@oksbi',
        accountHolderName: 'Rohan Alternate Bank',
        panNumber: 'ABCDE1234F',
      });
      expect(reqA2.status).toBe(201);

      // Approve all 3
      expect((await callApp('POST', `/api/admin/payouts/${reqA1.body.payout.id}/status`, adminAuth, { status: 'completed', transactionRef: 'UTR_A1' })).status).toBe(200);
      expect((await callApp('POST', `/api/admin/payouts/${reqB1.body.payout.id}/status`, adminAuth, { status: 'completed', transactionRef: 'UTR_B1' })).status).toBe(200);
      expect((await callApp('POST', `/api/admin/payouts/${reqA2.body.payout.id}/status`, adminAuth, { status: 'completed', transactionRef: 'UTR_A2' })).status).toBe(200);

      const histRes = await callApp('GET', '/api/admin/transaction-history', adminAuth);
      expect(histRes.status).toBe(200);
      const list = histRes.body.data as any[];
      const txA1 = list.find(t => t.transactionRef === 'UTR_A1');
      const txA2 = list.find(t => t.transactionRef === 'UTR_A2');
      const txB1 = list.find(t => t.transactionRef === 'UTR_B1');

      // Account A's 1st and 2nd requests belong to the EXACT SAME list (same accountKey, Masti App ID Name, and DP)
      expect(txA1.userName).toBe('Masti Star A');
      expect(txA1.avatarUrl).toBe('https://cdn.example.com/dp-account-a.jpg');
      expect(txA2.userName).toBe('Masti Star A');
      expect(txA2.avatarUrl).toBe('https://cdn.example.com/dp-account-a.jpg');
      expect(txA1.accountKey).toBe(txA2.accountKey);

      // Account B has a SEPARATE list with Account B's Masti App ID Name and DP
      expect(txB1.userName).toBe('Masti Star B');
      expect(txB1.avatarUrl).toBe('https://cdn.example.com/dp-account-b.jpg');
      expect(txB1.accountKey).not.toBe(txA1.accountKey);
    });
  });

  it('blocks admin self-targeting, self-enrichment, and withdrawal self-approval while allowing admin actions on other creators', async () => {
    await withIsolatedDb(async () => {
      const adminToken = signUserToken({ id: ADMIN_ID, email: ADMIN_EMAIL, role: 'admin' });
      const adminAuth = { Authorization: `Bearer ${adminToken}` };
      const tokenA = signUserToken({ id: CREATOR_A_ID, email: CREATOR_A_EMAIL, role: 'user' });
      const authA = { Authorization: `Bearer ${tokenA}` };
      const tokenB = signUserToken({ id: CREATOR_B_ID, email: CREATOR_B_EMAIL, role: 'user' });
      const authB = { Authorization: `Bearer ${tokenB}` };

      const expectedErr = 'Admins cannot modify, credit, bonus, or approve payouts for their own account';

      // All 5 social monetization control/toggle aliases must return 403 for admin self-targeting (by ID or email)
      const selfControlRoutes = [
        `/api/social/monetization/control/${ADMIN_ID}`,
        `/api/social/monetization/toggle/${ADMIN_EMAIL}`,
        `/api/social/monetization/${ADMIN_ID}/toggle`,
        `/api/social/user/${ADMIN_EMAIL}/monetization`,
        `/api/social/user/${ADMIN_ID}/monetize-toggle`,
        `/api/admin/users/${ADMIN_ID}/monetization`,
        `/api/admin/users/${ADMIN_EMAIL}/monetization`,
      ];
      for (const route of selfControlRoutes) {
        const res = await callApp('POST', route, adminAuth, { walletBalance: 999999, isEnabled: true });
        expect(res.status).toBe(403);
        expect(res.body.error).toBe(expectedErr);
      }

      // Admin bulk update explicitly targeting self must return 403; applyToAll excludes admin
      const bulkSelf = await callApp('POST', '/api/admin/users/bulk-monetization', adminAuth, {
        userIds: [CREATOR_A_ID, ADMIN_ID],
        rewardViewsTarget: 500,
        rewardAmount: 2,
      });
      expect(bulkSelf.status).toBe(403);
      expect(bulkSelf.body.error).toBe(expectedErr);

      const bulkAll = await callApp('POST', '/api/admin/users/bulk-monetization', adminAuth, {
        applyToAll: true,
        rewardViewsTarget: 1000,
        rewardAmount: 1,
      });
      expect(bulkAll.status).toBe(200);
      expect(bulkAll.body.users.some((u: any) => u.id === ADMIN_ID)).toBe(false);

      // Admin self-credit via earn routes must return 403
      for (const earnRoute of [
        '/api/social/monetization/earn',
        `/api/social/monetization/${ADMIN_EMAIL}/earn`,
        '/api/videos/social/monetization/earn',
      ]) {
        const earnRes = await callApp('POST', earnRoute, adminAuth, {
          targetUserId: ADMIN_ID,
          amount: 500,
        });
        expect(earnRes.status).toBe(403);
        expect(earnRes.body.error).toBe(expectedErr);
      }

      // Admin withdrawal self-approval/self-rejection ('completed', 'approved', 'rejected') & self-deletion must return 403
      for (const status of ['completed', 'approved', 'rejected']) {
        const selfPayoutRes = await callApp('POST', '/api/admin/payouts/pay_admin_1/status', adminAuth, {
          status,
          transactionRef: 'SELF_UTR',
        });
        expect(selfPayoutRes.status).toBe(403);
        expect(selfPayoutRes.body.error).toBe(expectedErr);
      }
      expect(db.getMonetizationData(ADMIN_ID).walletBalance).toBe(5000);

      const selfDeleteRes = await callApp('DELETE', '/api/admin/payouts/pay_admin_1', adminAuth);
      expect(selfDeleteRes.status).toBe(403);
      expect(selfDeleteRes.body.error).toBe(expectedErr);

      const bulkSelfDeleteRes = await callApp('POST', '/api/admin/payouts/bulk-delete', adminAuth, {
        ids: ['pay_b_1', 'pay_admin_1'],
      });
      expect(bulkSelfDeleteRes.status).toBe(403);
      expect(bulkSelfDeleteRes.body.error).toBe(expectedErr);
      expect(db.__snapshot().payouts.some((p: any) => p.id === 'pay_admin_1')).toBe(true);
      expect(db.__snapshot().payouts.some((p: any) => p.id === 'pay_b_1')).toBe(true);

      // Admin self-verification (blue tick) and bulk self-verification must return 403, while verifying other creators succeeds
      for (const selfTarget of [ADMIN_ID, ADMIN_EMAIL]) {
        const selfVerifyRes = await callApp('POST', `/api/admin/users/${selfTarget}/verification`, adminAuth, {
          isVerified: true,
        });
        expect(selfVerifyRes.status).toBe(403);
        expect(selfVerifyRes.body.error).toBe(expectedErr);
      }
      const adminActor = db.findUserById(ADMIN_ID);
      expect(() => db.bulkSetVerification([CREATOR_B_ID, ADMIN_ID], true, adminActor)).toThrow(expectedErr);
      expect(db.findUserById(ADMIN_ID)?.isVerified).toBeFalsy();
      expect(() => db.verifyPayoutPan('pay_admin_1', true, 'verified', adminActor)).toThrow(expectedErr);

      const otherVerifyRes = await callApp('POST', `/api/admin/users/${CREATOR_B_ID}/verification`, adminAuth, {
        isVerified: true,
      });
      expect(otherVerifyRes.status).toBe(200);
      expect(otherVerifyRes.body.data.isVerified).toBe(true);

      // Client-supplied panVerified/panVerificationStatus on payout setup or withdrawal request must be ignored
      const forgedKycPayout = await callApp('POST', '/api/v1/social/monetization/payout', authA, {
        amount: 100,
        method: 'upi',
        upiId: 'creator_a@oksbi',
        accountHolderName: 'Creator A',
        panNumber: 'ABCDE1234F',
        panHolderName: 'Creator A',
        panVerified: true,
        panVerificationStatus: 'verified',
      });
      expect(forgedKycPayout.status).toBe(201);
      expect(forgedKycPayout.body.payout.panVerified).toBe(false);
      expect(forgedKycPayout.body.payout.panVerificationStatus).toBe('pending');

      // Admin CAN still customize rates, credit earnings, and approve payouts for OTHER creators
      const otherRate = await callApp('POST', `/api/social/monetization/control/${CREATOR_A_ID}`, adminAuth, {
        rewardViewsTarget: 1000,
        rewardAmount: 2.5,
      });
      expect(otherRate.status).toBe(200);
      expect(otherRate.body.data.rewardAmount).toBe(2.5);

      const otherPayout = await callApp('POST', '/api/admin/payouts/pay_a_1/status', adminAuth, {
        status: 'completed',
        transactionRef: 'UTR_OTHER_OK',
      });
      expect(otherPayout.status).toBe(200);

      // Private video streaming & detail access enforces 401 unauthenticated, 403 non-owner, 200/302 owner
      expect((await callApp('GET', '/api/v1/media/med_b_private')).status).toBe(401);
      expect((await callApp('GET', '/api/v1/media/stream/med_b_private')).status).toBe(401);
      expect((await callApp('GET', '/api/videos/med_b_private')).status).toBe(401);

      expect((await callApp('GET', '/api/v1/media/med_b_private', authA)).status).toBe(403);
      expect((await callApp('GET', '/api/v1/media/stream/med_b_private', authA)).status).toBe(403);
      expect((await callApp('GET', '/api/videos/med_b_private', authA)).status).toBe(403);

      expect((await callApp('GET', '/api/v1/media/med_b_private', authB)).status).toBe(200);
    });
  });
});


