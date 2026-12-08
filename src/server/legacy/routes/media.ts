// @ts-nocheck
import { Router, Response } from '../shims/express';
import multer from '../shims/multer';
import path from 'pathe';
import fs from '../shims/fs';
import { v4 as uuidv4 } from 'uuid';
import { db } from '../db';
import {
  AuthenticatedRequest,
  authenticate,
  optionalAuth,
  getTrustedBaseUrl,
  normalizeMediaBaseUrl,
  signUploadUrlPath
} from '../middleware/auth';
import { MediaType } from '@/legacy-app/types';
import {
  buildQualityOptions,
  buildAdaptiveStreamMeta,
  extractVideoMetadata,
  normalizeQuality,
  REAL_QUALITY_LEVELS,
  verifyAndSaveQualityMp4,
  saveHlsVariantAssets
} from '../services/videoQuality';
import {
  validateRemoteMediaUrl,
  validateSafeAssetUrl
} from '../services/urlSafety';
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

const router = Router();
const UPLOADS_DIR = path.resolve('/tmp', 'mastibase-uploads');

if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

// Multer Storage Configuration
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOADS_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '';
    cb(null, sanitizeUploadFilename(file.originalname, 'mb', ext));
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

const posterFileFilter = (_req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  const checked = validateUploadFile(file, 'image');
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

const posterUpload = multer({
  storage,
  fileFilter: posterFileFilter,
  limits: {
    fileSize: 15 * 1024 * 1024,
    files: 1
  }
});

// Helper to construct public URL (both absolute and relative supported)
const getPublicFileUrl = (req: any, storedName: string) => {
  const baseUrl = getTrustedBaseUrl(req);
  if (baseUrl) {
    return `${baseUrl}/uploads/${storedName}`;
  }
  return `/uploads/${storedName}`;
};

const enrichMediaItem = (item: any, req: any) => {
  const baseUrl = getTrustedBaseUrl(req);
  const isPrivate = item.visibility === 'private';
  const tokenVersion = Math.max(1, Number(item.tokenVersion) || 1);
  const canSeePrivateMeta = Boolean(req?.user && (req.user.role === 'admin' || req.user.id === item.userId));

  let fullUrl = normalizeMediaBaseUrl(item.fileUrl || '', '');
  if (fullUrl.startsWith('/uploads/')) {
    fullUrl = signUploadUrlPath(fullUrl, isPrivate, 3600, tokenVersion, item.id);
  }
  if (fullUrl.startsWith('/')) {
    fullUrl = `${baseUrl}${fullUrl}`;
  } else if (isPrivate && fullUrl.includes('/uploads/')) {
    fullUrl = signUploadUrlPath(fullUrl, true, 3600, tokenVersion, item.id);
  }

  let posterFullUrl = item.posterUrl ? normalizeMediaBaseUrl(String(item.posterUrl), '') : '';
  if (posterFullUrl) {
    if (posterFullUrl.startsWith('/uploads/')) {
      posterFullUrl = signUploadUrlPath(posterFullUrl, isPrivate, 3600, tokenVersion, item.id);
    }
    if (posterFullUrl.startsWith('/')) {
      posterFullUrl = `${baseUrl}${posterFullUrl}`;
    } else if (isPrivate && posterFullUrl.includes('/uploads/')) {
      posterFullUrl = signUploadUrlPath(posterFullUrl, true, 3600, tokenVersion, item.id);
    }
  }

  const displayTitle = item.title || item.originalName;

  const qualityInfo = item.mediaType === 'video'
    ? buildQualityOptions(item.id, baseUrl, item.width, item.height, item.qualityFiles, item.hlsFiles)
    : { qualities: undefined, qualityUrls: undefined };

  const adaptiveMeta = item.mediaType === 'video'
    ? buildAdaptiveStreamMeta(item, baseUrl)
    : {};

  const counts = db.getMediaEngagementCounts(item.id);
  const { userEmail: _ue, storedName: _sn, ...publicItem } = item;

  return {
    ...(canSeePrivateMeta ? item : publicItem),
    ...counts,
    viewsCount: item.viewsCount || 0,
    url: fullUrl,
    fileUrl: fullUrl,
    videoUrl: item.mediaType === 'video' ? fullUrl : undefined,
    streamUrl: fullUrl,
    ...adaptiveMeta,
    qualities: qualityInfo.qualities,
    qualityUrls: qualityInfo.qualityUrls,
    title: displayTitle,
    name: displayTitle,
    posterUrl: posterFullUrl || undefined,
    thumbnailUrl: posterFullUrl || fullUrl
  };
};

// 1. Upload Media (Authenticated via Bearer JWT / Firebase ID token or registered API Key)
router.post('/upload', authenticate, upload.any(), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const rawFiles = (req.files as Express.Multer.File[]) || [];
    const singleFile = req.file as Express.Multer.File | undefined;
    const allFiles = singleFile ? [singleFile, ...rawFiles] : rawFiles;

    const canAdminDelegate = req.user?.role === 'admin' && req.authMethod === 'apiKey';
    let userId = req.user!.id;
    let userName = req.user!.name || 'Masti Creator';
    let userAvatar = (req.user as any)?.avatarUrl as string | undefined;
    let userEmail: string | undefined = req.user!.email;

    if (canAdminDelegate) {
      const suppliedUserId = (req.body.userId as string) || (req.body.uid as string) || (req.body.firebaseUid as string) || (req.headers['x-user-id'] as string);
      const suppliedFirebaseUid = (req.body.firebaseUid as string) || (req.body.uid as string);
      const rawEmail = (req.body.userEmail as string) || (req.body.email as string);

      if ((rawEmail && typeof rawEmail === 'string' && rawEmail.includes('@')) || (suppliedUserId && suppliedUserId !== 'usr_anonymous') || suppliedFirebaseUid) {
        const cleanEmail = rawEmail && typeof rawEmail === 'string' && rawEmail.includes('@')
          ? rawEmail.trim().toLowerCase()
          : undefined;
        const syncedUser = db.resolveOrSyncActor({
          userId: suppliedUserId && suppliedUserId !== 'usr_anonymous' ? suppliedUserId : undefined,
          firebaseUid: suppliedFirebaseUid,
          email: cleanEmail,
          userName: (req.body.userName as string) || (req.body.name as string),
          userAvatar: (req.body.userAvatar as string) || (req.body.avatarUrl as string)
        });
        if (syncedUser && (syncedUser.role !== 'admin' || syncedUser.id === req.user!.id)) {
          userId = syncedUser.id;
          userName = syncedUser.name || userName;
          userEmail = syncedUser.email || cleanEmail || userEmail;
          userAvatar = (syncedUser as any).avatarUrl || userAvatar;
        }
      }
    }

    const videoUrlLink = (req.body.videoUrl || req.body.url || req.body.videoLink) as string;
    if (allFiles.length === 0 && !videoUrlLink) {
      return res.status(400).json({
        success: false,
        error: 'No media files or video URL provided in request.'
      });
    }

    if (req.body.visibility !== undefined && !['public', 'private', 'unlisted'].includes(String(req.body.visibility))) {
      return res.status(400).json({ success: false, error: 'Visibility must be public, private, or unlisted.' });
    }
    const requestedVisibility = (req.body.visibility as 'public' | 'private' | 'unlisted') || 'public';

    // If videoUrlLink is provided without file, validate URL (SSRF-safe) and create media record
    if (allFiles.length === 0 && videoUrlLink) {
      const checked = validateRemoteMediaUrl(videoUrlLink);
      if (!checked.ok) {
        return res.status(400).json({
          success: false,
          error: checked.error
        });
      }

      const rawTitle = typeof req.body.title === 'string' ? req.body.title.trim() : '';
      const rawCaption = typeof req.body.caption === 'string' ? req.body.caption.trim() : (typeof req.body.description === 'string' ? req.body.description.trim() : '');
      const title = rawTitle || checked.filename.replace(/\.[^/.]+$/, '').replace(/[_-]+/g, ' ') || 'Imported Video';
      const caption = rawCaption;

      const incomingUserFolder = sanitizeFolderName(userName || (userEmail ? userEmail.split('@')[0] : 'General'), 'General');
      const targetFolder = sanitizeFolderName(req.body.folder, incomingUserFolder);

      const combinedText = `${title} ${caption}`;
      const itemHashtags = (combinedText.match(/#[a-zA-Z0-9_\u0900-\u097F]+/g) || []).map(t => t.replace('#', '').trim());
      const itemMentions = (combinedText.match(/@[a-zA-Z0-9_.]+/g) || []).map(m => m.replace('@', '').trim());

      let parsedUrlTags: string[] = [];
      if (typeof req.body.tags === 'string') {
        parsedUrlTags = req.body.tags.split(',').map((t: string) => t.trim().toLowerCase()).filter(Boolean);
      } else if (Array.isArray(req.body.tags)) {
        parsedUrlTags = req.body.tags.map((t: any) => String(t).trim().toLowerCase()).filter(Boolean);
      }
      const itemTags = Array.from(new Set([...parsedUrlTags, ...itemHashtags.map(h => h.toLowerCase()), 'video', 'url_import']));

      const rawSoundtrackTitle = typeof req.body.soundtrackTitle === 'string' ? req.body.soundtrackTitle.trim() : '';
      const rawAudioUrl = typeof req.body.audioUrl === 'string' ? req.body.audioUrl.trim() : '';
      let safeAudioUrl: string | undefined;
      if (rawAudioUrl) {
        const checkedAudio = validateSafeAssetUrl(rawAudioUrl);
        if (!checkedAudio.ok) {
          return res.status(400).json({ success: false, error: `Invalid audioUrl: ${checkedAudio.error}` });
        }
        safeAudioUrl = checkedAudio.url;
      }
      const musicObj = (rawSoundtrackTitle || safeAudioUrl)
        ? { title: rawSoundtrackTitle || 'Original Sound', artist: userName || 'Creator', url: safeAudioUrl }
        : undefined;

      const rawPoster = typeof req.body.posterUrl === 'string'
        ? req.body.posterUrl.trim()
        : (typeof req.body.thumbnailUrl === 'string' ? req.body.thumbnailUrl.trim() : '');
      let safePosterUrl: string | undefined;
      if (rawPoster) {
        const checkedPoster = validateSafeAssetUrl(rawPoster);
        if (!checkedPoster.ok) {
          return res.status(400).json({ success: false, error: `Invalid posterUrl: ${checkedPoster.error}` });
        }
        safePosterUrl = checkedPoster.url;
      }

      const probedSize = Number(req.body.fileSize) || 0;
      const probedMime = checked.mimeType;

      const duration = req.body.duration ? parseFloat(req.body.duration) : undefined;
      const width = req.body.width ? parseInt(req.body.width, 10) : undefined;
      const height = req.body.height ? parseInt(req.body.height, 10) : undefined;

      const created = db.addMediaFile({
        userId,
        userEmail,
        userName,
        userAvatar,
        originalName: checked.filename,
        storedName: `external_${Date.now()}_${checked.filename}`,
        mediaType: 'video',
        mimeType: probedMime,
        fileSize: probedSize || 1024000,
        fileUrl: checked.url,
        videoUrl: checked.url,
        posterUrl: safePosterUrl,
        thumbnailUrl: safePosterUrl || checked.url,
        title,
        caption,
        visibility: requestedVisibility,
        hashtags: itemHashtags,
        mentions: itemMentions,
        music: musicObj,
        soundtrackTitle: musicObj?.title,
        audioUrl: musicObj?.url,
        duration: duration && Number.isFinite(duration) ? duration : undefined,
        width: width && Number.isFinite(width) ? width : undefined,
        height: height && Number.isFinite(height) ? height : undefined,
        isOriginal: false,
        sourceShortSide: width && height ? Math.min(width, height) : undefined,
        tags: itemTags,
        folder: targetFolder
      });
      const enriched = enrichMediaItem(created, req);
      return res.status(201).json({
        success: true,
        message: 'Video URL uploaded successfully',
        data: enriched,
        url: enriched.fileUrl,
        fileUrl: enriched.fileUrl
      });
    }

    const title = req.body.title || req.body.name || '';
    const caption = req.body.caption || req.body.description || '';

    const incomingUserFolder = sanitizeFolderName(userName || (userEmail ? userEmail.split('@')[0] : 'General'), 'General');
    const folder = sanitizeFolderName(req.body.folder, incomingUserFolder);
    
    // Extract hashtags (#tag) and mentions (@user) automatically from caption & title
    const fullText = `${title} ${caption}`;
    const autoHashtags = (fullText.match(/#[a-zA-Z0-9_\u0900-\u097F]+/g) || []).map(t => t.replace('#', '').trim());
    const autoMentions = (fullText.match(/@[a-zA-Z0-9_.]+/g) || []).map(m => m.replace('@', '').trim());

    const rawTags = req.body.tags;
    let parsedTags: string[] = [];
    if (typeof rawTags === 'string') {
      parsedTags = rawTags.split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
    } else if (Array.isArray(rawTags)) {
      parsedTags = rawTags.map(t => String(t).trim().toLowerCase()).filter(Boolean);
    }

    // Merge detected hashtags into tags list without duplicates
    for (const tag of autoHashtags) {
      const lower = tag.toLowerCase();
      if (!parsedTags.includes(lower)) {
        parsedTags.push(lower);
      }
    }

    let metaMap: Record<string, { duration?: number; width?: number; height?: number; posterUrl?: string }> = {};
    if (req.body.metadata) {
      try {
        metaMap = typeof req.body.metadata === 'string' ? JSON.parse(req.body.metadata) : req.body.metadata;
      } catch (e) {
        // ignore invalid JSON
      }
    }

    let itemDetailsMap: Record<string, any> = {};
    if (req.body.itemDetails) {
      try {
        itemDetailsMap = typeof req.body.itemDetails === 'string' ? JSON.parse(req.body.itemDetails) : req.body.itemDetails;
      } catch (e) {
        // ignore invalid JSON
      }
    }

    const uploadedMedia = await Promise.all(allFiles.map(async (file, index) => {
      const isVideo = file.mimetype.startsWith('video/') || 
                      file.originalname.match(/\.(mp4|webm|mov|mkv|avi|ogv)$/i);
      const isAudio = file.mimetype.startsWith('audio/') || 
                      file.originalname.match(/\.(mp3|wav|ogg|oga|opus|m4a|aac|flac|weba)$/i);
      const mediaType: MediaType = isVideo ? 'video' : isAudio ? 'audio' : 'image';
      const fileUrl = getPublicFileUrl(req, file.filename);

      const specificMeta = metaMap[file.originalname] || metaMap[String(index)] || {};
      let duration = specificMeta.duration || (req.body.duration ? parseFloat(req.body.duration) : undefined);
      let width = specificMeta.width || (req.body.width ? parseInt(req.body.width, 10) : undefined);
      let height = specificMeta.height || (req.body.height ? parseInt(req.body.height, 10) : undefined);
      let sourceShortSide = width && height ? Math.min(width, height) : undefined;
      if (isVideo && (!width || !height || !duration)) {
        const probed = await extractVideoMetadata((file as any)._file);
        width = width || probed.width;
        height = height || probed.height;
        duration = duration || probed.duration;
        sourceShortSide = sourceShortSide || probed.sourceShortSide;
      }
      const rawItemPoster = specificMeta.posterUrl || req.body.posterUrl;
      let posterUrl: string | undefined;
      if (typeof rawItemPoster === 'string' && rawItemPoster.trim()) {
        const checkedPoster = validateSafeAssetUrl(rawItemPoster.trim());
        if (!checkedPoster.ok) {
          const err: any = new Error(`Invalid posterUrl: ${checkedPoster.error}`);
          err.statusCode = 400;
          throw err;
        }
        posterUrl = checkedPoster.url;
      }

      const perItem = itemDetailsMap[file.originalname] || itemDetailsMap[String(index)] || {};

      // Determine distinct title and caption for THIS specific video
      let itemTitle = '';
      let itemCaption = '';

      if (perItem.title !== undefined) {
        itemTitle = perItem.title;
      } else if (allFiles.length === 1 && (req.body.title || req.body.name)) {
        itemTitle = req.body.title || req.body.name || '';
      } else {
        itemTitle = file.originalname;
      }

      if (perItem.caption !== undefined) {
        itemCaption = perItem.caption;
      } else if (allFiles.length === 1 && (req.body.caption || req.body.description)) {
        itemCaption = req.body.caption || req.body.description || '';
      } else {
        itemCaption = '';
      }

      // Extract hashtags (#tag) and mentions (@user) strictly for THIS file's text
      const itemCombinedText = `${itemTitle} ${itemCaption}`;
      const itemHashtags = (itemCombinedText.match(/#[a-zA-Z0-9_\u0900-\u097F]+/g) || []).map(t => t.replace('#', '').trim());
      const itemMentions = (itemCombinedText.match(/@[a-zA-Z0-9_.]+/g) || []).map(m => m.replace('@', '').trim());

      const itemTags = Array.from(new Set([
        ...parsedTags,
        ...itemHashtags.map(h => h.toLowerCase())
      ]));

      // Soundtrack & Audio info
      let musicObj = perItem.music || undefined;
      if (!musicObj && (req.body.soundtrackTitle || req.body.audioUrl || req.body.music)) {
        if (req.body.music) {
          try {
            musicObj = typeof req.body.music === 'string' ? JSON.parse(req.body.music) : req.body.music;
          } catch {
            musicObj = { title: req.body.music, artist: userName };
          }
        } else if (req.body.soundtrackTitle || req.body.audioUrl) {
          musicObj = {
            title: req.body.soundtrackTitle || 'Original Sound',
            artist: userName || 'Creator',
            url: req.body.audioUrl || undefined
          };
        }
      }
      if (musicObj?.url) {
        const checkedAudio = validateSafeAssetUrl(musicObj.url);
        if (!checkedAudio.ok) {
          const err: any = new Error(`Invalid audioUrl: ${checkedAudio.error}`);
          err.statusCode = 400;
          throw err;
        }
        musicObj = { ...musicObj, url: checkedAudio.url };
      }

      const created = db.addMediaFile({
        userId,
        userEmail,
        userName,
        userAvatar,
        originalName: file.originalname,
        storedName: file.filename,
        mediaType,
        mimeType: file.mimetype || (isAudio ? 'audio/mpeg' : isVideo ? 'video/mp4' : 'image/jpeg'),
        fileSize: file.size,
        fileUrl,
        title: itemTitle || file.originalname,
        caption: itemCaption,
        visibility: requestedVisibility,
        hashtags: itemHashtags,
        mentions: itemMentions,
        music: musicObj,
        soundtrackTitle: musicObj?.title,
        audioUrl: musicObj?.url,
        duration,
        width,
        height,
        sourceShortSide,
        qualityFiles: isVideo ? {} : undefined,
        qualityStatus: isVideo ? 'pending' : undefined,
        posterUrl,
        tags: itemTags.length > 0 ? itemTags : [mediaType, 'upload'],
        folder,
        isOriginal:
          isVideo &&
          req.body.isOriginal !== 'false' &&
          req.body.isOriginal !== false &&
          req.body.isRepost !== 'true' &&
          req.body.isRepost !== true &&
          !req.body.repostedFromId,
        isRepost: req.body.isRepost === 'true' || req.body.isRepost === true,
        repostedFromId: req.body.repostedFromId ? String(req.body.repostedFromId) : undefined
      });

      let serverAutoScheduled = false;
      if (isVideo && typeof (req as any)._scheduleAutoQuality === 'function') {
        serverAutoScheduled = Boolean((req as any)._scheduleAutoQuality(created.id));
      }

      const enrichedItem = enrichMediaItem(created, req);
      return serverAutoScheduled ? { ...enrichedItem, serverAutoQuality: true } : enrichedItem;
    }));

    const firstItem = uploadedMedia[0];

    return res.status(201).json({
      success: true,
      message: `Successfully uploaded ${uploadedMedia.length} file(s)`,
      count: uploadedMedia.length,
      data: uploadedMedia.length === 1 ? firstItem : uploadedMedia,
      files: uploadedMedia,
      media: uploadedMedia,
      url: firstItem?.fileUrl,
      fileUrl: firstItem?.fileUrl,
      posterUrl: firstItem?.posterUrl
    });
  } catch (err: any) {
    console.error('Media upload error:', err);
    const status = Number(err?.statusCode) || 500;
    return res.status(status).json({
      success: false,
      error: err.message || 'Internal server error during upload'
    });
  }
});

// 1b. Chunked Upload Part (Supports large videos > 8MB through reverse proxies / mobile connections)
router.post('/upload-chunk', authenticate, async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (typeof (req as any)._saveUploadChunk !== 'function') {
      return res.status(501).json({ success: false, error: 'Chunked upload is not supported in this runtime.' });
    }
    const fd: FormData | undefined = (req as any)._formData;
    const uploadId = String(req.body?.uploadId || fd?.get('uploadId') || '').trim();
    const chunkIndex = Number(req.body?.chunkIndex ?? fd?.get('chunkIndex'));
    const totalChunks = Number(req.body?.totalChunks ?? fd?.get('totalChunks'));
    const chunkField = fd?.get('chunk');
    if (!chunkField || typeof chunkField === 'string') {
      return res.status(400).json({ success: false, error: 'Missing chunk binary payload.' });
    }
    const bytes = new Uint8Array(await (chunkField as File).arrayBuffer());
    await (req as any)._saveUploadChunk(uploadId, chunkIndex, totalChunks, bytes);
    return res.status(200).json({ success: true, uploadId, chunkIndex, totalChunks });
  } catch (err: any) {
    const status = Number(err?.statusCode) || 400;
    return res.status(status).json({ success: false, error: err?.message || 'Chunk upload failed' });
  }
});

// 1c. Finalize Chunked Upload
router.post('/upload-complete', authenticate, async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (typeof (req as any)._assembleUploadChunks !== 'function') {
      return res.status(501).json({ success: false, error: 'Chunked upload is not supported in this runtime.' });
    }
    const uploadId = String(req.body?.uploadId || '').trim();
    const totalChunks = Number(req.body?.totalChunks);
    const originalName = String(req.body?.fileName || 'video.mp4').trim();
    const incomingMime = String(req.body?.mimeType || 'video/mp4').trim();

    const checked = validateUploadFile(
      { originalname: originalName, mimetype: incomingMime } as Express.Multer.File,
      'media'
    );
    if (!checked.ok) {
      return res.status(400).json({ success: false, error: checked.error });
    }

    if (req.body.visibility !== undefined && !['public', 'private', 'unlisted'].includes(String(req.body.visibility))) {
      return res.status(400).json({ success: false, error: 'Visibility must be public, private, or unlisted.' });
    }
    const requestedVisibility = (req.body.visibility as 'public' | 'private' | 'unlisted') || 'public';

    const ext = path.extname(originalName).toLowerCase() || '.mp4';
    const storedName = sanitizeUploadFilename(originalName, 'mb', ext);
    const assembled = await (req as any)._assembleUploadChunks(uploadId, totalChunks, storedName, incomingMime);

    let userId = req.user!.id;
    let userName = req.user!.name || 'Masti Creator';
    let userAvatar = (req.user as any)?.avatarUrl as string | undefined;
    let userEmail: string | undefined = req.user!.email;

    const isVideo = incomingMime.startsWith('video/') || Boolean(originalName.match(/\.(mp4|webm|mov|mkv|avi|ogv)$/i));
    const isAudio = incomingMime.startsWith('audio/') || Boolean(originalName.match(/\.(mp3|wav|ogg|oga|opus|m4a|aac|flac|weba)$/i));
    const mediaType: MediaType = isVideo ? 'video' : isAudio ? 'audio' : 'image';
    const fileUrl = getPublicFileUrl(req, storedName);

    const incomingUserFolder = sanitizeFolderName(userName || (userEmail ? userEmail.split('@')[0] : 'General'), 'General');
    const folder = sanitizeFolderName(req.body.folder, incomingUserFolder);

    const title = typeof req.body.title === 'string' && req.body.title.trim() ? req.body.title.trim() : originalName;
    const caption = typeof req.body.caption === 'string' ? req.body.caption.trim() : '';
    const fullText = `${title} ${caption}`;
    const itemHashtags = (fullText.match(/#[a-zA-Z0-9_\u0900-\u097F]+/g) || []).map((t: string) => t.replace('#', '').trim());
    const itemMentions = (fullText.match(/@[a-zA-Z0-9_.]+/g) || []).map((m: string) => m.replace('@', '').trim());

    let parsedTags: string[] = [];
    if (typeof req.body.tags === 'string') {
      parsedTags = req.body.tags.split(',').map((t: string) => t.trim().toLowerCase()).filter(Boolean);
    } else if (Array.isArray(req.body.tags)) {
      parsedTags = req.body.tags.map((t: any) => String(t).trim().toLowerCase()).filter(Boolean);
    }
    const itemTags = Array.from(new Set([...parsedTags, ...itemHashtags.map((h: string) => h.toLowerCase())]));

    const specificMeta = req.body.metadata && typeof req.body.metadata === 'object'
      ? (req.body.metadata[originalName] || req.body.metadata['0'] || req.body.metadata)
      : {};
    let duration = specificMeta?.duration ? Number(specificMeta.duration) : (req.body.duration ? parseFloat(req.body.duration) : undefined);
    let width = specificMeta?.width ? Number(specificMeta.width) : (req.body.width ? parseInt(req.body.width, 10) : undefined);
    let height = specificMeta?.height ? Number(specificMeta.height) : (req.body.height ? parseInt(req.body.height, 10) : undefined);
    let sourceShortSide = width && height ? Math.min(width, height) : undefined;
    if (isVideo && (!width || !height || !duration)) {
      const probed = await extractVideoMetadata(assembled.blob);
      width = width || probed.width;
      height = height || probed.height;
      duration = duration || probed.duration;
      sourceShortSide = sourceShortSide || probed.sourceShortSide;
    }

    const rawPoster = specificMeta?.posterUrl || req.body.posterUrl;
    let posterUrl: string | undefined;
    if (typeof rawPoster === 'string' && rawPoster.trim()) {
      const checkedPoster = validateSafeAssetUrl(rawPoster.trim());
      if (!checkedPoster.ok) {
        return res.status(400).json({ success: false, error: `Invalid posterUrl: ${checkedPoster.error}` });
      }
      posterUrl = checkedPoster.url;
    }

    let musicObj: any = req.body.music || undefined;
    if (!musicObj && (req.body.soundtrackTitle || req.body.audioUrl)) {
      musicObj = {
        title: req.body.soundtrackTitle || 'Original Sound',
        artist: userName || 'Creator',
        url: req.body.audioUrl || undefined
      };
    }
    if (musicObj?.url) {
      const checkedAudio = validateSafeAssetUrl(musicObj.url);
      if (!checkedAudio.ok) {
        return res.status(400).json({ success: false, error: `Invalid audioUrl: ${checkedAudio.error}` });
      }
      musicObj = { ...musicObj, url: checkedAudio.url };
    }

    const created = db.addMediaFile({
      userId,
      userEmail,
      userName,
      userAvatar,
      originalName,
      storedName,
      mediaType,
      mimeType: incomingMime || (isAudio ? 'audio/mpeg' : isVideo ? 'video/mp4' : 'image/jpeg'),
      fileSize: assembled.size,
      fileUrl,
      title,
      caption,
      visibility: requestedVisibility,
      hashtags: itemHashtags,
      mentions: itemMentions,
      music: musicObj,
      soundtrackTitle: musicObj?.title,
      audioUrl: musicObj?.url,
      duration,
      width,
      height,
      sourceShortSide,
      qualityFiles: isVideo ? {} : undefined,
      qualityStatus: isVideo ? 'pending' : undefined,
      posterUrl,
      tags: itemTags.length > 0 ? itemTags : [mediaType, 'upload'],
      folder,
      isOriginal:
        isVideo &&
        req.body.isOriginal !== 'false' &&
        req.body.isOriginal !== false &&
        req.body.isRepost !== 'true' &&
        req.body.isRepost !== true &&
        !req.body.repostedFromId,
      isRepost: req.body.isRepost === 'true' || req.body.isRepost === true,
      repostedFromId: req.body.repostedFromId ? String(req.body.repostedFromId) : undefined
    });

    let serverAutoScheduled = false;
    if (isVideo && typeof (req as any)._scheduleAutoQuality === 'function') {
      serverAutoScheduled = Boolean((req as any)._scheduleAutoQuality(created.id));
    }

    const enrichedBase = enrichMediaItem(created, req);
    const enriched = serverAutoScheduled ? { ...enrichedBase, serverAutoQuality: true } : enrichedBase;
    return res.status(201).json({
      success: true,
      message: 'Successfully uploaded 1 file(s)',
      count: 1,
      data: enriched,
      files: [enriched],
      media: [enriched],
      url: enriched?.fileUrl,
      fileUrl: enriched?.fileUrl,
      posterUrl: enriched?.posterUrl
    });
  } catch (err: any) {
    console.error('Chunked upload complete error:', err);
    const status = Number(err?.statusCode) || 500;
    return res.status(status).json({
      success: false,
      error: err?.message || 'Internal server error during chunked upload'
    });
  }
});

// 2. Get All Media (List with filtering, search, pagination, sorting, and userEmail filtering)
router.get('/folders', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const isGlobal = req.user?.role === 'admin';
    let folders = db.getAllFoldersWithStats();

    if (!isGlobal && req.user) {
      // Non-admin sees ONLY their own folder
      const myFolderName = (req.user.name || req.user.email.split('@')[0]).trim().replace(/[\/\\:*?"<>|]/g, '_');
      folders = folders.filter(f => f.name === myFolderName || f.userId === req.user!.id || f.userEmail === req.user!.email);
    }

    return res.json({
      success: true,
      count: folders.length,
      data: folders,
      folders
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: 'Failed to retrieve folders' });
  }
});

router.get('/', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const rawType = (req.query.mediaType || req.query.type) as string | undefined;
    const { search, folder, sort, page = '1', limit = '50', allUsers, userEmail, email, userId } = req.query;

    const filter: any = {};
    if (rawType === 'image' || rawType === 'video' || rawType === 'audio') {
      filter.mediaType = rawType;
    }
    if (search && typeof search === 'string') {
      filter.search = search;
    }
    if (folder && typeof folder === 'string') {
      filter.folder = folder;
    }
    if (sort && typeof sort === 'string') {
      filter.sort = sort;
    }

    const requestedEmail = (userEmail || email) as string | undefined;
    const isGlobal = req.user?.role === 'admin';

    if (isGlobal) {
      // Admin sees everything, or filters to targeted user if requested
      if (requestedEmail && typeof requestedEmail === 'string') {
        filter.userEmail = requestedEmail.trim().toLowerCase();
      } else if (userId && typeof userId === 'string') {
        filter.userId = userId;
      }
    } else {
      // Non-admin can ONLY see their own files. If not logged in, they see absolutely nothing.
      if (req.user) {
        filter.userId = req.user.id;
      } else {
        filter.userId = 'NONE_UNAUTHENTICATED_GUEST';
      }
    }

    const items = db.getAllMedia(filter);
    if (req.user && typeof (req as any)._sweepPendingAutoQuality === 'function') {
      (req as any)._sweepPendingAutoQuality();
    }
    const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
    const limitNum = Math.max(1, parseInt(limit as string, 10) || 50);
    const startIndex = (pageNum - 1) * limitNum;
    const paginatedItems = items.slice(startIndex, startIndex + limitNum).map(item => enrichMediaItem(item, req));

    return res.json({
      success: true,
      total: items.length,
      page: pageNum,
      limit: limitNum,
      totalPages: Math.ceil(items.length / limitNum),
      data: paginatedItems,
      media: paginatedItems,
      files: paginatedItems,
      items: paginatedItems
    });
  } catch (err: any) {
    console.error('Error fetching media list:', err);
    return res.status(500).json({
      success: false,
      error: 'Failed to retrieve media library'
    });
  }
});

// 2b. Get Media for Specific User by Email (Protected: Admin or self only)
router.get('/user/by-email/:email', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const rawEmail = decodeURIComponent(req.params.email).trim().toLowerCase();
    const type = req.query.type as 'image' | 'video' | 'audio' | undefined;
    const user = db.findUserByEmail(rawEmail);
    const isPrivileged = Boolean(
      req.user &&
      (req.user.role === 'admin' ||
        req.user.email?.toLowerCase() === rawEmail ||
        (user && req.user.id === user.id))
    );
    if (!isPrivileged) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }

    const liveProfile = user ? db.getUserSyncedProfile(user.id) : null;

    const userMedia = db.getAllMedia({
      userEmail: rawEmail,
      mediaType: type
    }).map(item => enrichMediaItem(item, req));

    const totalVideos = userMedia.filter(m => m.mediaType === 'video').length;
    const totalBytes = userMedia.reduce((sum, m) => sum + (m.fileSize || 0), 0);

    return res.json({
      success: true,
      user: user ? {
        id: user.id,
        name: user.name,
        email: user.email,
        avatarUrl: (user as any).avatarUrl || '',
        role: user.role,
        apiKey: user.apiKey,
        isVerified: liveProfile?.user?.isVerified ?? Boolean((user as any).isVerified),
        followersCount: liveProfile?.user?.followersCount ?? (user.followersCount || 0),
        followingCount: liveProfile?.user?.followingCount ?? (user.followingCount || 0),
        totalLikesReceived: liveProfile?.user?.totalLikesReceived ?? 0,
        totalViewsReceived: liveProfile?.user?.totalViewsReceived ?? 0
      } : {
        name: rawEmail.split('@')[0],
        totalUploads: userMedia.length
      },
      count: userMedia.length,
      totalVideos,
      totalBytes,
      data: userMedia,
      media: userMedia,
      files: userMedia
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to fetch user media' });
  }
});

