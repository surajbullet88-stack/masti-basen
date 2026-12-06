// @ts-nocheck
import { Router, Request, Response } from '../shims/express';
import jwt from '../shims/jsonwebtoken';
import { db, SELF_TARGET_ADMIN_ERROR } from '../db';
import { AuthenticatedRequest, authenticate, requireAdmin, getJwtSecret } from '../middleware/auth';

const router = Router();

// Get Admin Overview & System Stats
router.get('/overview', authenticate, requireAdmin, (_req: AuthenticatedRequest, res: Response) => {
  try {
    const stats = db.getStats();
    const users = db.getUsers().map(u => ({
      id: u.id,
      name: u.name,
      username: (u as any).username || '',
      email: u.email,
      role: u.role,
      avatarUrl: (u as any).avatarUrl,
      createdAt: u.createdAt,
      totalUploads: db.getAllMedia({ userId: u.id }).length,
      isVerified: Boolean(u.isVerified),
      monetization: db.getMonetizationData(u.id)
    }));

    const recentMedia = db.getAllMedia({ sort: 'newest' }).slice(0, 10);

    return res.json({
      success: true,
      data: {
        stats,
        users,
        recentMedia
      }
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: 'Failed to fetch admin overview' });
  }
});

// List all registered users
router.get('/users', authenticate, requireAdmin, (_req: AuthenticatedRequest, res: Response) => {
  try {
    const users = db.getUsers().map(u => ({
      id: u.id,
      name: u.name,
      username: (u as any).username || '',
      email: u.email,
      role: u.role,
      avatarUrl: (u as any).avatarUrl,
      createdAt: u.createdAt,
      totalUploads: db.getAllMedia({ userId: u.id }).length,
      isVerified: Boolean(u.isVerified),
      monetization: db.getMonetizationData(u.id)
    }));

    return res.json({
      success: true,
      data: users
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: 'Failed to fetch users' });
  }
});

// Self-scoped Personal Admin Console for ANY logged-in Gmail user (strictly isolated to own account)
router.get('/my-console', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    const overview = db.getSelfAdminOverview(req.user.id);
    return res.json({
      success: true,
      data: overview
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: 'Failed to fetch personal console overview' });
  }
});

// Self-scoped Identity & DP Editor (any authenticated user updates ONLY their own profile, never role)
router.post('/self-identity', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    const { newUserId, name, username, avatarUrl, bio } = req.body || {};
    const result = db.updateUserIdentity(req.user.id, { newUserId, name, username, avatarUrl, bio });
    if (!result.success || !result.user) {
      return res.status(result.error === 'User not found' ? 404 : 400).json({
        success: false,
        error: result.error || 'Failed to update your profile identity'
      });
    }

    const updatedUser = result.user;
    const token = jwt.sign(
      { id: updatedUser.id, email: updatedUser.email, role: updatedUser.role },
      getJwtSecret(),
      { expiresIn: '365d' }
    );

    return res.json({
      success: true,
      message: 'Aapka User ID aur DP successfully update ho gaya!',
      data: updatedUser,
      user: updatedUser,
      token
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to update profile identity' });
  }
});

// Update User Verification (Blue Tick) Status
router.post('/users/:id/verification', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id } = req.params;
    const targetUser = db.findUserByIdentifier(id);
    if (
      db.isSelfTarget(req.user, id) ||
      db.isSelfTarget(req.user, req.body) ||
      (targetUser && (db.isSelfTarget(req.user, targetUser) || targetUser.role === 'admin'))
    ) {
      return res.status(403).json({ success: false, error: SELF_TARGET_ADMIN_ERROR });
    }
    const { isVerified } = req.body;
    const result = db.updateUserVerification(id, Boolean(isVerified), req.user);
    if (!result.success) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }
    return res.json({
      success: true,
      message: `User verification updated to ${Boolean(isVerified)}`,
      data: result.user
    });
  } catch (err: any) {
    return res.status(Number(err?.statusCode) || 500).json({ success: false, error: err?.message || 'Failed to update user verification' });
  }
});

// Update User Avatar
router.post('/users/:id/avatar', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { avatarUrl } = req.body;
    const result = db.updateUserAvatar(id, avatarUrl);
    if (!result.success) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }
    return res.json({
      success: true,
      message: `User avatar updated successfully`,
      data: result.user
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: 'Failed to update user avatar' });
  }
});

