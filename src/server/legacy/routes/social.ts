// @ts-nocheck
import { Router, Request, Response } from '../shims/express';
import { db, SELF_TARGET_ADMIN_ERROR } from '../db';
import { AuthenticatedRequest, authenticate, getTrustedBaseUrl, normalizeMediaBaseUrl, optionalAuth, requireAdmin, signUploadUrlPath } from '../middleware/auth';
import { buildQualityOptions } from '../services/videoQuality';

const router = Router();

const getBaseUrl = (req: any) => getTrustedBaseUrl(req);

const canAdminDelegate = (req: AuthenticatedRequest) =>
  req.user?.role === 'admin' && req.authMethod === 'apiKey';

const canAccessMedia = (media: any, user?: any): boolean => {
  if (!media) return false;
  if (media.visibility !== 'private') return true;
  return Boolean(user && (user.role === 'admin' || media.userId === user.id));
};

const signSocialMediaUrl = (rawUrl: string | undefined, isPrivate: boolean, baseUrl: string, tokenVersion = 1, mediaId = ''): string => {
  if (!rawUrl) return '';
  let target = normalizeMediaBaseUrl(rawUrl, '');
  if (isPrivate && target.includes('/uploads/')) {
    target = signUploadUrlPath(target, true, 3600, tokenVersion, mediaId);
  }
  return target.startsWith('/') ? `${baseUrl}${target}` : target;
};

const extractWatchTelemetry = (body: any) => {
  if (!body || typeof body !== 'object') return {};
  const watchTimeRaw = body.watchTimeSec ?? body.watchedSeconds ?? body.watchTime;
  const durationRaw = body.durationSec ?? body.duration;
  const completionRaw = body.completionRate;
  const loopRaw = body.loopCount;
  return {
    watchTimeSec: watchTimeRaw !== undefined ? Number(watchTimeRaw) : undefined,
    durationSec: durationRaw !== undefined ? Number(durationRaw) : undefined,
    completionRate: completionRaw !== undefined ? Number(completionRaw) : undefined,
    replayed: body.replayed !== undefined ? Boolean(body.replayed) : undefined,
    loopCount: loopRaw !== undefined ? Number(loopRaw) : undefined,
    skipped: body.skipped !== undefined ? Boolean(body.skipped) : undefined,
  };
};

// Helper to extract authenticated user or resolve email/id/uid/username to canonical userId
function resolveCanonicalUserId(rawId?: string): string {
  return db.resolveCanonicalUserId(rawId);
}

function getRequester(req: AuthenticatedRequest) {
  const canDelegate = canAdminDelegate(req);
  const suppliedActor = canDelegate
    ? ((
        req.body?.userId ||
        req.body?.uid ||
        req.body?.firebaseUid ||
        req.body?.userEmail ||
        req.body?.email ||
        req.query?.userId ||
        req.headers['x-user-id']
      ) as string | undefined)
    : undefined;

  const rawUserId = (canDelegate && suppliedActor ? suppliedActor : (req.user?.id || 'usr_anonymous')) as string;
  let userId = resolveCanonicalUserId(rawUserId);
  let resolvedUser = userId !== 'usr_anonymous' ? db.findUserByIdentifier(userId) : undefined;
  if (canDelegate && resolvedUser?.role === 'admin' && req.user && resolvedUser.id !== req.user.id) {
    userId = req.user.id;
    resolvedUser = req.user;
  }
  const userName = (
    canDelegate
      ? (req.body?.userName || req.body?.name || req.query?.userName || req.headers['x-user-name'] || resolvedUser?.name)
      : (resolvedUser?.name || req.user?.name)
  ) || 'Masti User';
  return { userId, userName: String(userName) };
}

// ---------------- TWO-WAY APP SYNC ENDPOINTS ---------------- //

