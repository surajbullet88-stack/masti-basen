// @ts-nocheck
import { Router, Request, Response } from '../shims/express';
import multer from '../shims/multer';
import path from 'pathe';
import fs from '../shims/fs';
import { v4 as uuidv4 } from 'uuid';
import { db, SELF_TARGET_ADMIN_ERROR } from '../db';
import { AuthenticatedRequest, authenticate, optionalAuth, requireAdmin, getTrustedBaseUrl, normalizeMediaBaseUrl, signUploadUrlPath } from '../middleware/auth';
import {
  buildQualityOptions,
  buildAdaptiveStreamMeta,
  extractVideoMetadata,
  REAL_QUALITY_LEVELS,
  verifyAndSaveQualityMp4,
  saveHlsVariantAssets
} from '../services/videoQuality';
import { validateRemoteMediaUrl, validateSafeAssetUrl } from '../services/urlSafety';
import {
  MAX_UPLOAD_FILE_BYTES,
  MAX_UPLOAD_FILES,
  MAX_HLS_PLAYLIST_BYTES,
  MAX_HLS_SEGMENT_BYTES,
  MAX_HLS_SEGMENTS_COUNT,
  MAX_HLS_TOTAL_BYTES,
  sanitizeFolderName,
  sanitizeUploadFilename,
  validateUploadFile
} from '../services/uploadSafety';
import { updateOwnProfile } from '../services/profileSync';
import type { FeedMode, WatchTelemetryInput } from '../services/recommendation';

const canAccessMedia = (media: any, user?: any): boolean => {
  if (!media) return false;
  if (media.visibility !== 'private') return true;
  return Boolean(user && (user.role === 'admin' || media.userId === user.id));
};

const signItemUrl = (rawUrl: string | undefined, isPrivate: boolean, baseUrl: string, tokenVersion = 1, mediaId = ''): string => {
  if (!rawUrl) return '';
  let target = normalizeMediaBaseUrl(rawUrl, '');
  if (isPrivate && target.includes('/uploads/')) {
    target = signUploadUrlPath(target, true, 3600, tokenVersion, mediaId);
  }
  return target.startsWith('/') && baseUrl ? `${baseUrl}${target}` : target;
};

const parseFeedMode = (raw?: unknown): FeedMode => {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'following') return 'following';
  if (val === 'latest' || val === 'recent' || val === 'chronological') return 'latest';
  return 'for_you';
};

const extractWatchTelemetry = (body: any): WatchTelemetryInput => {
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

const router = Router();
const UPLOADS_DIR = path.resolve('/tmp', 'mastibase-uploads');

if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

// Multer storage configuration for video files and thumbnails
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '.mp4';
    cb(null, sanitizeUploadFilename(file.originalname, 'mv', ext));
  }
});

const fileFilter = (_req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  const checked = validateUploadFile(file, 'media');
  if (checked.ok) {
    cb(null, true);
  } else {
    const err: any = new Error(checked.error);
    err.statusCode = 400;
    cb(err);
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: MAX_UPLOAD_FILE_BYTES,
    files: MAX_UPLOAD_FILES
  }
});

const getBaseUrl = (req: any) => getTrustedBaseUrl(req);

const canAdminDelegate = (req: AuthenticatedRequest) =>
  req.user?.role === 'admin' && req.authMethod === 'apiKey';

const getActingUser = (req: AuthenticatedRequest) => {
  if (canAdminDelegate(req)) {
    const suppliedActor = (
      req.body?.userId ||
      req.body?.senderId ||
      req.body?.uid ||
      req.body?.firebaseUid ||
      req.body?.userEmail ||
      req.body?.email ||
      req.query?.userId ||
      req.query?.userEmail ||
      req.query?.email ||
      req.headers['x-user-id'] ||
      req.headers['x-user-email'] ||
      req.body?.gmailAddress ||
      req.body?.gmail
    ) as string | undefined;

    if (suppliedActor || req.body?.userEmail || req.body?.email || req.headers['x-user-email']) {
      const emailCandidate =
        req.body?.userEmail ||
        req.body?.email ||
        (req.headers['x-user-email'] as string | undefined) ||
        (suppliedActor && suppliedActor.includes('@') ? suppliedActor : undefined) ||
        req.body?.gmailAddress ||
        req.body?.gmail;
      const existingById = suppliedActor ? db.findUserByIdentifier(String(suppliedActor)) : undefined;
      const ensured = existingById || db.resolveOrSyncActor({
        userId: suppliedActor,
        firebaseUid: (req.body?.firebaseUid || req.body?.uid) as string | undefined,
        userName: req.body?.userName || req.body?.originalName || req.body?.accountHolderName || req.body?.name || (req.headers['x-user-name'] as string),
        userAvatar: req.body?.userAvatar || req.body?.avatarUrl,
        email: emailCandidate
      });
      if (ensured && (ensured.role !== 'admin' || ensured.id === req.user!.id)) {
        return ensured;
      }
    }
  }
  return req.user!;
};

// ==========================================
// 1. VIDEO FEED & UPLOADS
// ==========================================

// GET /api/videos/feed & /api/videos/for-you - Personalized TikTok-style feed for Masti Video app
const handleGetVideoFeed = (req: AuthenticatedRequest, res: Response) => {
  try {
    const page = parseInt(req.query.page as string, 10) || 1;
    const limitQuery = req.query.limit ? parseInt(req.query.limit as string, 10) : 0; // 0 = unlimited
    const mode = parseFeedMode(req.query.mode || req.query.feedType || req.query.tab);
    const currentUserId = canAdminDelegate(req)
      ? ((req.query.userId as string) || (req.headers['x-user-id'] as string) || req.user?.id)
      : req.user?.id;
    const baseUrl = getBaseUrl(req);

    const feed = db.getVideoFeed(currentUserId, limitQuery, page, baseUrl, mode);
    const admob = db.getAdMobConfig();
    if (req.user && typeof (req as any)._sweepPendingAutoQuality === 'function') {
      (req as any)._sweepPendingAutoQuality();
    }

    return res.status(200).json({
      success: true,
      mode,
      personalized: Boolean(currentUserId),
      page,
      limit: limitQuery || 'unlimited',
      count: feed.length,
      data: feed,
      feed: feed,
      videos: feed,
      admob
    });
  } catch (err: any) {
    console.error('Error fetching video feed:', err);
    return res.status(500).json({ success: false, error: err.message || 'Failed to fetch video feed' });
  }
};

router.get('/feed', optionalAuth, handleGetVideoFeed);
router.get('/for-you', optionalAuth, handleGetVideoFeed);

// GET /api/videos/admob - Get Google AdMob config for Masti Video App
router.get('/admob', (_req: Request, res: Response) => {
  try {
    const admob = db.getAdMobConfig();
    return res.status(200).json({
      success: true,
      data: admob,
      reelsAdFrequency: admob.adFrequency || 4
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to get AdMob config' });
  }
});

// POST /api/videos/admob - Update Google AdMob config from MastiBase (Admin Only)
router.post('/admob', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const updated = db.updateAdMobConfig(req.body || {});
    return res.status(200).json({
      success: true,
      message: 'Google AdMob settings updated successfully! Changes will reflect live in Masti Video App.',
      data: updated,
      reelsAdFrequency: updated.adFrequency || 4
    });
  } catch (err: any) {
    const status = Number(err?.statusCode) || 400;
    return res.status(status).json({ success: false, error: err.message || 'Failed to update AdMob config' });
  }
});