// Update User ID, DP (avatarUrl), Name, Username & Bio
router.post('/users/:id/identity', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { newUserId, name, username, avatarUrl, bio } = req.body || {};
    const result = db.updateUserIdentity(id, { newUserId, name, username, avatarUrl, bio });
    if (!result.success || !result.user) {
      return res.status(result.error === 'User not found' ? 404 : 400).json({
        success: false,
        error: result.error || 'Failed to update user identity'
      });
    }

    const updatedUser = result.user;
    const isSelf =
      req.user?.id === result.oldUserId ||
      req.user?.id === updatedUser.id ||
      (req.user?.email && updatedUser.email && req.user.email.toLowerCase() === updatedUser.email.toLowerCase());

    const token = isSelf
      ? jwt.sign(
          { id: updatedUser.id, email: updatedUser.email, role: updatedUser.role },
          getJwtSecret(),
          { expiresIn: '365d' }
        )
      : undefined;

    return res.json({
      success: true,
      message: 'User ID aur DP successfully update ho gaya!',
      data: updatedUser,
      user: updatedUser,
      ...(token ? { token } : {})
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to update user identity' });
  }
});

// Update User Monetization Status & Balance
router.post('/users/:id/monetization', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id } = req.params;
    const targetUser = db.findUserByIdentifier(id);
    if (
      db.isSelfTarget(req.user, id) ||
      db.isSelfTarget(req.user, req.body) ||
      (targetUser && (db.isSelfTarget(req.user, targetUser) || targetUser.role === 'admin'))
    ) {
      return res.status(403).json({ success: false, error: SELF_TARGET_ADMIN_ERROR });
    }
    const updated = db.updateUserMonetization(id, req.body, req.user);
    return res.json({
      success: true,
      message: `User ${id} monetization successfully updated`,
      data: updated
    });
  } catch (err: any) {
    return res.status(Number(err?.statusCode) || 500).json({ success: false, error: err?.message || 'Failed to update user monetization' });
  }
});

// Bulk Update User Monetization ON/OFF & Reel Pay Reward Views-to-Amount Rate (Admin Only)
router.post('/users/bulk-monetization', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body || {};
    const applyToAll = body.applyToAll === true;
    const rawIds = Array.isArray(body.userIds)
      ? body.userIds.map((v: unknown) => String(v || '').trim()).filter(Boolean)
      : undefined;

    if (!applyToAll && (!rawIds || rawIds.length === 0)) {
      return res.status(400).json({ success: false, error: 'Select users or set applyToAll: true.' });
    }
    if (!applyToAll && rawIds?.some((rid: string) => db.isSelfTarget(req.user, rid))) {
      return res.status(403).json({ success: false, error: SELF_TARGET_ADMIN_ERROR });
    }
    if (rawIds && rawIds.length > 1000) {
      return res.status(400).json({ success: false, error: 'Maximum 1000 users can be updated in one batch.' });
    }

    const allowedStatuses = new Set(['active', 'disabled', 'in_review', 'eligible', 'suspended']);
    const monetizationStatus =
      typeof body.monetizationStatus === 'string' && allowedStatuses.has(body.monetizationStatus)
        ? body.monetizationStatus
        : undefined;
    const isEnabled = body.isEnabled !== undefined ? Boolean(body.isEnabled) : undefined;

    let rewardViewsTarget: number | undefined;
    let rewardAmount: number | undefined;
    let rpm: number | undefined;

    if (body.rewardViewsTarget !== undefined || body.rewardAmount !== undefined) {
      const parsedViews = Math.floor(Number(body.rewardViewsTarget));
      const parsedAmount = Number(body.rewardAmount);
      if (!Number.isFinite(parsedViews) || parsedViews < 1 || parsedViews > 10_000_000) {
        return res.status(400).json({ success: false, error: 'Valid rewardViewsTarget (1 to 10,000,000) required.' });
      }
      if (!Number.isFinite(parsedAmount) || parsedAmount < 0 || parsedAmount > 1_000_000) {
        return res.status(400).json({ success: false, error: 'Valid rewardAmount (₹0 to ₹1,000,000) required.' });
      }
      rewardViewsTarget = parsedViews;
      rewardAmount = Number(parsedAmount.toFixed(4));
    } else if (body.rpm !== undefined) {
      const parsedRpm = Number(body.rpm);
      if (!Number.isFinite(parsedRpm) || parsedRpm < 0 || parsedRpm > 1_000_000) {
        return res.status(400).json({ success: false, error: 'Valid rpm (>= 0) required.' });
      }
      rpm = parsedRpm;
    }

    if (
      isEnabled === undefined &&
      monetizationStatus === undefined &&
      rewardViewsTarget === undefined &&
      rpm === undefined
    ) {
      return res.status(400).json({ success: false, error: 'Provide monetization status or Reel Pay rate to update.' });
    }

    const result = db.bulkUpdateUserMonetization(
      {
        userIds: rawIds,
        applyToAll,
        applyGlobalDefault: body.applyGlobalDefault === true,
        isEnabled,
        monetizationStatus,
        rewardViewsTarget,
        rewardAmount,
        rpm,
      },
      req.user?.id || 'masti_admin'
    );

    return res.json({
      success: true,
      updatedCount: result.updatedCount,
      users: result.users,
      rateSummary: result.rateSummary,
      message: `${result.updatedCount} user(s) updated successfully.`,
    });
  } catch (err: any) {
    return res.status(Number(err?.statusCode) || 400).json({ success: false, error: err?.message || 'Failed to bulk update monetization' });
  }
});