// Sync user profile & data from Masti Video App to Masti Bash Cloud, and return full state
const handleUserSync = (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = req.body || {};
    const canDelegate = canAdminDelegate(req);

    if (!canDelegate) {
      // Non-admin / Bearer callers can ONLY sync their own authenticated account
      const self = req.user!;
      const followerIds = Array.isArray(body.followerIds) ? body.followerIds : undefined;
      const followingIds = Array.isArray(body.followingIds) ? body.followingIds : undefined;
      const syncedData = db.syncUserFromApp({
        userId: self.id,
        firebaseUid: self.firebaseUid,
        username: body.username ? String(body.username).trim() : undefined,
        userName: body.userName || body.name ? String(body.userName || body.name).trim() : self.name,
        userAvatar: body.userAvatar !== undefined ? body.userAvatar : body.avatarUrl,
        email: self.email,
        followerIds,
        followingIds,
        bio: body.bio,
        socialLinks: body.socialLinks
      });
      return res.json({
        success: true,
        message: 'User profile synced permanently',
        data: syncedData
      });
    }

    let userId = body.userId || body.id || body.uid || body.firebaseUid;
    const firebaseUid = body.firebaseUid || body.uid;
    let userName = body.userName || body.name;
    const userAvatar = body.userAvatar !== undefined ? body.userAvatar : body.avatarUrl;
    const username = body.username;
    const email = body.email;
    const bio = body.bio;
    const socialLinks = body.socialLinks;
    const followersCount = body.followersCount !== undefined && body.followersCount !== null && body.followersCount !== '' && Number.isFinite(Number(body.followersCount))
      ? Number(body.followersCount)
      : undefined;
    const followingCount = body.followingCount !== undefined && body.followingCount !== null && body.followingCount !== '' && Number.isFinite(Number(body.followingCount))
      ? Number(body.followingCount)
      : undefined;
    const followerIds = Array.isArray(body.followerIds) ? body.followerIds : undefined;
    const followingIds = Array.isArray(body.followingIds) ? body.followingIds : undefined;

    if (!userId && email && String(email).includes('@')) {
      const existingByEmail = db.findUserByEmail(String(email));
      if (existingByEmail && existingByEmail.role === 'admin' && existingByEmail.id !== req.user!.id) {
        return res.status(403).json({ success: false, error: 'Cannot delegate sync for another admin account' });
      }
      const user = db.findOrCreateUserByEmail(String(email), userName, userAvatar);
      userId = user.id;
      userName = userName || user.name;
    }

    if (!userId && !email) {
      return res.status(400).json({ success: false, error: 'userId or valid email is required for sync' });
    }

    const effectiveUserId = userId ? String(userId).trim() : `usr_${String(email).replace(/[^a-zA-Z0-9]/g, '_')}`;
    const existingTarget = db.findUserByIdentifier(effectiveUserId);
    if (existingTarget && existingTarget.role === 'admin' && existingTarget.id !== req.user!.id) {
      return res.status(403).json({ success: false, error: 'Cannot delegate sync for another admin account' });
    }

    const syncedData = db.syncUserFromApp({
      userId: effectiveUserId,
      firebaseUid: firebaseUid ? String(firebaseUid).trim() : undefined,
      username: username ? String(username).trim() : undefined,
      userName: userName ? String(userName).trim() : '',
      userAvatar,
      email: email ? String(email).trim() : undefined,
      followersCount,
      followingCount,
      followerIds,
      followingIds,
      bio,
      socialLinks
    });

    return res.json({
      success: true,
      message: 'Masti Video App user synced with Masti Bash Cloud permanently',
      data: syncedData
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to sync user data' });
  }
};

router.post('/user/sync', authenticate, handleUserSync);
router.put('/user/sync', authenticate, handleUserSync);

// Get user profile & media back for Masti Video App (by userId or by email)
router.get(['/user/:identifier', '/user/:identifier/profile', '/users/:identifier', '/users/:identifier/profile', '/:identifier/profile'], authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { identifier } = req.params;
    const foundUser = db.findUserByIdentifier(identifier);
    const targetUserId = foundUser?.id || identifier;
    const isPrivileged = Boolean(
      req.user &&
      (req.user.role === 'admin' ||
        req.user.id === targetUserId ||
        (foundUser?.email && req.user.email?.toLowerCase() === foundUser.email.toLowerCase()) ||
        req.user.email?.toLowerCase() === identifier.toLowerCase())
    );

    if (isPrivileged) {
      const profile = db.getUserSyncedProfile(targetUserId);
      if (!foundUser && profile.uploadedMedia.length === 0 && profile.followers.length === 0 && profile.following.length === 0) {
        return res.status(404).json({ success: false, error: 'User not found on Masti Bash Cloud' });
      }
      return res.json({
        success: true,
        data: profile
      });
    }

    const publicSummary = db.getPublicCreatorSummary(identifier);
    if (!publicSummary) {
      return res.status(404).json({ success: false, error: 'User not found on Masti Bash Cloud' });
    }

    return res.json({
      success: true,
      data: {
        syncedAt: new Date().toISOString(),
        user: publicSummary.user,
        uploadedMedia: publicSummary.uploadedMedia,
      }
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to get user profile' });
  }
});

// Full synced-profile endpoint (strictly Admin or account Owner)
router.get(['/:identifier/synced', '/user/:identifier/synced-profile', '/users/:identifier/synced-profile'], authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { identifier } = req.params;
    const foundUser = db.findUserByIdentifier(identifier);
    const targetUserId = foundUser?.id || identifier;
    const isPrivileged = Boolean(
      req.user &&
      (req.user.role === 'admin' ||
        req.user.id === targetUserId ||
        (foundUser?.email && req.user.email?.toLowerCase() === foundUser.email.toLowerCase()) ||
        req.user.email?.toLowerCase() === identifier.toLowerCase())
    );

    if (!isPrivileged) {
      return res.status(403).json({
        success: false,
        error: 'Access denied: Synced account profile can only be read by the account owner or an admin.'
      });
    }

    const profile = db.getUserSyncedProfile(targetUserId);
    const user = profile.user;

    const isVerified = Boolean(user?.isVerified);
    const followersCount = user?.followersCount || 0;
    const followingCount = user?.followingCount || 0;
    const postsCount = user?.postsCount ?? user?.totalUploads ?? 0;
    const totalLikes = user?.totalLikesReceived || 0;
    const totalComments = user?.totalCommentsReceived || 0;
    const totalShares = user?.totalSharesReceived || 0;
    const totalSaves = user?.totalSavesReceived || 0;
    const totalViews = user?.totalViewsReceived || 0;
    const unreadNotificationsCount = profile.unreadNotificationsCount || 0;
    const unreadChatsCount = profile.unreadChatsCount || 0;
    const bio = user?.bio || '';
    const avatarUrl = user?.avatarUrl || '';
    const socialLinks = user?.socialLinks || {};

    return res.json({
      success: true,
      isVerified,
      followersCount,
      followingCount,
      postsCount,
      totalLikes,
      totalComments,
      totalShares,
      totalSaves,
      totalViews,
      unreadNotificationsCount,
      unreadChatsCount,
      bio,
      avatarUrl,
      socialLinks,
      user,
      profile: user,
      data: {
        ...profile,
        isVerified,
        followersCount,
        followingCount,
        postsCount,
        totalLikes,
        totalComments,
        totalShares,
        totalSaves,
        totalViews,
        unreadNotificationsCount,
        unreadChatsCount,
        bio,
        avatarUrl,
        socialLinks
      }
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to get synced profile' });
  }
});

// Get user specific files and folders (Secured: Only Admin or Owner of those files can view them)
router.get('/user/:identifier/files', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { identifier } = req.params;
    const matched = db.findUserByIdentifier(identifier);
    const isGlobal = req.user?.role === 'admin';
    const isSelf = Boolean(
      req.user &&
      (req.user.id === identifier ||
        (matched && req.user.id === matched.id) ||
        req.user.email?.toLowerCase() === identifier.toLowerCase())
    );

    if (!isGlobal && !isSelf) {
      return res.status(403).json({
        success: false,
        error: 'Access denied: You can only view your own files.'
      });
    }

    const media = db.getAllMedia({ userEmail: identifier });
    const user = matched || db.findUserByEmail(identifier) || db.findUserById(identifier);
    const folderName = user?.name || identifier.split('@')[0];

    return res.json({
      success: true,
      user: {
        id: user?.id || identifier,
        name: folderName,
        email: user?.email || identifier
      },
      folderName,
      count: media.length,
      data: media
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ---------------- PUBLIC DIRECTORY & STATS ---------------- //

// Get creator records (Secured: Admin gets all, authenticated user sees only self)
router.get('/creators', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const isGlobal = req.user?.role === 'admin';
    const creators = isGlobal
      ? db.getPublicCreators()
      : db.getPublicCreators().filter(c => c.id === req.user!.id || c.email === req.user!.email);

    return res.json({
      success: true,
      count: creators.length,
      data: creators
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to get creators' });
  }
});

// Get global social statistics (Secured: Requires Admin role)
router.get('/stats', authenticate, requireAdmin, (_req: AuthenticatedRequest, res: Response) => {
  try {
    const stats = db.getSocialStats();
    return res.json({
      success: true,
      data: stats
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to get stats' });
  }
});

// ---------------- LIKES ENDPOINTS ---------------- //

// Toggle Like on Media
router.post(['/like', '/likes'], authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { mediaId } = req.body;
    const { userId, userName } = getRequester(req);

    if (!mediaId) {
      return res.status(400).json({ success: false, error: 'mediaId is required' });
    }

    const media = db.getMediaById(mediaId);
    if (!media) {
      return res.status(404).json({ success: false, error: 'Media item not found' });
    }
    if (!canAccessMedia(media, req.user)) {
      return res.status(403).json({ success: false, error: 'Access denied: Private media item' });
    }

    const result = db.toggleLike(mediaId, userId, userName);
    return res.json({
      success: true,
      isLiked: result.isLiked,
      likesCount: result.likesCount,
      data: result,
      message: result.isLiked ? 'Liked successfully' : 'Unliked successfully'
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to toggle like' });
  }
});

// Get Likes for a specific media item
router.get(['/like/:mediaId', '/likes/:mediaId'], optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { mediaId } = req.params;
    const media = db.getMediaById(mediaId);
    if (media && !canAccessMedia(media, req.user)) {
      return res.status(403).json({ success: false, error: 'Access denied: Private media item' });
    }
    const likes = db.getMediaLikes(mediaId);
    return res.json({
      success: true,
      mediaId,
      likesCount: likes.length,
      likes,
      data: likes
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to get likes' });
  }
});

// Get Media IDs liked by a user (Protected: Owner or Admin only)
router.get('/likes/user/:userId', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { userId } = req.params;
    const resolvedId = resolveCanonicalUserId(userId);
    const isSelfOrAdmin = Boolean(
      req.user &&
      (req.user.role === 'admin' ||
        req.user.id === resolvedId ||
        req.user.email?.toLowerCase() === userId.toLowerCase())
    );
    if (!isSelfOrAdmin) {
      return res.status(403).json({ success: false, error: 'Access denied: You can only view your own likes.' });
    }
    const likedMediaIds = db.getUserLikedMediaIds(resolvedId).filter((id: string) => {
      const m = db.getMediaById(id);
      return !m || canAccessMedia(m, req.user);
    });
    return res.json({
      success: true,
      userId,
      likedMediaIds,
      data: likedMediaIds
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to get user likes' });
  }
});

// ---------------- COMMENTS ENDPOINTS ---------------- //

// Add comment to media
router.post(['/comment', '/comments'], authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { mediaId, userAvatar } = req.body;
    const commentText = (req.body.comment || req.body.text || '').trim();
    const { userId, userName } = getRequester(req);

    if (!mediaId || !commentText) {
      return res.status(400).json({ success: false, error: 'mediaId and comment text are required' });
    }

    const media = db.getMediaById(mediaId);
    if (!media) {
      return res.status(404).json({ success: false, error: 'Media item not found' });
    }
    if (!canAccessMedia(media, req.user)) {
      return res.status(403).json({ success: false, error: 'Access denied: Private media item' });
    }

    const comment = db.addComment(mediaId, userId, userName, commentText, userAvatar);
    const allComments = db.getComments(mediaId);

    return res.status(201).json({
      success: true,
      comment,
      data: comment,
      commentsCount: allComments.length,
      message: 'Comment posted successfully'
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to post comment' });
  }
});

// Get all comments for a media item
router.get(['/comment/:mediaId', '/comments/:mediaId'], optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { mediaId } = req.params;
    const media = db.getMediaById(mediaId);
    if (media && !canAccessMedia(media, req.user)) {
      return res.status(403).json({ success: false, error: 'Access denied: Private media item' });
    }
    const comments = db.getComments(mediaId);
    return res.json({
      success: true,
      mediaId,
      count: comments.length,
      commentsCount: comments.length,
      comments,
      data: comments
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to get comments' });
  }
});

// Delete a comment
router.delete(['/comment/:commentId', '/comments/:commentId'], authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { commentId } = req.params;
    const { userId } = getRequester(req);
    const isAdmin = req.user!.role === 'admin';

    const deleted = db.deleteComment(commentId, userId, isAdmin);
    if (!deleted) {
      return res.status(404).json({ success: false, error: 'Comment not found or unauthorized' });
    }

    return res.json({ success: true, message: 'Comment deleted successfully' });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to delete comment' });
  }
});

// ---------------- BOOKMARKS / SAVES ENDPOINTS ---------------- //

// Toggle Bookmark / Save on Media
router.post(['/bookmark', '/bookmarks', '/save', '/saves'], authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { mediaId, userId: bodyUserId } = req.body;
    const { userId: reqUserId } = getRequester(req);
    const userId = (canAdminDelegate(req) && bodyUserId) ? resolveCanonicalUserId(bodyUserId) : reqUserId;

    if (!mediaId) {
      return res.status(400).json({ success: false, error: 'mediaId is required' });
    }

    if (!userId || userId === 'usr_anonymous') {
      return res.status(400).json({ success: false, error: 'userId is required to bookmark media' });
    }

    const media = db.getMediaById(mediaId);
    if (!media) {
      return res.status(404).json({ success: false, error: 'Media item not found' });
    }
    if (!canAccessMedia(media, req.user)) {
      return res.status(403).json({ success: false, error: 'Access denied: Private media item' });
    }

    const result = db.toggleSave(mediaId, userId);
    return res.json({
      success: true,
      isBookmarked: result.isSaved,
      isSaved: result.isSaved,
      savesCount: result.savesCount,
      data: result,
      message: result.isSaved ? 'Media bookmarked successfully' : 'Bookmark removed successfully'
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to toggle bookmark' });
  }
});

// Get Bookmarked Media by user email or ID (Protected: Owner or Admin only)
router.get(['/bookmarks/:email', '/saves/:email'], authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { email } = req.params;
    const baseUrl = getBaseUrl(req);
    const matchedUser = db.findUserByIdentifier(email);
    const targetUserId = matchedUser?.id || resolveCanonicalUserId(email);
    if (req.user!.role !== 'admin' && req.user!.id !== targetUserId && req.user!.email?.toLowerCase() !== email.toLowerCase()) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }

    const rawSaves = db.getUserSaves(targetUserId).filter(item => canAccessMedia(item, req.user));
    const enrichedBookmarks = rawSaves.map(item => {
      const { qualities, qualityUrls } = buildQualityOptions(item.id, baseUrl, item.width, item.height, item.qualityFiles);
      const creator = db.findUserByIdentifier(item.userId) || db.findUserByEmail(item.userEmail || '');
      const creatorName = creator?.name || item.userName || 'Masti Creator';
      const creatorAvatar = (creator as any)?.avatarUrl || item.userAvatar || '';
      const isPrivate = item.visibility === 'private';
      const tokenVer = Math.max(1, Number((item as any).tokenVersion) || 1);
      const isItemOwnerOrAdmin = req.user!.role === 'admin' || item.userId === req.user!.id;
      const { userEmail: _ue, ...safeItem } = item as any;

      return {
        ...(isItemOwnerOrAdmin ? item : safeItem),
        videoUrl: signSocialMediaUrl(item.fileUrl, isPrivate, baseUrl, tokenVer, item.id),
        thumbnailUrl: signSocialMediaUrl(item.posterUrl || item.fileUrl, isPrivate, baseUrl, tokenVer, item.id),
        qualities,
        qualityUrls,
        profile: {
          id: creator?.id || item.userId,
          name: creatorName,
          username: creator?.username,
          avatarUrl: creatorAvatar,
          isVerified: Boolean(creator?.isVerified)
        }
      };
    });

    return res.json({
      success: true,
      email,
      count: enrichedBookmarks.length,
      data: enrichedBookmarks,
      bookmarks: enrichedBookmarks
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to get bookmarks' });
  }
});

// ---------------- SHARES ENDPOINTS ---------------- //

// Record a share
router.post(['/share', '/shares'], optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { mediaId, platform, shareUrl, userId: bodyUserId } = req.body;
    const { userId: reqUserId } = getRequester(req);
    const userId = (canAdminDelegate(req) && bodyUserId) ? resolveCanonicalUserId(bodyUserId) : (reqUserId || 'anonymous');

    if (!mediaId) {
      return res.status(400).json({ success: false, error: 'mediaId is required' });
    }

    const media = db.getMediaById(mediaId);
    if (!media) {
      return res.status(404).json({ success: false, error: 'Media item not found' });
    }
    if (!canAccessMedia(media, req.user)) {
      return res.status(403).json({ success: false, error: 'Access denied: Private media item' });
    }

    const result = db.recordShare(mediaId, userId, platform || 'direct', shareUrl);
    return res.json({
      success: true,
      sharesCount: result.totalShares,
      totalShares: result.totalShares,
      data: result,
      message: 'Share recorded successfully'
    });
  } catch (err: any) {
    const status = Number(err?.statusCode) || 500;
    return res.status(status).json({ success: false, error: err.message || 'Failed to record share' });
  }
});

// Get shares for media
router.get('/share/:mediaId', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { mediaId } = req.params;
    const media = db.getMediaById(mediaId);
    if (media && !canAccessMedia(media, req.user)) {
      return res.status(403).json({ success: false, error: 'Access denied: Private media item' });
    }
    const shares = db.getShares(mediaId);
    return res.json({
      success: true,
      mediaId,
      sharesCount: shares.length,
      data: shares
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to get shares' });
  }
});

// ---------------- FOLLOWERS / FOLLOWING ENDPOINTS ---------------- //

// Toggle follow a user (supports both body and URL param)
router.post('/follow/:targetUserId?', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const rawTargetId = req.params.targetUserId || req.body.followingId || req.body.targetUserId || req.body.toUserId || req.body.creatorId || req.body.followingEmail || req.body.targetEmail || req.body.userId;
    const followingId = rawTargetId ? resolveCanonicalUserId(rawTargetId) : '';
    const followingName = req.body.followingName || req.body.creatorName || req.body.userName;
    const requester = getRequester(req);
    const suppliedFollower = req.body?.followerId || req.body?.followerEmail || req.body?.actorId || req.body?.actorEmail || req.body?.fromUserId || req.body?.myId;
    const followerId = (canAdminDelegate(req) && suppliedFollower)
      ? resolveCanonicalUserId(suppliedFollower)
      : requester.userId;
    const followerUser = followerId !== 'usr_anonymous' ? db.findUserByIdentifier(followerId) : undefined;
    const followerName = (canAdminDelegate(req) ? req.body.followerName : undefined) || followerUser?.name || requester.userName;

    if (!followingId || followingId === 'usr_anonymous') {
      return res.status(400).json({ success: false, error: 'followingId or targetUserId is required' });
    }

    const result = db.toggleFollow(followerId, followingId, followerName, followingName);
    return res.json({
      success: true,
      isFollowing: result.isFollowing,
      followersCount: result.followersCount,
      followingCount: result.followingCount,
      data: {
        ...result,
        followerId,
        followingId
      },
      message: result.isFollowing ? 'Followed successfully' : 'Unfollowed successfully'
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to toggle follow' });
  }
});

// Get followers of a user (Protected: Owner or Admin only; reads follow graph directly without loading private profile)
router.get('/followers/:userId', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = resolveCanonicalUserId(req.params.userId);
    const targetUser = db.findUserByIdentifier(userId);
    const isSelfOrAdmin = Boolean(
      req.user &&
      (req.user.role === 'admin' ||
        req.user.id === userId ||
        (targetUser?.email && req.user.email?.toLowerCase() === targetUser.email.toLowerCase()) ||
        req.user.email?.toLowerCase() === req.params.userId.toLowerCase())
    );
    if (!isSelfOrAdmin) {
      return res.status(403).json({ success: false, error: 'Access denied: Followers list is private.' });
    }
    const followStats = db.computeUserFollowCounts(targetUser, userId);
    const followers = (followStats.followers || []).map((f: any) => {
      const u = db.findUserByIdentifier(f.followerId);
      const avatarUrl = (u as any)?.avatarUrl || '';
      const followerName = u?.name || f.followerName || 'Masti Creator';
      return {
        ...f,
        followerId: u?.id || f.followerId,
        name: followerName,
        followerName,
        username: u?.username || '',
        avatarUrl,
        followerAvatar: avatarUrl,
        isVerified: Boolean(u?.isVerified)
      };
    });
    return res.json({
      success: true,
      userId,
      followersCount: followStats.followersCount,
      data: followers
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to get followers' });
  }
});

// Get users followed by a user (Protected: Owner or Admin only; reads follow graph directly without loading private profile)
router.get('/following/:userId', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const userId = resolveCanonicalUserId(req.params.userId);
    const targetUser = db.findUserByIdentifier(userId);
    const isSelfOrAdmin = Boolean(
      req.user &&
      (req.user.role === 'admin' ||
        req.user.id === userId ||
        (targetUser?.email && req.user.email?.toLowerCase() === targetUser.email.toLowerCase()) ||
        req.user.email?.toLowerCase() === req.params.userId.toLowerCase())
    );
    if (!isSelfOrAdmin) {
      return res.status(403).json({ success: false, error: 'Access denied: Following list is private.' });
    }
    const followStats = db.computeUserFollowCounts(targetUser, userId);
    const following = (followStats.following || []).map((f: any) => {
      const u = db.findUserByIdentifier(f.followingId);
      const avatarUrl = (u as any)?.avatarUrl || '';
      const followingName = u?.name || f.followingName || 'Masti Creator';
      return {
        ...f,
        followingId: u?.id || f.followingId,
        name: followingName,
        followingName,
        username: u?.username || '',
        avatarUrl,
        followingAvatar: avatarUrl,
        isVerified: Boolean(u?.isVerified)
      };
    });
    return res.json({
      success: true,
      userId,
      followingCount: followStats.followingCount,
      data: following
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to get following' });
  }
});

// ---------------- CHAT & MESSAGING ENDPOINTS ---------------- //

// Send a chat message
router.post(['/chat', '/chats', '/chat/send'], authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { senderId: bodySenderId, senderName: bodySenderName, receiverId, receiverName, message, mediaUrl, mediaType } = req.body;
    const requester = getRequester(req);
    const senderId = (canAdminDelegate(req) && bodySenderId) ? resolveCanonicalUserId(bodySenderId) : requester.userId;
    const senderName = (canAdminDelegate(req) ? bodySenderName : undefined) || requester.userName;

    if (!receiverId || (!message && !mediaUrl)) {
      return res.status(400).json({ success: false, error: 'receiverId and message or mediaUrl are required' });
    }

    const chat = db.sendChatMessage({
      senderId,
      senderName,
      receiverId: resolveCanonicalUserId(receiverId),
      receiverName,
      message: message || '',
      mediaUrl,
      mediaType
    });

    return res.status(201).json({
      success: true,
      chat,
      data: chat,
      message: 'Message sent successfully'
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to send chat message' });
  }
});

// Get conversation between two users (Protected: Participants or Admin only)
router.get(['/chat/conversation', '/chat/messages', '/chats/conversation'], authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const rawUser1 = (req.query.user1 || req.query.senderId || req.query.userId) as string;
    const rawUser2 = (req.query.user2 || req.query.receiverId || req.query.contactId) as string;

    if (!rawUser1 || !rawUser2) {
      return res.status(400).json({ success: false, error: 'user1 and user2 query parameters are required' });
    }

    const u1 = resolveCanonicalUserId(rawUser1);
    const u2 = resolveCanonicalUserId(rawUser2);
    if (req.user!.role !== 'admin' && req.user!.id !== u1 && req.user!.id !== u2) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }

    const messages = db.getChatConversation(u1, u2);
    return res.json({
      success: true,
      count: messages.length,
      messages,
      data: messages
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to get conversation' });
  }
});