// 3. Search Media Endpoint (optimized for Masti Video search)
router.get('/search', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const q = (req.query.q as string) || (req.query.search as string) || '';
    const type = req.query.type as 'image' | 'video' | 'audio' | undefined;

    const results = db.getAllMedia({
      search: q,
      mediaType: type
    })
      .filter(item => item.visibility !== 'private' || req.user?.role === 'admin' || (req.user && item.userId === req.user.id))
      .map(item => enrichMediaItem(item, req));

    return res.json({
      success: true,
      query: q,
      count: results.length,
      data: results
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: 'Search failed' });
  }
});

// 4. Get Single Media Item
router.get('/:id', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const item = db.getMediaById(req.params.id);
    if (!item) {
      return res.status(404).json({
        success: false,
        error: 'Media item not found'
      });
    }
    if (item.visibility === 'private' && !req.user) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required to access private media item'
      });
    }
    if (item.visibility === 'private' && req.user?.role !== 'admin' && item.userId !== req.user?.id) {
      return res.status(403).json({
        success: false,
        error: 'Access denied: Private media item'
      });
    }

    if (
      item.mediaType === 'video' &&
      item.storedName &&
      !item.storedName.startsWith('external_') &&
      typeof (req as any)._scheduleAutoQuality === 'function'
    ) {
      const eligible = item.width && item.height
        ? REAL_QUALITY_LEVELS.filter((q) => {
            const size = parseInt(q, 10);
            return Math.min(item.width!, item.height!) >= size;
          })
        : [...REAL_QUALITY_LEVELS];
      const missingAny = eligible.some((q) => !item.qualityFiles?.[q] || !item.hlsFiles?.[q]?.playlist);
      if (missingAny || item.qualityStatus === 'pending' || !item.qualityStatus) {
        (req as any)._scheduleAutoQuality(item.id);
      }
    }

    return res.json({
      success: true,
      data: enrichMediaItem(item, req)
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: 'Failed to retrieve media details' });
  }
});

