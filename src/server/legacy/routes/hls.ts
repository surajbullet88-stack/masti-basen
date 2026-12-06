// @ts-nocheck
import { Router, Response } from '../shims/express';
import { db } from '../db';
import { AuthenticatedRequest, optionalAuth, signUploadUrlPath } from '../middleware/auth';
import {
  buildMasterM3u8,
  isSafeHlsSegmentFilename,
  normalizeStorageKey,
  REAL_QUALITY_LEVELS,
  rewriteVariantPlaylistUrls,
} from '../services/videoQuality';

const router = Router();
const PLAYLIST_MIME = 'application/vnd.apple.mpegurl';

function getVisibleVideo(req: AuthenticatedRequest, res: Response) {
  const item = db.getMediaById(req.params.id);
  if (!item || item.mediaType !== 'video') {
    res.status(404).json({ success: false, error: 'Video not found' });
    return null;
  }
  if (item.visibility === 'private' && req.user?.role !== 'admin' && (!req.user || !req.user.id || req.user.id !== item.userId)) {
    res.status(403).json({ success: false, error: 'Access denied: Private video' });
    return null;
  }
  return item;
}

function getHlsEntry(item: any, quality: string) {
  if (quality !== 'original' && !(REAL_QUALITY_LEVELS as readonly string[]).includes(quality)) {
    return null;
  }
  if (quality !== 'original' && !item.qualityFiles?.[quality]) return null;
  const entry = item.hlsFiles?.[quality];
  return entry?.playlist && Array.isArray(entry.segments) && entry.segments.length > 0 ? entry : null;
}

router.get('/:id/master.m3u8', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const item = getVisibleVideo(req, res);
    if (!item) return;

    const hasPlayableHls = Boolean(
      (item.hlsFiles?.original?.playlist && item.hlsFiles?.original?.segments?.length) ||
      REAL_QUALITY_LEVELS.some(quality => item.qualityFiles?.[quality] && item.hlsFiles?.[quality]?.playlist && item.hlsFiles?.[quality]?.segments?.length)
    );
    if (!hasPlayableHls) {
      return res.status(404).json({ success: false, error: 'Adaptive stream is not ready' });
    }

    const dataSaver = req.query.dataSaver === '1' || req.query.dataSaver === 'true';
    const downlinkMbps = Number(req.query.downlinkMbps);
    const bufferHealthSec = Number(req.query.bufferHealthSec);
    const manifest = buildMasterM3u8({
      item,
      baseUrl: '',
      dataSaver,
      maxQuality: req.query.maxQuality,
      networkType: req.query.networkType,
      ...(Number.isFinite(downlinkMbps) && downlinkMbps > 0 ? { downlinkMbps } : {}),
      ...(Number.isFinite(bufferHealthSec) && bufferHealthSec >= 0 ? { bufferHealthSec } : {}),
    });
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', item.visibility === 'private' ? 'private, no-store' : 'public, max-age=120');
    res.type(PLAYLIST_MIME);
    return res.send(manifest);
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to build video playlist' });
  }
});

router.get('/:id/:quality/index.m3u8', optionalAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const item = getVisibleVideo(req, res);
    if (!item) return;

    const entry = getHlsEntry(item, req.params.quality);
    const playlistKey = normalizeStorageKey(String(entry?.playlist || ''));
    if (!entry || !playlistKey || typeof (req as any)._readUploadText !== 'function') {
      return res.status(404).json({ success: false, error: 'HLS quality is not ready' });
    }

    const playlist = await (req as any)._readUploadText(playlistKey);
    const segmentBase = `/api/v1/hls/${encodeURIComponent(item.id)}/${encodeURIComponent(req.params.quality)}/segment`;
    const rewritten = rewriteVariantPlaylistUrls(playlist, segmentBase);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', item.visibility === 'private' ? 'private, no-store' : 'public, max-age=300');
    res.type(PLAYLIST_MIME);
    return res.send(rewritten);
  } catch {
    return res.status(404).json({ success: false, error: 'HLS playlist not found' });
  }
});

router.get('/:id/:quality/segment/:filename', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  const item = getVisibleVideo(req, res);
  if (!item) return;

  const entry = getHlsEntry(item, req.params.quality);
  const filename = normalizeStorageKey(req.params.filename || '');
  if (!entry || !filename || filename.includes('/') || !isSafeHlsSegmentFilename(filename)) {
    return res.status(404).json({ success: false, error: 'HLS segment not found' });
  }

  const storedKeys = [...(Array.isArray(entry.segments) ? entry.segments : []), entry.initSegment]
    .map((key: string | undefined) => normalizeStorageKey(String(key || '')))
    .filter(Boolean);
  const storedKey = storedKeys.find((key: string) => key.split('/').at(-1) === filename);
  if (!storedKey) {
    return res.status(404).json({ success: false, error: 'HLS segment not found' });
  }

  const encodedKey = storedKey.split('/').map(encodeURIComponent).join('/');
  const tokenVersion = Math.max(1, Number((item as any).tokenVersion) || 1);
  const redirectTarget = signUploadUrlPath(`/uploads/${encodedKey}`, item.visibility === 'private', 3600, tokenVersion, item.id);
  if (!redirectTarget.startsWith('/uploads/') || redirectTarget.startsWith('//') || redirectTarget.startsWith('/\\')) {
    return res.status(400).json({ success: false, error: 'Blocked unsafe segment redirect' });
  }
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cache-Control', item.visibility === 'private' ? 'private, no-store' : 'public, max-age=3600');
  return res.redirect(redirectTarget);
});

export default router;