// Get user chat threads list (Protected: Self or Admin only)
router.get(['/chat/threads/:userId', '/chat/threads', '/chats/threads/:userId'], authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const requested = (req.params.userId || req.query.userId) as string | undefined;
    const resolvedTarget = requested ? resolveCanonicalUserId(requested) : getRequester(req).userId;
    if (req.user!.role !== 'admin' && resolvedTarget !== req.user!.id) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    const threads = db.getUserChatThreads(resolvedTarget);
    return res.json({
      success: true,
      userId: resolvedTarget,
      count: threads.length,
      threads,
      data: threads
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to get chat threads' });
  }
});

// Mark chat message as read
router.post('/chat/read/:messageId', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { messageId } = req.params;
    const { userId } = getRequester(req);
    const updated = db.markChatRead(messageId, userId);
    return res.json({ success: updated });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to mark message read' });
  }
});

// Clear chat conversation between two users (Protected: Self or Admin only)
router.post('/chat/clear', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { contactId, userId: bodyUserId } = req.body;
    const { userId: reqUserId } = getRequester(req);
    const userId = (req.user!.role === 'admin' && bodyUserId) ? resolveCanonicalUserId(bodyUserId) : reqUserId;

    if (!contactId || !userId) {
      return res.status(400).json({ success: false, error: 'contactId and userId are required' });
    }

    db.clearConversation(userId, contactId);
    return res.json({
      success: true,
      message: 'Conversation cleared successfully'
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to clear conversation' });
  }
});