// POST /api/videos/upload - Upload video with Bearer Token (Firebase Auth / MastiBase Auth)
router.post('/upload', authenticate, upload.any(), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const rawFiles = (req.files as Express.Multer.File[]) || [];
    const singleFile = req.file as Express.Multer.File | undefined;
    const allFiles = singleFile ? [singleFile, ...rawFiles] : rawFiles;

    const rawVideoUrlLink = (req.body.videoUrl || req.body.url || req.body.videoLink) as string | undefined;
    if (allFiles.length === 0 && !rawVideoUrlLink) {
      return res.status(400).json({
        success: false,
        error: 'No video file or video URL provided. Please upload a valid video file or link.'
      });
    }

    if (req.body.visibility !== undefined && !['public', 'private', 'unlisted'].includes(String(req.body.visibility))) {
      return res.status(400).json({ success: false, error: 'Visibility must be public, private, or unlisted.' });
    }
    const visibility = (req.body.visibility as 'public' | 'private' | 'unlisted') || 'public';

    const user = getActingUser(req);
    const baseUrl = getBaseUrl(req);
    const defaultFolder = sanitizeFolderName(user.name, 'Videos');
    const targetFolder = sanitizeFolderName(req.body.folder, defaultFolder);

    if (allFiles.length === 0 && rawVideoUrlLink) {
      const checked = validateRemoteMediaUrl(rawVideoUrlLink);
      if (!checked.ok) {
        return res.status(400).json({ success: false, error: checked.error });
      }
      const title = (typeof req.body.title === 'string' && req.body.title.trim()) || checked.filename.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ') || 'Imported Video';
      const caption = (typeof req.body.caption === 'string' && req.body.caption.trim()) || (typeof req.body.description === 'string' ? req.body.description.trim() : '');
      const rawPosterInput = typeof req.body.posterUrl === 'string' && req.body.posterUrl.trim()
        ? req.body.posterUrl.trim()
        : (typeof req.body.thumbnailUrl === 'string' && req.body.thumbnailUrl.trim() ? req.body.thumbnailUrl.trim() : '');
      let posterUrl: string | undefined;
      if (rawPosterInput) {
        const checkedPoster = validateSafeAssetUrl(rawPosterInput);
        if (!checkedPoster.ok) {
          return res.status(400).json({ success: false, error: `Invalid posterUrl: ${checkedPoster.error}` });
        }
        posterUrl = checkedPoster.url;
      }

      const createdMedia = db.addMediaFile({
        userId: user.id,
        userEmail: user.email,
        userName: user.name,
        userAvatar: (user as any).avatarUrl,
        originalName: checked.filename,
        storedName: `external_${Date.now()}_${checked.filename}`,
        mediaType: 'video',
        mimeType: checked.mimeType,
        fileSize: Number(req.body.fileSize) || 1024000,
        fileUrl: checked.url,
        videoUrl: checked.url,
        posterUrl,
        thumbnailUrl: posterUrl || checked.url,
        title,
        caption,
        visibility,
        tags: ['mastivideo', 'short', 'url_import'],
        folder: targetFolder,
        isOriginal: false,
        viewsCount: 0,
        likesCount: 0,
        commentsCount: 0,
        sharesCount: 0,
        savesCount: 0
      });
      const adaptiveMeta = buildAdaptiveStreamMeta(createdMedia, baseUrl);
      return res.status(201).json({
        success: true,
        message: 'Video URL published to MastiBase successfully',
        data: { ...createdMedia, ...adaptiveMeta },
        fileUrl: checked.url
      });
    }
    const videoFile = allFiles.find(f => validateUploadFile(f, 'video').ok);
    if (!videoFile) {
      return res.status(400).json({ success: false, error: 'A valid video file is required.' });
    }
    const thumbFile = allFiles.find(f => f !== videoFile && validateUploadFile(f, 'image').ok);

    const title = req.body.title || req.body.name || path.basename(videoFile.originalname, path.extname(videoFile.originalname));
    const caption = req.body.caption || req.body.description || '';
    let duration = req.body.duration ? parseFloat(req.body.duration) : undefined;
    let width = req.body.width ? parseInt(req.body.width, 10) : undefined;
    let height = req.body.height ? parseInt(req.body.height, 10) : undefined;
    let sourceShortSide = width && height ? Math.min(width, height) : undefined;
    if (!width || !height || !duration) {
      const probed = await extractVideoMetadata((videoFile as any)._file);
      width = width || probed.width;
      height = height || probed.height;
      duration = duration || probed.duration;
      sourceShortSide = sourceShortSide || probed.sourceShortSide;
    }
    const commentsEnabled = req.body.commentsEnabled !== 'false' && req.body.commentsEnabled !== false;
    const duetEnabled = req.body.duetEnabled !== 'false' && req.body.duetEnabled !== false;

    // Extract hashtags (#tag) and mentions (@user) automatically from caption & title while preserving raw text
    const fullText = `${title} ${caption}`;
    const autoHashtags = (fullText.match(/#[a-zA-Z0-9_\u0900-\u097F]+/g) || []).map(t => t.replace('#', '').trim());
    const autoMentions = (fullText.match(/@[a-zA-Z0-9_.]+/g) || []).map(m => m.replace('@', '').trim());

    let parsedTags: string[] = ['mastivideo', 'short'];
    if (typeof req.body.tags === 'string') {
      parsedTags = req.body.tags.split(',').map((t: string) => t.trim().toLowerCase()).filter(Boolean);
    } else if (Array.isArray(req.body.tags)) {
      parsedTags = req.body.tags.map((t: any) => String(t).trim().toLowerCase()).filter(Boolean);
    }

    // Merge detected hashtags into tags list without duplicates
    for (const tag of autoHashtags) {
      const lower = tag.toLowerCase();
      if (!parsedTags.includes(lower)) {
        parsedTags.push(lower);
      }
    }

    let musicObj = undefined;
    if (req.body.music) {
      try {
        musicObj = typeof req.body.music === 'string' ? JSON.parse(req.body.music) : req.body.music;
      } catch {
        musicObj = { title: req.body.music, artist: user.name };
      }
    }
    if (musicObj?.url) {
      const checkedMusicUrl = validateSafeAssetUrl(String(musicObj.url));
      if (!checkedMusicUrl.ok) {
        return res.status(400).json({ success: false, error: `Invalid music URL: ${checkedMusicUrl.error}` });
      }
      musicObj = { ...musicObj, url: checkedMusicUrl.url };
    }

    const fileUrl = `${baseUrl}/uploads/${videoFile.filename}`;
    let posterUrl: string | undefined;
    if (thumbFile) {
      posterUrl = `${baseUrl}/uploads/${thumbFile.filename}`;
    } else if (req.body.posterUrl || req.body.thumbnailUrl) {
      const rawPoster = String(req.body.posterUrl || req.body.thumbnailUrl).trim();
      if (rawPoster) {
        const checkedPoster = validateSafeAssetUrl(rawPoster);
        if (!checkedPoster.ok) {
          return res.status(400).json({ success: false, error: `Invalid posterUrl: ${checkedPoster.error}` });
        }
        posterUrl = checkedPoster.url;
      }
    }

    const createdMedia = db.addMediaFile({
      userId: user.id,
      userEmail: user.email,
      userName: user.name,
      userAvatar: (user as any).avatarUrl,
      originalName: videoFile.originalname,
      storedName: videoFile.filename,
      mediaType: 'video',
      mimeType: videoFile.mimetype || 'video/mp4',
      fileSize: videoFile.size,
      fileUrl,
      videoUrl: fileUrl,
      thumbnailUrl: posterUrl || fileUrl,
      posterUrl,
      title,
      caption,
      duration,
      width,
      height,
      sourceShortSide,
      qualityFiles: {},
      qualityStatus: 'pending',
      visibility,
      commentsEnabled,
      duetEnabled,
      music: musicObj,
      tags: parsedTags,
      folder: targetFolder,
      isOriginal:
        req.body.isOriginal !== 'false' &&
        req.body.isOriginal !== false &&
        req.body.isRepost !== 'true' &&
        req.body.isRepost !== true &&
        !req.body.repostedFromId,
      isRepost: req.body.isRepost === 'true' || req.body.isRepost === true,
      repostedFromId: req.body.repostedFromId ? String(req.body.repostedFromId) : undefined,
      viewsCount: 0,
      likesCount: 0,
      commentsCount: 0,
      sharesCount: 0,
      savesCount: 0
    });

    if (typeof (req as any)._scheduleAutoQuality === 'function') {
      (req as any)._scheduleAutoQuality(createdMedia.id);
    }

    const { qualities, qualityUrls } = buildQualityOptions(createdMedia.id, baseUrl, createdMedia.width, createdMedia.height, createdMedia.qualityFiles, createdMedia.hlsFiles);
    const adaptiveMeta = buildAdaptiveStreamMeta(createdMedia, baseUrl);

    return res.status(201).json({
      success: true,
      message: 'Video uploaded and published to MastiBase successfully',
      data: {
        id: createdMedia.id,
        videoId: createdMedia.id,
        userId: user.id,
        title: createdMedia.title,
        caption: createdMedia.caption,
        videoUrl: createdMedia.fileUrl,
        thumbnailUrl: createdMedia.thumbnailUrl,
        posterUrl: createdMedia.posterUrl,
        duration: createdMedia.duration,
        width: createdMedia.width,
        height: createdMedia.height,
        sourceShortSide: createdMedia.sourceShortSide,
        qualityStatus: createdMedia.qualityStatus,
        qualities,
        qualityUrls,
        ...adaptiveMeta,
        createdAt: createdMedia.createdAt,
        visibility: createdMedia.visibility,
        owner: {
          id: user.id,
          firebaseUid: user.firebaseUid,
          name: user.name,
          username: user.username,
          avatarUrl: (user as any).avatarUrl
        }
      }
    });
  } catch (err: any) {
    console.error('Video upload error:', err);
    return res.status(500).json({ success: false, error: err.message || 'Server error during video upload' });
  }
});