// 4.1 Stream Media by ID with real Video Quality (1080p, 720p, 460p, 360p, 260p) support.
// Each quality is a separately encoded file stored in Masti Base storage; the original is used
// only for 'auto' or when the requested quality is higher than the source / not yet generated.
router.get('/stream/:id', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const item = db.getMediaById(req.params.id);
    if (!item) {
      return res.status(404).json({ success: false, error: 'Media file not found' });
    }
    if (item.visibility === 'private' && !req.user) {
      return res.status(401).json({ success: false, error: 'Authentication required to access private media file' });
    }
    if (item.visibility === 'private' && req.user?.role !== 'admin' && item.userId !== req.user?.id) {
      return res.status(403).json({ success: false, error: 'Access denied: Private media file' });
    }

    const quality = normalizeQuality((req.query.quality as string) || 'auto');
    const variant = quality !== 'auto' ? item.qualityFiles?.[quality] : undefined;

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader(
      'Cache-Control',
      item.visibility === 'private'
        ? 'private, no-store'
        : variant
        ? 'public, max-age=3600'
        : 'public, max-age=120'
    );
    res.setHeader('X-Video-Quality', variant ? quality : 'original');
    res.setHeader('X-Video-Transcoded', variant ? 'true' : 'false');

    const isPrivate = item.visibility === 'private';
    const tokenVersion = Math.max(1, Number((item as any).tokenVersion) || 1);

    if (variant) {
      const encodedVariant = variant.split('/').map(encodeURIComponent).join('/');
      const redirectUrl = signUploadUrlPath(`/uploads/${encodedVariant}`, isPrivate, 3600, tokenVersion, item.id);
      if (!redirectUrl.startsWith('/uploads/') || redirectUrl.startsWith('//') || redirectUrl.startsWith('/\\')) {
        return res.status(400).json({ success: false, error: 'Blocked unsafe stream redirect' });
      }
      return res.redirect(redirectUrl);
    }
    if (quality !== 'auto') {
      return res.status(409).json({ success: false, error: 'Selected quality is not ready', quality, availableQualities: Object.keys(item.qualityFiles || {}) });
    }
    const normalizedItemFileUrl = normalizeMediaBaseUrl(item.fileUrl, '');
    if (normalizedItemFileUrl && !normalizedItemFileUrl.startsWith('/uploads/') && (!item.storedName || item.storedName.startsWith('external_'))) {
      const safeExternal = validateRemoteMediaUrl(normalizedItemFileUrl);
      if (!safeExternal.ok) {
        return res.status(400).json({ success: false, error: safeExternal.error });
      }
      return res.status(200).json({ success: true, external: true, streamUrl: safeExternal.url });
    }
    if (item.storedName) {
      const encodedStored = item.storedName.split('/').map(encodeURIComponent).join('/');
      const redirectUrl = signUploadUrlPath(`/uploads/${encodedStored}`, isPrivate, 3600, tokenVersion, item.id);
      if (!redirectUrl.startsWith('/uploads/') || redirectUrl.startsWith('//') || redirectUrl.startsWith('/\\')) {
        return res.status(400).json({ success: false, error: 'Blocked unsafe stream redirect' });
      }
      return res.redirect(redirectUrl);
    }
    if (normalizedItemFileUrl && !normalizedItemFileUrl.startsWith('/uploads/')) {
      const safeExternal = validateRemoteMediaUrl(normalizedItemFileUrl);
      if (!safeExternal.ok) {
        return res.status(400).json({ success: false, error: safeExternal.error });
      }
      return res.status(200).json({ success: true, external: true, streamUrl: safeExternal.url });
    }
    return res.status(404).json({ success: false, error: 'File not found in storage' });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: 'Streaming error' });
  }
});