// ---------------- NOTIFICATIONS ENDPOINTS ---------------- //

// Get notifications for a user (Protected: Owner or Admin only)
router.get('/notifications/:userId', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const targetId = resolveCanonicalUserId(req.params.userId);
    if (req.user!.role !== 'admin' && targetId !== req.user!.id) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    const notifications = db.getUserNotifications(targetId);
    const unreadCount = db.getUnreadNotificationsCount(targetId);

    return res.json({
      success: true,
      userId: targetId,
      unreadCount,
      count: notifications.length,
      data: notifications
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to get notifications' });
  }
});

// Mark single notification as read
router.post('/notifications/read/:notificationId', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { notificationId } = req.params;
    const { userId } = getRequester(req);
    const updated = db.markNotificationRead(notificationId, userId);
    return res.json({ success: updated, message: updated ? 'Marked read' : 'Notification not found' });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to mark notification read' });
  }
});

// Mark all notifications read for a user (Protected: Owner or Admin only)
router.post('/notifications/read-all/:userId', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const targetId = resolveCanonicalUserId(req.params.userId);
    if (req.user!.role !== 'admin' && targetId !== req.user!.id) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    const updated = db.markAllNotificationsRead(targetId);
    return res.json({ success: true, updated });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to mark all notifications read' });
  }
});