// GET /api/videos - List all videos
router.get('/', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const filter: any = { mediaType: 'video' };
    if (req.user && req.query.userId) filter.userId = req.query.userId as string;
    if (req.query.search) filter.search = req.query.search as string;

    const items = db.getAllMedia(filter).filter(item =>
      item.visibility !== 'private' ||
      req.user?.role === 'admin' ||
      (req.user && item.userId === req.user.id)
    );
    if (req.user && typeof (req as any)._sweepPendingAutoQuality === 'function') {
      (req as any)._sweepPendingAutoQuality();
    }
    const baseUrl = getBaseUrl(req);

    const enriched = items.map(item => {
      const { qualities, qualityUrls } = buildQualityOptions(item.id, baseUrl, item.width, item.height, item.qualityFiles, item.hlsFiles);
      const adaptiveMeta = buildAdaptiveStreamMeta(item, baseUrl);
      const counts = db.getMediaEngagementCounts(item.id);
      const isPrivate = item.visibility === 'private';
      const tokenVersion = Math.max(1, Number((item as any).tokenVersion) || 1);
      const canSeePrivateMeta = Boolean(req.user && (req.user.role === 'admin' || item.userId === req.user.id));
      const signedFileUrl = signItemUrl(item.fileUrl, isPrivate, baseUrl, tokenVersion, item.id);
      const signedPosterUrl = item.posterUrl ? signItemUrl(item.posterUrl, isPrivate, baseUrl, tokenVersion, item.id) : undefined;
      const { userEmail: _ue, storedName: _sn, ...publicItem } = item as any;
      return {
        ...(canSeePrivateMeta ? item : publicItem),
        ...counts,
        url: signedFileUrl,
        fileUrl: signedFileUrl,
        videoUrl: signedFileUrl,
        posterUrl: signedPosterUrl,
        thumbnailUrl: signedPosterUrl || signedFileUrl,
        qualities,
        qualityUrls,
        ...adaptiveMeta,
      };
    });

    return res.json({ success: true, count: enriched.length, data: enriched });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/videos/:id - Single video details
router.get('/:id', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const video = db.getMediaById(req.params.id);
    if (!video) {
      return res.status(404).json({ success: false, error: 'Video not found' });
    }
    if (video.visibility === 'private' && !req.user) {
      return res.status(401).json({ success: false, error: 'Authentication required: Private video' });
    }
    if (video.visibility === 'private' && req.user?.role !== 'admin' && video.userId !== req.user?.id) {
      return res.status(403).json({ success: false, error: 'Access denied: Private video' });
    }

    const creator = db.findUserByIdentifier(video.userId) || db.findUserByEmail(video.userEmail || '');
    const counts = db.getMediaEngagementCounts(video.id);
    const baseUrl = getBaseUrl(req);
    const { qualities, qualityUrls } = buildQualityOptions(video.id, baseUrl, video.width, video.height, video.qualityFiles, video.hlsFiles);
    const adaptiveMeta = buildAdaptiveStreamMeta(video, baseUrl);
    const isPrivate = video.visibility === 'private';
    const tokenVersion = Math.max(1, Number((video as any).tokenVersion) || 1);
    const canSeePrivateMeta = Boolean(req.user && (req.user.role === 'admin' || video.userId === req.user.id));
    const signedVideoUrl = signItemUrl(video.fileUrl, isPrivate, baseUrl, tokenVersion, video.id);
    const signedPosterUrl = video.posterUrl ? signItemUrl(video.posterUrl, isPrivate, baseUrl, tokenVersion, video.id) : undefined;
    const { userEmail: _ue, storedName: _sn, ...publicVideo } = video as any;

    return res.json({
      success: true,
      data: {
        ...(canSeePrivateMeta ? video : publicVideo),
        ...counts,
        url: signedVideoUrl,
        fileUrl: signedVideoUrl,
        videoUrl: signedVideoUrl,
        posterUrl: signedPosterUrl,
        thumbnailUrl: signedPosterUrl || signedVideoUrl,
        qualities,
        qualityUrls,
        ...adaptiveMeta,
        profile: {
          id: creator?.id || video.userId,
          name: creator?.name || video.userName,
          username: creator?.username,
          avatarUrl: (creator as any)?.avatarUrl || video.userAvatar || '',
          bio: (creator as any)?.bio || '',
          socialLinks: (creator as any)?.socialLinks || {},
          followersCount: creator?.followersCount || db.getFollowers(creator?.id || video.userId).length,
          followingCount: creator?.followingCount || db.getFollowing(creator?.id || video.userId).length,
          isVerified: Boolean(creator?.isVerified)
        }
      }
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/videos/:id/quality/:quality - Save verified MP4 resolution variant (260p..1080p)
router.post('/:id/quality/:quality', authenticate, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const item = db.getMediaById(req.params.id);
    if (!item || item.mediaType !== 'video') {
      return res.status(404).json({ success: false, error: 'Video not found' });
    }
    const isAdmin = req.user?.role === 'admin';
    if (!req.user || (!isAdmin && item.userId !== req.user.id)) {
      return res.status(403).json({ success: false, error: 'Not allowed' });
    }
    const quality = req.params.quality;
    if (!(REAL_QUALITY_LEVELS as readonly string[]).includes(quality)) {
      return res.status(400).json({ success: false, error: 'Invalid quality' });
    }
    const fd: FormData | undefined = (req as any)._formData;
    let file: File | undefined;
    fd?.forEach((v) => { if (!file && typeof v !== 'string') file = v as File; });

    const saved = await verifyAndSaveQualityMp4(item, quality, file, (req as any)._saveUpload);
    if (!saved.ok) {
      return res.status(saved.status).json({ success: false, error: saved.error });
    }

    const updated = db.updateMediaFile(item.id, {
      qualityFiles: { ...(item.qualityFiles || {}), [quality]: saved.storedName },
      qualitySizes: { ...(item.qualitySizes || {}), [quality]: saved.size }
    } as any);
    const baseUrl = getBaseUrl(req);
    const { qualities, qualityUrls } = buildQualityOptions(updated.id, baseUrl, updated.width, updated.height, updated.qualityFiles);
    return res.json({ success: true, data: { ...updated, qualities, qualityUrls } });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to save quality' });
  }
});

// POST /api/videos/:id/quality-status - Mark quality generation ready or failed
router.post('/:id/quality-status', authenticate, (req: AuthenticatedRequest, res: Response) => {
  const item = db.getMediaById(req.params.id);
  if (!item) return res.status(404).json({ success: false, error: 'Video not found' });
  const isAdmin = req.user?.role === 'admin';
  if (!req.user || (!isAdmin && item.userId !== req.user.id)) {
    return res.status(403).json({ success: false, error: 'Not allowed' });
  }
  const status = req.body?.status === 'failed' ? 'failed' : 'ready';
  const updated = db.updateMediaFile(item.id, {
    qualityStatus: status,
    sourceShortSide: Number(req.body?.sourceShortSide) || undefined
  } as any);
  const baseUrl = getBaseUrl(req);
  const { qualities, qualityUrls } = buildQualityOptions(updated.id, baseUrl, updated.width, updated.height, updated.qualityFiles, updated.hlsFiles);
  return res.json({ success: true, data: { ...updated, qualities, qualityUrls, ...buildAdaptiveStreamMeta(updated, baseUrl) } });
});

// POST /api/videos/:id/hls/:quality - Save HLS playlist & segments for a video quality variant
router.post('/:id/hls/:quality', authenticate, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const item = db.getMediaById(req.params.id);
    if (!item || item.mediaType !== 'video') {
      return res.status(404).json({ success: false, error: 'Video not found' });
    }
    const isAdmin = req.user?.role === 'admin';
    if (!req.user || (!isAdmin && item.userId !== req.user.id)) {
      return res.status(403).json({ success: false, error: 'Not allowed' });
    }
    const quality = req.params.quality;
    if (quality !== 'original' && !(REAL_QUALITY_LEVELS as readonly string[]).includes(quality)) {
      return res.status(400).json({ success: false, error: 'Invalid quality' });
    }
    const fd: FormData | undefined = (req as any)._formData;
    let playlistText = typeof req.body?.playlist === 'string' ? req.body.playlist : '';
    if (playlistText && Buffer.byteLength(playlistText, 'utf-8') > MAX_HLS_PLAYLIST_BYTES) {
      return res.status(413).json({ success: false, error: 'HLS playlist exceeds maximum allowed size' });
    }
    const segmentFiles: Array<{ filename: string; bytes: Uint8Array }> = [];

    if (fd) {
      let segmentCount = 0;
      let totalBytes = playlistText ? Buffer.byteLength(playlistText, 'utf-8') : 0;
      for (const [field, value] of fd.entries()) {
        if (typeof value === 'string') {
          if (field === 'playlist' && !playlistText) {
            if (Buffer.byteLength(value, 'utf-8') > MAX_HLS_PLAYLIST_BYTES) {
              return res.status(413).json({ success: false, error: 'HLS playlist exceeds maximum allowed size' });
            }
            totalBytes += Buffer.byteLength(value, 'utf-8');
            if (totalBytes > MAX_HLS_TOTAL_BYTES) {
              return res.status(413).json({ success: false, error: 'Total HLS upload exceeds maximum allowed size' });
            }
            playlistText = value;
          }
          continue;
        }
        const f = value as File;
        const fname = path.posix.basename(f.name || field);
        const isPlaylist = fname.endsWith('.m3u8') || field === 'playlist';
        if (isPlaylist) {
          if (f.size > MAX_HLS_PLAYLIST_BYTES) {
            return res.status(413).json({ success: false, error: 'HLS playlist exceeds maximum allowed size' });
          }
          const bytes = new Uint8Array(await f.arrayBuffer());
          if (bytes.byteLength > MAX_HLS_PLAYLIST_BYTES) {
            return res.status(413).json({ success: false, error: 'HLS playlist exceeds maximum allowed size' });
          }
          totalBytes += bytes.byteLength;
          if (totalBytes > MAX_HLS_TOTAL_BYTES) {
            return res.status(413).json({ success: false, error: 'Total HLS upload exceeds maximum allowed size' });
          }
          if (!playlistText) playlistText = new TextDecoder().decode(bytes);
        } else {
          segmentCount += 1;
          if (segmentCount > MAX_HLS_SEGMENTS_COUNT) {
            return res.status(400).json({ success: false, error: `Too many HLS segments (max ${MAX_HLS_SEGMENTS_COUNT})` });
          }
          if (f.size > MAX_HLS_SEGMENT_BYTES) {
            return res.status(413).json({ success: false, error: `HLS segment "${fname}" exceeds maximum allowed size` });
          }
          if (totalBytes + f.size > MAX_HLS_TOTAL_BYTES) {
            return res.status(413).json({ success: false, error: 'Total HLS upload exceeds maximum allowed size' });
          }
          const bytes = new Uint8Array(await f.arrayBuffer());
          if (bytes.byteLength > MAX_HLS_SEGMENT_BYTES) {
            return res.status(413).json({ success: false, error: `HLS segment "${fname}" exceeds maximum allowed size` });
          }
          totalBytes += bytes.byteLength;
          if (totalBytes > MAX_HLS_TOTAL_BYTES) {
            return res.status(413).json({ success: false, error: 'Total HLS upload exceeds maximum allowed size' });
          }
          segmentFiles.push({ filename: fname, bytes });
        }
      }
    }

    const saved = await saveHlsVariantAssets(
      item,
      quality,
      playlistText,
      segmentFiles,
      (req as any)._saveUploadBuffer,
      {
        bandwidth: req.body?.bandwidth ? Number(req.body.bandwidth) : undefined,
        duration: req.body?.duration ? Number(req.body.duration) : undefined,
      }
    );
    if (!saved.ok) {
      return res.status(saved.status).json({ success: false, error: saved.error });
    }

    const latest = db.getMediaById(item.id) || item;
    const updated = db.updateMediaFile(item.id, {
      hlsFiles: { ...(latest.hlsFiles || {}), [quality]: saved.hlsEntry },
      hlsStatus: 'ready',
    } as any);
    const baseUrl = getBaseUrl(req);
    const { qualities, qualityUrls } = buildQualityOptions(updated.id, baseUrl, updated.width, updated.height, updated.qualityFiles, updated.hlsFiles);
    return res.json({ success: true, data: { ...updated, qualities, qualityUrls, ...buildAdaptiveStreamMeta(updated, baseUrl) } });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to save HLS variant' });
  }
});