// Delete user by ID permanently
router.delete('/users/:id', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id } = req.params;
    const requesterId = req.user?.id || '';
    const targetUser = db.findUserByIdentifier(id);
    const isProtectedOwner =
      requesterId === id ||
      requesterId === targetUser?.id ||
      id.toLowerCase() === 'usr_rajkali_owner' ||
      id.toLowerCase() === 'rajkalikumar8789@gmail.com' ||
      targetUser?.id === 'usr_rajkali_owner' ||
      targetUser?.email?.toLowerCase() === 'rajkalikumar8789@gmail.com';

    if (isProtectedOwner) {
      return res.status(400).json({ success: false, error: 'Cannot delete primary owner or your own active admin account.' });
    }

    const result = db.bulkDeleteUsers([id], [requesterId, 'usr_rajkali_owner', 'rajkalikumar8789@gmail.com']);
    if (result.deletedCount === 0 && result.removedMedia === 0) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }

    return res.json({
      success: true,
      message: 'User account and all associated data permanently deleted',
      data: result
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: 'Failed to delete user' });
  }
});

// Bulk delete multiple users permanently
router.post('/users/bulk-delete', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const rawIds = req.body?.userIds;
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      return res.status(400).json({ success: false, error: 'userIds array is required' });
    }
    if (rawIds.length > 500) {
      return res.status(400).json({ success: false, error: 'Maximum 500 users can be deleted in one batch' });
    }

    const requesterId = req.user?.id || '';
    const result = db.bulkDeleteUsers(
      rawIds.map((v: any) => String(v || '').trim()).filter(Boolean),
      [requesterId, 'usr_rajkali_owner', 'rajkalikumar8789@gmail.com']
    );

    return res.json({
      success: true,
      deletedCount: result.deletedCount,
      removedMedia: result.removedMedia,
      deletedIds: result.deletedIds,
      message: `${result.deletedCount} user account(s) permanently deleted.`
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: 'Failed to bulk delete users' });
  }
});

// Purge all fake/seeded users with 1-click
router.post('/purge-fake-users', authenticate, requireAdmin, (_req: AuthenticatedRequest, res: Response) => {
  try {
    const result = db.purgeAllFakeUsers();
    return res.json({
      success: true,
      message: `Cleaned up ${result.removedUsers} fake/sample accounts. Only real users remain.`,
      data: result
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: 'Failed to purge fake users' });
  }
});

// Fetch withdrawal requests (Secured: Admin sees all, regular user sees only their own)
router.get('/payouts', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }

    const isAdmin = req.user.role === 'admin';
    const allPayouts = db.getPayouts();
    const myEmailLower = req.user.email ? req.user.email.toLowerCase() : '';
    
    // Filter payouts strictly based on role
    const filteredPayouts = isAdmin 
      ? allPayouts 
      : allPayouts.filter(p =>
          p.userId === req.user!.id ||
          (myEmailLower && (
            String(p.userId || '').toLowerCase() === myEmailLower ||
            String(p.userEmail || '').toLowerCase() === myEmailLower
          ))
        );

    const payouts = filteredPayouts.map(p => {
      const user = db.findUserById(p.userId) || db.findUserByEmail(p.userId);
      return {
        ...p,
        userName: p.userName || user?.name || p.accountHolderName || 'Masti Creator',
        userEmail: p.userEmail || user?.email || 'creator@masti.app',
        avatarUrl: p.avatarUrl || (user as any)?.avatarUrl || ''
      };
    });

    return res.json({
      success: true,
      data: payouts
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to fetch payout requests' });
  }
});