// Clear / Delete all notifications for a user (Protected: Owner or Admin only)
router.delete('/notifications/:userId', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const targetId = resolveCanonicalUserId(req.params.userId);
    if (req.user!.role !== 'admin' && targetId !== req.user!.id) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    db.clearNotifications(targetId);
    return res.json({ success: true, message: 'Notifications cleared successfully' });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to clear notifications' });
  }
});

// Trigger a custom notification (Admin or self-notification only)
router.post('/notifications/create', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { userId, type, title, message, mediaId, mediaThumbnail } = req.body;
    const { userId: actorId, userName: actorName } = getRequester(req);

    if (!userId || !title || !message) {
      return res.status(400).json({ success: false, error: 'userId, title and message are required' });
    }
    const targetId = resolveCanonicalUserId(userId);
    if (req.user!.role !== 'admin' && targetId !== req.user!.id) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }

    const notif = db.createNotification({
      userId: targetId,
      actorId,
      actorName,
      type: type || 'system',
      title,
      message,
      mediaId,
      mediaThumbnail
    });

    return res.status(201).json({ success: true, data: notif });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to create notification' });
  }
});

// ---------------- MONETIZATION & CREATOR WALLET ENDPOINTS ---------------- //

// Public AdMob config route for monetization engine
router.get(['/monetization/config', '/monetization/stats/config'], (_req: Request, res: Response) => {
  try {
    const admob = db.getAdMobConfig();
    if (!admob || !admob.appId) {
      return res.status(404).json({
        success: false,
        error: 'Google AdMob settings are missing. Please configure them in the admin panel.'
      });
    }
    return res.json({
      success: true,
      data: {
        userId: 'config',
        monetizationStatus: 'eligible',
        isEnabled: admob.isMonetizationEnabled !== undefined ? Boolean(admob.isMonetizationEnabled) : true,
        ads: {
          globalAdsEnabled: Boolean(admob.isAdMobEnabled),
          testAdsEnabled: Boolean(admob.testMode),
          appId: admob.appId,
          bannerAdUnitId: admob.bannerAdUnitId,
          interstitialAdUnitId: admob.interstitialAdUnitId,
          rewardedAdUnitId: admob.rewardedAdUnitId,
          nativeAdUnitId: admob.nativeAdUnitId,
          appOpenAdUnitId: admob.appOpenAdUnitId || '',
          customAdUnits: admob.customAdUnits || [],
          adFrequency: admob.adFrequency || 4,
          reelsAdFrequency: admob.adFrequency || 4
        }
      }
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to get monetization config' });
  }
});

// Get creator monetization status & wallet balance (Protected: Admin or Account Owner)
router.get(['/monetization/:identifier', '/monetization/stats/:identifier'], authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { identifier } = req.params;

    const targetId = resolveCanonicalUserId(identifier);
    const isOwner =
      req.user.id === targetId ||
      (Boolean(req.user.firebaseUid) && req.user.firebaseUid === identifier) ||
      req.user.email?.toLowerCase() === identifier.toLowerCase();
    if (req.user.role !== 'admin' && !isOwner) {
      return res.status(403).json({ success: false, error: 'Access denied: You can only view your own wallet and monetization data.' });
    }

    const monetization = db.getMonetizationData(targetId);
    const admob = db.getAdMobConfig();

    return res.json({
      success: true,
      walletBalance: monetization.walletBalance,
      totalEarnings: monetization.totalEarnings,
      rpm: monetization.rpm,
      rewardViewsTarget: monetization.rewardViewsTarget,
      rewardAmount: monetization.rewardAmount,
      perViewEarning: monetization.perViewEarning,
      totalViews: monetization.totalViews,
      monetizedViews: monetization.monetizedViews,
      cpm: monetization.cpm,
      currency: monetization.currency,
      isEnabled: monetization.isEnabled,
      monetizationStatus: monetization.monetizationStatus,
      statusMessage: monetization.statusMessage,
      isAdMobOnly: !monetization.isEnabled,
      ownerRevenueRetention: monetization.isEnabled ? 'shared_with_creator' : '100_percent_owner',
      admob: {
        isAdMobEnabled: Boolean(admob.isAdMobEnabled),
        appId: admob.appId,
        bannerAdUnitId: admob.bannerAdUnitId,
        interstitialAdUnitId: admob.interstitialAdUnitId,
        rewardedAdUnitId: admob.rewardedAdUnitId,
        nativeAdUnitId: admob.nativeAdUnitId,
        appOpenAdUnitId: admob.appOpenAdUnitId || '',
        customAdUnits: admob.customAdUnits || [],
        adFrequency: admob.adFrequency || 4,
        reelsAdFrequency: admob.adFrequency || 4,
        testMode: Boolean(admob.testMode)
      },
      bankDetails: monetization.bankDetails,
      payouts: monetization.payouts,
      walletTransactions: monetization.walletTransactions || [],
      transactions: monetization.walletTransactions || [],
      data: monetization,
      monetization
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to get monetization data' });
  }
});

// Control / Toggle / Update Monetization for a user (Admin Only)
router.post([
  '/monetization/control/:identifier',
  '/monetization/toggle/:identifier',
  '/monetization/:identifier/toggle',
  '/user/:identifier/monetization',
  '/user/:identifier/monetize-toggle'
], authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { identifier } = req.params;
    if (db.isSelfTarget(req.user, identifier) || db.isSelfTarget(req.user, req.body)) {
      return res.status(403).json({ success: false, error: SELF_TARGET_ADMIN_ERROR });
    }
    const updatePayload: Record<string, any> = { ...req.body };
    if (req.body.isEnabled !== undefined || req.body.monetizationStatus !== undefined) {
      const isEnabled = req.body.isEnabled !== undefined
        ? Boolean(req.body.isEnabled)
        : req.body.monetizationStatus === 'active';
      updatePayload.isEnabled = isEnabled;
      updatePayload.monetizationStatus = req.body.monetizationStatus || (isEnabled ? 'active' : 'disabled');
    }
    const updated = db.updateUserMonetization(identifier, updatePayload, req.user);
    return res.json({
      success: true,
      message: `Monetization for ${identifier} is now ${updated.isEnabled ? 'ENABLED (ACTIVE)' : 'DISABLED (AdMob-Only / Owner Earns 100%)'}`,
      isEnabled: updated.isEnabled,
      monetizationStatus: updated.monetizationStatus,
      data: updated
    });
  } catch (err: any) {
    return res.status(Number(err?.statusCode) || 500).json({ success: false, error: err.message || 'Failed to update monetization' });
  }
});