// 4.2 Save a real encoded quality version (260p/360p/460p/720p/1080p) generated by Masti Base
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
    return res.json({ success: true, data: enrichMediaItem(updated, req) });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message || 'Failed to save quality' });
  }
});

// 4.3 Mark quality generation finished (ready) or failed for a video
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
  return res.json({ success: true, data: enrichMediaItem(updated, req) });
});

// 4.4 Save HLS media playlist (.m3u8) + 2s segments (.ts / .m4s / init.mp4) for a quality variant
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
    return res.json({ success: true, data: enrichMediaItem(updated, req) });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to save HLS variant' });
  }
});

// 5. Update Media Metadata (Title, Caption, Music/Audio, Tags, Folder, User details)
router.put('/:id', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id } = req.params;
    const item = db.getMediaById(id);

    if (!item) {
      return res.status(404).json({ success: false, error: 'Media file not found' });
    }

    if (req.user!.role !== 'admin' && item.userId !== req.user!.id) {
      return res.status(403).json({ success: false, error: 'You do not have permission to edit this media file' });
    }

    const { 
      title, 
      caption, 
      originalName, 
      tags, 
      folder, 
      posterUrl, 
      thumbnailUrl, 
      music, 
      audioUrl,
      soundtrackTitle,
      userName, 
      userAvatar, 
      userId,
      hashtags,
      mentions,
      visibility,
      revokeLinks
    } = req.body;

    const updates: any = {};
    if (title !== undefined) updates.title = String(title).trim();
    if (caption !== undefined) updates.caption = String(caption).trim();
    if (originalName !== undefined) updates.originalName = String(originalName).trim();
    if (folder !== undefined) updates.folder = sanitizeFolderName(folder, item.folder || 'General');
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
    if (userName !== undefined) updates.userName = String(userName).trim();
    if (userAvatar !== undefined) {
      const cleanAvatar = String(userAvatar).trim();
      if (cleanAvatar) {
        const checkedAvatar = validateSafeAssetUrl(cleanAvatar);
        if (!checkedAvatar.ok) {
          return res.status(400).json({ success: false, error: `Invalid userAvatar: ${checkedAvatar.error}` });
        }
        updates.userAvatar = checkedAvatar.url;
      } else {
        updates.userAvatar = '';
      }
    }
    if (userId !== undefined && req.user!.role === 'admin') updates.userId = String(userId).trim();

    // Soundtrack / Audio configuration
    if (music !== undefined) {
      if (music && typeof music === 'object' && music.url) {
        const checkedMusicUrl = validateSafeAssetUrl(String(music.url));
        if (!checkedMusicUrl.ok) {
          return res.status(400).json({ success: false, error: `Invalid music URL: ${checkedMusicUrl.error}` });
        }
        updates.music = { ...music, url: checkedMusicUrl.url };
      } else {
        updates.music = music;
      }
    } else if (audioUrl !== undefined || soundtrackTitle !== undefined) {
      let safeAudioUrl = item.music?.url || undefined;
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
        title: soundtrackTitle || item.music?.title || 'Original Sound Track',
        artist: userName || item.userName || 'Masti Creator',
        url: safeAudioUrl
      };
    }

    // Auto extract and merge hashtags and mentions if caption or title is provided
    const combinedText = `${updates.title || item.title || ''} ${updates.caption || item.caption || ''}`;
    const autoHashtags = (combinedText.match(/#[a-zA-Z0-9_\u0900-\u097F]+/g) || []).map(t => t.replace('#', '').trim());
    const autoMentions = (combinedText.match(/@[a-zA-Z0-9_.]+/g) || []).map(m => m.replace('@', '').trim());

    if (hashtags !== undefined) {
      updates.hashtags = Array.isArray(hashtags) ? hashtags : [hashtags];
    } else if (autoHashtags.length > 0) {
      updates.hashtags = Array.from(new Set([...(item.hashtags || []), ...autoHashtags]));
    }

    if (mentions !== undefined) {
      updates.mentions = Array.isArray(mentions) ? mentions : [mentions];
    } else if (autoMentions.length > 0) {
      updates.mentions = Array.from(new Set([...(item.mentions || []), ...autoMentions]));
    }

    if (tags !== undefined) {
      if (Array.isArray(tags)) {
        updates.tags = tags.map(t => String(t).trim().toLowerCase()).filter(Boolean);
      } else if (typeof tags === 'string') {
        updates.tags = tags.split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
      }
    } else if (autoHashtags.length > 0) {
      const mergedTags = new Set((item.tags || []).map(t => t.toLowerCase()));
      autoHashtags.forEach(h => mergedTags.add(h.toLowerCase()));
      updates.tags = Array.from(mergedTags);
    }

    const updated = db.updateMediaFile(id, updates);

    // If music/soundtrack is updated, trigger notification for the user
    if (updated && updated.userId && (updates.music !== undefined || soundtrackTitle !== undefined)) {
      db.createNotification({
        userId: updated.userId,
        actorId: req.user?.id || 'usr_anonymous',
        actorName: req.user?.name || 'Masti Creator',
        type: 'system',
        title: 'Soundtrack Track Updated!',
        message: `A new song/soundtrack "${updated.music?.title || 'Track'}" has been linked to your video "${updated.title}"!`,
        mediaId: updated.id,
        mediaThumbnail: updated.thumbnailUrl || updated.fileUrl
      });
    }

    return res.json({
      success: true,
      message: 'Media updated successfully',
      data: updated ? enrichMediaItem(updated, req) : updated
    });
  } catch (err: any) {
    return res.status(Number(err?.statusCode) || 500).json({ success: false, error: err?.message || 'Failed to update media' });
  }
});