// PUT /api/videos/:id - Update video details (Title, Caption, Hashtags, Soundtrack)
router.put('/:id', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const video = db.getMediaById(req.params.id);
    if (!video) {
      return res.status(404).json({ success: false, error: 'Video not found' });
    }

    if (req.user!.role !== 'admin' && video.userId !== req.user!.id) {
      return res.status(403).json({ success: false, error: 'Permission denied. Only video owner or admin can edit.' });
    }

    const { title, caption, hashtags, mentions, tags, music, soundtrackTitle, audioUrl, visibility, posterUrl, thumbnailUrl, folder, revokeLinks } = req.body;
    const updates: any = {};

    if (title !== undefined) updates.title = title;
    if (caption !== undefined) updates.caption = caption;
    if (folder !== undefined) updates.folder = sanitizeFolderName(folder, video.folder || 'Videos');
    if (visibility !== undefined) {
      if (!['public', 'private', 'unlisted'].includes(String(visibility))) {
        return res.status(400).json({ success: false, error: 'Visibility must be public, private, or unlisted.' });
      }
      updates.visibility = visibility;
    }
    if (revokeLinks === true) {
      updates.revokeLinks = true;
    }
    if (posterUrl !== undefined) {
      const cleanPoster = posterUrl ? String(posterUrl).trim() : '';
      if (cleanPoster) {
        const checkedPoster = validateSafeAssetUrl(cleanPoster);
        if (!checkedPoster.ok) {
          return res.status(400).json({ success: false, error: `Invalid posterUrl: ${checkedPoster.error}` });
        }
        updates.posterUrl = checkedPoster.url;
      } else {
        updates.posterUrl = undefined;
      }
    }
    if (thumbnailUrl !== undefined) {
      const cleanThumb = thumbnailUrl ? String(thumbnailUrl).trim() : '';
      if (cleanThumb) {
        const checkedThumb = validateSafeAssetUrl(cleanThumb);
        if (!checkedThumb.ok) {
          return res.status(400).json({ success: false, error: `Invalid thumbnailUrl: ${checkedThumb.error}` });
        }
        updates.thumbnailUrl = checkedThumb.url;
      } else {
        updates.thumbnailUrl = undefined;
      }
    }

    const combinedText = `${updates.title || video.title || ''} ${updates.caption || video.caption || ''}`;
    const autoHashtags = (combinedText.match(/#[a-zA-Z0-9_\u0900-\u097F]+/g) || []).map(t => t.replace('#', '').trim());
    const autoMentions = (combinedText.match(/@[a-zA-Z0-9_.]+/g) || []).map(m => m.replace('@', '').trim());

    if (hashtags !== undefined) {
      updates.hashtags = Array.isArray(hashtags) ? hashtags : [hashtags];
    } else if (caption !== undefined || title !== undefined) {
      updates.hashtags = autoHashtags;
    }

    if (mentions !== undefined) {
      updates.mentions = Array.isArray(mentions) ? mentions : [mentions];
    } else if (caption !== undefined || title !== undefined) {
      updates.mentions = autoMentions;
    }

    if (music !== undefined) {
      const nextMusic = typeof music === 'string' ? { title: music, url: audioUrl } : music;
      if (nextMusic?.url) {
        const checkedMusic = validateSafeAssetUrl(String(nextMusic.url));
        if (!checkedMusic.ok) {
          return res.status(400).json({ success: false, error: `Invalid music URL: ${checkedMusic.error}` });
        }
        nextMusic.url = checkedMusic.url;
      }
      updates.music = nextMusic;
    } else if (soundtrackTitle !== undefined || audioUrl !== undefined) {
      let safeAudioUrl = video.music?.url || undefined;
      if (audioUrl !== undefined) {
        const cleanAudio = audioUrl ? String(audioUrl).trim() : '';
        if (cleanAudio) {
          const checkedAudio = validateSafeAssetUrl(cleanAudio);
          if (!checkedAudio.ok) {
            return res.status(400).json({ success: false, error: `Invalid audioUrl: ${checkedAudio.error}` });
          }
          safeAudioUrl = checkedAudio.url;
        } else {
          safeAudioUrl = undefined;
        }
      }
      updates.music = {
        title: soundtrackTitle || video.music?.title || 'Original Soundtrack',
        artist: video.userName || 'Creator',
        url: safeAudioUrl
      };
    }

    if (tags !== undefined) {
      updates.tags = Array.isArray(tags) ? tags : String(tags).split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
    }

    const updated = db.updateMediaFile(req.params.id, updates);
    const baseUrl = getBaseUrl(req);
    const isPrivate = updated?.visibility === 'private';
    const tokenVersion = Math.max(1, Number((updated as any)?.tokenVersion) || 1);
    const signedFileUrl = updated ? signItemUrl(updated.fileUrl, isPrivate, baseUrl, tokenVersion, updated.id) : undefined;
    return res.json({
      success: true,
      message: 'Video updated successfully',
      tokenVersion,
      data: updated
        ? {
            ...updated,
            url: signedFileUrl,
            fileUrl: signedFileUrl,
            videoUrl: signedFileUrl,
          }
        : updated,
    });
  } catch (err: any) {
    const status = Number(err?.statusCode) || 500;
    return res.status(status).json({ success: false, error: err.message });
  }
});