// Add / sync Masti Video App earnings directly into a specific creator's Total Earnings by User ID (Admin Only)
router.post(['/monetization/earn', '/monetization/:identifier/earn'], authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const canDelegate = canAdminDelegate(req);
    const rawIdentifier = String(
      req.params.identifier ||
      req.body?.targetUserId ||
      req.body?.userId ||
      req.body?.uid ||
      req.body?.firebaseUid ||
      req.body?.userEmail ||
      req.body?.email ||
      (canDelegate ? req.headers['x-user-id'] : '') ||
      ''
    ).trim();
    if (!rawIdentifier) {
      return res.status(400).json({ success: false, error: 'A target creator is required.' });
    }
    if (db.isSelfTarget(req.user, rawIdentifier) || db.isSelfTarget(req.user, req.body)) {
      return res.status(403).json({ success: false, error: SELF_TARGET_ADMIN_ERROR });
    }
    const targetUser = db.findUserByIdentifier(rawIdentifier);
    if (!targetUser) {
      return res.status(404).json({ success: false, error: 'Target creator not found.' });
    }
    if (db.isSelfTarget(req.user, targetUser)) {
      return res.status(403).json({ success: false, error: SELF_TARGET_ADMIN_ERROR });
    }
    const targetId = targetUser.id;

    const amount = Number(req.body?.amount ?? req.body?.earnedAmount ?? req.body?.earnings ?? req.body?.adRevenue ?? 0);
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ success: false, error: 'Valid earning amount (> 0) is required' });
    }

    const result = db.creditUserEarnings(targetId, amount, {
      respectMonetizationStatus: req.body?.ignoreDisabled === true && req.user!.role === 'admin' ? false : true,
      userName: req.body?.userName || req.body?.name,
      email: req.body?.email || req.body?.userEmail,
      firebaseUid: req.body?.firebaseUid || req.body?.uid,
      actingAdmin: req.user,
    });

    return res.json({
      success: true,
      userId: result.monetization.userId,
      credited: result.credited,
      totalEarnings: result.totalEarnings,
      isEnabled: result.monetization.isEnabled,
      data: result.monetization,
      monetization: result.monetization,
    });
  } catch (err: any) {
    return res.status(Number(err?.statusCode) || 500).json({ success: false, error: err.message || 'Failed to credit earnings' });
  }
});