const handleRevokeMediaLinks = (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id } = req.params;
    const item = db.getMediaById(id);
    if (!item) {
      return res.status(404).json({ success: false, error: 'Media file not found' });
    }
    if (req.user!.role !== 'admin' && item.userId !== req.user!.id) {
      return res.status(403).json({ success: false, error: 'You do not have permission to revoke links for this media file' });
    }
    const updated = db.revokeMediaLinks(id);
    if (!updated) {
      return res.status(404).json({ success: false, error: 'Media file not found' });
    }
    return res.json({
      success: true,
      message: 'Previously issued private media links revoked successfully',
      tokenVersion: (updated as any).tokenVersion,
      data: enrichMediaItem(updated, req)
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Failed to revoke media links' });
  }
};

router.post('/:id/revoke-links', authenticate, handleRevokeMediaLinks);
router.delete('/:id/links', authenticate, handleRevokeMediaLinks);

// 5.1 Set Official Poster / Thumbnail for Media (Audio/Video/Image)
router.post('/:id/poster', authenticate, posterUpload.single('poster'), (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id } = req.params;
    const item = db.getMediaById(id);

    if (!item) {
      return res.status(404).json({ success: false, error: 'Media file not found' });
    }

    if (req.user!.role !== 'admin' && item.userId !== req.user!.id) {
      return res.status(403).json({
        success: false,
        error: 'You do not have permission to modify this media file'
      });
    }

    let posterUrl: string | undefined = undefined;

    if (req.file) {
      posterUrl = getPublicFileUrl(req, req.file.filename);
    } else if (req.body.posterUrl) {
      const checkedPoster = validateSafeAssetUrl(String(req.body.posterUrl).trim());
      if (!checkedPoster.ok) {
        return res.status(400).json({ success: false, error: `Invalid posterUrl: ${checkedPoster.error}` });
      }
      posterUrl = checkedPoster.url;
    } else if (req.body.posterUrl === null || req.body.posterUrl === '') {
      posterUrl = undefined;
    }

    const updated = db.updateMediaFile(id, {
      posterUrl: posterUrl,
      thumbnailUrl: posterUrl
    });

    if (updated && updated.userId) {
      db.createNotification({
        userId: updated.userId,
        actorId: req.user?.id || 'usr_anonymous',
        actorName: req.user?.name || 'Masti Creator',
        type: 'system',
        title: 'Video Cover Poster Updated!',
        message: `Official cover poster image has been updated for your video "${updated.title}"!`,
        mediaId: updated.id,
        mediaThumbnail: updated.thumbnailUrl || updated.fileUrl
      });
    }

    return res.json({
      success: true,
      message: 'Official poster updated successfully',
      data: updated
    });
  } catch (err: any) {
    console.error('Error setting media poster:', err);
    return res.status(500).json({ success: false, error: err.message || 'Failed to set official poster' });
  }
});