// Update withdrawal request status (Approve / Reject) - Secured: Requires Admin role
router.post('/payouts/:id/status', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id } = req.params;
    const { status, transactionRef, reason, message } = req.body; // status is 'completed' or 'rejected'

    const existingPayout = db.getPayouts().find(p => p.id === id);
    if (!existingPayout) {
      return res.status(404).json({ success: false, error: 'Payout request not found.' });
    }
    const payoutOwner = db.findUserByIdentifier(existingPayout.userId) || (existingPayout.userEmail ? db.findUserByEmail(existingPayout.userEmail) : undefined);
    if (db.isPayoutOwnedByUser(existingPayout, req.user) || payoutOwner?.role === 'admin') {
      return res.status(403).json({ success: false, error: SELF_TARGET_ADMIN_ERROR });
    }

    if (!status || (status !== 'completed' && status !== 'rejected')) {
      return res.status(400).json({ success: false, error: "Status must be 'completed' or 'rejected'" });
    }

    const noteOrReason = typeof message === 'string' && message.trim()
      ? message.trim()
      : (typeof reason === 'string' && reason.trim() ? reason.trim() : undefined);

    const updated = db.updatePayoutStatus(id, status, transactionRef, noteOrReason, req.user);
    const user = db.findUserById(updated.userId);

    return res.json({
      success: true,
      message: `Withdrawal request successfully ${status}`,
      deliveredMessage: (updated as any).adminMessage || '',
      data: {
        ...updated,
        userName: updated.userName || user?.name || updated.accountHolderName || 'Masti Creator',
        userEmail: updated.userEmail || user?.email || 'creator@masti.app',
        avatarUrl: updated.avatarUrl || (user as any)?.avatarUrl || ''
      }
    });
  } catch (err: any) {
    return res.status(Number(err?.statusCode) || 500).json({ success: false, error: err.message || 'Failed to update payout status' });
  }
});

// Delete withdrawal request
router.delete('/payouts/:id', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id } = req.params;
    if (!id || typeof id !== 'string') {
      return res.status(400).json({ success: false, error: 'Valid payout ID is required' });
    }
    db.deletePayout(id, req.user);
    return res.json({
      success: true,
      message: 'Withdrawal request deleted successfully'
    });
  } catch (err: any) {
    const status = Number(err?.statusCode) || (err?.message?.toLowerCase().includes('not found') ? 404 : 500);
    return res.status(status).json({ success: false, error: err.message || 'Failed to delete payout request' });
  }
});

// Bulk delete withdrawal requests (e.g. clearing approved/paid payouts)
router.post('/payouts/bulk-delete', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const rawIds = req.body?.ids;
    if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > 500) {
      return res.status(400).json({ success: false, error: 'Provide between 1 and 500 payout IDs to delete' });
    }
    const ids = rawIds.filter((id: unknown): id is string => typeof id === 'string' && id.trim().length > 0);
    if (ids.length === 0) {
      return res.status(400).json({ success: false, error: 'No valid payout IDs provided' });
    }
    const deletedCount = db.deletePayouts(ids, req.user);
    return res.json({
      success: true,
      deletedCount,
      message: `${deletedCount} withdrawal request(s) deleted successfully`
    });
  } catch (err: any) {
    const status = Number(err?.statusCode) || 500;
    return res.status(status).json({ success: false, error: err.message || 'Failed to delete payout requests' });
  }
});

// Create an example withdrawal request for admin preview/testing
router.post('/payouts/example', authenticate, requireAdmin, (_req: AuthenticatedRequest, res: Response) => {
  try {
    const example = db.createExamplePayout();
    return res.status(201).json({
      success: true,
      message: 'Example withdrawal request added successfully',
      data: example
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to create example payout request' });
  }
});

// Permanent Non-Deletable Transaction History (Admin sees all grouped/chronological, users see strictly own approved ledger)
router.get('/transaction-history', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    const history = db.getTransactionHistory(req.user);
    return res.json({
      success: true,
      data: history
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to fetch permanent transaction history' });
  }
});

// Explicitly block ANY deletion of permanent transaction history
router.delete('/transaction-history', authenticate, (_req: AuthenticatedRequest, res: Response) => {
  return res.status(403).json({
    success: false,
    error: 'Permanent transaction history cannot be deleted.'
  });
});

router.delete('/transaction-history/:id', authenticate, (_req: AuthenticatedRequest, res: Response) => {
  return res.status(403).json({
    success: false,
    error: 'Permanent transaction history cannot be deleted.'
  });
});

export default router;