// Request withdrawal / payout (Strictly self for non-admin; Admin may specify target creator)
router.post('/monetization/payout', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const {
      userId: rawUserId,
      email,
      amount,
      method,
      accountInfo,
      accountHolderName,
      bankName,
      accountNumber,
      ifsc,
      upiId,
      userName,
      mastiUserName,
      userAvatar,
      avatarUrl,
      dp,
      panNumber: rawPanNumber,
      panCardNumber,
      panCard,
      pan,
      panHolderName,
      panName
    } = req.body;
    const canAdminOverride = req.user!.role === 'admin';
    const targetUserId = canAdminOverride
      ? ((rawUserId && rawUserId !== 'usr_anonymous')
          ? resolveCanonicalUserId(rawUserId)
          : (email && String(email).includes('@'))
          ? resolveCanonicalUserId(email)
          : req.user!.id)
      : req.user!.id;

    if (!targetUserId || targetUserId === 'usr_anonymous') {
      return res.status(400).json({ success: false, error: 'User identification is required' });
    }

    if (!amount || Number(amount) <= 0) {
      return res.status(400).json({ success: false, error: 'Payout amount must be greater than 0' });
    }

    const cleanMethod = (method === 'bank' || method === 'bank_transfer') ? 'bank_transfer' : 'upi';

    // Must have at least accountInfo or accountNumber or upiId
    if (!accountInfo && !accountNumber && !upiId) {
      return res.status(400).json({
        success: false,
        error: cleanMethod === 'bank_transfer'
          ? 'Bank Account Number aur IFSC code avashyak hain.'
          : 'UPI ID avashyak hai.'
      });
    }

    const rawPan = rawPanNumber ?? panCardNumber ?? panCard ?? pan ?? '';
    const cleanPan = String(rawPan).trim().toUpperCase().replace(/\s+/g, '');
    if (cleanPan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(cleanPan)) {
      return res.status(400).json({
        success: false,
        error: 'Valid 10-character PAN Card Number dalein (e.g. ABCDE1234F).'
      });
    }
    const cleanPanHolderName = String(panHolderName ?? panName ?? '').trim();
    const cleanMastiName = String(userName ?? mastiUserName ?? '').trim();
    const cleanMastiAvatar = String(userAvatar ?? avatarUrl ?? dp ?? '').trim();

    const cleanAccountInfo = typeof accountInfo === 'object' ? JSON.stringify(accountInfo) : String(accountInfo || '');

    const payout = db.requestPayout(
      targetUserId,
      Number(amount),
      cleanMethod as any,
      cleanAccountInfo,
      {
        accountHolderName: accountHolderName ? String(accountHolderName).trim() : undefined,
        bankName: bankName ? String(bankName).trim() : undefined,
        accountNumber: accountNumber ? String(accountNumber).trim() : undefined,
        ifsc: ifsc ? String(ifsc).trim().toUpperCase() : undefined,
        upiId: upiId ? String(upiId).trim() : undefined,
        panNumber: cleanPan || undefined,
        panHolderName: cleanPanHolderName || undefined,
        userName: cleanMastiName || undefined,
        userAvatar: cleanMastiAvatar || undefined,
      }
    );
    const updatedMonetization = db.getMonetizationData(targetUserId);
    return res.status(201).json({
      success: true,
      message: `Withdrawal of ₹${Number(amount).toFixed(2)} processed successfully via ${cleanMethod === 'bank_transfer' ? 'BANK TRANSFER' : 'UPI'}!`,
      walletBalance: updatedMonetization.walletBalance,
      totalEarnings: updatedMonetization.totalEarnings,
      payout,
      data: payout,
      monetization: updatedMonetization
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to process payout' });
  }
});

// Record video view & monetize (+ optional watch duration/completion/skip telemetry)
router.post('/view/start', authenticate, (req: AuthenticatedRequest, res: Response) => {
  const mediaId = String(req.body?.mediaId || req.body?.videoId || '').trim();
  if (!mediaId) return res.status(400).json({ success: false, error: 'mediaId is required' });
  if (!req.user) return res.status(401).json({ success: false, error: 'Authentication required.' });
  const media = db.getMediaById(mediaId);
  if (!media) return res.status(404).json({ success: false, error: 'Media item not found' });
  if (!canAccessMedia(media, req.user)) {
    return res.status(403).json({ success: false, error: 'Access denied: Private media item' });
  }
  const watchSessionId = db.startVerifiedWatchSession(mediaId, req.user.id);
  return res.json({ success: true, watchSessionId });
});

router.post('/view/complete', authenticate, (req: AuthenticatedRequest, res: Response) => {
  const mediaId = String(req.body?.mediaId || req.body?.videoId || '').trim();
  const watchSessionId = typeof req.body?.watchSessionId === 'string' ? req.body.watchSessionId : '';
  if (!mediaId || !req.user) return res.status(400).json({ success: false, error: 'A valid watch session is required.' });
  const media = db.getMediaById(mediaId);
  if (!media) return res.status(404).json({ success: false, error: 'Media item not found' });
  if (!canAccessMedia(media, req.user)) {
    return res.status(403).json({ success: false, error: 'Access denied: Private media item' });
  }
  const result = db.completeVerifiedWatchSession(mediaId, req.user.id, watchSessionId);
  return res.status(result.reason === 'too_soon' ? 202 : 200).json({
    success: true,
    counted: result.counted,
  });
});

router.post('/view', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const mediaId = req.body.mediaId || req.body.videoId || req.query.mediaId || req.query.videoId;
    const viewerId = canAdminDelegate(req)
      ? (req.body.viewerId || req.body.userId || req.headers['x-user-id'] || req.user?.id)
      : req.user!.id;
    if (!mediaId) {
      return res.status(400).json({ success: false, error: 'mediaId is required' });
    }
    const media = db.getMediaById(mediaId);
    if (!media) {
      return res.status(404).json({ success: false, error: 'Media item not found' });
    }
    if (!canAccessMedia(media, req.user)) {
      return res.status(403).json({ success: false, error: 'Access denied: Private media item' });
    }

    const telemetry = extractWatchTelemetry(req.body);
    const result = db.recordMediaView(mediaId, viewerId, telemetry);
    return res.json({
      success: true,
      viewsCount: result.viewsCount,
      views: result.viewsCount,
      earningsEarned: result.earningsEarned,
      totalEarnings: result.totalEarnings,
      data: result
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to record view' });
  }
});