// 6. Delete Media Item
router.delete('/:id', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id } = req.params;
    const item = db.getMediaById(id);

    if (!item) {
      return res.status(404).json({ success: false, error: 'Media file not found' });
    }

    // Permission check: owner or admin can delete
    if (req.user?.role !== 'admin' && item.userId !== req.user?.id) {
      return res.status(403).json({
        success: false,
        error: 'You do not have permission to delete this media file'
      });
    }

    const deleted = db.deleteMediaFile(id);
    if (!deleted) {
      return res.status(500).json({ success: false, error: 'Failed to delete file from storage' });
    }

    return res.json({
      success: true,
      message: 'Media file deleted successfully',
      id
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: 'Delete operation failed' });
  }
});

// 7. Batch Delete Media Items
router.post('/batch-delete', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ success: false, error: 'Please provide an array of media IDs' });
    }

    // Filter permitted items
    const permittedIds = ids.filter(id => {
      const item = db.getMediaById(id);
      if (!item) return false;
      return req.user?.role === 'admin' || item.userId === req.user?.id;
    });

    const count = db.deleteBatchMedia(permittedIds);

    return res.json({
      success: true,
      message: `Deleted ${count} media file(s)`,
      deletedCount: count
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: 'Batch delete operation failed' });
  }
});

// 8. Stats Overview (Strictly scoped to authenticated user; Admin gets global stats)
router.get('/stats/overview', authenticate, (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    const isAdmin = req.user.role === 'admin';
    const stats = db.getStats(isAdmin ? undefined : req.user.id);
    if (!isAdmin) {
      stats.totalUsers = 1;
      stats.totalChats = db.getUserChatThreads(req.user.id).length;
    }
    return res.json({
      success: true,
      data: stats
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: 'Failed to retrieve stats' });
  }
});

export default router;
