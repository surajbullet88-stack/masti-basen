// @ts-nocheck
import express from './shims/express';
import path from 'pathe';
import fs from './shims/fs';
import authRouter from './routes/auth';
import mediaRouter from './routes/media';
import keysRouter from './routes/keys';
import adminRouter from './routes/admin';
import socialRouter from './routes/social';
import videosRouter from './routes/videos';
import searchRouter from './routes/search';
import hlsRouter from './routes/hls';
import challengesRouter from './routes/challenges';
import { db } from './db';
import { authenticate, requireAdmin } from './middleware/auth';



const app = express();
const PORT = 3000;

// Helper to build API Root Discovery Payload
const getApiRootDiscovery = (req: express.Request) => {
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'masti-basen.lovable.app';
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
  const baseUrl = `${proto}://${host}`;
  const admob = db.getAdMobConfig();
  const stats = db.getStats();

  return {
    success: true,
    status: 'online',
    service: 'MastiBase Cloud Backend & Media Delivery Engine',
    version: '2.5.0',
    timestamp: new Date().toISOString(),
    config: {
      baseUrl,
      authHeader: 'x-api-key'
    },
    admob: {
      isAdMobEnabled: Boolean(admob.isAdMobEnabled),
      isMonetizationEnabled: Boolean(admob.isMonetizationEnabled),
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
    stats: {
      totalVideos: stats.totalVideos,
      totalUsers: stats.totalUsers,
      totalLikes: stats.totalLikes,
      totalComments: stats.totalComments,
      totalShares: stats.totalShares
    },
    endpoints: {
      auth: {
        emailSync: `${baseUrl}/api/auth/email-sync`,
        firebaseLogin: `${baseUrl}/api/auth/firebase-login`,
        syncedProfile: `${baseUrl}/api/v1/social/user/:email/synced-profile`
      },
      feed: {
        videoFeed: `${baseUrl}/api/videos/feed`,
        qualities: ['1080p', '720p', '460p', '360p', '260p', 'auto'],
        hlsMaster: `${baseUrl}/api/v1/hls/:videoId/master.m3u8`,
        hlsDataSaver: `${baseUrl}/api/v1/hls/:videoId/master.m3u8?dataSaver=1`
      },
      social: {
        like: `${baseUrl}/api/v1/social/like`,
        comment: `${baseUrl}/api/v1/social/comment`,
        comments: `${baseUrl}/api/v1/social/comments/:mediaId`,
        follow: `${baseUrl}/api/v1/social/follow`,
        bookmark: `${baseUrl}/api/v1/social/bookmark`,
        bookmarks: `${baseUrl}/api/v1/social/bookmarks/:email`,
        share: `${baseUrl}/api/v1/social/share`
      },
      media: {
        upload: `${baseUrl}/api/v1/media/upload`,
        streaming: `${baseUrl}/uploads/:filename`,
        hlsMaster: `${baseUrl}/api/v1/hls/:videoId/master.m3u8`
      },
      monetization: {
        stats: `${baseUrl}/api/v1/social/monetization/:email`,
        payout: `${baseUrl}/api/v1/social/monetization/payout`
      },
      challenges: {
        my: `${baseUrl}/api/v1/challenges/my`,
        user: `${baseUrl}/api/v1/challenges/user/:userId`,
        verify: `${baseUrl}/api/v1/challenges/:id/verify`,
        walletTransactions: `${baseUrl}/api/v1/challenges/wallet/transactions`,
        admin: `${baseUrl}/api/v1/challenges/admin`
      },
      webrtcCalling: {
        initiate: `${baseUrl}/api/v1/social/call`,
        signal: `${baseUrl}/api/v1/social/call/signal`,
        signals: `${baseUrl}/api/v1/social/call/signals/:receiverId`,
        status: `${baseUrl}/api/v1/social/call/status`
      },
      chat: {
        send: `${baseUrl}/api/v1/social/chat/send`,
        conversation: `${baseUrl}/api/v1/social/chat/conversation?user1=...&user2=...`,
        threads: `${baseUrl}/api/v1/social/chat/threads/:userId`
      },
      search: {
        query: `${baseUrl}/api/v1/search?query=...&type=all|videos|users|hashtags`
      },
      admobConfig: `${baseUrl}/api/videos/admob`
    }
  };
};

// API Routes
app.use(['/api/v1/auth', '/api/auth'], authRouter);
app.use(['/api/v1/videos', '/api/videos'], videosRouter);
app.use(['/api/v1/media', '/api/media'], mediaRouter);
app.use(['/api/v1/hls', '/api/hls'], hlsRouter);
app.use(['/api/v1/keys', '/api/keys'], keysRouter);
app.use(['/api/v1/admin', '/api/admin'], adminRouter);
app.use(['/api/v1/social', '/api/social', '/api/v1/users', '/api/users'], socialRouter);
app.use(['/api/v1/search', '/api/search'], searchRouter);
app.use(['/api/v1/challenges', '/api/challenges'], challengesRouter);

// AdMob standalone endpoint alias
app.get(['/api/v1/admob', '/api/admob'], (_req, res) => {
  const admob = db.getAdMobConfig();
  return res.status(200).json({
    success: true,
    data: admob,
    ...admob,
    reelsAdFrequency: admob.adFrequency || 4
  });
});

app.post(['/api/v1/admob', '/api/admob'], authenticate, requireAdmin, (req, res) => {
  try {
    const updated = db.updateAdMobConfig(req.body || {});
    return res.status(200).json({
      success: true,
      message: 'Google AdMob settings updated successfully! Changes will reflect live in Masti Video App.',
      data: updated,
      ...updated,
      reelsAdFrequency: updated.adFrequency || 4
    });
  } catch (err: any) {
    const status = Number(err?.statusCode) || 400;
    return res.status(status).json({ success: false, error: err.message || 'Failed to update AdMob config' });
  }
});

const UPDATED_FILES_CATEGORIES = {
  routing_and_types: [
    'src/routes/index.tsx',
    'src/legacy-app/types.ts',
    'src/legacy-app/services/api.ts',
  ],
  frontend_admin_and_connect: [
    'src/legacy-app/components/MonetizeToolHub.tsx',
    'src/legacy-app/components/UserMonetizationCard.tsx',
    'src/legacy-app/components/CreatorChallengesManager.tsx',
    'src/legacy-app/components/ConnectHub.tsx',
    'src/legacy-app/components/EasyConnectWizard.tsx',
  ],
  backend_routes_and_db: [
    'src/server/legacy/db.ts',
    'src/server/legacy/routes/admin.ts',
    'src/server/legacy/routes/social.ts',
    'src/server/legacy/routes/challenges.ts',
    'src/server/legacy/app.ts',
  ],
  tests: [
    'src/server/legacy/services/creatorChallenge.test.ts',
  ],
};

const ALLOWED_UPDATE_FILES = new Set<string>(
  Object.values(UPDATED_FILES_CATEGORIES).flat()
);

// One-click ZIP (or allowlisted single-file) download endpoint for all updated files
app.get(['/api/v1/download-updates', '/api/download-updates'], async (req, res) => {
  try {
    const nodeFs = await import('node:fs');
    const requestedFile = typeof req.query?.file === 'string' ? req.query.file.trim() : '';

    if (requestedFile) {
      if (!ALLOWED_UPDATE_FILES.has(requestedFile)) {
        return res.status(404).json({ success: false, error: 'Requested file is not in updated files list' });
      }
      const absFilePath = path.resolve(process.cwd(), requestedFile);
      if (!absFilePath.startsWith(path.resolve(process.cwd(), 'src') + path.sep) || !nodeFs.existsSync(absFilePath)) {
        return res.status(404).json({ success: false, error: 'Updated file not found' });
      }
      const content = nodeFs.readFileSync(absFilePath);
      const fileName = path.basename(requestedFile);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Content-Length', String(content.byteLength));
      return res.status(200).send(content);
    }

    const zipPath = path.resolve(process.cwd(), 'public/downloads/masti-updated-files-today.zip');
    if (nodeFs.existsSync(zipPath)) {
      const buf = nodeFs.readFileSync(zipPath);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="masti-updated-files-today.zip"');
      res.setHeader('Content-Length', String(buf.byteLength));
      return res.status(200).send(buf);
    }
    return res.status(404).json({ success: false, error: 'Update archive not found' });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// JSON list of all updated files with per-file download links
app.get(['/api/v1/updated-files', '/api/updated-files'], (req, res) => {
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
  const baseUrl = host ? `${proto}://${host}` : '';
  const files = Array.from(ALLOWED_UPDATE_FILES).map((filePath) => ({
    path: filePath,
    downloadUrl: `${baseUrl}/api/download-updates?file=${encodeURIComponent(filePath)}`,
  }));
  return res.status(200).json({
    success: true,
    downloadZipUrl: `${baseUrl}/api/v1/download-updates`,
    directZipUrl: `${baseUrl}/api/download-updates`,
    totalFiles: files.length,
    files,
    updatedCategories: UPDATED_FILES_CATEGORIES,
  });
});

// API Root Discovery & Health Endpoints
app.get(['/api', '/api/v1', '/api/health', '/api/v1/health', '/api/status', '/api/discovery'], (req, res) => {
  res.status(200).json(getApiRootDiscovery(req));
});

// API Root interceptor for direct API requests to "/"
app.use((req, res, next) => {
  if (req.path === '/' || req.path === '') {
    const isApiRequest = Boolean(
      req.headers['x-api-key'] ||
      (req.headers.accept && req.headers.accept.includes('application/json')) ||
      req.query.format === 'json'
    );
    if (isApiRequest) {
      return res.status(200).json(getApiRootDiscovery(req));
    }
  }
  next();
});

// Trailing error handler (ensures Multer/validation middleware errors return structured HTTP 4xx/5xx JSON)
app.use((err: any, _req: any, res: any, _next: any) => {
  const status = Number(err?.statusCode || err?.status) || 400;
  return res.status(status >= 400 && status < 600 ? status : 400).json({
    success: false,
    error: err?.message || 'Request validation failed'
  });
});

export default app;

