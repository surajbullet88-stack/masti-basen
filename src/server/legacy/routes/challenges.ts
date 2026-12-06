// @ts-nocheck
import { Router, Response } from '../shims/express';
import { db, SELF_TARGET_ADMIN_ERROR } from '../db';
import {
  authenticate,
  requireAdmin,
  canAdminDelegate,
  AuthenticatedRequest
} from '../middleware/auth';
import { ChallengeStatus } from '@/legacy-app/types';

const router = Router();

const resolveTargetUserIdForRequest = (
  req: AuthenticatedRequest,
  rawIdentifier?: string
): { allowed: boolean; targetId: string } => {
  const actor = req.user!;
  if (!rawIdentifier) {
    if (canAdminDelegate(req)) {
      const delegated =
        (req.query?.userId as string) ||
        (req.headers['x-user-id'] as string) ||
        actor.id;
      return { allowed: true, targetId: db.resolveCanonicalUserId(String(delegated)) };
    }
    return { allowed: true, targetId: actor.id };
  }

  const resolvedParam = db.resolveCanonicalUserId(String(rawIdentifier));
  if (actor.role === 'admin' || canAdminDelegate(req)) {
    return { allowed: true, targetId: resolvedParam };
  }

  const isOwner =
    actor.id === resolvedParam ||
    (Boolean(actor.firebaseUid) && actor.firebaseUid === rawIdentifier) ||
    actor.email?.toLowerCase() === String(rawIdentifier).toLowerCase();

  return { allowed: isOwner, targetId: resolvedParam };
};

// ---------------- ADMIN ENDPOINTS ---------------- //

// POST /api/v1/challenges - Create a Facebook-style Creator Challenge (Admin Only)
router.post('/', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const challenge = db.createChallenge(req.body || {}, req.user!.id);
    return res.status(201).json({
      success: true,
      message: `Creator challenge "${challenge.challengeName}" created (${challenge.status.toUpperCase()}).`,
      data: challenge,
      challenge,
    });
  } catch (err: any) {
    return res.status(Number(err?.statusCode) || 400).json({
      success: false,
      error: err.message || 'Failed to create creator challenge'
    });
  }
});

// GET /api/v1/challenges/admin - List all challenges with user-wise progress summary (Admin Only)
router.get('/admin', authenticate, requireAdmin, (_req: AuthenticatedRequest, res: Response) => {
  try {
    const challenges = db.getAdminChallengesOverview();
    return res.json({
      success: true,
      count: challenges.length,
      data: challenges,
      challenges,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to fetch creator challenges'
    });
  }
});

// GET /api/v1/challenges/admin/:id/progress - Detailed user-wise & video-wise progress (Admin Only)
router.get(['/admin/:id', '/admin/:id/progress'], authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const overview = db.getChallengeUserProgressList(req.params.id);
    return res.json({
      success: true,
      data: overview,
      ...overview,
    });
  } catch (err: any) {
    const status = String(err.message || '').toLowerCase().includes('not found') ? 404 : 400;
    return res.status(status).json({
      success: false,
      error: err.message || 'Failed to fetch challenge progress'
    });
  }
});

// PUT/PATCH /api/v1/challenges/:id - Edit challenge fields (Admin Only)
router.put('/:id', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const updated = db.updateChallenge(req.params.id, req.body || {}, req.user!.id);
    return res.json({
      success: true,
      message: `Challenge "${updated.challengeName}" updated successfully.`,
      data: updated,
      challenge: updated,
    });
  } catch (err: any) {
    const status = Number(err?.statusCode) || (String(err.message || '').toLowerCase().includes('nahi mila') ? 404 : 400);
    return res.status(status).json({
      success: false,
      error: err.message || 'Failed to update challenge'
    });
  }
});

router.patch('/:id', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const updated = db.updateChallenge(req.params.id, req.body || {}, req.user!.id);
    return res.json({
      success: true,
      message: `Challenge "${updated.challengeName}" updated successfully.`,
      data: updated,
      challenge: updated,
    });
  } catch (err: any) {
    const status = Number(err?.statusCode) || (String(err.message || '').toLowerCase().includes('nahi mila') ? 404 : 400);
    return res.status(status).json({
      success: false,
      error: err.message || 'Failed to update challenge'
    });
  }
});

// Status transitions: Draft, Active, Paused, Completed, Cancelled, Expired (Admin Only)
router.patch('/:id/status', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const rawStatus = String(req.body?.status || '').trim().toLowerCase() as ChallengeStatus;
    const allowed = new Set<ChallengeStatus>(['draft', 'active', 'paused', 'completed', 'cancelled', 'expired']);
    if (!allowed.has(rawStatus)) {
      return res.status(400).json({
        success: false,
        error: 'Valid status required: draft, active, paused, completed, cancelled, or expired.'
      });
    }
    const updated = db.updateChallengeStatus(req.params.id, rawStatus, req.user!.id);
    return res.json({
      success: true,
      message: `Challenge status changed to ${updated.status.toUpperCase()}.`,
      data: updated,
      challenge: updated,
    });
  } catch (err: any) {
    return res.status(Number(err?.statusCode) || 400).json({
      success: false,
      error: err.message || 'Failed to update challenge status'
    });
  }
});

router.post('/:id/status', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const rawStatus = String(req.body?.status || '').trim().toLowerCase() as ChallengeStatus;
    const allowed = new Set<ChallengeStatus>(['draft', 'active', 'paused', 'completed', 'cancelled', 'expired']);
    if (!allowed.has(rawStatus)) {
      return res.status(400).json({
        success: false,
        error: 'Valid status required: draft, active, paused, completed, cancelled, or expired.'
      });
    }
    const updated = db.updateChallengeStatus(req.params.id, rawStatus, req.user!.id);
    return res.json({
      success: true,
      message: `Challenge status changed to ${updated.status.toUpperCase()}.`,
      data: updated,
      challenge: updated,
    });
  } catch (err: any) {
    return res.status(Number(err?.statusCode) || 400).json({
      success: false,
      error: err.message || 'Failed to update challenge status'
    });
  }
});

