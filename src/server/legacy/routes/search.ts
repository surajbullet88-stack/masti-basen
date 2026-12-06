// @ts-nocheck
import { Router, Request, Response } from '../shims/express';
import { db } from '../db';
import { optionalAuth, AuthenticatedRequest } from '../middleware/auth';
import { buildQualityOptions } from '../services/videoQuality';

const router = Router();

const getBaseUrl = (req: any) => {
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
  return host ? `${proto}://${host}` : '';
};

// GET /api/v1/search?query=text&type=videos|users|hashtags
router.get('/', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const rawQuery = (req.query.query || req.query.q || req.query.search || '') as string;
    const query = rawQuery.trim().toLowerCase();
    const type = ((req.query.type as string) || 'all').toLowerCase();
    const limit = parseInt(req.query.limit as string, 10) || 50;
    const baseUrl = getBaseUrl(req);

    if (!query) {
      return res.json({
        success: true,
        query: '',
        type,
        totalMatches: 0,
        results: [],
        data: {
          videos: [],
          users: [],
          hashtags: []
        }
      });
    }

    const canDelegate = req.user?.role === 'admin' && req.authMethod === 'apiKey';
    const searcherId = canDelegate
      ? ((req.query.userId as string) || (req.headers['x-user-id'] as string) || req.user?.id)
      : req.user?.id;
    if (searcherId) {
      const canonicalSearcher = db.resolveCanonicalUserId(searcherId);
      db.addSearchHistory(canonicalSearcher || searcherId, rawQuery.trim());
    }

    const cleanTagQuery = query.replace(/^#/, '');

    // 1. Search Videos (titles, descriptions/captions, hashtags, creator name) — exclude private videos unless owner or admin
    const isAdmin = req.user?.role === 'admin';
    const allVideos = db.getAllMedia({ mediaType: 'video' }).filter(v =>
      v.visibility !== 'private' || isAdmin || (req.user && v.userId === req.user.id)
    );
    const matchedVideos = allVideos.filter(v => {
      const matchTitle = (v.title || '').toLowerCase().includes(query);
      const matchCaption = (v.caption || '').toLowerCase().includes(query);
      const matchOriginalName = (v.originalName || '').toLowerCase().includes(query);
      const matchCreator = (v.userName || '').toLowerCase().includes(query);
      const matchTags = Array.isArray(v.tags) && v.tags.some((t: string) => 
        t.toLowerCase().includes(cleanTagQuery) || t.toLowerCase().includes(query)
      );
      return matchTitle || matchCaption || matchOriginalName || matchCreator || matchTags;
    }).slice(0, limit).map(item => {
      const { qualities, qualityUrls } = buildQualityOptions(item.id, baseUrl, item.width, item.height, item.qualityFiles);
      const creator = db.findUserByIdentifier(item.userId) || db.findUserByEmail(item.userEmail || '');
      const { userEmail: _ue, ...safeItem } = item as any;
      return {
        ...(isAdmin || (req.user && item.userId === req.user.id) ? item : safeItem),
        videoUrl: item.fileUrl.startsWith('/') ? `${baseUrl}${item.fileUrl}` : item.fileUrl,
        thumbnailUrl: item.posterUrl ? (item.posterUrl.startsWith('/') ? `${baseUrl}${item.posterUrl}` : item.posterUrl) : item.fileUrl,
        qualities,
        qualityUrls,
        profile: {
          id: creator?.id || item.userId,
          name: creator?.name || item.userName,
          username: creator?.username,
          avatarUrl: (creator as any)?.avatarUrl || item.userAvatar || '',
          isVerified: Boolean(creator?.isVerified)
        }
      };
    });

    // 2. Search Users / Creators (only admins match/receive user emails)
    const allUsers = db.getUsers();
    const matchedUsers = allUsers.filter(u => {
      const matchName = (u.name || '').toLowerCase().includes(query);
      const matchUsername = (u.username || '').toLowerCase().includes(query);
      const matchBio = ((u as any).bio || '').toLowerCase().includes(query);
      const matchEmail = isAdmin && (u.email || '').toLowerCase().includes(query);
      return matchName || matchUsername || matchBio || matchEmail;
    }).slice(0, limit).map(u => ({
      id: u.id,
      name: u.name,
      username: u.username || (u.email ? u.email.split('@')[0] : `user_${u.id.slice(0, 6)}`),
      ...(isAdmin || req.user?.id === u.id ? { email: u.email } : {}),
      avatarUrl: (u as any).avatarUrl || '',
      bio: (u as any).bio || '',
      socialLinks: (u as any).socialLinks || {},
      isVerified: Boolean(u.isVerified),
      followersCount: u.followersCount || 0,
      followingCount: u.followingCount || 0
    }));

    // 3. Search Hashtags (aggregated tags and hashtags from visible videos only)
    const hashtagMap = new Map<string, number>();
    for (const v of allVideos) {
      if (Array.isArray(v.tags)) {
        for (const t of v.tags) {
          const tagClean = t.toLowerCase().replace(/^#/, '');
          if (tagClean.includes(cleanTagQuery)) {
            hashtagMap.set(tagClean, (hashtagMap.get(tagClean) || 0) + 1);
          }
        }
      }
      if (v.caption) {
        const hashMatches = v.caption.match(/#[a-zA-Z0-9_\u0900-\u097F]+/g) || [];
        for (const hm of hashMatches) {
          const tagClean = hm.toLowerCase().replace(/^#/, '');
          if (tagClean.includes(cleanTagQuery)) {
            hashtagMap.set(tagClean, (hashtagMap.get(tagClean) || 0) + 1);
          }
        }
      }
    }

    const matchedHashtags = Array.from(hashtagMap.entries())
      .map(([tag, count]) => ({
        hashtag: `#${tag}`,
        tag,
        videoCount: count
      }))
      .sort((a, b) => b.videoCount - a.videoCount)
      .slice(0, limit);

    // Structure response according to requested `type`
    let results: any[] = [];
    if (type === 'videos') {
      results = matchedVideos;
    } else if (type === 'users' || type === 'creators') {
      results = matchedUsers;
    } else if (type === 'hashtags' || type === 'tags') {
      results = matchedHashtags;
    } else {
      // type === 'all'
      results = [
        ...matchedVideos.map(v => ({ type: 'video', ...v })),
        ...matchedUsers.map(u => ({ type: 'user', ...u })),
        ...matchedHashtags.map(h => ({ type: 'hashtag', ...h }))
      ];
    }

    return res.json({
      success: true,
      query: rawQuery,
      type,
      totalMatches: results.length,
      results,
      videos: matchedVideos,
      users: matchedUsers,
      hashtags: matchedHashtags,
      data: {
        videos: matchedVideos,
        users: matchedUsers,
        hashtags: matchedHashtags,
        results
      }
    });
  } catch (err: any) {
    console.error('Search error:', err);
    return res.status(500).json({ success: false, error: err.message || 'Failed to perform search' });
  }
});

export default router;