const handleRevokeVideoLinks = (req: AuthenticatedRequest, res: Response) => {
  try {
    const video = db.getMediaById(req.params.id);
    if (!video) {
      return res.status(404).json({ success: false, error: 'Video not found' });
    }
    if (req.user!.role !== 'admin' && video.userId !== req.user!.id) {
      return res.status(403).json({ success: false, error: 'Permission denied. Only video owner or admin can revoke links.' });
    }
    const updated = db.revokeMediaLinks(req.params.id);
    if (!updated) {
      return res.status(404).json({ success: false, error: 'Video not found' });
    }
    const baseUrl = getBaseUrl(req);
    const isPrivate = updated.visibility === 'private';
    const tokenVersion = Math.max(1, Number((updated as any).tokenVersion) || 1);
    const signedFileUrl = signItemUrl(updated.fileUrl, isPrivate, baseUrl, tokenVersion, updated.id);
    const signedPosterUrl = updated.posterUrl ? signItemUrl(updated.posterUrl, isPrivate, baseUrl, tokenVersion, updated.id) : undefined;
    return res.json({
      success: true,
      message: 'Previously issued private video links revoked successfully',
      tokenVersion,
      data: {
        ...updated,
        url: signedFileUrl,
        fileUrl: signedFileUrl,
        videoUrl: signedFileUrl,
        posterUrl: signedPosterUrl,
        thumbnailUrl: signedPosterUrl || signedFileUrl,
      }
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
};

router.post('/:id/revoke-links', authenticate, handleRevokeVideoLinks);
router.delete('/:id/links', authenticate, handleRevokeVideoLinks);

// DELETE /api/videos/:id - Delete video
router.delete('/:id', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const video = db.getMediaById(req.params.id);
    if (!video) {
      return res.status(404).json({ success: false, error: 'Video not found' });
    }

    if (req.user?.role !== 'admin' && video.userId !== req.user?.id) {
      return res.status(403).json({ success: false, error: 'Permission denied. Only video owner can delete.' });
    }

    db.deleteMediaFile(req.params.id);
    return res.json({ success: true, message: 'Video deleted successfully' });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// 2. SOCIAL PROFILE APIs (/api/videos/social/profile/...)
// ==========================================

// GET /api/videos/social/profile/me - Authenticated user complete profile
router.get('/social/profile/me', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const profile = db.getUserSyncedProfile(req.user!.id);
    return res.json({
      success: true,
      data: profile,
      profile: profile.user
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /api/videos/social/profile/me - Update user profile
router.put('/social/profile/me', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const updated = updateOwnProfile(db, req.user!.id, req.body);

    if (!updated) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }

    return res.json({
      success: true,
      message: 'Profile updated successfully',
      user: {
        id: updated.id,
        firebaseUid: updated.firebaseUid,
        username: updated.username,
        name: updated.name,
        email: updated.email,
        avatarUrl: (updated as any).avatarUrl || '',
        bio: (updated as any).bio || '',
        socialLinks: (updated as any).socialLinks || {},
        followersCount: updated.followersCount || db.getFollowers(updated.id).length,
        followingCount: updated.followingCount || db.getFollowing(updated.id).length,
        privacySettings: updated.privacySettings,
        notificationSettings: updated.notificationSettings
      }
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/videos/social/profile/:userId - Authenticated creator summary (full synced profile only for admin or owner)
router.get('/social/profile/:userId', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const resolvedId = db.resolveCanonicalUserId(req.params.userId);
    const isPrivileged = Boolean(req.user && (req.user.role === 'admin' || req.user.id === resolvedId));
    if (!isPrivileged) {
      const summary = db.getPublicCreatorSummary(resolvedId);
      if (!summary) {
        return res.status(404).json({ success: false, error: 'Creator not found' });
      }
      return res.json({
        success: true,
        data: {
          user: summary.user,
          uploadedMedia: summary.uploadedMedia,
          followersCount: summary.user.followersCount,
          followingCount: summary.user.followingCount
        }
      });
    }
    const profile = db.getUserSyncedProfile(resolvedId);
    return res.json({
      success: true,
      data: profile
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// 3. SOCIAL INTERACTIONS: LIKES, SAVES, VIEWS, SHARES
// ==========================================

// POST /api/videos/social/videos/:videoId/like - Toggle like
router.post('/social/videos/:videoId/like', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { videoId } = req.params;
    const video = db.getMediaById(videoId);
    if (!video) {
      return res.status(404).json({ success: false, error: 'Video not found' });
    }
    if (!canAccessMedia(video, req.user)) {
      return res.status(403).json({ success: false, error: 'Access denied: Private video' });
    }
    const actor = getActingUser(req);
    const result = db.toggleLike(videoId, actor.id, actor.name);
    return res.json({
      success: true,
      data: result,
      message: result.isLiked ? 'Liked' : 'Unliked'
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/videos/social/videos/:videoId/save - Toggle save/favorite
router.post('/social/videos/:videoId/save', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { videoId } = req.params;
    const video = db.getMediaById(videoId);
    if (!video) {
      return res.status(404).json({ success: false, error: 'Video not found' });
    }
    if (!canAccessMedia(video, req.user)) {
      return res.status(403).json({ success: false, error: 'Access denied: Private video' });
    }
    const actor = getActingUser(req);
    const result = db.toggleSave(videoId, actor.id);
    return res.json({
      success: true,
      data: result,
      message: result.isSaved ? 'Saved to bookmarks' : 'Removed from bookmarks'
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/videos/social/saves - Get saved videos of current user
router.get('/social/saves', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const actor = getActingUser(req);
    const saves = db.getUserSaves(actor.id).filter(m => canAccessMedia(m, req.user));
    return res.json({
      success: true,
      count: saves.length,
      data: saves
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/v1/videos/view & /api/videos/view - Increment video views & record initial watch telemetry
router.post('/view', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const mediaId = req.body.mediaId || req.body.videoId || req.query.mediaId || req.query.videoId;
    const userId = canAdminDelegate(req)
      ? (req.body.viewerId || req.body.userId || req.headers['x-user-id'] || req.user?.id || req.query.userId)
      : req.user!.id;

    if (!mediaId) {
      return res.status(400).json({ success: false, error: 'mediaId is required' });
    }

    const video = db.getMediaById(mediaId);
    if (!video) {
      return res.status(404).json({ success: false, error: 'Video not found' });
    }
    if (!canAccessMedia(video, req.user)) {
      return res.status(403).json({ success: false, error: 'Access denied: Private video' });
    }

    const telemetry = extractWatchTelemetry(req.body);
    const result = db.recordMediaView(mediaId, userId, telemetry);

    return res.json({
      success: true,
      viewsCount: result.viewsCount,
      views: result.viewsCount,
      earningsEarned: result.earningsEarned,
      totalEarnings: result.totalEarnings,
      message: 'View count incremented successfully'
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to record view' });
  }
});

// POST /api/videos/social/videos/:videoId/view - Record video view & monetize
router.post('/social/videos/:videoId/view', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { videoId } = req.params;
    const video = db.getMediaById(videoId);
    if (!video) {
      return res.status(404).json({ success: false, error: 'Video not found' });
    }
    if (!canAccessMedia(video, req.user)) {
      return res.status(403).json({ success: false, error: 'Access denied: Private video' });
    }
    const viewerId = canAdminDelegate(req)
      ? (req.body?.viewerId || req.body?.userId || req.headers['x-user-id'] || req.user?.id)
      : req.user!.id;
    const telemetry = extractWatchTelemetry(req.body);
    const result = db.recordMediaView(videoId, viewerId, telemetry);
    return res.json({
      success: true,
      viewsCount: result.viewsCount,
      views: result.viewsCount,
      earningsEarned: result.earningsEarned,
      totalEarnings: result.totalEarnings,
      data: result
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/videos/watch & /api/videos/social/videos/:videoId/watch - Record watch duration / completion / replay / skip
router.post('/watch', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const mediaId = req.body.mediaId || req.body.videoId || req.query.mediaId || req.query.videoId;
    const viewerId = canAdminDelegate(req)
      ? (req.body.viewerId || req.body.userId || req.headers['x-user-id'] || req.user?.id || req.query.userId)
      : req.user?.id;

    if (!mediaId) {
      return res.status(400).json({ success: false, error: 'mediaId is required' });
    }
    const video = db.getMediaById(mediaId);
    if (!video) {
      return res.status(404).json({ success: false, error: 'Video not found' });
    }
    if (video.visibility === 'private' && !req.user) {
      return res.status(401).json({ success: false, error: 'Authentication required: Private video' });
    }
    if (!canAccessMedia(video, req.user)) {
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

router.post('/social/videos/:videoId/watch', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { videoId } = req.params;
    const video = db.getMediaById(videoId);
    if (!video) {
      return res.status(404).json({ success: false, error: 'Video not found' });
    }
    if (video.visibility === 'private' && !req.user) {
      return res.status(401).json({ success: false, error: 'Authentication required: Private video' });
    }
    if (!canAccessMedia(video, req.user)) {
      return res.status(403).json({ success: false, error: 'Access denied: Private video' });
    }
    const viewerId = canAdminDelegate(req)
      ? (req.body?.viewerId || req.body?.userId || req.headers['x-user-id'] || req.user?.id)
      : req.user?.id;
    const telemetry = extractWatchTelemetry(req.body);
    const result = db.recordWatchTelemetry(videoId, viewerId, telemetry);
    if (!result.success) {
      return res.status(404).json({ success: false, error: 'Video not found' });
    }
    return res.json({ success: true, data: result });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/videos/interests - Inspect viewer's learned TikTok recommendation interests
router.get('/interests', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const actorId = canAdminDelegate(req)
      ? ((req.query.userId as string) || (req.headers['x-user-id'] as string) || req.user!.id)
      : req.user!.id;
    const summary = db.getUserInterestSummary(actorId);
    return res.json({ success: true, userId: actorId, ...summary, data: summary });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/videos/social/videos/:videoId/share - Record video share
router.post('/social/videos/:videoId/share', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { videoId } = req.params;
    const video = db.getMediaById(videoId);
    if (!video) {
      return res.status(404).json({ success: false, error: 'Video not found' });
    }
    if (!canAccessMedia(video, req.user)) {
      return res.status(403).json({ success: false, error: 'Access denied: Private video' });
    }
    const { platform, shareUrl } = req.body;
    const actorId = canAdminDelegate(req)
      ? (req.body?.userId || req.headers['x-user-id'] || req.user?.id)
      : req.user?.id;
    const result = db.recordShare(videoId, actorId, platform, shareUrl);
    return res.json({ success: true, data: result });
  } catch (err: any) {
    const status = Number(err?.statusCode) || 500;
    return res.status(status).json({ success: false, error: err.message });
  }
});

// ==========================================
// 4. COMMENTS
// ==========================================

// GET /api/videos/social/videos/:videoId/comments - Get comments for video
router.get('/social/videos/:videoId/comments', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const video = db.getMediaById(req.params.videoId);
    if (video && !canAccessMedia(video, req.user)) {
      return res.status(403).json({ success: false, error: 'Access denied: Private video' });
    }
    const comments = db.getComments(req.params.videoId);
    return res.json({ success: true, count: comments.length, data: comments });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/videos/social/videos/:videoId/comments - Post a comment
router.post('/social/videos/:videoId/comments', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { videoId } = req.params;
    const video = db.getMediaById(videoId);
    if (!video) {
      return res.status(404).json({ success: false, error: 'Video not found' });
    }
    if (!canAccessMedia(video, req.user)) {
      return res.status(403).json({ success: false, error: 'Access denied: Private video' });
    }
    const { text } = req.body;

    if (!text || !text.trim()) {
      return res.status(400).json({ success: false, error: 'Comment text is required' });
    }

    const actor = getActingUser(req);
    const comment = db.addComment(
      videoId,
      actor.id,
      actor.name,
      text.trim(),
      (actor as any).avatarUrl
    );

    return res.status(201).json({ success: true, data: comment });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/videos/social/comments/:commentId - Delete a comment
router.delete('/social/comments/:commentId', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const actor = getActingUser(req);
    const deleted = db.deleteComment(req.params.commentId, actor.id, req.user!.role === 'admin');
    if (!deleted) {
      return res.status(404).json({ success: false, error: 'Comment not found or unauthorized' });
    }
    return res.json({ success: true, message: 'Comment deleted' });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// 5. FOLLOW SYSTEM
// ==========================================

// GET /api/videos/social/users/:userId/follow-state
router.get('/social/users/:userId/follow-state', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const targetUserId = db.resolveCanonicalUserId(req.params.userId);
    const currentUserId = canAdminDelegate(req)
      ? ((req.query.viewerId as string) || (req.query.userId as string) || (req.headers['x-user-id'] as string) || req.user?.id)
      : req.user?.id;
    const followers = db.getFollowers(targetUserId);
    const following = db.getFollowing(targetUserId);
    const isFollowing = currentUserId ? db.isUserFollowing(currentUserId, targetUserId) : false;

    return res.json({
      success: true,
      userId: targetUserId,
      isFollowing,
      followersCount: followers.length,
      followingCount: following.length
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/videos/social/users/:userId/follow - Toggle follow
router.post('/social/users/:userId/follow', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const targetUserId = db.resolveCanonicalUserId(req.params.userId);
    const targetUser = db.findUserByIdentifier(targetUserId);
    const actor = getActingUser(req);
    const result = db.toggleFollow(actor.id, targetUserId, actor.name, targetUser?.name || req.body.followingName);

    return res.json({
      success: true,
      data: result,
      message: result.isFollowing ? 'Followed successfully' : 'Unfollowed successfully'
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/videos/social/users/:userId/followers (Admin or self only)
router.get('/social/users/:userId/followers', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const targetUserId = db.resolveCanonicalUserId(req.params.userId);
    const targetUser = db.findUserByIdentifier(targetUserId);
    const isSelfOrAdmin = Boolean(
      req.user &&
      (req.user.role === 'admin' ||
        req.user.id === targetUserId ||
        (req.user.email && targetUser?.email && req.user.email.toLowerCase() === targetUser.email.toLowerCase()))
    );
    if (!isSelfOrAdmin) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    const followers = db.getFollowers(targetUserId);
    return res.json({ success: true, count: followers.length, data: followers });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/videos/social/users/:userId/following (Admin or self only)
router.get('/social/users/:userId/following', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const targetUserId = db.resolveCanonicalUserId(req.params.userId);
    const targetUser = db.findUserByIdentifier(targetUserId);
    const isSelfOrAdmin = Boolean(
      req.user &&
      (req.user.role === 'admin' ||
        req.user.id === targetUserId ||
        (req.user.email && targetUser?.email && req.user.email.toLowerCase() === targetUser.email.toLowerCase()))
    );
    if (!isSelfOrAdmin) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    const following = db.getFollowing(targetUserId);
    return res.json({ success: true, count: following.length, data: following });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// 6. CHAT & MESSAGING
// ==========================================

// GET /api/videos/social/chat/messages
router.get('/social/chat/messages', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const actor = getActingUser(req);
    const withUser = (req.query.withUser || req.query.receiverId || req.query.user2) as string;
    if (!withUser) {
      return res.status(400).json({ success: false, error: 'withUser query parameter is required' });
    }

    const messages = db.getChatConversation(actor.id, withUser);
    return res.json({ success: true, count: messages.length, data: messages });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// POST /api/videos/social/chat/messages - Send chat message
router.post('/social/chat/messages', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const actor = getActingUser(req);
    const { receiverId, receiverName, message, mediaUrl, mediaType } = req.body;

    if (!receiverId || (!message && !mediaUrl)) {
      return res.status(400).json({ success: false, error: 'receiverId and message/mediaUrl are required' });
    }

    const chat = db.sendChatMessage({
      senderId: actor.id,
      senderName: req.body?.senderName || actor.name,
      receiverId,
      receiverName,
      message: message || '',
      mediaUrl,
      mediaType
    });

    return res.status(201).json({ success: true, data: chat });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/videos/social/chat/threads - List user chat threads
router.get('/social/chat/threads', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const actor = getActingUser(req);
    const threads = db.getUserChatThreads(actor.id);
    return res.json({ success: true, count: threads.length, data: threads });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// 7. SEARCH & SEARCH HISTORY
// ==========================================

// GET or POST /api/videos/social/search
router.all('/social/search', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const q = ((req.query.q || req.query.query || req.body?.q || req.body?.query) as string) || '';
    const searcherId = canAdminDelegate(req)
      ? ((req.query.userId as string) || (req.body?.userId as string) || (req.headers['x-user-id'] as string) || req.user?.id)
      : req.user?.id;
    if (q && searcherId) {
      const canonicalSearcher = db.resolveCanonicalUserId(searcherId);
      db.addSearchHistory(canonicalSearcher || searcherId, q);
    }

    const videos = db.getAllMedia({ search: q, mediaType: 'video' })
      .filter(item =>
        item.visibility !== 'private' ||
        req.user?.role === 'admin' ||
        (req.user && item.userId === req.user.id)
      )
      .map(item => {
        if (req.user?.role === 'admin' || (req.user && item.userId === req.user.id)) return item;
        const { userEmail: _ue, storedName: _sn, ...pub } = item as any;
        return pub;
      });
    const creators = db.getPublicCreators()
      .filter(c => c.name.toLowerCase().includes(q.toLowerCase()) || (req.user?.role === 'admin' && c.email.toLowerCase().includes(q.toLowerCase())))
      .map(c => req.user?.role === 'admin' ? c : (({ email: _em, monetization: _mon, ...safe }) => safe)(c as any));

    return res.json({
      success: true,
      query: q,
      videosCount: videos.length,
      creatorsCount: creators.length,
      data: {
        videos,
        creators
      }
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// GET /api/videos/social/search/history
router.get('/social/search/history', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const actor = getActingUser(req);
    const history = db.getSearchHistory(actor.id);
    return res.json({ success: true, data: history });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// DELETE /api/videos/social/search/history
router.delete('/social/search/history', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const actor = getActingUser(req);
    db.clearSearchHistory(actor.id);
    return res.json({ success: true, message: 'Search history cleared' });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// 8. LIVE STREAM COUNT
// ==========================================

router.get('/social/live/:videoId', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const video = db.getMediaById(req.params.videoId);
    if (video && video.visibility === 'private' && !req.user) {
      return res.status(401).json({ success: false, error: 'Authentication required: Private video' });
    }
    if (video && !canAccessMedia(video, req.user)) {
      return res.status(403).json({ success: false, error: 'Access denied: Private video' });
    }
    const result = db.getLiveVideoViewerCount(req.params.videoId);
    return res.json({ success: true, data: result });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/social/live/:videoId/count', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const video = db.getMediaById(req.params.videoId);
    if (!video) {
      return res.status(404).json({ success: false, error: 'Video not found' });
    }
    if (req.user!.role !== 'admin' && video.userId !== req.user!.id) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }
    const count = parseInt(req.body.count, 10) || 0;
    const result = db.setLiveVideoViewerCount(req.params.videoId, count);
    return res.json({ success: true, data: result });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// 9. NOTIFICATIONS
// ==========================================

router.get('/social/notifications', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const actor = getActingUser(req);
    const notifs = db.getUserNotifications(actor.id);
    const unreadCount = db.getUnreadNotificationsCount(actor.id);
    return res.json({ success: true, unreadCount, count: notifs.length, data: notifs });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/social/notifications/read/:id', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const actor = getActingUser(req);
    const updated = db.markNotificationRead(req.params.id, actor.id);
    return res.json({ success: updated });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/social/notifications/read-all', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const actor = getActingUser(req);
    const updated = db.markAllNotificationsRead(actor.id);
    return res.json({ success: true, updated });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// 10. BLOCK, MUTE & REPORT
// ==========================================

router.post('/social/users/:userId/block', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const actor = getActingUser(req);
    const result = db.blockUser(actor.id, req.params.userId);
    return res.json({ success: true, data: result });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/social/users/:userId/mute', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const actor = getActingUser(req);
    const result = db.muteUser(actor.id, req.params.userId);
    return res.json({ success: true, data: result });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/social/videos/:videoId/report', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const video = db.getMediaById(req.params.videoId);
    if (!video) {
      return res.status(404).json({ success: false, error: 'Video not found' });
    }
    if (!canAccessMedia(video, req.user)) {
      return res.status(403).json({ success: false, error: 'Access denied: Private video' });
    }
    const actor = getActingUser(req);
    const { reason } = req.body;
    const report = db.reportContent(actor.id, 'video', req.params.videoId, reason || 'Inappropriate content');
    return res.status(201).json({ success: true, message: 'Report submitted successfully', data: report });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================================
// 11. CREATOR STATS & MONETIZATION
// ==========================================

router.get('/social/creator/stats', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const actor = getActingUser(req);
    const profile = db.getUserSyncedProfile(actor.id);
    return res.json({
      success: true,
      data: {
        totalUploads: profile.user.totalUploads,
        totalLikesReceived: profile.user.totalLikesReceived,
        totalCommentsReceived: profile.user.totalCommentsReceived,
        totalSharesReceived: profile.user.totalSharesReceived,
        totalViewsReceived: profile.user.totalViewsReceived,
        followersCount: profile.user.followersCount,
        followingCount: profile.user.followingCount,
        monetization: profile.monetization
      }
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/social/monetization', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const actor = getActingUser(req);
    const monetization = db.getMonetizationData(actor.id);
    return res.json({
      success: true,
      walletBalance: monetization.walletBalance,
      totalEarnings: monetization.totalEarnings,
      walletTransactions: monetization.walletTransactions || [],
      transactions: monetization.walletTransactions || [],
      data: monetization
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/social/monetization/earn', authenticate, requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  try {
    const targetIdentifier = String(
      req.body?.targetUserId ||
      req.body?.userId ||
      req.body?.uid ||
      req.body?.firebaseUid ||
      req.body?.email ||
      (req.authMethod === 'apiKey' ? req.headers['x-user-id'] : '') ||
      ''
    ).trim();
    if (!targetIdentifier) {
      return res.status(400).json({ success: false, error: 'A target creator is required.' });
    }
    if (db.isSelfTarget(req.user, targetIdentifier) || db.isSelfTarget(req.user, req.body)) {
      return res.status(403).json({ success: false, error: SELF_TARGET_ADMIN_ERROR });
    }
    const targetUser = db.findUserByIdentifier(targetIdentifier);
    if (!targetUser) {
      return res.status(404).json({ success: false, error: 'Target creator not found.' });
    }
    if (db.isSelfTarget(req.user, targetUser)) {
      return res.status(403).json({ success: false, error: SELF_TARGET_ADMIN_ERROR });
    }
    const amount = Number(req.body?.amount ?? req.body?.earnedAmount ?? req.body?.earnings ?? req.body?.adRevenue ?? 0);
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ success: false, error: 'Valid earning amount (> 0) is required' });
    }
    const result = db.creditUserEarnings(targetUser.id, amount, {
      respectMonetizationStatus: req.body?.ignoreDisabled === true && req.user!.role === 'admin' ? false : true,
      userName: req.body?.userName || targetUser.name,
      email: targetUser.email,
      firebaseUid: (targetUser as any).firebaseUid,
      actingAdmin: req.user,
    });
    return res.json({
      success: true,
      userId: result.monetization.userId,
      credited: result.credited,
      totalEarnings: result.totalEarnings,
      isEnabled: result.monetization.isEnabled,
      data: result.monetization,
    });
  } catch (err: any) {
    return res.status(Number(err?.statusCode) || 500).json({ success: false, error: err.message });
  }
});

router.get(['/social/monetization/payout-setup', '/social/monetization/setup'], authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const actor = getActingUser(req);
    const monetization = db.getMonetizationData(actor.id);
    return res.json({
      success: true,
      userId: monetization.userId,
      payoutSetupCompleted: monetization.payoutSetupCompleted,
      payoutSetupUpdatedAt: monetization.payoutSetupUpdatedAt,
      bankDetails: monetization.bankDetails,
      payoutSetup: monetization.bankDetails,
      data: monetization,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

const handleVideoPayoutSetup = (req: AuthenticatedRequest, res: Response) => {
  try {
    const actor = getActingUser(req);
    const updated = db.savePayoutSetup(actor.id, req.body || {});
    return res.json({
      success: true,
      message: 'Payout setup & KYC details saved permanently!',
      userId: updated.userId,
      payoutSetupCompleted: updated.payoutSetupCompleted,
      payoutSetupUpdatedAt: updated.payoutSetupUpdatedAt,
      bankDetails: updated.bankDetails,
      payoutSetup: updated.bankDetails,
      data: updated,
    });
  } catch (err: any) {
    const msg = String(err?.message || 'Failed to save payout setup');
    return res.status(/pan|required|valid|invalid/i.test(msg) ? 400 : 500).json({ success: false, error: msg });
  }
};

router.post(['/social/monetization/payout-setup', '/social/monetization/setup'], authenticate, handleVideoPayoutSetup);
router.put(['/social/monetization/payout-setup', '/social/monetization/setup'], authenticate, handleVideoPayoutSetup);

router.post(['/social/monetization/payout', '/social/monetization/withdraw'], authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const actor = getActingUser(req);
    const body = req.body || {};
    const { amount, method, accountInfo } = body;
    const kyc = db.extractPayoutKycFields(body);

    if (kyc.panNumber && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(kyc.panNumber)) {
      return res.status(400).json({
        success: false,
        error: 'Valid 10-character PAN Card Number dalein (e.g. ABCDE1234F).'
      });
    }

    const existingMonetization = db.getMonetizationData(actor.id);
    const savedBank = existingMonetization.bankDetails || {};
    const effectiveAccountNumber = kyc.accountNumber || savedBank.accountNumber;
    const effectiveUpiId = kyc.upiId || kyc.phonepeUpiId || savedBank.phonepeUpiId || savedBank.upiId;
    const cleanAccountInfo = typeof accountInfo === 'string' ? accountInfo : (typeof accountInfo === 'object' && accountInfo ? JSON.stringify(accountInfo) : '');

    if (!amount || Number(amount) <= 0 || (!cleanAccountInfo.trim() && !effectiveAccountNumber && !effectiveUpiId)) {
      return res.status(400).json({ success: false, error: 'amount and account details (Bank Account & IFSC or PhonePe/UPI ID) are required' });
    }

    const rawMethod = String(method || body.payoutMethod || '').trim().toLowerCase();
    const cleanMethod = (rawMethod === 'bank' || rawMethod === 'bank_transfer')
      ? 'bank_transfer'
      : (rawMethod === 'phonepe' ? 'phonepe' : (rawMethod === 'paytm' ? 'paytm' : 'upi'));

    const payout = db.requestPayout(
      actor.id,
      Number(amount),
      cleanMethod as any,
      cleanAccountInfo,
      {
        ...kyc,
        originalName: kyc.originalName || savedBank.originalName || actor.name,
        accountHolderName: kyc.accountHolderName || kyc.originalName || savedBank.accountHolderName || savedBank.originalName || actor.name,
        userName: (body.userName || actor.name) as string | undefined,
        userAvatar: (body.userAvatar || body.avatarUrl || (actor as any).avatarUrl) as string | undefined,
      }
    );
    const updatedMonetization = db.getMonetizationData(actor.id);
    return res.status(201).json({
      success: true,
      message: 'Payout requested successfully',
      walletBalance: updatedMonetization.walletBalance,
      bankDetails: updatedMonetization.bankDetails,
      payout,
      data: payout,
      monetization: updatedMonetization
    });
  } catch (err: any) {
    const msg = String(err?.message || 'Failed to process payout');
    return res.status(/minimum|insufficient|disabled|pan|required|valid/i.test(msg) ? 400 : 500).json({ success: false, error: msg });
  }
});

export default router;