// Record watch completion / replay / skip telemetry without double-incrementing view count
router.post('/watch', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const mediaId = req.body.mediaId || req.body.videoId || req.query.mediaId || req.query.videoId;
    const viewerId = canAdminDelegate(req)
      ? (req.body.viewerId || req.body.userId || req.headers['x-user-id'] || req.user?.id)
      : req.user?.id;
    if (!mediaId) {
      return res.status(400).json({ success: false, error: 'mediaId is required' });
    }
    const media = db.getMediaById(mediaId);
    if (!media) {
      return res.status(404).json({ success: false, error: 'Video not found' });
    }
    if (media.visibility === 'private' && !req.user) {
      return res.status(401).json({ success: false, error: 'Authentication required: Private video' });
    }
    if (!canAccessMedia(media, req.user)) {
      return res.status(403).json({ success: false, error: 'Access denied: Private video' });
    }
    const telemetry = extractWatchTelemetry(req.body);
    const result = db.recordWatchTelemetry(mediaId, viewerId, telemetry);
    if (!result.success) {
      return res.status(404).json({ success: false, error: 'Video not found' });
    }
    return res.json({
      success: true,
      mediaId: result.mediaId,
      completionRate: result.completionRate,
      skipped: result.skipped,
      data: result,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to record watch telemetry' });
  }
});

// Inspect learned TikTok recommendation interests for a user
router.get(['/interests', '/interests/:identifier'], authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const requestedId = req.params.identifier;
    const targetId = canAdminDelegate(req)
      ? (requestedId || (req.query.userId as string) || (req.headers['x-user-id'] as string) || req.user!.id)
      : req.user!.id;
    const summary = db.getUserInterestSummary(targetId);
    return res.json({ success: true, userId: targetId, ...summary, data: summary });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to compute interests' });
  }
});

// Log, initiate or start a video or audio call with WebRTC support
router.post(['/call', '/calls'], authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { receiverId, receiverName, callType } = req.body;
    const { userId: callerId, userName: callerName } = getRequester(req);
    if (!receiverId || !callType) {
      return res.status(400).json({ success: false, error: 'receiverId and callType (video/audio) are required' });
    }
    const call = db.initiateCall(callerId, callerName, receiverId, receiverName || 'User', callType);
    return res.status(201).json({
      success: true,
      message: `${callType} call initiated and notification sent successfully`,
      call,
      data: call
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to log call' });
  }
});

// Send WebRTC Signaling payload (SDP Offer, SDP Answer, ICE Candidate)
router.post(['/call/signal', '/calls/signal'], authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { senderId, receiverId, type, payload } = req.body;
    const effectiveSender = req.user!.role === 'admin' ? (senderId || req.user!.id) : req.user!.id;
    if (!receiverId || !type || !payload) {
      return res.status(400).json({ success: false, error: 'receiverId, type, and payload are required' });
    }
    const signal = db.addCallSignal(effectiveSender, receiverId, type, payload);
    return res.json({
      success: true,
      message: 'Signaling message sent successfully',
      signal,
      data: signal
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Receive pending WebRTC signals for a user (Long-polling / Polling method)
router.get(['/call/signals/:receiverId', '/call/signals', '/calls/signals/:receiverId', '/calls/signals'], authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const requested = req.params.receiverId || (req.query.receiverId as string) || (req.query.my_email as string) || (req.query.email as string);
    const receiverId = requested ? resolveCanonicalUserId(requested) : req.user!.id;
    if (req.user!.role !== 'admin' && receiverId !== req.user!.id) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    const signals = db.getCallSignals(receiverId);
    return res.json({
      success: true,
      count: signals.length,
      signals,
      data: signals
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// Update Call status (e.g. connected, ended) — strictly restricted to call participants or Admin
router.post(['/call/status', '/calls/status'], authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { callId, status } = req.body;
    if (!callId || !status) {
      return res.status(400).json({ success: false, error: 'callId and status are required' });
    }
    if (status !== 'connected' && status !== 'ended') {
      return res.status(400).json({ success: false, error: 'Status must be connected or ended' });
    }
    const call = db.getCallById(String(callId));
    if (!call) {
      return res.status(404).json({ success: false, error: 'Call record not found' });
    }
    const requesterId = resolveCanonicalUserId(req.user!.id);
    const isParticipant =
      resolveCanonicalUserId(call.callerId) === requesterId ||
      resolveCanonicalUserId(call.receiverId) === requesterId;
    if (req.user!.role !== 'admin' && !isParticipant) {
      return res.status(403).json({ success: false, error: 'Access denied: Only call participants or admin can update call status' });
    }
    const updated = db.updateCallStatus(String(callId), status);
    return res.json({
      success: true,
      message: `Call status updated to ${status}`,
      data: updated
    });
  } catch (err: any) {
    const status = Number(err?.statusCode) || 500;
    return res.status(status).json({ success: false, error: err.message });
  }
});

// ---------------- SUPPORT & HELP TICKETS ENDPOINTS ---------------- //

// Submit a help/support ticket from user
router.post('/support/ticket', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { subject, message, userName, userEmail } = req.body;
    const { userId, userName: reqUserName } = getRequester(req);
    if (!subject || !message) {
      return res.status(400).json({ success: false, error: 'subject and message are required' });
    }
    const ticket = db.createSupportTicket({
      userId,
      userName: req.user!.role === 'admin' ? (userName || reqUserName || 'User') : req.user!.name,
      userEmail: req.user!.role === 'admin' ? userEmail : req.user!.email,
      subject,
      message
    });
    return res.status(201).json({
      success: true,
      message: 'Support ticket submitted and saved successfully. Admin will review and reply soon.',
      data: ticket
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to submit support ticket' });
  }
});

// Get support tickets (Admin sees all; regular user sees only their own)
router.get('/support/tickets', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const allTickets = db.getSupportTickets();
    const tickets = req.user!.role === 'admin'
      ? allTickets
      : allTickets.filter((t: any) => t.userId === req.user!.id || t.userEmail === req.user!.email);
    return res.json({
      success: true,
      count: tickets.length,
      data: tickets
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to get support tickets' });
  }
});

// Admin resolve / reply to support ticket
router.post('/support/resolve/:ticketId', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { ticketId } = req.params;
    const { adminReply } = req.body;
    if (!adminReply) {
      return res.status(400).json({ success: false, error: 'adminReply is required' });
    }
    const updated = db.resolveSupportTicket(ticketId, adminReply);
    if (!updated) {
      return res.status(404).json({ success: false, error: 'Support ticket not found' });
    }
    return res.json({
      success: true,
      message: 'Support ticket resolved and reply sent to user successfully',
      data: updated
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to resolve support ticket' });
  }
});

export default router;