router.post('/:id/pause', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const updated = db.updateChallengeStatus(req.params.id, 'paused', req.user!.id);
    return res.json({ success: true, message: 'Challenge paused.', data: updated, challenge: updated });
  } catch (err: any) {
    return res.status(Number(err?.statusCode) || 400).json({ success: false, error: err.message || 'Failed to pause challenge' });
  }
});

router.post('/:id/resume', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const updated = db.updateChallengeStatus(req.params.id, 'active', req.user!.id);
    return res.json({ success: true, message: 'Challenge resumed (Active).', data: updated, challenge: updated });
  } catch (err: any) {
    return res.status(Number(err?.statusCode) || 400).json({ success: false, error: err.message || 'Failed to resume challenge' });
  }
});

router.post('/:id/cancel', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const updated = db.updateChallengeStatus(req.params.id, 'cancelled', req.user!.id);
    return res.json({ success: true, message: 'Challenge cancelled.', data: updated, challenge: updated });
  } catch (err: any) {
    return res.status(Number(err?.statusCode) || 400).json({ success: false, error: err.message || 'Failed to cancel challenge' });
  }
});

// ---------------- USER APP & WALLET TRANSACTIONS ENDPOINTS ---------------- //

// GET /api/v1/challenges/my - Active/Completed/Expired challenges & live progress for current creator
router.get('/my', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { allowed, targetId } = resolveTargetUserIdForRequest(req);
    if (!allowed) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    const items = db.getChallengesForUser(targetId);
    const walletTransactions = db.getUserWalletTransactions(targetId);
    const monetization = db.getMonetizationData(targetId);

    return res.json({
      success: true,
      userId: targetId,
      walletBalance: monetization.walletBalance,
      totalEarnings: monetization.totalEarnings,
      challenges: items,
      data: items,
      walletTransactions,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to fetch your creator challenges'
    });
  }
});

// GET /api/v1/challenges/user/:identifier - Challenges & progress for specific user (Owner/Admin/Delegated App)
router.get('/user/:identifier', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { allowed, targetId } = resolveTargetUserIdForRequest(req, req.params.identifier);
    if (!allowed) {
      return res.status(403).json({
        success: false,
        error: 'Access denied: You can only view your own creator challenge progress.'
      });
    }
    const items = db.getChallengesForUser(targetId);
    const walletTransactions = db.getUserWalletTransactions(targetId);
    const monetization = db.getMonetizationData(targetId);

    return res.json({
      success: true,
      userId: targetId,
      walletBalance: monetization.walletBalance,
      totalEarnings: monetization.totalEarnings,
      challenges: items,
      data: items,
      walletTransactions,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to fetch user challenges'
    });
  }
});

// GET /api/v1/challenges/wallet/transactions - Creator Wallet transaction history ("Creator Challenge Bonus" etc.)
router.get(['/wallet/transactions', '/wallet/:identifier/transactions'], authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { allowed, targetId } = resolveTargetUserIdForRequest(req, req.params.identifier);
    if (!allowed) {
      return res.status(403).json({
        success: false,
        error: 'Access denied: You can only view your own wallet transactions.'
      });
    }
    const transactions = db.getUserWalletTransactions(targetId);
    const monetization = db.getMonetizationData(targetId);
    return res.json({
      success: true,
      userId: targetId,
      walletBalance: monetization.walletBalance,
      totalEarnings: monetization.totalEarnings,
      transactions,
      data: transactions,
    });
  } catch (err: any) {
    return res.status(500).json({
      success: false,
      error: err.message || 'Failed to fetch wallet transactions'
    });
  }
});

// POST /api/v1/challenges/:id/verify - Server-side eligibility check & atomic single payout (NEVER accepts client balance!)
router.post('/:id/verify', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const requestedIdentifier =
      canAdminDelegate(req)
        ? (req.body?.userId || req.query?.userId || req.headers['x-user-id'] || req.user!.id)
        : req.user!.id;

    const { allowed, targetId } = resolveTargetUserIdForRequest(req, String(requestedIdentifier));
    if (!allowed) {
      return res.status(403).json({
        success: false,
        error: 'Access denied: You can only verify your own challenge progress.'
      });
    }
    if (req.user?.role === 'admin' && (db.isSelfTarget(req.user, targetId) || db.isSelfTarget(req.user, String(requestedIdentifier)))) {
      return res.status(403).json({
        success: false,
        error: SELF_TARGET_ADMIN_ERROR
      });
    }

    const result = db.evaluateChallengeForUser(req.params.id, targetId);
    const monetization = db.getMonetizationData(targetId);

    return res.json({
      success: true,
      challengeId: result.challenge.id,
      status: result.challenge.status,
      isEligible: result.progress.isEligible,
      bonusCredited: result.progress.bonusCredited,
      newlyCredited: result.newlyCredited,
      creditedAmount: result.progress.creditedAmount,
      walletBalance: monetization.walletBalance,
      totalEarnings: monetization.totalEarnings,
      progress: result.progress,
      transaction: result.transaction,
    });
  } catch (err: any) {
    const status = Number(err?.statusCode) || (String(err.message || '').toLowerCase().includes('not found') ? 404 : 400);
    return res.status(status).json({
      success: false,
      error: err.message || 'Failed to verify challenge eligibility'
    });
  }
});

export default router;
