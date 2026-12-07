// @ts-nocheck
import fs from './shims/fs';
import path from 'pathe';
import bcrypt from 'bcryptjs';
bcrypt.setRandomFallback((n: number) => {
  try { return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(n))); }
  catch { return Array.from({ length: n }, () => Math.floor(Math.random() * 256)); }
});
import { v4 as uuidv4 } from 'uuid';
import { sha256 } from '@noble/hashes/sha2.js';
import { User, MediaFile, ApiKey, Like, Save, Comment, Share, Follow, ChatMessage, Notification, SearchHistoryItem, ReportItem, SupportTicket, PayoutTransaction, TransactionHistoryEntry, MonetizationData, VideoFeedItem, AdMobConfig, WatchEvent, PayoutBankKycDetails, PayoutMethod, PanVerificationStatus, ChallengeStatus, ChallengeTargetMode, ChallengeVideoProgress, CreatorChallenge, CreatorChallengeProgress, ChallengeViewEvent, WalletTransaction } from '@/legacy-app/types';
import { buildQualityOptions, buildAdaptiveStreamMeta } from './services/videoQuality';
import {
  buildUserInterestProfile,
  rankVideoFeed,
  summarizeUserInterests,
  FeedMode,
  WatchTelemetryInput
} from './services/recommendation';
import { validateSafeAssetUrl, validateRemoteMediaUrl } from './services/urlSafety';
import { resolveContainedPath, sanitizeFolderName } from './services/uploadSafety';
import { normalizeStorageKey } from './services/videoQuality';
import { normalizeMediaBaseUrl } from './middleware/auth';

export const SELF_TARGET_ADMIN_ERROR =
  'Admins cannot modify, credit, bonus, or approve payouts for their own account';

function getNodeFs(): typeof import('node:fs') | null {
  try {
    const getter = (process as any)?.getBuiltinModule;
    return typeof getter === 'function' ? getter('node:fs') : null;
  } catch {
    return null;
  }
}

function generateRandomApiKey(): string {
  try {
    const bytes = new Uint8Array(12);
    globalThis.crypto.getRandomValues(bytes);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return `mb_live_${hex}`;
  } catch {
    return 'mb_live_' + uuidv4().replace(/-/g, '').slice(0, 24);
  }
}

const DATA_DIR = path.resolve('/tmp', 'mastibase-data');
const UPLOADS_DIR = path.resolve('/tmp', 'mastibase-uploads');
const DB_FILE = path.join(DATA_DIR, 'mastibash_db.json');

// Ensure directories exist
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

interface DatabaseSchema {
  users: User[];
  media_files: MediaFile[];
  api_keys: ApiKey[];
  likes: Like[];
  saves: Save[];
  comments: Comment[];
  shares: Share[];
  follows: Follow[];
  chats: ChatMessage[];
  notifications: Notification[];
  search_history: SearchHistoryItem[];
  watch_history: WatchEvent[];
  reports: ReportItem[];
  support_tickets: SupportTicket[];
  payouts: PayoutTransaction[];
  transaction_history: TransactionHistoryEntry[];
  creator_challenges: CreatorChallenge[];
  creator_challenge_progress: CreatorChallengeProgress[];
  challenge_view_events: ChallengeViewEvent[];
  verified_watch_sessions?: Array<{ tokenHash: string; mediaId: string; viewerId: string; startedAt: number; expiresAt: number }>;
  wallet_transactions: WalletTransaction[];
  revoked_api_keys?: string[];
  revoked_internal_tokens?: Array<{ tokenHash: string; expiresAt: number }>;
  admob_config?: AdMobConfig;
}

class Database {
  private data: DatabaseSchema = {
    users: [],
    media_files: [],
    api_keys: [],
    likes: [],
    saves: [],
    comments: [],
    shares: [],
    follows: [],
    chats: [],
    notifications: [],
    search_history: [],
    watch_history: [],
    reports: [],
    support_tickets: [],
    payouts: [],
    transaction_history: [],
    creator_challenges: [],
    creator_challenge_progress: [],
    challenge_view_events: [],
    verified_watch_sessions: [],
    wallet_transactions: [],
    revoked_api_keys: [],
    revoked_internal_tokens: [],
    admob_config: {
      appId: 'ca-app-pub-3940256099942544~3347511713',
      bannerAdUnitId: 'ca-app-pub-3940256099942544/6300978111',
      interstitialAdUnitId: 'ca-app-pub-3940256099942544/1033173712',
      rewardedAdUnitId: 'ca-app-pub-3940256099942544/5224354917',
      nativeAdUnitId: 'ca-app-pub-3940256099942544/2247696110',
      appOpenAdUnitId: 'ca-app-pub-3940256099942544/9257395921',
      customAdUnits: [],
      isAdMobEnabled: true,
      isMonetizationEnabled: true,
      testMode: true,
      adFrequency: 4,
      reelsAdFrequency: 4,
      isVideoCallingEnabled: true,
      isAudioCallingEnabled: true,
      isVirtualGiftingEnabled: false,
      isBadgesEnabled: false,
      isSubscriptionsEnabled: false,
      isStarsEnabled: false,
      isPremiumGoldEnabled: false,
      isVerificationEnabled: true,
      isLiveStreamingEnabled: false,
      isReferralEnabled: false,
      isCoinStoreEnabled: false,
      isMaintenanceMode: false,
      minWithdrawalAmount: 500,
      earningRatePer1000Views: 10,
      announcementText: 'Welcome to Masti Video App! Earn coins by watching and creating reels.',
      isUploadAllowed: true,
      appVersion: '1.0.0',
      forceUpdate: false,
      updateUrl: 'https://play.google.com/store',
      theme: {
        primaryColor: '#6366f1', // Indigo
        secondaryColor: '#db2777', // Pink
        fontFamily: 'modern',
        borderRadius: 16,
        layoutType: 'reels',
        iconStyle: 'outline',
        isDarkMode: true,
        cameraEngine: 'expo'
      },
      updatedAt: new Date().toISOString()
    }
  };
  private liveViewers: Map<string, number> = new Map();
  private callSignals: Array<{ id: string; senderId: string; receiverId: string; type: string; payload: any; createdAt: string }> = [];
  private activeCallsList: Array<{ callId: string; callerId: string; receiverId: string; status: 'ringing' | 'connected' | 'ended'; callType: 'audio' | 'video'; createdAt: string }> = [];
  private pendingDeletedUploadKeys: Set<string> = new Set();
  private isLoaded = false;

  constructor() {
    this.init();
  }

  private init() {
    const backupFile = `${DB_FILE}.backup`;
    let loaded = false;

    if (fs.existsSync(DB_FILE)) {
      try {
        const raw = fs.readFileSync(DB_FILE, 'utf-8');
        const parsed = JSON.parse(raw);
        this.data = {
          users: Array.isArray(parsed.users) ? parsed.users : [],
          media_files: Array.isArray(parsed.media_files) ? parsed.media_files : [],
          api_keys: Array.isArray(parsed.api_keys) ? parsed.api_keys : [],
          likes: Array.isArray(parsed.likes) ? parsed.likes : [],
          saves: Array.isArray(parsed.saves) ? parsed.saves : [],
          comments: Array.isArray(parsed.comments) ? parsed.comments : [],
          shares: Array.isArray(parsed.shares) ? parsed.shares : [],
          follows: Array.isArray(parsed.follows) ? parsed.follows : [],
          chats: Array.isArray(parsed.chats) ? parsed.chats : [],
          notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
          search_history: Array.isArray(parsed.search_history) ? parsed.search_history : [],
          watch_history: Array.isArray(parsed.watch_history) ? parsed.watch_history : [],
          reports: Array.isArray(parsed.reports) ? parsed.reports : [],
          support_tickets: Array.isArray(parsed.support_tickets) ? parsed.support_tickets : [],
          payouts: Array.isArray(parsed.payouts) ? parsed.payouts : [],
          transaction_history: Array.isArray(parsed.transaction_history) ? parsed.transaction_history : [],
          creator_challenges: Array.isArray(parsed.creator_challenges) ? parsed.creator_challenges : [],
          creator_challenge_progress: Array.isArray(parsed.creator_challenge_progress) ? parsed.creator_challenge_progress : [],
          challenge_view_events: Array.isArray(parsed.challenge_view_events) ? parsed.challenge_view_events : [],
          verified_watch_sessions: Array.isArray(parsed.verified_watch_sessions) ? parsed.verified_watch_sessions : [],
          wallet_transactions: Array.isArray(parsed.wallet_transactions) ? parsed.wallet_transactions : [],
          revoked_internal_tokens: Array.isArray(parsed.revoked_internal_tokens) ? parsed.revoked_internal_tokens : [],
          admob_config: parsed.admob_config ? { ...this.data.admob_config, ...parsed.admob_config } : this.data.admob_config
        };
        this.isLoaded = true;
        loaded = true;
        console.log(`[Database] Loaded permanent data: ${this.data.users.length} users, ${this.data.media_files.length} media files, ${this.data.chats.length} chats.`);
      } catch (err) {
        console.error('[Database] Error reading main database file:', err);
      }
    }

    // If main file failed to parse or was missing, attempt recovery from backup
    if (!loaded && fs.existsSync(backupFile)) {
      try {
        const rawBackup = fs.readFileSync(backupFile, 'utf-8');
        const parsed = JSON.parse(rawBackup);
        this.data = {
          users: Array.isArray(parsed.users) ? parsed.users : [],
          media_files: Array.isArray(parsed.media_files) ? parsed.media_files : [],
          api_keys: Array.isArray(parsed.api_keys) ? parsed.api_keys : [],
          likes: Array.isArray(parsed.likes) ? parsed.likes : [],
          saves: Array.isArray(parsed.saves) ? parsed.saves : [],
          comments: Array.isArray(parsed.comments) ? parsed.comments : [],
          shares: Array.isArray(parsed.shares) ? parsed.shares : [],
          follows: Array.isArray(parsed.follows) ? parsed.follows : [],
          chats: Array.isArray(parsed.chats) ? parsed.chats : [],
          notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
          search_history: Array.isArray(parsed.search_history) ? parsed.search_history : [],
          watch_history: Array.isArray(parsed.watch_history) ? parsed.watch_history : [],
          reports: Array.isArray(parsed.reports) ? parsed.reports : [],
          support_tickets: Array.isArray(parsed.support_tickets) ? parsed.support_tickets : [],
          payouts: Array.isArray(parsed.payouts) ? parsed.payouts : [],
          transaction_history: Array.isArray(parsed.transaction_history) ? parsed.transaction_history : [],
          creator_challenges: Array.isArray(parsed.creator_challenges) ? parsed.creator_challenges : [],
          creator_challenge_progress: Array.isArray(parsed.creator_challenge_progress) ? parsed.creator_challenge_progress : [],
          challenge_view_events: Array.isArray(parsed.challenge_view_events) ? parsed.challenge_view_events : [],
          verified_watch_sessions: Array.isArray(parsed.verified_watch_sessions) ? parsed.verified_watch_sessions : [],
          wallet_transactions: Array.isArray(parsed.wallet_transactions) ? parsed.wallet_transactions : [],
          revoked_internal_tokens: Array.isArray(parsed.revoked_internal_tokens) ? parsed.revoked_internal_tokens : [],
          admob_config: parsed.admob_config ? { ...this.data.admob_config, ...parsed.admob_config } : this.data.admob_config
        };
        this.isLoaded = true;
        loaded = true;
        console.log(`[Database] Recovered data from backup: ${this.data.users.length} users, ${this.data.media_files.length} media.`);
        this.persist();
      } catch (err2) {
        console.error('[Database] Error reading backup file:', err2);
      }
    }

    if (!loaded) {
      this.isLoaded = true;
    }
  }

  private ensureOwnerUserExists() {
    this.purgeAllFakeUsersAndMedia();
    let changed = false;
    if (!Array.isArray(this.data.payouts)) {
      this.data.payouts = [];
      changed = true;
    }
    if (!Array.isArray(this.data.transaction_history)) {
      this.data.transaction_history = [];
      changed = true;
    }
    if (!Array.isArray(this.data.creator_challenges)) {
      this.data.creator_challenges = [];
      changed = true;
    }
    if (!Array.isArray(this.data.creator_challenge_progress)) {
      this.data.creator_challenge_progress = [];
      changed = true;
    }
    if (!Array.isArray(this.data.challenge_view_events)) {
      this.data.challenge_view_events = [];
      changed = true;
    }
    if (!Array.isArray(this.data.verified_watch_sessions)) {
      this.data.verified_watch_sessions = [];
      changed = true;
    }
    if (!Array.isArray(this.data.revoked_internal_tokens)) {
      this.data.revoked_internal_tokens = [];
      changed = true;
    }
    if (!Array.isArray(this.data.wallet_transactions)) {
      this.data.wallet_transactions = [];
      changed = true;
    }
    for (const p of this.data.payouts) {
      if (p.status === 'completed' && !this.data.transaction_history.some(t => t.payoutId === p.id)) {
        this.appendPermanentTransactionHistory(p, false);
        changed = true;
      }
    }
    if (!Array.isArray(this.data.revoked_api_keys)) {
      this.data.revoked_api_keys = [];
      changed = true;
    }
    const owner = this.data.users.find(
      u => u.id === 'usr_rajkali_owner' || (u.email && u.email.toLowerCase() === 'rajkalikumar8789@gmail.com')
    );
    const envMasterKey = process.env['ADMIN_API_KEY']?.trim();
    const configuredMasterKey = envMasterKey || (owner?.apiKey && !this.isApiKeyRevoked(owner.apiKey) ? owner.apiKey : '');
    if (owner && configuredMasterKey && !this.isApiKeyRevoked(configuredMasterKey) && !this.data.api_keys.some(k => k.key === configuredMasterKey)) {
      if (owner.apiKey !== configuredMasterKey) {
        owner.apiKey = configuredMasterKey;
      }
      this.data.api_keys.push({
        id: 'key_rajkali_master',
        userId: owner.id,
        keyName: 'Masti Video Connected Master Key',
        key: configuredMasterKey,
        createdAt: owner.createdAt || new Date().toISOString()
      });
      changed = true;
    }
    if (changed) {
      this.persist();
    }
  }

  private seedInitialData() {
    const salt = bcrypt.genSaltSync(10);
    const initialAdminPwd = process.env['ADMIN_PASSWORD'];
    const primaryPasswordHash = initialAdminPwd ? bcrypt.hashSync(initialAdminPwd, salt) : '';

    const ownerEmail = 'rajkalikumar8789@gmail.com';
    const ownerId = 'usr_rajkali_owner';
    const ownerApiKey = process.env['ADMIN_API_KEY']?.trim() || generateRandomApiKey();

    const ownerUser: User = {
      id: ownerId,
      name: 'Raj Kali Kumar',
      email: ownerEmail,
      passwordHash: primaryPasswordHash,
      role: 'admin',
      emailVerified: true,
      isVerified: true,
      apiKey: ownerApiKey,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    this.data.users = [ownerUser];

    this.data.api_keys = [
      {
        id: 'key_' + uuidv4().slice(0, 8),
        userId: ownerId,
        keyName: 'Masti Video Primary Production Key',
        key: ownerApiKey,
        createdAt: new Date().toISOString(),
        lastUsedAt: new Date().toISOString()
      }
    ];

    // Clean initial media files: only real user media
    this.data.media_files = [];
    this.data.chats = [];
    this.data.comments = [];
    this.data.likes = [];
    this.data.saves = [];
    this.data.follows = [];
    this.data.watch_history = [];

    this.persist();
    this.isLoaded = true;
  }

  purgeAllFakeUsersAndMedia(): { removedUsers: number; remainingUsers: number; removedMedia: number } {
    const fakeEmails = new Set([
      'admin@mastibash.io',
      'creator@mastibash.io',
      'djrohit@mastibash.io',
      'pawan@mastibash.io',
      'comedy@mastibash.io',
      'tech@mastibash.io',
      'rohit@mastiapp.io',
      'priya@mastiapp.io',
      'deepak@mastiapp.io',
      'amit@mastiapp.io'
    ]);
    const fakeIds = [
      'usr_admin',
      'usr_creator',
      'usr_masti_cinema',
      'usr_dj_rohit',
      'usr_pawan_music',
      'usr_desi_comedy',
      'usr_tech_masti',
      'usr_rohit_masti',
      'usr_priya_dance',
      'usr_deepak_vlogs',
      'usr_amit_comedy',
      'usr_sample_rahul'
    ];

    const initialUserCount = this.data.users.length;
    const initialMediaCount = this.data.media_files.length;
    const removedFakeUserIds = new Set<string>();
    let changed = false;

    // Filter out ONLY the explicitly seeded fake demo users (preserve all real Masti Video App users)
    this.data.users = this.data.users.filter(u => {
      const emailLower = (u.email || '').toLowerCase();
      const isFakeId = fakeIds.some(id => u.id === id);
      const isFakeEmail = fakeEmails.has(emailLower);
      if (isFakeId || isFakeEmail) {
        if (u.id) removedFakeUserIds.add(u.id);
        return false;
      }
      return true;
    });
    if (this.data.users.length !== initialUserCount) changed = true;

    // Ensure primary owner exists
    const ownerExists = this.data.users.find(u => u.email.toLowerCase() === 'rajkalikumar8789@gmail.com');
    const configuredMasterKey = process.env['ADMIN_API_KEY']?.trim() || generateRandomApiKey();
    if (!ownerExists) {
      const salt = bcrypt.genSaltSync(10);
      const initialAdminPwd = process.env['ADMIN_PASSWORD'];
      const primaryPasswordHash = initialAdminPwd ? bcrypt.hashSync(initialAdminPwd, salt) : '';
      const ownerId = 'usr_rajkali_owner';

      this.data.users.unshift({
        id: ownerId,
        name: 'Raj Kali Kumar',
        email: 'rajkalikumar8789@gmail.com',
        passwordHash: primaryPasswordHash,
        role: 'admin',
        emailVerified: true,
        isVerified: true,
        apiKey: configuredMasterKey,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });

      if (!this.isApiKeyRevoked(configuredMasterKey) && !this.data.api_keys.some(k => k.key === configuredMasterKey)) {
        this.data.api_keys.push({
          id: 'key_rajkali_master',
          userId: ownerId,
          keyName: 'Masti Video Connected Master Key',
          key: configuredMasterKey,
          createdAt: new Date().toISOString(),
          lastUsedAt: new Date().toISOString()
        });
      }
      changed = true;
    }

    const removedFakeMediaIds = new Set<string>();

    // Filter out ONLY seeded sample media or media belonging to removed fake users
    this.data.media_files = this.data.media_files.filter(m => {
      const isSampleFile = Boolean(m.storedName && m.storedName.startsWith('sample_')) ||
        Boolean(m.originalName && (
          m.originalName.includes('sample_') ||
          m.originalName.includes('masti_cinema_intro_4k') ||
          m.originalName.includes('nature_wildlife_teaser') ||
          m.originalName.includes('cyberpunk_neon_banner') ||
          m.originalName.includes('mountain_sunset_backdrop') ||
          m.originalName.includes('mobile_app_hero_poster')
        ));
      const isRemovedFakeOwner = Boolean(m.userId && removedFakeUserIds.has(m.userId));
      if (isSampleFile || isRemovedFakeOwner) {
        if (m.id) removedFakeMediaIds.add(m.id);
        return false;
      }
      return true;
    });
    if (this.data.media_files.length !== initialMediaCount) changed = true;

    const validMediaIds = new Set(this.data.media_files.map(m => m.id));

    const prevPayoutsLen = (this.data.payouts || []).length;
    const prevKeysLen = this.data.api_keys.length;
    const prevChatsLen = this.data.chats.length;
    const prevLikesLen = this.data.likes.length;
    const prevCommentsLen = (this.data.comments || []).length;
    const prevSharesLen = (this.data.shares || []).length;
    const prevSavesLen = (this.data.saves || []).length;
    const prevFollowsLen = this.data.follows.length;
    const prevWatchLen = (this.data.watch_history || []).length;

    // Clean ONLY seeded sample artifacts or items explicitly linked to removed fake demo accounts/media
    this.data.payouts = (this.data.payouts || []).filter(p =>
      !removedFakeUserIds.has(p.userId) &&
      !String(p.id || '').startsWith('pay_sample') &&
      !String(p.userId || '').startsWith('usr_sample') &&
      !String(p.transactionRef || '').startsWith('MB_UPI_SAMPLE') &&
      String(p.upiId || '').toLowerCase() !== 'rahulmasti@oksbi'
    );
    this.data.api_keys = this.data.api_keys.filter(k => !removedFakeUserIds.has(k.userId));
    this.data.chats = this.data.chats.filter(c => !removedFakeUserIds.has(c.senderId) && (!c.receiverId || !removedFakeUserIds.has(c.receiverId)));
    this.data.likes = this.data.likes.filter(l => !removedFakeUserIds.has(l.userId) && (validMediaIds.has(l.mediaId) && !removedFakeMediaIds.has(l.mediaId)));
    this.data.comments = (this.data.comments || []).filter(c => !removedFakeUserIds.has(c.userId) && validMediaIds.has(c.mediaId));
    this.data.shares = (this.data.shares || []).filter(s => !removedFakeUserIds.has(s.userId) && validMediaIds.has(s.mediaId));
    this.data.saves = (this.data.saves || []).filter(s => !removedFakeUserIds.has(s.userId) && validMediaIds.has(s.mediaId));
    this.data.follows = this.data.follows.filter(f => !removedFakeUserIds.has(f.followerId) && !removedFakeUserIds.has(f.followingId));
    this.data.watch_history = (this.data.watch_history || []).filter(w => !removedFakeUserIds.has(w.userId) && validMediaIds.has(w.mediaId));

    if (
      this.data.payouts.length !== prevPayoutsLen ||
      this.data.api_keys.length !== prevKeysLen ||
      this.data.chats.length !== prevChatsLen ||
      this.data.likes.length !== prevLikesLen ||
      this.data.comments.length !== prevCommentsLen ||
      this.data.shares.length !== prevSharesLen ||
      this.data.saves.length !== prevSavesLen ||
      this.data.follows.length !== prevFollowsLen ||
      this.data.watch_history.length !== prevWatchLen
    ) {
      changed = true;
    }

    const removedUsers = initialUserCount - this.data.users.length;
    const removedMedia = initialMediaCount - this.data.media_files.length;

    if (changed) {
      this.persist();
    }

    return {
      removedUsers,
      remainingUsers: this.data.users.length,
      removedMedia
    };
  }

  __dirty = false;
  __hydrate(parsed: any) {
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.users)) { this.__dirty = true; return; }
    const prev: any = this.data;
    const next: any = {};
    for (const k of Object.keys(prev)) {
      if (k === 'admob_config') next[k] = parsed[k] ? { ...prev[k], ...parsed[k] } : prev[k];
      else next[k] = Array.isArray(parsed[k]) ? parsed[k] : [];
    }
    this.data = next;
  }
  __applyAuthRoles(roleByAuthUserId: Record<string, string>) {
    for (const user of this.data.users) {
      if (user.authUserId) {
        user.role = roleByAuthUserId[user.authUserId] === 'admin' ? 'admin' : 'user';
      } else {
        const isVerifiedOwner =
          user.id === 'usr_rajkali_owner' ||
          (user.email?.toLowerCase() === 'rajkalikumar8789@gmail.com' && user.emailVerified === true);
        user.role = isVerifiedOwner ? 'admin' : 'user';
      }
    }
  }
  __linkAuthUser(userId: string, authUserId: string): User | null {
    const user = this.data.users.find(candidate => candidate.id === userId);
    if (!user || (user.authUserId && user.authUserId !== authUserId)) return null;
    if (user.authUserId !== authUserId) {
      user.authUserId = authUserId;
      user.updatedAt = new Date().toISOString();
      this.persist();
    }
    return user;
  }
  __snapshot(preserveLegacyRoles = process.env['VITEST'] === 'true') {
    if (preserveLegacyRoles) return this.data;
    return {
      ...this.data,
      users: this.data.users.map(({ role: _role, ...user }) => user),
    };
  }

  private persist() {
    this.__dirty = true;
    return;
    try {
      const dataStr = JSON.stringify(this.data, null, 2);
      const tmpFile = `${DB_FILE}.tmp.${Date.now()}`;
      const backupFile = `${DB_FILE}.backup`;

      // 1. Write to temporary file first
      fs.writeFileSync(tmpFile, dataStr, 'utf-8');

      // 2. Keep a secondary backup copy of last valid DB state
      if (fs.existsSync(DB_FILE)) {
        try {
          fs.copyFileSync(DB_FILE, backupFile);
        } catch {
          // ignore backup copy notice
        }
      }

      // 3. Atomically replace main database file
      fs.renameSync(tmpFile, DB_FILE);
    } catch (err) {
      console.error('[Database] Failed to atomically write database to disk:', err);
      try {
        fs.writeFileSync(DB_FILE, JSON.stringify(this.data, null, 2), 'utf-8');
      } catch (e2) {
        console.error('[Database] Direct fallback write failed:', e2);
      }
    }
  }

  // User Operations
  getUsers(): User[] {
    return this.data.users;
  }

  findUserByEmail(email: string): User | undefined {
    const clean = String(email || '').trim().toLowerCase();
    if (!clean) return undefined;
    return this.data.users.find(u => u.email && u.email.toLowerCase() === clean);
  }

  findUserById(id: string): User | undefined {
    return this.data.users.find(u => u.id === id);
  }

  findUserByFirebaseUid(firebaseUid: string): User | undefined {
    if (!firebaseUid) return undefined;
    return this.data.users.find(u => u.firebaseUid === firebaseUid);
  }

  findUserByIdentifier(identifier?: string): User | undefined {
    if (!identifier) return undefined;
    const clean = String(identifier).trim().toLowerCase();
    if (!clean || clean === 'usr_anonymous' || clean === 'anonymous') return undefined;
    return this.data.users.find(u =>
      u.id.toLowerCase() === clean ||
      (u.email && u.email.toLowerCase() === clean) ||
      (u.firebaseUid && u.firebaseUid.toLowerCase() === clean) ||
      (u.username && u.username.toLowerCase() === clean) ||
      (Array.isArray((u as any).previousIds) && (u as any).previousIds.some((pid: string) => String(pid).toLowerCase() === clean))
    );
  }

  resolveCanonicalUserId(rawIdentifier?: string): string {
    if (!rawIdentifier) return 'usr_anonymous';
    const trimmed = String(rawIdentifier).trim();
    if (!trimmed || trimmed === 'usr_anonymous') return 'usr_anonymous';
    const existing = this.findUserByIdentifier(trimmed);
    if (existing) return existing.id;
    if (trimmed.includes('@')) {
      return this.findOrCreateUserByEmail(trimmed.toLowerCase()).id;
    }
    return trimmed;
  }

  private getUserAliasIds(user?: User, fallbackIdentifier?: string): Set<string> {
    const aliases = new Set<string>();
    const add = (val?: string) => {
      const clean = String(val || '').trim().toLowerCase();
      if (clean && clean !== 'usr_anonymous' && clean !== 'anonymous') {
        aliases.add(clean);
      }
    };
    add(fallbackIdentifier);
    if (user) {
      add(user.id);
      add(user.firebaseUid);
      add(user.email);
      add(user.username);
      if (Array.isArray((user as any).previousIds)) {
        for (const pid of (user as any).previousIds) {
          add(pid);
        }
      }
    }
    return aliases;
  }

  isSelfTarget(
    actingUser?: { id?: string; email?: string; firebaseUid?: string; username?: string } | null,
    targetIdentifierOrObj?:
      | string
      | User
      | {
          id?: string;
          userId?: string;
          targetUserId?: string;
          email?: string;
          userEmail?: string;
          gmailAddress?: string;
          firebaseUid?: string;
          uid?: string;
          username?: string;
        }
      | null
  ): boolean {
    if (!actingUser || !targetIdentifierOrObj) return false;
    const actingDbUser =
      (actingUser.id ? this.findUserByIdentifier(actingUser.id) : undefined) ||
      (actingUser.email ? this.findUserByEmail(actingUser.email) : undefined) ||
      (actingUser.firebaseUid ? this.findUserByFirebaseUid(actingUser.firebaseUid) : undefined);

    const actingAliases = this.getUserAliasIds(actingDbUser, actingUser.id);
    const addActorVal = (val?: string) => {
      const clean = String(val || '').trim().toLowerCase();
      if (clean && clean !== 'usr_anonymous' && clean !== 'anonymous') {
        actingAliases.add(clean);
      }
    };
    addActorVal(actingUser.id);
    addActorVal(actingUser.email);
    addActorVal(actingUser.firebaseUid);
    addActorVal(actingUser.username);
    if (actingAliases.size === 0) return false;

    if (typeof targetIdentifierOrObj === 'string') {
      const raw = targetIdentifierOrObj.trim();
      if (!raw) return false;
      if (actingAliases.has(raw.toLowerCase())) return true;
      const targetDbUser = this.findUserByIdentifier(raw) || (raw.includes('@') ? this.findUserByEmail(raw) : undefined);
      if (!targetDbUser) return false;
      const targetAliases = this.getUserAliasIds(targetDbUser, raw);
      for (const a of targetAliases) {
        if (actingAliases.has(a)) return true;
      }
      return false;
    }

    const candidates = [
      targetIdentifierOrObj.id,
      (targetIdentifierOrObj as any).userId,
      (targetIdentifierOrObj as any).targetUserId,
      targetIdentifierOrObj.email,
      (targetIdentifierOrObj as any).userEmail,
      (targetIdentifierOrObj as any).gmailAddress,
      targetIdentifierOrObj.firebaseUid,
      (targetIdentifierOrObj as any).uid,
      targetIdentifierOrObj.username,
    ];
    for (const candidate of candidates) {
      if (!candidate) continue;
      const clean = String(candidate).trim();
      if (!clean) continue;
      if (actingAliases.has(clean.toLowerCase())) return true;
      const targetDbUser = this.findUserByIdentifier(clean) || (clean.includes('@') ? this.findUserByEmail(clean) : undefined);
      if (targetDbUser) {
        const targetAliases = this.getUserAliasIds(targetDbUser, clean);
        for (const a of targetAliases) {
          if (actingAliases.has(a)) return true;
        }
      }
    }
    if (Array.isArray((targetIdentifierOrObj as any).previousIds)) {
      for (const pid of (targetIdentifierOrObj as any).previousIds) {
        if (pid && actingAliases.has(String(pid).trim().toLowerCase())) return true;
      }
    }
    return false;
  }

  isPayoutOwnedByUser(
    payout: PayoutTransaction | undefined | null,
    actingUser?: { id?: string; email?: string; firebaseUid?: string; username?: string } | null
  ): boolean {
    if (!payout || !actingUser) return false;
    return this.isSelfTarget(actingUser, {
      userId: payout.userId,
      userEmail: payout.userEmail,
      gmailAddress: payout.gmailAddress,
    });
  }

  ensureAppUser(params: { userId?: string; firebaseUid?: string; userName?: string; userAvatar?: string; email?: string; bio?: string; socialLinks?: any }): User | undefined {
    const rawId = params.userId ? String(params.userId).trim() : '';
    const rawFbUid = params.firebaseUid ? String(params.firebaseUid).trim() : '';
    const rawEmail = params.email && params.email.includes('@') ? params.email.trim().toLowerCase() : '';
    const existingById = rawId ? this.findUserByIdentifier(rawId) : undefined;
    const existingByFb = rawFbUid ? (this.findUserByFirebaseUid(rawFbUid) || this.findUserByIdentifier(rawFbUid)) : undefined;
    const existingByEmail = rawEmail ? this.findUserByEmail(rawEmail) : undefined;
    const existing = existingByEmail || existingById || existingByFb;

    const genericNames = new Set(['masti user', 'masti creator', 'masti app creator', 'creator', 'user', 'someone', 'a fan']);
    const incomingName = params.userName ? String(params.userName).trim() : '';
    const hasSpecificName = Boolean(incomingName && !genericNames.has(incomingName.toLowerCase()));

    if (existing) {
      let updated = false;
      const aliasIdsToLink = [rawId, rawFbUid].filter(
        v => v && v !== 'usr_anonymous' && v !== 'anonymous' && !v.includes('@') && v.toLowerCase() !== existing.id.toLowerCase()
      );
      for (const aliasId of aliasIdsToLink) {
        if (!existing.firebaseUid) {
          existing.firebaseUid = aliasId;
          updated = true;
        }
        const prev = Array.isArray((existing as any).previousIds) ? (existing as any).previousIds : [];
        if (!prev.some((p: string) => String(p).toLowerCase() === aliasId.toLowerCase())) {
          (existing as any).previousIds = [...prev, aliasId];
          updated = true;
        }
      }
      if (hasSpecificName && (!existing.name || genericNames.has(existing.name.toLowerCase()))) {
        existing.name = incomingName;
        updated = true;
      }
      if (params.userAvatar && !existing.avatarUrl) {
        existing.avatarUrl = String(params.userAvatar).trim();
        updated = true;
      }
      if (rawEmail && existing.email && (existing.email.endsWith('@mastiapp.io') || existing.email.endsWith('@users.mastibase.app') || existing.email.endsWith('@firebase.mastibash.io'))) {
        existing.email = rawEmail;
        updated = true;
      }
      if (updated) {
        existing.updatedAt = new Date().toISOString();
        this.persist();
      }
      return existing;
    }

    if ((!rawId || rawId === 'usr_anonymous' || rawId === 'anonymous') && !rawFbUid && !rawEmail) {
      return undefined;
    }

    const effectiveId = (rawId && rawId !== 'usr_anonymous' && rawId !== 'anonymous' && !rawId.includes('@'))
      ? rawId
      : (rawFbUid || `usr_${uuidv4().slice(0, 8)}`);
    const fallbackEmail = rawEmail || `${effectiveId}@users.mastibase.app`;
    const randomApiKey = 'mb_live_' + uuidv4().replace(/-/g, '').slice(0, 24);
    const newUser: User = {
      id: effectiveId,
      firebaseUid: rawFbUid || (!effectiveId.startsWith('usr_') ? effectiveId : undefined),
      name: hasSpecificName ? incomingName : (rawEmail ? rawEmail.split('@')[0] : `Creator ${effectiveId.slice(-5)}`),
      username: rawEmail ? rawEmail.split('@')[0].replace(/[^a-zA-Z0-9_]/g, '').toLowerCase() : effectiveId.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase(),
      email: fallbackEmail,
      avatarUrl: params.userAvatar ? String(params.userAvatar).trim() : '',
      bio: params.bio ? String(params.bio).trim() : '',
      socialLinks: params.socialLinks && typeof params.socialLinks === 'object' ? params.socialLinks : {},
      followersCount: 0,
      followingCount: 0,
      role: 'user',
      emailVerified: false,
      isVerified: false,
      monetizationStatus: 'disabled',
      passwordHash: 'app_synced',
      apiKey: randomApiKey,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    this.data.users.push(newUser);
    this.data.api_keys.push({
      id: 'key_' + uuidv4().slice(0, 8),
      userId: effectiveId,
      keyName: `App User Key (${fallbackEmail})`,
      key: randomApiKey,
      createdAt: new Date().toISOString()
    });
    this.persist();
    return newUser;
  }

  resolveOrSyncActor(params: {
    userId?: string;
    firebaseUid?: string;
    email?: string;
    userName?: string;
    userAvatar?: string;
  }): User | undefined {
    const cleanEmail = params.email && params.email.includes('@') ? params.email.trim().toLowerCase() : '';
    const rawId = params.userId && params.userId !== 'usr_anonymous' && params.userId !== 'anonymous'
      ? String(params.userId).trim()
      : '';
    const rawFbUid = params.firebaseUid && params.firebaseUid !== 'usr_anonymous'
      ? String(params.firebaseUid).trim()
      : '';

    const emailUser = cleanEmail ? this.findUserByEmail(cleanEmail) : undefined;
    const idUser = (rawId ? this.findUserByIdentifier(rawId) : undefined) || (rawFbUid ? this.findUserByIdentifier(rawFbUid) : undefined);

    if (emailUser && idUser && emailUser.id !== idUser.id) {
      // Unify split alias user into the primary email user so all counts stay in one owner account
      const aliasSet = this.getUserAliasIds(idUser, idUser.id);
      const prev = Array.isArray((emailUser as any).previousIds) ? (emailUser as any).previousIds : [];
      (emailUser as any).previousIds = Array.from(new Set([...prev, idUser.id, ...(idUser.firebaseUid ? [idUser.firebaseUid] : [])]));
      if (!emailUser.firebaseUid && idUser.firebaseUid) emailUser.firebaseUid = idUser.firebaseUid;
      if (!emailUser.avatarUrl && (idUser as any).avatarUrl) emailUser.avatarUrl = (idUser as any).avatarUrl;
      if (!(emailUser as any).bio && (idUser as any).bio) (emailUser as any).bio = (idUser as any).bio;

      for (const m of this.data.media_files) {
        if (aliasSet.has(String(m.userId || '').toLowerCase())) {
          m.userId = emailUser.id;
          m.userEmail = emailUser.email;
          m.userName = emailUser.name;
          m.userAvatar = (emailUser as any).avatarUrl || m.userAvatar;
        }
      }
      for (const l of this.data.likes) {
        if (aliasSet.has(String(l.userId || '').toLowerCase())) l.userId = emailUser.id;
      }
      for (const s of this.data.saves) {
        if (aliasSet.has(String(s.userId || '').toLowerCase())) s.userId = emailUser.id;
      }
      for (const c of this.data.comments) {
        if (aliasSet.has(String(c.userId || '').toLowerCase())) c.userId = emailUser.id;
      }
      for (const f of this.data.follows) {
        if (aliasSet.has(String(f.followerId || '').toLowerCase())) f.followerId = emailUser.id;
        if (aliasSet.has(String(f.followingId || '').toLowerCase())) f.followingId = emailUser.id;
      }
      for (const n of this.data.notifications) {
        if (aliasSet.has(String(n.userId || '').toLowerCase())) n.userId = emailUser.id;
        if (aliasSet.has(String(n.actorId || '').toLowerCase())) n.actorId = emailUser.id;
      }
      for (const ch of this.data.chats) {
        if (aliasSet.has(String(ch.senderId || '').toLowerCase())) ch.senderId = emailUser.id;
        if (aliasSet.has(String(ch.receiverId || '').toLowerCase())) ch.receiverId = emailUser.id;
      }
      for (const w of (this.data.watch_history || [])) {
        if (aliasSet.has(String(w.userId || '').toLowerCase())) w.userId = emailUser.id;
      }
      this.data.users = this.data.users.filter(u => u.id !== idUser.id);
      this.persist();
      return this.ensureAppUser({ ...params, userId: emailUser.id, email: cleanEmail });
    }

    if (cleanEmail) {
      const user = this.findOrCreateUserByEmail(cleanEmail, params.userName, params.userAvatar);
      return this.ensureAppUser({
        userId: user.id,
        firebaseUid: rawFbUid || (!rawId.includes('@') ? rawId : undefined),
        userName: params.userName,
        userAvatar: params.userAvatar,
        email: cleanEmail
      }) || user;
    }

    return this.ensureAppUser(params);
  }

  linkFirebaseUid(userId: string, firebaseUid: string): User | undefined {
    const user = this.findUserByIdentifier(userId);
    if (user) {
      user.firebaseUid = firebaseUid;
      user.updatedAt = new Date().toISOString();
      this.persist();
    }
    return user;
  }

  // Update Blue Tick / Verification Badge for a single user
  updateUserVerification(
    identifier: string,
    isVerified: boolean,
    actingAdmin?: { id?: string; email?: string; firebaseUid?: string; username?: string; role?: string }
  ): { user?: User; success: boolean } {
    if (actingAdmin && this.isSelfTarget(actingAdmin, identifier)) {
      const err: any = new Error(SELF_TARGET_ADMIN_ERROR);
      err.statusCode = 403;
      throw err;
    }
    const cleanId = String(identifier || '').trim().toLowerCase();
    const user = this.findUserByIdentifier(identifier) || this.data.users.find(
      u => u.id.toLowerCase() === cleanId ||
           u.email.toLowerCase() === cleanId ||
           (u.username && u.username.toLowerCase() === cleanId)
    );

    if (!user) {
      return { success: false };
    }
    if (actingAdmin && this.isSelfTarget(actingAdmin, user)) {
      const err: any = new Error(SELF_TARGET_ADMIN_ERROR);
      err.statusCode = 403;
      throw err;
    }

    user.isVerified = Boolean(isVerified);
    user.updatedAt = new Date().toISOString();
    this.persist();
    return { user, success: true };
  }

  // Update Avatar URL for a user
  updateUserAvatar(identifier: string, avatarUrl: string): { user?: User; success: boolean } {
    const cleanId = String(identifier || '').trim().toLowerCase();
    const user = this.data.users.find(
      u => u.id.toLowerCase() === cleanId || 
           u.email.toLowerCase() === cleanId || 
           (u.username && u.username.toLowerCase() === cleanId)
    );

    if (!user) {
      return { success: false };
    }

    const cleanAvatar = String(avatarUrl || '').trim();
    user.avatarUrl = cleanAvatar;
    user.updatedAt = new Date().toISOString();

    for (const m of this.data.media_files) {
      if (m.userId === user.id || (user.email && m.userEmail?.toLowerCase() === user.email.toLowerCase())) {
        m.userAvatar = cleanAvatar;
      }
    }

    this.persist();
    return { user, success: true };
  }

  updateUserIdentity(
    identifier: string,
    updates: { newUserId?: string; name?: string; username?: string; avatarUrl?: string; bio?: string }
  ): { success: boolean; user?: User; oldUserId?: string; error?: string } {
    const cleanLookup = String(identifier || '').trim().toLowerCase();
    const user = this.data.users.find(
      u => u.id.toLowerCase() === cleanLookup ||
           u.email.toLowerCase() === cleanLookup ||
           (u.username && u.username.toLowerCase() === cleanLookup)
    );

    if (!user) {
      return { success: false, error: 'User not found' };
    }

    const oldId = user.id;

    if (updates.newUserId !== undefined) {
      const nextId = String(updates.newUserId).trim();
      if (!/^[a-zA-Z0-9_-]{3,48}$/.test(nextId)) {
        return {
          success: false,
          error: 'User ID 3 se 48 characters ka hona chahiye (sirf letters, numbers, _ ya - allowed hain).'
        };
      }
      if (nextId !== oldId) {
        const conflict = this.data.users.find(u => u !== user && u.id.toLowerCase() === nextId.toLowerCase());
        if (conflict) {
          return { success: false, error: `User ID "${nextId}" pehle se kisi aur user ke paas hai.` };
        }

        const prevList: string[] = Array.isArray((user as any).previousIds) ? (user as any).previousIds : [];
        if (!prevList.includes(oldId)) {
          (user as any).previousIds = [...prevList, oldId];
        }

        user.id = nextId;
        for (const m of this.data.media_files) {
          if (m.userId === oldId) m.userId = nextId;
          if (Array.isArray(m.likedBy)) {
            m.likedBy = m.likedBy.map(uid => (uid === oldId ? nextId : uid));
          }
        }
        for (const k of this.data.api_keys) {
          if (k.userId === oldId) k.userId = nextId;
        }
        for (const l of this.data.likes) {
          if (l.userId === oldId) l.userId = nextId;
        }
        for (const s of this.data.saves) {
          if (s.userId === oldId) s.userId = nextId;
        }
        for (const c of this.data.comments) {
          if (c.userId === oldId) c.userId = nextId;
        }
        for (const sh of this.data.shares) {
          if (sh.userId === oldId) sh.userId = nextId;
        }
        for (const f of this.data.follows) {
          if (f.followerId === oldId) f.followerId = nextId;
          if (f.followingId === oldId) f.followingId = nextId;
        }
        for (const ch of this.data.chats) {
          if (ch.senderId === oldId) ch.senderId = nextId;
          if (ch.receiverId === oldId) ch.receiverId = nextId;
        }
        for (const n of this.data.notifications) {
          if (n.userId === oldId) n.userId = nextId;
          if (n.actorId === oldId) n.actorId = nextId;
        }
        for (const p of (this.data.payouts || [])) {
          if (p.userId === oldId) p.userId = nextId;
        }
        for (const tx of (this.data.transaction_history || [])) {
          if (tx.userId === oldId) tx.userId = nextId;
        }
        for (const r of (this.data.reports || [])) {
          if ((r as any).reporterId === oldId) (r as any).reporterId = nextId;
        }
        for (const t of (this.data.support_tickets || [])) {
          if (t.userId === oldId) t.userId = nextId;
        }
        for (const w of (this.data.watch_history || [])) {
          if (w.userId === oldId) w.userId = nextId;
        }
      }
    }

    if (updates.name !== undefined && String(updates.name).trim()) {
      const nextName = String(updates.name).trim();
      user.name = nextName;
      for (const m of this.data.media_files) {
        if (m.userId === user.id) m.userName = nextName;
      }
    }

    if (updates.username !== undefined) {
      const cleanUsername = String(updates.username).trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
      if (cleanUsername) {
        const conflict = this.findUserByUsernameConflict(cleanUsername, user.id);
        if (conflict) {
          return { success: false, error: `Username "${cleanUsername}" is already taken.` };
        }
        user.username = cleanUsername;
      }
    }

    if (updates.avatarUrl !== undefined) {
      const nextAvatar = String(updates.avatarUrl).trim();
      user.avatarUrl = nextAvatar;
      for (const m of this.data.media_files) {
        if (m.userId === user.id || (user.email && m.userEmail?.toLowerCase() === user.email.toLowerCase())) {
          m.userAvatar = nextAvatar;
        }
      }
      for (const c of this.data.comments) {
        if (c.userId === user.id) c.userAvatar = nextAvatar;
      }
    }

    if (updates.bio !== undefined) {
      user.bio = String(updates.bio).trim();
    }

    user.updatedAt = new Date().toISOString();
    this.persist();
    return { success: true, user, oldUserId: oldId };
  }

  // Bulk update Blue Tick for multiple users at once (blocks admin self-targeting)
  bulkSetVerification(
    userIds: string[],
    isVerified: boolean,
    actingAdmin?: { id?: string; email?: string; firebaseUid?: string; username?: string; role?: string }
  ): { updatedCount: number; success: boolean } {
    if (!Array.isArray(userIds) || userIds.length === 0) {
      return { updatedCount: 0, success: true };
    }

    const resolvedTargets: User[] = [];
    const seenIds = new Set<string>();
    for (const rawId of userIds) {
      const cleanRaw = String(rawId || '').trim();
      if (!cleanRaw) continue;
      if (actingAdmin && this.isSelfTarget(actingAdmin, cleanRaw)) {
        const err: any = new Error(SELF_TARGET_ADMIN_ERROR);
        err.statusCode = 403;
        throw err;
      }
      const u = this.findUserByIdentifier(cleanRaw);
      if (u) {
        if (actingAdmin && this.isSelfTarget(actingAdmin, u)) {
          const err: any = new Error(SELF_TARGET_ADMIN_ERROR);
          err.statusCode = 403;
          throw err;
        }
        if (!seenIds.has(u.id)) {
          seenIds.add(u.id);
          resolvedTargets.push(u);
        }
      }
    }

    let updatedCount = 0;
    const nowIso = new Date().toISOString();
    for (const u of resolvedTargets) {
      u.isVerified = Boolean(isVerified);
      u.updatedAt = nowIso;
      updatedCount++;
    }

    if (updatedCount > 0) {
      this.persist();
    }

    return { updatedCount, success: true };
  }

  private isApiKeyRevoked(apiKey: string): boolean {
    if (!apiKey) return false;
    return Array.isArray(this.data.revoked_api_keys) && this.data.revoked_api_keys.includes(apiKey);
  }

  isVerifiedAccount(user?: User | null): boolean {
    if (!user) return false;
    if (user.emailVerified === true) return true;
    if (user.authProvider === 'phone' && Boolean(user.firebaseUid) && Boolean(user.phoneNumber)) {
      return true;
    }
    return false;
  }

  private normalizeUsername(raw?: string): string {
    return String(raw || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
  }

  private normalizePhoneKey(raw?: string): string {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    const digits = trimmed.replace(/\D/g, '');
    return digits.length >= 6 ? digits : trimmed.toLowerCase();
  }

  private findUserByUsernameConflict(username?: string, excludeUserId?: string): User | undefined {
    const clean = this.normalizeUsername(username);
    if (!clean) return undefined;
    return this.data.users.find(
      u => u.id !== excludeUserId && this.normalizeUsername(u.username) === clean
    );
  }

  private findUserByPhoneConflict(phoneNumber?: string, excludeUserId?: string): User | undefined {
    const clean = this.normalizePhoneKey(phoneNumber);
    if (!clean) return undefined;
    return this.data.users.find(
      u => u.id !== excludeUserId && this.normalizePhoneKey(u.phoneNumber) === clean
    );
  }

  assertUniqueNonEmailIdentityFields(
    fields: { username?: string; phoneNumber?: string },
    excludeUserId?: string
  ): void {
    if (fields.username) {
      if (this.findUserByUsernameConflict(fields.username, excludeUserId)) {
        const err: any = new Error('Username is already taken by another user.');
        err.statusCode = 409;
        throw err;
      }
    }
    if (fields.phoneNumber) {
      if (this.findUserByPhoneConflict(fields.phoneNumber, excludeUserId)) {
        const err: any = new Error('Phone number is already registered to another user.');
        err.statusCode = 409;
        throw err;
      }
    }
  }

  private assertUniqueIdentityFields(
    fields: { email?: string; username?: string; phoneNumber?: string },
    excludeUserId?: string
  ): void {
    if (fields.email) {
      const cleanEmail = String(fields.email).trim().toLowerCase();
      const conflictEmail = this.data.users.find(
        u => u.id !== excludeUserId && u.email && u.email.toLowerCase() === cleanEmail
      );
      if (conflictEmail) {
        const err: any = new Error('An account with this email already exists.');
        err.statusCode = 409;
        throw err;
      }
    }
    this.assertUniqueNonEmailIdentityFields(fields, excludeUserId);
  }

  createUserWithFirebase(params: {
    firebaseUid: string;
    email?: string;
    emailVerified?: boolean;
    authProvider?: 'email' | 'google' | 'phone' | 'firebase';
    name?: string;
    avatarUrl?: string;
    phoneNumber?: string;
    username?: string;
  }): User {
    // Reject any email-based Firebase login/sync without verified email BEFORE account lookup to eliminate email-existence oracles
    if (params.email && params.emailVerified !== true) {
      const err: any = new Error('Verified email is required before signing in.');
      err.statusCode = 403;
      throw err;
    }

    // Check if user already exists by firebaseUid or id
    const existingByUid = this.findUserByFirebaseUid(params.firebaseUid) || this.findUserByIdentifier(params.firebaseUid);
    if (existingByUid) {
      let updated = false;
      if (!existingByUid.firebaseUid) {
        existingByUid.firebaseUid = params.firebaseUid;
        updated = true;
      }
      if (params.email && params.emailVerified === true && existingByUid.emailVerified !== true) {
        existingByUid.emailVerified = true;
        updated = true;
      }
      if (params.authProvider && existingByUid.authProvider !== params.authProvider) {
        existingByUid.authProvider = params.authProvider;
        updated = true;
      }
      if (
        params.email &&
        params.emailVerified === true &&
        (!existingByUid.email || existingByUid.email.endsWith('@firebase.mastibash.io') || existingByUid.email.endsWith('@mastiapp.io') || existingByUid.email.endsWith('@users.mastibase.app')) &&
        !this.data.users.some(u => u.id !== existingByUid.id && u.email?.toLowerCase() === params.email!.toLowerCase())
      ) {
        existingByUid.email = params.email.toLowerCase();
        updated = true;
      }
      if (params.name && !existingByUid.name) {
        existingByUid.name = params.name;
        updated = true;
      }
      if (params.avatarUrl && !(existingByUid as any).avatarUrl) {
        (existingByUid as any).avatarUrl = params.avatarUrl;
        updated = true;
      }
      if (params.phoneNumber && !existingByUid.phoneNumber) {
        this.assertUniqueIdentityFields({ phoneNumber: params.phoneNumber }, existingByUid.id);
        existingByUid.phoneNumber = params.phoneNumber;
        updated = true;
      }
      if (updated) {
        existingByUid.updatedAt = new Date().toISOString();
        this.persist();
      }
      return existingByUid;
    }

    // Account recovery / linking by email (already guaranteed emailVerified === true above)
    if (params.email) {
      const existingByEmail = this.findUserByEmail(params.email);
      if (existingByEmail) {
        if (existingByEmail.firebaseUid && existingByEmail.firebaseUid !== params.firebaseUid) {
          const prevIds: string[] = Array.isArray((existingByEmail as any).previousIds)
            ? (existingByEmail as any).previousIds
            : [];
          if (!prevIds.includes(existingByEmail.firebaseUid)) {
            (existingByEmail as any).previousIds = [...prevIds, existingByEmail.firebaseUid];
          }
        }
        existingByEmail.firebaseUid = params.firebaseUid;
        existingByEmail.emailVerified = true;
        if (params.authProvider) {
          existingByEmail.authProvider = params.authProvider;
        }
        if (!existingByEmail.apiKey) {
          existingByEmail.apiKey = generateRandomApiKey();
        }
        if (!this.isApiKeyRevoked(existingByEmail.apiKey) && !this.data.api_keys.some(k => k.key === existingByEmail.apiKey)) {
          this.data.api_keys.push({
            id: 'key_' + uuidv4().slice(0, 8),
            userId: existingByEmail.id,
            keyName: `Primary API Key (${existingByEmail.email})`,
            key: existingByEmail.apiKey,
            createdAt: existingByEmail.createdAt || new Date().toISOString()
          });
        }
        if (params.name && !existingByEmail.name) existingByEmail.name = params.name;
        if (params.avatarUrl && !(existingByEmail as any).avatarUrl) (existingByEmail as any).avatarUrl = params.avatarUrl;
        if (params.phoneNumber && !existingByEmail.phoneNumber) {
          this.assertUniqueIdentityFields({ phoneNumber: params.phoneNumber }, existingByEmail.id);
          existingByEmail.phoneNumber = params.phoneNumber;
        }
        existingByEmail.updatedAt = new Date().toISOString();
        this.persist();
        return existingByEmail;
      }
    }

    if (params.phoneNumber) {
      this.assertUniqueIdentityFields({ phoneNumber: params.phoneNumber });
    }
    if (params.username) {
      this.assertUniqueIdentityFields({ username: params.username });
    }

    const id = 'usr_' + uuidv4().slice(0, 8);
    const apiKey = generateRandomApiKey();
    const fallbackPhoneEmail = params.phoneNumber
      ? `phone_${params.phoneNumber.replace(/\D/g, '')}@mastibash.local`
      : `${params.firebaseUid}@users.mastibase.app`;
    const email = (params.email || fallbackPhoneEmail).toLowerCase();
    const displayName = params.name || params.email?.split('@')[0] || `Masti Creator ${params.firebaseUid.slice(0, 5)}`;
    let username = params.username
      ? this.normalizeUsername(params.username)
      : (params.email ? params.email.split('@')[0].replace(/[^a-zA-Z0-9_]/g, '').toLowerCase() : `user_${params.firebaseUid.slice(0, 6).toLowerCase()}`);
    if (username && this.findUserByUsernameConflict(username)) {
      username = `${username}_${id.slice(-4)}`;
    }

    const newUser: User = {
      id,
      firebaseUid: params.firebaseUid,
      username,
      name: displayName,
      email,
      phoneNumber: params.phoneNumber,
      authProvider: params.authProvider || 'firebase',
      emailVerified: params.emailVerified === true,
      avatarUrl: params.avatarUrl || '',
      bio: '',
      socialLinks: {},
      followersCount: 0,
      followingCount: 0,
      totalLikes: 0,
      totalVideos: 0,
      isVerified: false,
      monetizationStatus: 'disabled',
      passwordHash: '',
      role: 'user',
      apiKey,
      privacySettings: {
        isPrivate: false,
        allowComments: true,
        allowDuet: true,
        allowDirectMessages: true
      },
      notificationSettings: {
        likes: true,
        comments: true,
        follows: true,
        directMessages: true,
        monetization: true
      },
      blockedUsers: [],
      mutedUsers: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    this.data.users.push(newUser);
    this.data.api_keys.push({
      id: 'key_' + uuidv4().slice(0, 8),
      userId: id,
      keyName: `Firebase API Key (${email})`,
      key: apiKey,
      createdAt: new Date().toISOString()
    });

    this.persist();
    return newUser;
  }

  updateUserProfile(userId: string, updates: Partial<User>): User | null {
    const user = this.findUserByIdentifier(userId);
    if (!user) return null;

    if (updates.username !== undefined) {
      const cleanUsername = this.normalizeUsername(updates.username);
      if (cleanUsername) {
        this.assertUniqueIdentityFields({ username: cleanUsername }, user.id);
        user.username = cleanUsername;
      }
    }
    if (updates.phoneNumber !== undefined) {
      const cleanPhone = String(updates.phoneNumber).trim();
      if (cleanPhone) {
        this.assertUniqueIdentityFields({ phoneNumber: cleanPhone }, user.id);
      }
      user.phoneNumber = cleanPhone;
    }

    if (updates.name !== undefined && String(updates.name).trim()) {
      const nextName = String(updates.name).trim();
      user.name = nextName;
      for (const m of this.data.media_files) {
        if (m.userId === user.id || (user.email && m.userEmail?.toLowerCase() === user.email.toLowerCase())) {
          m.userName = nextName;
        }
      }
      for (const c of this.data.comments) {
        if (c.userId === user.id) c.userName = nextName;
      }
    }
    if (updates.avatarUrl !== undefined) {
      const nextAvatar = String(updates.avatarUrl || '').trim();
      user.avatarUrl = nextAvatar;
      for (const m of this.data.media_files) {
        if (m.userId === user.id || (user.email && m.userEmail?.toLowerCase() === user.email.toLowerCase())) {
          m.userAvatar = nextAvatar;
        }
      }
      for (const c of this.data.comments) {
        if (c.userId === user.id) c.userAvatar = nextAvatar;
      }
    }
    if (updates.bio !== undefined) user.bio = String(updates.bio).trim();
    if (updates.socialLinks !== undefined && updates.socialLinks && typeof updates.socialLinks === 'object') {
      user.socialLinks = {
        ...(user.socialLinks || {}),
        ...updates.socialLinks
      };
    }
    if (updates.privacySettings !== undefined) user.privacySettings = { ...user.privacySettings, ...updates.privacySettings };
    if (updates.notificationSettings !== undefined) user.notificationSettings = { ...user.notificationSettings, ...updates.notificationSettings };
    if (updates.blockedUsers !== undefined) user.blockedUsers = updates.blockedUsers;
    if (updates.mutedUsers !== undefined) user.mutedUsers = updates.mutedUsers;
    
    user.updatedAt = new Date().toISOString();
    this.persist();
    return user;
  }

  findUserByApiKey(apiKey: string): User | undefined {
    if (!apiKey || this.isApiKeyRevoked(apiKey)) return undefined;

    // Check registered api_keys table first so revoked keys never fall through
    const keyRecord = this.data.api_keys.find(k => k.key === apiKey);
    if (keyRecord) {
      keyRecord.lastUsedAt = new Date().toISOString();
      return this.findUserById(keyRecord.userId);
    }

    // Legacy user primary key fallback (only if non-empty and not in revoked list)
    const directUser = this.data.users.find(u => u.apiKey && u.apiKey === apiKey);
    if (directUser) return directUser;

    return undefined;
  }

  findUserByPhone(phone: string): User | undefined {
    return this.data.users.find(u => u.phoneNumber === phone || (u.email && u.email.startsWith(`phone_${phone.replace(/\D/g, '')}`)));
  }

  createUser(userData: { 
    name: string; 
    email: string; 
    username?: string;
    password?: string; 
    phoneNumber?: string; 
    authProvider?: 'email' | 'google' | 'phone';
    role?: 'admin' | 'user' 
  }): User {
    const cleanEmail = userData.email.trim().toLowerCase();
    this.assertUniqueIdentityFields({
      email: cleanEmail,
      username: userData.username,
      phoneNumber: userData.phoneNumber,
    });

    const salt = bcrypt.genSaltSync(10);
    const passwordHash = userData.password ? bcrypt.hashSync(userData.password, salt) : '';
    const id = 'usr_' + uuidv4().slice(0, 8);
    const apiKey = generateRandomApiKey();
    let username = userData.username
      ? this.normalizeUsername(userData.username)
      : cleanEmail.split('@')[0].replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
    if (username && this.findUserByUsernameConflict(username)) {
      username = `${username}_${id.slice(-4)}`;
    }

    const newUser: User = {
      id,
      name: userData.name,
      username,
      email: cleanEmail,
      phoneNumber: userData.phoneNumber,
      authProvider: userData.authProvider || 'email',
      emailVerified: false,
      passwordHash,
      role: userData.role || 'user',
      apiKey,
      isVerified: false,
      monetizationStatus: 'disabled',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    this.data.users.push(newUser);

    // Also register default API key
    this.data.api_keys.push({
      id: 'key_' + uuidv4().slice(0, 8),
      userId: id,
      keyName: 'Default API Key',
      key: apiKey,
      createdAt: new Date().toISOString()
    });

    this.persist();
    return newUser;
  }

  findOrCreateUserByEmail(email: string, name?: string, avatarUrl?: string, role: 'admin' | 'user' = 'user'): User {
    const cleanEmail = email.trim().toLowerCase();
    let user = this.data.users.find(u => u.email && u.email.toLowerCase() === cleanEmail);
    if (!user) {
      const id = 'usr_' + uuidv4().slice(0, 8);
      const apiKey = 'mb_live_' + uuidv4().replace(/-/g, '').slice(0, 24);
      const derivedName = name && String(name).trim() ? String(name).trim() : cleanEmail.split('@')[0];
      user = {
        id,
        name: derivedName,
        username: cleanEmail.split('@')[0].replace(/[^a-zA-Z0-9_]/g, '').toLowerCase(),
        email: cleanEmail,
        authProvider: 'email',
        emailVerified: false,
        passwordHash: '',
        role,
        apiKey,
        bio: '',
        socialLinks: {},
        followersCount: 0,
        followingCount: 0,
        isVerified: false,
        monetizationStatus: 'disabled',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      if (avatarUrl) (user as any).avatarUrl = avatarUrl;
      this.data.users.push(user);
      this.data.api_keys.push({
        id: 'key_' + uuidv4().slice(0, 8),
        userId: id,
        keyName: 'Default API Key (' + cleanEmail + ')',
        key: apiKey,
        createdAt: new Date().toISOString()
      });
      this.persist();
    } else {
      let updated = false;
      if (name && user.name !== name && name !== cleanEmail.split('@')[0]) {
        user.name = name;
        updated = true;
      }
      if (avatarUrl && (user as any).avatarUrl !== avatarUrl) {
        (user as any).avatarUrl = avatarUrl;
        updated = true;
      }
      if (updated) {
        user.updatedAt = new Date().toISOString();
        this.persist();
      }
    }
    return user;
  }

  deleteUser(userId: string): boolean {
    const result = this.bulkDeleteUsers([userId]);
    return result.deletedCount > 0 || result.removedMedia > 0;
  }

  bulkDeleteUsers(
    userIds: string[],
    protectedIds: string[] = []
  ): { deletedCount: number; deletedIds: string[]; removedMedia: number } {
    const protectedSet = new Set(
      (protectedIds || []).map(id => String(id || '').trim().toLowerCase()).filter(Boolean)
    );
    const allAliases = new Set<string>();
    const allEmails = new Set<string>();
    const orphanCandidates = new Set<string>();

    for (const rawId of (userIds || [])) {
      const cleanRaw = String(rawId || '').trim();
      if (!cleanRaw || cleanRaw === 'usr_anonymous') continue;
      const targetUser = this.findUserByIdentifier(cleanRaw);
      if (targetUser) {
        if (
          protectedSet.has(targetUser.id.toLowerCase()) ||
          (targetUser.email && protectedSet.has(targetUser.email.toLowerCase()))
        ) {
          continue;
        }
        const aliases = this.getUserAliasIds(targetUser, cleanRaw);
        aliases.forEach(a => allAliases.add(a));
        if (targetUser.email) allEmails.add(targetUser.email.toLowerCase());
      } else {
        if (protectedSet.has(cleanRaw.toLowerCase())) {
          continue;
        }
        orphanCandidates.add(cleanRaw);
        allAliases.add(cleanRaw.toLowerCase());
        if (cleanRaw.includes('@')) allEmails.add(cleanRaw.toLowerCase());
      }
    }

    if (allAliases.size === 0 && allEmails.size === 0) {
      return { deletedCount: 0, deletedIds: [], removedMedia: 0 };
    }

    const matchesUser = (val?: string, emailVal?: string) => {
      const v = String(val || '').trim().toLowerCase();
      const em = String(emailVal || '').trim().toLowerCase();
      return (v && (allAliases.has(v) || allEmails.has(v))) || (em && allEmails.has(em));
    };

    const initialUsersLen = this.data.users.length;
    const initialMediaLen = this.data.media_files.length;
    const removedUserIds: string[] = [];

    this.data.users = this.data.users.filter(u => {
      const drop = matchesUser(u.id, u.email) || Boolean(u.firebaseUid && allAliases.has(u.firebaseUid.toLowerCase()));
      if (drop && u.id) removedUserIds.push(u.id);
      return !drop;
    });

    const removedMediaIds = new Set<string>();
    const matchedOrphans = new Set<string>();
    this.data.media_files = this.data.media_files.filter(m => {
      const owned =
        matchesUser(m.userId, m.userEmail) ||
        Boolean(m.folder && allAliases.has(String(m.folder).trim().toLowerCase()));
      if (owned) {
        if (m.id) removedMediaIds.add(m.id);
        const ownerKeys = [m.userId, m.userEmail, m.folder]
          .map(v => String(v || '').trim().toLowerCase())
          .filter(Boolean);
        for (const cand of orphanCandidates) {
          if (ownerKeys.includes(cand.toLowerCase())) {
            matchedOrphans.add(cand);
          }
        }
      }
      return !owned;
    });

    const isRemovedMedia = (mediaId?: string) => Boolean(mediaId && removedMediaIds.has(mediaId));

    const prevCounts = {
      keys: this.data.api_keys.length,
      chats: this.data.chats.length,
      notifs: this.data.notifications.length,
      likes: this.data.likes.length,
      saves: (this.data.saves || []).length,
      comments: (this.data.comments || []).length,
      shares: (this.data.shares || []).length,
      follows: this.data.follows.length,
      watch: (this.data.watch_history || []).length,
      search: (this.data.search_history || []).length,
      reports: (this.data.reports || []).length,
      tickets: (this.data.support_tickets || []).length,
      payouts: (this.data.payouts || []).length,
      tx: (this.data.transaction_history || []).length,
    };

    this.data.api_keys = this.data.api_keys.filter(k => !matchesUser(k.userId));
    this.data.chats = this.data.chats.filter(c => !matchesUser(c.senderId) && !matchesUser(c.receiverId));
    this.data.notifications = this.data.notifications.filter(
      n => !matchesUser(n.userId) && !matchesUser((n as any).actorId) && !isRemovedMedia((n as any).mediaId)
    );
    this.data.likes = this.data.likes.filter(l => !matchesUser(l.userId) && !isRemovedMedia(l.mediaId));
    this.data.saves = (this.data.saves || []).filter(s => !matchesUser(s.userId) && !isRemovedMedia(s.mediaId));
    this.data.comments = (this.data.comments || []).filter(c => !matchesUser(c.userId) && !isRemovedMedia(c.mediaId));
    this.data.shares = (this.data.shares || []).filter(s => !matchesUser(s.userId) && !isRemovedMedia(s.mediaId));
    this.data.follows = this.data.follows.filter(f => !matchesUser(f.followerId) && !matchesUser(f.followingId));
    this.data.watch_history = (this.data.watch_history || []).filter(w => !matchesUser(w.userId) && !isRemovedMedia(w.mediaId));
    this.data.search_history = (this.data.search_history || []).filter(s => !matchesUser(s.userId));
    this.data.reports = (this.data.reports || []).filter(
      r => !matchesUser((r as any).reporterId) && !matchesUser((r as any).reportedUserId) && !isRemovedMedia((r as any).mediaId)
    );
    this.data.support_tickets = (this.data.support_tickets || []).filter(t => !matchesUser(t.userId, t.userEmail));
    this.data.payouts = (this.data.payouts || []).filter(p => !matchesUser(p.userId));
    this.data.transaction_history = (this.data.transaction_history || []).filter(t => !matchesUser(t.userId));

    // Recompute remaining users' cached follow counts so removed followers never linger
    for (const u of this.data.users) {
      const counts = this.computeUserFollowCounts(u, u.id);
      u.followersCount = counts.followersCount;
      u.followingCount = counts.followingCount;
    }

    const removedUsers = initialUsersLen - this.data.users.length;
    const removedMedia = initialMediaLen - this.data.media_files.length;
    const changed =
      removedUsers > 0 ||
      removedMedia > 0 ||
      this.data.api_keys.length !== prevCounts.keys ||
      this.data.chats.length !== prevCounts.chats ||
      this.data.notifications.length !== prevCounts.notifs ||
      this.data.likes.length !== prevCounts.likes ||
      this.data.saves.length !== prevCounts.saves ||
      this.data.comments.length !== prevCounts.comments ||
      this.data.shares.length !== prevCounts.shares ||
      this.data.follows.length !== prevCounts.follows ||
      this.data.watch_history.length !== prevCounts.watch ||
      this.data.search_history.length !== prevCounts.search ||
      this.data.reports.length !== prevCounts.reports ||
      this.data.support_tickets.length !== prevCounts.tickets ||
      this.data.payouts.length !== prevCounts.payouts ||
      this.data.transaction_history.length !== prevCounts.tx;

    if (changed) {
      this.persist();
    }

    const finalDeletedIds = Array.from(new Set([...removedUserIds, ...Array.from(matchedOrphans)]));
    return {
      deletedCount: finalDeletedIds.length,
      deletedIds: finalDeletedIds,
      removedMedia,
    };
  }

  purgeAllFakeUsers(): { removedUsers: number; remainingUsers: number; removedMedia?: number } {
    return this.purgeAllFakeUsersAndMedia();
  }

  getUserFolderName(userIdOrEmail: string): string {
    const user = this.findUserById(userIdOrEmail) || this.findUserByEmail(userIdOrEmail);
    if (user && user.name) {
      return user.name.trim().replace(/[\/\\:*?"<>|]/g, '_');
    }
    if (userIdOrEmail.includes('@')) {
      return userIdOrEmail.split('@')[0].replace(/[\/\\:*?"<>|]/g, '_');
    }
    return 'General';
  }

  getAllFoldersWithStats(): Array<{ 
    name: string; 
    isUserFolder: boolean; 
    userId?: string; 
    userName?: string;
    userEmail?: string; 
    userAvatar?: string; 
    count: number; 
    totalSize: number;
    videoCount: number;
    audioCount: number;
    imageCount: number;
  }> {
    const folderMap = new Map<string, {
      name: string;
      isUserFolder: boolean;
      userId?: string;
      userName?: string;
      userEmail?: string;
      userAvatar?: string;
      count: number;
      totalSize: number;
      videoCount: number;
      audioCount: number;
      imageCount: number;
    }>();

    // 1. Initialize user dedicated folders for all registered users
    for (const u of this.data.users) {
      const folderName = (u.name || u.email.split('@')[0]).trim().replace(/[\/\\:*?"<>|]/g, '_');
      if (!folderMap.has(folderName)) {
        folderMap.set(folderName, {
          name: folderName,
          isUserFolder: true,
          userId: u.id,
          userName: u.name,
          userEmail: u.email,
          userAvatar: (u as any).avatarUrl || '',
          count: 0,
          totalSize: 0,
          videoCount: 0,
          audioCount: 0,
          imageCount: 0
        });
      }
    }

    // 2. Tally all media files into their respective folders
    for (const m of this.data.media_files) {
      let fName = (m.folder || '').trim().replace(/[\/\\:*?"<>|]/g, '_');
      if (!fName || fName === 'general' || fName === 'all') {
        if (m.userName) {
          fName = m.userName.trim().replace(/[\/\\:*?"<>|]/g, '_');
        } else if (m.userEmail) {
          fName = m.userEmail.split('@')[0].replace(/[\/\\:*?"<>|]/g, '_');
        } else {
          fName = 'General';
        }
      }

      let entry = folderMap.get(fName);
      if (!entry) {
        // Check if matching user exists
        const matchedUser = this.data.users.find(u => u.name?.toLowerCase() === fName.toLowerCase() || u.id === m.userId);
        entry = {
          name: fName,
          isUserFolder: Boolean(matchedUser || m.userId),
          userId: matchedUser?.id || m.userId,
          userName: matchedUser?.name || m.userName || fName,
          userEmail: matchedUser?.email || m.userEmail,
          userAvatar: (matchedUser as any)?.avatarUrl || m.userAvatar,
          count: 0,
          totalSize: 0,
          videoCount: 0,
          audioCount: 0,
          imageCount: 0
        };
        folderMap.set(fName, entry);
      }

      entry.count += 1;
      entry.totalSize += (m.fileSize || 0);
      if (m.mediaType === 'video') entry.videoCount += 1;
      else if (m.mediaType === 'audio') entry.audioCount += 1;
      else if (m.mediaType === 'image') entry.imageCount += 1;
    }

    return Array.from(folderMap.values());
  }

  // Media Operations
  getAllMedia(filter?: { userId?: string; userEmail?: string; mediaType?: 'image' | 'video' | 'audio'; search?: string; folder?: string; sort?: string }): MediaFile[] {
    let result = [...this.data.media_files];

    if (filter?.userEmail) {
      const targetEmail = filter.userEmail.toLowerCase().trim();
      const targetUser = this.findUserByEmail(targetEmail);
      const aliasSet = this.getUserAliasIds(targetUser, targetEmail);
      result = result.filter(m => {
        if (m.userEmail && m.userEmail.toLowerCase() === targetEmail) return true;
        if (aliasSet.has(String(m.userId || '').toLowerCase())) return true;
        const creator = this.findUserByIdentifier(m.userId);
        return creator && creator.email && creator.email.toLowerCase() === targetEmail;
      });
    }

    if (filter?.userId) {
      const targetUser = this.findUserByIdentifier(filter.userId);
      const aliasSet = this.getUserAliasIds(targetUser, filter.userId);
      result = result.filter(m =>
        aliasSet.has(String(m.userId || '').toLowerCase()) ||
        (targetUser?.email && m.userEmail?.toLowerCase() === targetUser.email.toLowerCase())
      );
    }

    if (filter?.mediaType) {
      result = result.filter(m => m.mediaType === filter.mediaType);
    }

    if (filter?.folder && filter.folder !== 'all') {
      result = result.filter(m => m.folder?.toLowerCase() === filter.folder?.toLowerCase());
    }

    if (filter?.search) {
      const q = filter.search.toLowerCase().trim();
      result = result.filter(m => 
        m.originalName.toLowerCase().includes(q) ||
        m.storedName.toLowerCase().includes(q) ||
        m.tags?.some(t => t.toLowerCase().includes(q)) ||
        m.mimeType.toLowerCase().includes(q)
      );
    }

    // Sort
    const sortMode = filter?.sort || 'newest';
    if (sortMode === 'newest') {
      result.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    } else if (sortMode === 'oldest') {
      result.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
    } else if (sortMode === 'name_asc') {
      result.sort((a, b) => a.originalName.localeCompare(b.originalName));
    } else if (sortMode === 'name_desc') {
      result.sort((a, b) => b.originalName.localeCompare(a.originalName));
    } else if (sortMode === 'size_desc') {
      result.sort((a, b) => b.fileSize - a.fileSize);
    } else if (sortMode === 'size_asc') {
      result.sort((a, b) => a.fileSize - b.fileSize);
    }

    return result;
  }

  getMediaById(id: string): MediaFile | undefined {
    return this.data.media_files.find(m => m.id === id);
  }

  getMediaEngagementCounts(mediaId: string) {
    return {
      likesCount: this.data.likes.filter(l => l.mediaId === mediaId).length,
      commentsCount: this.data.comments.filter(c => c.mediaId === mediaId).length,
      sharesCount: this.data.shares.filter(s => s.mediaId === mediaId).length,
      savesCount: this.data.saves.filter(s => s.mediaId === mediaId).length
    };
  }

  addMediaFile(media: Omit<MediaFile, 'id' | 'createdAt' | 'updatedAt'>): MediaFile {
    const id = 'med_' + uuidv4().slice(0, 10);
    const now = new Date().toISOString();

    let fallbackFolder = 'General';
    if (media.userName) {
      fallbackFolder = media.userName;
    } else if (media.userEmail) {
      fallbackFolder = media.userEmail.split('@')[0];
    } else if (media.userId) {
      const found = this.findUserById(media.userId);
      if (found) fallbackFolder = found.name || found.email.split('@')[0];
    }
    const rawFolder = String(media.folder || '').trim();
    const useFallback = !rawFolder || rawFolder.toLowerCase() === 'general' || rawFolder.toLowerCase() === 'all';
    const resolvedFolder = sanitizeFolderName(useFallback ? fallbackFolder : rawFolder, 'General');

    const canonicalOwnerId = media.userId ? this.resolveCanonicalUserId(media.userId) : (media.userEmail ? this.resolveCanonicalUserId(media.userEmail) : 'usr_anonymous');
    const ownerUser = canonicalOwnerId !== 'usr_anonymous' ? this.findUserByIdentifier(canonicalOwnerId) : undefined;

    const sanitizeOptionalAsset = (raw?: string) => {
      if (!raw || typeof raw !== 'string') return undefined;
      const checked = validateSafeAssetUrl(raw);
      return checked.ok ? checked.url : undefined;
    };

    const inferredOriginal =
      media.isOriginal !== undefined
        ? Boolean(media.isOriginal)
        : (
            media.isRepost !== true &&
            !media.repostedFromId &&
            !String(media.storedName || '').startsWith('external_') &&
            !(media.tags || []).some(t => ['url_import', 'repost', 'duet_copy', 'copied'].includes(String(t).toLowerCase()))
          );

    const safePoster = sanitizeOptionalAsset(media.posterUrl);
    const safeThumb = sanitizeOptionalAsset(media.thumbnailUrl);
    const safeAudio = sanitizeOptionalAsset((media as any).audioUrl);
    const safeMusic = media.music
      ? {
          ...media.music,
          url: sanitizeOptionalAsset(media.music.url),
        }
      : undefined;

    const newMedia: MediaFile = {
      ...media,
      posterUrl: safePoster,
      thumbnailUrl: safeThumb,
      audioUrl: safeAudio,
      music: safeMusic,
      tokenVersion: Math.max(1, Math.floor(Number((media as any).tokenVersion) || 1)),
      userId: ownerUser?.id || canonicalOwnerId || media.userId,
      userEmail: media.userEmail || ownerUser?.email,
      userName: media.userName || ownerUser?.name,
      userAvatar: media.userAvatar || (ownerUser as any)?.avatarUrl,
      viewsCount: media.viewsCount ?? 0,
      likesCount: media.likesCount ?? 0,
      commentsCount: media.commentsCount ?? 0,
      sharesCount: media.sharesCount ?? 0,
      savesCount: media.savesCount ?? 0,
      isOriginal: inferredOriginal,
      folder: resolvedFolder,
      id,
      createdAt: now,
      updatedAt: now
    };
    this.data.media_files.unshift(newMedia);
    if (newMedia.mediaType === 'video' && newMedia.userId && newMedia.userId !== 'usr_anonymous') {
      try {
        this.evaluateActiveChallengesForUser(newMedia.userId);
      } catch (err) {
        console.warn('[CreatorChallenge] Post-upload evaluation skipped:', err);
      }
    }
    this.persist();
    return newMedia;
  }

  updateMediaFile(id: string, updates: Partial<MediaFile> & { revokeLinks?: boolean }): MediaFile | undefined {
    const index = this.data.media_files.findIndex(m => m.id === id);
    if (index === -1) return undefined;

    const current = this.data.media_files[index];
    const safeUpdates: Record<string, any> = {};
    for (const key of Object.keys(updates || {})) {
      if (!Object.hasOwn(updates as object, key)) continue;
      if (
        key === 'id' ||
        key === 'createdAt' ||
        key === 'tokenVersion' ||
        key === 'revokeLinks' ||
        key === '__proto__' ||
        key === 'constructor' ||
        key === 'prototype'
      ) {
        continue;
      }
      safeUpdates[key] = (updates as any)[key];
    }

    if (safeUpdates.folder !== undefined) {
      safeUpdates.folder = sanitizeFolderName(safeUpdates.folder, current.folder || 'General');
    }
    for (const urlField of ['fileUrl', 'videoUrl', 'posterUrl', 'thumbnailUrl', 'audioUrl'] as const) {
      if (safeUpdates[urlField] !== undefined && safeUpdates[urlField] !== null && safeUpdates[urlField] !== '') {
        const checked = validateSafeAssetUrl(safeUpdates[urlField]);
        if (!checked.ok) {
          const err: any = new Error(checked.error);
          err.statusCode = 400;
          throw err;
        }
        safeUpdates[urlField] = checked.url;
      }
    }
    if (safeUpdates.music && typeof safeUpdates.music === 'object' && safeUpdates.music.url) {
      const checked = validateSafeAssetUrl(safeUpdates.music.url);
      if (!checked.ok) {
        const err: any = new Error(checked.error);
        err.statusCode = 400;
        throw err;
      }
      safeUpdates.music = { ...safeUpdates.music, url: checked.url };
    }

    const shouldBumpTokenVersion =
      updates?.revokeLinks === true ||
      safeUpdates.visibility === 'private' ||
      (safeUpdates.visibility !== undefined && safeUpdates.visibility !== current.visibility) ||
      (safeUpdates.userId !== undefined && safeUpdates.userId !== current.userId) ||
      (safeUpdates.storedName !== undefined && safeUpdates.storedName !== current.storedName) ||
      (safeUpdates.fileUrl !== undefined && safeUpdates.fileUrl !== current.fileUrl) ||
      (safeUpdates.videoUrl !== undefined && safeUpdates.videoUrl !== current.videoUrl) ||
      safeUpdates.qualityFiles !== undefined ||
      safeUpdates.hlsFiles !== undefined;

    const currentVersion = Math.max(1, Math.floor(Number((current as any).tokenVersion) || 1));
    const nextTokenVersion = shouldBumpTokenVersion ? currentVersion + 1 : currentVersion;

    this.data.media_files[index] = {
      ...current,
      ...safeUpdates,
      tokenVersion: nextTokenVersion,
      id: current.id,
      createdAt: current.createdAt,
      updatedAt: new Date().toISOString()
    };
    this.persist();
    return this.data.media_files[index];
  }

  revokeMediaLinks(id: string): MediaFile | undefined {
    const index = this.data.media_files.findIndex(m => m.id === id);
    if (index === -1) return undefined;
    const current = this.data.media_files[index];
    const currentVersion = Math.max(1, Math.floor(Number((current as any).tokenVersion) || 1));
    this.data.media_files[index] = {
      ...current,
      tokenVersion: currentVersion + 1,
      updatedAt: new Date().toISOString()
    };
    this.persist();
    return this.data.media_files[index];
  }

  collectMediaStorageKeys(media: MediaFile): string[] {
    const keys = new Set<string>();
    const addKey = (raw?: string) => {
      if (!raw || typeof raw !== 'string') return;
      const safe = normalizeStorageKey(raw);
      if (safe) keys.add(safe);
    };
    const storedName = media.storedName && !String(media.storedName).startsWith('external_')
      ? normalizeStorageKey(media.storedName)
      : '';
    const addOriginalUrlIfOwned = (raw?: string) => {
      if (!storedName || !raw || typeof raw !== 'string') return;
      const idx = raw.indexOf('/uploads/');
      if (idx === -1) return;
      const tail = (raw.slice(idx + '/uploads/'.length).split('?')[0] ?? '').split('#')[0] ?? '';
      try {
        const candidate = normalizeStorageKey(decodeURIComponent(tail));
        if (candidate === storedName) keys.add(candidate);
      } catch {
        const candidate = normalizeStorageKey(tail);
        if (candidate === storedName) keys.add(candidate);
      }
    };

    if (storedName) keys.add(storedName);
    addOriginalUrlIfOwned(media.fileUrl);
    addOriginalUrlIfOwned(media.videoUrl);

    if (media.qualityFiles && typeof media.qualityFiles === 'object') {
      for (const qKey of Object.values(media.qualityFiles)) {
        addKey(qKey);
      }
    }
    if (media.hlsFiles && typeof media.hlsFiles === 'object') {
      for (const entry of Object.values(media.hlsFiles)) {
        if (!entry) continue;
        addKey(entry.playlist);
        addKey(entry.initSegment);
        if (Array.isArray(entry.segments)) {
          for (const seg of entry.segments) addKey(seg);
        }
      }
    }
    return Array.from(keys);
  }

  consumeDeletedUploadKeys(): string[] {
    const out = Array.from(this.pendingDeletedUploadKeys);
    this.pendingDeletedUploadKeys.clear();
    return out;
  }

  deleteMediaFile(id: string): boolean {
    const media = this.getMediaById(id);
    if (!media) return false;

    const nodeFs = getNodeFs();
    const keys = this.collectMediaStorageKeys(media);
    for (const key of keys) {
      this.pendingDeletedUploadKeys.add(key);
      const localPath = resolveContainedPath(UPLOADS_DIR, key);
      if (localPath && nodeFs && nodeFs.existsSync(localPath)) {
        try {
          nodeFs.unlinkSync(localPath);
        } catch (err) {
          console.warn('Could not delete local file:', err);
        }
      }
    }

    this.data.media_files = this.data.media_files.filter(m => m.id !== id);
    this.data.likes = this.data.likes.filter(l => l.mediaId !== id);
    this.data.saves = this.data.saves.filter(s => s.mediaId !== id);
    this.data.comments = this.data.comments.filter(c => c.mediaId !== id);
    this.persist();
    return true;
  }

  deleteBatchMedia(ids: string[]): number {
    let count = 0;
    for (const id of ids) {
      if (this.deleteMediaFile(id)) {
        count++;
      }
    }
    return count;
  }

  // API Key operations
  getUserApiKeys(userId: string): ApiKey[] {
    const keys = this.data.api_keys.filter(k => k.userId === userId && !this.isApiKeyRevoked(k.key));
    const user = this.findUserById(userId);
    if (user?.apiKey && !this.isApiKeyRevoked(user.apiKey) && !keys.some(k => k.key === user.apiKey)) {
      const primaryKeyRecord: ApiKey = {
        id: 'key_' + uuidv4().slice(0, 8),
        userId: user.id,
        keyName: `Personal API Key (${user.email || user.id})`,
        key: user.apiKey,
        createdAt: user.createdAt || new Date().toISOString()
      };
      this.data.api_keys.push(primaryKeyRecord);
      this.persist();
      return [primaryKeyRecord, ...keys];
    }
    return keys;
  }

  createApiKey(userId: string, keyName: string): ApiKey {
    const newKey: ApiKey = {
      id: 'key_' + uuidv4().slice(0, 8),
      userId,
      keyName: keyName || 'API Key',
      key: generateRandomApiKey(),
      createdAt: new Date().toISOString()
    };
    this.data.api_keys.push(newKey);
    this.persist();
    return newKey;
  }

  deleteApiKey(id: string, userId: string): boolean {
    const target = this.data.api_keys.find(k => k.id === id && k.userId === userId);
    if (!target) {
      return false;
    }

    if (!Array.isArray(this.data.revoked_api_keys)) {
      this.data.revoked_api_keys = [];
    }
    if (target.key && !this.data.revoked_api_keys.includes(target.key)) {
      this.data.revoked_api_keys.push(target.key);
    }

    const user = this.findUserById(userId);
    if (user && user.apiKey === target.key) {
      user.apiKey = '';
      user.updatedAt = new Date().toISOString();
    }

    this.data.api_keys = this.data.api_keys.filter(k => !(k.id === id && k.userId === userId));
    this.persist();
    return true;
  }

  // Stats
  getStats(userId?: string) {
    const files = userId ? this.data.media_files.filter(m => m.userId === userId) : this.data.media_files;
    const totalFiles = files.length;
    const totalVideos = files.filter(f => f.mediaType === 'video').length;
    const totalImages = files.filter(f => f.mediaType === 'image').length;
    const totalBytes = files.reduce((acc, f) => acc + (f.fileSize || 0), 0);

    const folders = Array.from(new Set(files.map(f => f.folder || 'general'))).filter(Boolean);
    const tags = Array.from(new Set(files.flatMap(f => f.tags || []))).filter(Boolean);

    return {
      totalFiles,
      totalVideos,
      totalImages,
      totalBytes,
      totalUsers: this.data.users.length,
      totalLikes: this.data.likes.length,
      totalComments: this.data.comments.length,
      totalShares: this.data.shares.length,
      totalChats: this.data.chats.length,
      folders,
      tags
    };
  }

  // ---------------- Social & Interactive Operations ---------------- //

  // Notifications System
  createNotification(params: {
    userId: string;
    actorId: string;
    actorName: string;
    actorAvatar?: string;
    type: 'like' | 'comment' | 'follow' | 'share' | 'chat' | 'monetization' | 'system' | 'save' | 'video_call' | 'audio_call';
    title: string;
    message: string;
    mediaId?: string;
    mediaThumbnail?: string;
  }): Notification {
    const targetCanonicalId = this.resolveCanonicalUserId(params.userId);
    const actorCanonicalId = this.resolveCanonicalUserId(params.actorId);
    const targetAliases = this.getUserAliasIds(this.findUserByIdentifier(targetCanonicalId), targetCanonicalId);

    // Avoid self-notifications across aliases
    if (
      (targetCanonicalId === actorCanonicalId || targetAliases.has(actorCanonicalId.toLowerCase())) &&
      params.type !== 'monetization' &&
      params.type !== 'system'
    ) {
      return null as any;
    }

    const actorUser = this.findUserByIdentifier(actorCanonicalId);
    const notif: Notification = {
      id: 'notif_' + uuidv4().slice(0, 8),
      userId: targetCanonicalId,
      actorId: actorCanonicalId,
      actorName: params.actorName || actorUser?.name || 'Masti User',
      actorAvatar: params.actorAvatar || (actorUser as any)?.avatarUrl || '',
      type: params.type,
      title: params.title,
      message: params.message,
      mediaId: params.mediaId,
      mediaThumbnail: params.mediaThumbnail,
      isRead: false,
      createdAt: new Date().toISOString()
    };

    this.data.notifications.unshift(notif);
    this.persist();
    return notif;
  }

  getUserNotifications(userId: string): Notification[] {
    const aliasSet = this.getUserAliasIds(this.findUserByIdentifier(userId), userId);
    return this.data.notifications
      .filter(n => aliasSet.has(String(n.userId || '').toLowerCase()))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  markNotificationRead(notificationId: string, userId: string): boolean {
    const aliasSet = this.getUserAliasIds(this.findUserByIdentifier(userId), userId);
    const notif = this.data.notifications.find(n => n.id === notificationId && aliasSet.has(String(n.userId || '').toLowerCase()));
    if (notif) {
      notif.isRead = true;
      this.persist();
      return true;
    }
    return false;
  }

  markAllNotificationsRead(userId: string): boolean {
    const aliasSet = this.getUserAliasIds(this.findUserByIdentifier(userId), userId);
    let changed = false;
    for (const notif of this.data.notifications) {
      if (aliasSet.has(String(notif.userId || '').toLowerCase()) && !notif.isRead) {
        notif.isRead = true;
        changed = true;
      }
    }
    if (changed) this.persist();
    return changed;
  }

  getUnreadNotificationsCount(userId: string): number {
    const aliasSet = this.getUserAliasIds(this.findUserByIdentifier(userId), userId);
    return this.data.notifications.filter(n => aliasSet.has(String(n.userId || '').toLowerCase()) && !n.isRead).length;
  }

  clearNotifications(userId: string): boolean {
    const aliasSet = this.getUserAliasIds(this.findUserByIdentifier(userId), userId);
    const initialLen = this.data.notifications.length;
    this.data.notifications = this.data.notifications.filter(n => !aliasSet.has(String(n.userId || '').toLowerCase()));
    if (this.data.notifications.length !== initialLen) {
      this.persist();
      return true;
    }
    return false;
  }

  // Likes System
  toggleLike(mediaId: string, userId: string, userName?: string): { isLiked: boolean; likesCount: number; userIds: string[] } {
    const resolvedId = this.resolveCanonicalUserId(userId);
    const actor = resolvedId !== 'usr_anonymous' ? this.ensureAppUser({ userId: resolvedId, userName }) : undefined;
    const effectiveUserId = actor?.id || resolvedId;
    const aliasSet = this.getUserAliasIds(actor, effectiveUserId);

    const existingIndex = this.data.likes.findIndex(
      l => l.mediaId === mediaId && aliasSet.has(String(l.userId || '').toLowerCase())
    );
    let isLiked = false;
    const media = this.getMediaById(mediaId);
    const actorName = userName || actor?.name || 'Masti User';

    if (existingIndex >= 0) {
      // Remove all matching alias likes for this media+user
      this.data.likes = this.data.likes.filter(
        l => !(l.mediaId === mediaId && aliasSet.has(String(l.userId || '').toLowerCase()))
      );
      isLiked = false;
    } else {
      // Add like under canonical user ID
      this.data.likes.push({
        id: 'like_' + uuidv4().slice(0, 8),
        mediaId,
        userId: effectiveUserId,
        userName: actorName,
        createdAt: new Date().toISOString()
      });
      isLiked = true;

      // Trigger Notification for creator
      if (media && media.userId && !aliasSet.has(String(media.userId).toLowerCase())) {
        this.createNotification({
          userId: media.userId,
          actorId: effectiveUserId,
          actorName,
          actorAvatar: (actor as any)?.avatarUrl || '',
          type: 'like',
          title: 'New Like on your Video!',
          message: `${actorName} liked your video "${media.originalName}".`,
          mediaId: media.id,
          mediaThumbnail: media.thumbnailUrl || media.fileUrl
        });
      }
    }

    const likesForMedia = this.data.likes.filter(l => l.mediaId === mediaId);
    const likesCount = likesForMedia.length;
    const userIds = likesForMedia.map(l => l.userId);

    // Sync media item likesCount
    if (media) {
      media.likesCount = likesCount;
      media.likedBy = userIds;
    }

    this.persist();
    return { isLiked, likesCount, userIds };
  }

  getMediaLikes(mediaId: string): Like[] {
    return this.data.likes.filter(l => l.mediaId === mediaId);
  }

  getUserLikedMediaIds(userId: string): string[] {
    const user = this.findUserByIdentifier(userId);
    const aliasSet = this.getUserAliasIds(user, userId);
    return Array.from(new Set(
      this.data.likes
        .filter(l => aliasSet.has(String(l.userId || '').toLowerCase()))
        .map(l => l.mediaId)
    ));
  }

  // Comments System
  addComment(mediaId: string, userId: string, userName: string, text: string, userAvatar?: string): Comment {
    const resolvedId = this.resolveCanonicalUserId(userId);
    const actor = resolvedId !== 'usr_anonymous' ? this.ensureAppUser({ userId: resolvedId, userName, userAvatar }) : undefined;
    const effectiveUserId = actor?.id || resolvedId;
    const actorName = (userName && userName.trim()) || actor?.name || 'Masti User';
    const comment: Comment = {
      id: 'cmt_' + uuidv4().slice(0, 8),
      mediaId,
      userId: effectiveUserId,
      userName: actorName,
      userAvatar: userAvatar || (actor as any)?.avatarUrl || '',
      text: text.trim(),
      createdAt: new Date().toISOString()
    };

    this.data.comments.push(comment);

    const actorAliasSet = this.getUserAliasIds(actor, effectiveUserId);

    // Update media commentsCount
    const media = this.getMediaById(mediaId);
    if (media) {
      media.commentsCount = this.data.comments.filter(c => c.mediaId === mediaId).length;

      // Trigger Notification for creator
      const mediaOwnerTarget = media.userId || (media as any).userEmail;
      if (mediaOwnerTarget && !actorAliasSet.has(String(mediaOwnerTarget).toLowerCase())) {
        this.createNotification({
          userId: mediaOwnerTarget,
          actorId: effectiveUserId,
          actorName,
          actorAvatar: comment.userAvatar,
          type: 'comment',
          title: 'New Comment on your Video',
          message: `${actorName}: "${text.length > 50 ? text.substring(0, 47) + '...' : text}"`,
          mediaId: media.id,
          mediaThumbnail: media.thumbnailUrl || media.fileUrl
        });
      }
    }

    this.persist();
    return comment;
  }

  getComments(mediaId?: string): Comment[] {
    if (mediaId) {
      return this.data.comments
        .filter(c => c.mediaId === mediaId)
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }
    return this.data.comments.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  deleteComment(commentId: string, userId?: string, isAdmin: boolean = false): boolean {
    const idx = this.data.comments.findIndex(c => c.id === commentId);
    if (idx === -1) return false;

    const comment = this.data.comments[idx];
    if (!isAdmin && userId) {
      const user = this.findUserByIdentifier(userId);
      const aliasSet = this.getUserAliasIds(user, userId);
      if (!aliasSet.has(String(comment.userId || '').toLowerCase())) {
        return false;
      }
    }

    const mediaId = comment.mediaId;
    this.data.comments.splice(idx, 1);

    const media = this.getMediaById(mediaId);
    if (media) {
      media.commentsCount = this.data.comments.filter(c => c.mediaId === mediaId).length;
    }

    this.persist();
    return true;
  }

  // Shares System
  recordShare(mediaId: string, userId?: string, platform?: string, shareUrl?: string): { share: Share; totalShares: number } {
    const resolvedId = userId ? this.resolveCanonicalUserId(userId) : 'anonymous';
    const actor = (resolvedId !== 'anonymous' && resolvedId !== 'usr_anonymous')
      ? this.ensureAppUser({ userId: resolvedId })
      : undefined;
    const effectiveUserId = actor?.id || resolvedId || 'anonymous';
    const actorAliasSet = this.getUserAliasIds(actor, effectiveUserId);

    let safeShareUrl: string | undefined;
    if (shareUrl && typeof shareUrl === 'string' && shareUrl.trim()) {
      const checked = validateSafeAssetUrl(shareUrl.trim());
      if (!checked.ok) {
        const err: any = new Error(checked.error);
        err.statusCode = 400;
        throw err;
      }
      safeShareUrl = checked.url;
    }

    const share: Share = {
      id: 'shr_' + uuidv4().slice(0, 8),
      mediaId,
      userId: effectiveUserId,
      platform: platform || 'direct',
      shareUrl: safeShareUrl,
      createdAt: new Date().toISOString()
    };

    this.data.shares.push(share);

    const totalShares = this.data.shares.filter(s => s.mediaId === mediaId).length;
    const media = this.getMediaById(mediaId);
    if (media) {
      media.sharesCount = totalShares;

      // Trigger Notification for creator
      const mediaOwnerTarget = media.userId || (media as any).userEmail;
      if (mediaOwnerTarget && effectiveUserId && !actorAliasSet.has(String(mediaOwnerTarget).toLowerCase())) {
        this.createNotification({
          userId: mediaOwnerTarget,
          actorId: effectiveUserId,
          actorName: actor?.name || 'A Fan',
          actorAvatar: (actor as any)?.avatarUrl || '',
          type: 'share',
          title: 'Video Shared!',
          message: `${actor?.name || 'Someone'} shared your video on ${platform || 'Masti Social'}.`,
          mediaId: media.id,
          mediaThumbnail: media.thumbnailUrl || media.fileUrl
        });
      }
    }

    this.persist();
    return { share, totalShares };
  }

  getShares(mediaId?: string): Share[] {
    if (mediaId) {
      return this.data.shares.filter(s => s.mediaId === mediaId);
    }
    return this.data.shares;
  }

  private getDedupedFollowGraph(user?: User, fallbackIdentifier?: string) {
    const resolvedFallback = fallbackIdentifier ? this.resolveCanonicalUserId(fallbackIdentifier) : '';
    const canonicalOwner = (user?.id || resolvedFallback || '').toLowerCase();
    const aliasSet = this.getUserAliasIds(user, fallbackIdentifier);

    const matchesTarget = (rawId?: string) => {
      const lower = String(rawId || '').trim().toLowerCase();
      if (!lower) return false;
      if (aliasSet.has(lower)) return true;
      const canon = String(this.resolveCanonicalUserId(rawId)).toLowerCase();
      return Boolean(canonicalOwner && canon === canonicalOwner);
    };

    const followersByActor = new Map<string, Follow>();
    const followingByTarget = new Map<string, Follow>();

    for (const f of (this.data.follows || [])) {
      if (matchesTarget(f.followingId)) {
        const actorKey = String(this.resolveCanonicalUserId(f.followerId)).toLowerCase();
        if (actorKey && actorKey !== 'usr_anonymous' && actorKey !== canonicalOwner && !followersByActor.has(actorKey)) {
          followersByActor.set(actorKey, f);
        }
      }
      if (matchesTarget(f.followerId)) {
        const targetKey = String(this.resolveCanonicalUserId(f.followingId)).toLowerCase();
        if (targetKey && targetKey !== 'usr_anonymous' && targetKey !== canonicalOwner && !followingByTarget.has(targetKey)) {
          followingByTarget.set(targetKey, f);
        }
      }
    }

    return {
      followers: Array.from(followersByActor.values()),
      following: Array.from(followingByTarget.values()),
      serverFollowersCount: followersByActor.size,
      serverFollowingCount: followingByTarget.size,
    };
  }

  private computeUserFollowCounts(user?: User, fallbackIdentifier?: string) {
    const graph = this.getDedupedFollowGraph(user, fallbackIdentifier);
    const hasExplicitFollowersOffset = user && (user as any).externalFollowersOffset !== undefined;
    const hasExplicitFollowingOffset = user && (user as any).externalFollowingOffset !== undefined;

    const followersCount = hasExplicitFollowersOffset
      ? Math.max(0, Number((user as any).externalFollowersOffset) || 0) + graph.serverFollowersCount
      : (graph.serverFollowersCount > 0 ? graph.serverFollowersCount : (user?.followersCount || 0));

    const followingCount = hasExplicitFollowingOffset
      ? Math.max(0, Number((user as any).externalFollowingOffset) || 0) + graph.serverFollowingCount
      : (graph.serverFollowingCount > 0 ? graph.serverFollowingCount : (user?.followingCount || 0));

    return {
      ...graph,
      followersCount,
      followingCount,
    };
  }

  // Followers & Following System
  toggleFollow(followerId: string, followingId: string, followerName?: string, followingName?: string): { isFollowing: boolean; followersCount: number; followingCount: number } {
    const resolvedFollowerId = this.resolveCanonicalUserId(followerId);
    const resolvedFollowingId = this.resolveCanonicalUserId(followingId);

    const followerUser = resolvedFollowerId !== 'usr_anonymous'
      ? this.ensureAppUser({ userId: resolvedFollowerId, userName: followerName })
      : undefined;
    const followingUser = resolvedFollowingId !== 'usr_anonymous'
      ? this.ensureAppUser({ userId: resolvedFollowingId, userName: followingName })
      : undefined;

    const effectiveFollowerId = followerUser?.id || resolvedFollowerId;
    const effectiveFollowingId = followingUser?.id || resolvedFollowingId;
    const followerAliases = this.getUserAliasIds(followerUser, effectiveFollowerId);
    const followingAliases = this.getUserAliasIds(followingUser, effectiveFollowingId);

    const matchesPair = (f: Follow) => {
      const fFrom = String(f.followerId || '').trim().toLowerCase();
      const fTo = String(f.followingId || '').trim().toLowerCase();
      const fromCanon = String(this.resolveCanonicalUserId(f.followerId)).toLowerCase();
      const toCanon = String(this.resolveCanonicalUserId(f.followingId)).toLowerCase();
      const isFrom = followerAliases.has(fFrom) || fromCanon === effectiveFollowerId.toLowerCase();
      const isTo = followingAliases.has(fTo) || toCanon === effectiveFollowingId.toLowerCase();
      return isFrom && isTo;
    };

    if (effectiveFollowerId === effectiveFollowingId) {
      return {
        isFollowing: false,
        followersCount: this.computeUserFollowCounts(followingUser, effectiveFollowingId).followersCount,
        followingCount: this.computeUserFollowCounts(followerUser, effectiveFollowerId).followingCount,
      };
    }

    if (followingUser && (followingUser as any).externalFollowersOffset === undefined) {
      const beforeTargetGraph = this.getDedupedFollowGraph(followingUser, effectiveFollowingId);
      (followingUser as any).externalFollowersOffset = Math.max(
        0,
        (followingUser.followersCount || 0) - beforeTargetGraph.serverFollowersCount
      );
    }
    if (followerUser && (followerUser as any).externalFollowingOffset === undefined) {
      const beforeActorGraph = this.getDedupedFollowGraph(followerUser, effectiveFollowerId);
      (followerUser as any).externalFollowingOffset = Math.max(
        0,
        (followerUser.followingCount || 0) - beforeActorGraph.serverFollowingCount
      );
    }

    const existingIdx = this.data.follows.findIndex(matchesPair);
    let isFollowing = false;
    const actorName = followerName || followerUser?.name || 'Masti Creator';

    if (existingIdx >= 0) {
      this.data.follows = this.data.follows.filter(f => !matchesPair(f));
      isFollowing = false;
    } else {
      this.data.follows.push({
        id: 'fol_' + uuidv4().slice(0, 8),
        followerId: effectiveFollowerId,
        followerName: actorName,
        followingId: effectiveFollowingId,
        followingName: followingName || followingUser?.name || 'Creator',
        createdAt: new Date().toISOString()
      });
      isFollowing = true;

      // Trigger Notification for followed creator
      this.createNotification({
        userId: effectiveFollowingId,
        actorId: effectiveFollowerId,
        actorName,
        actorAvatar: (followerUser as any)?.avatarUrl || '',
        type: 'follow',
        title: 'New Follower Alert!',
        message: `${actorName} started following your Masti profile.`,
      });
    }

    const targetStats = this.computeUserFollowCounts(followingUser, effectiveFollowingId);
    const actorStats = this.computeUserFollowCounts(followerUser, effectiveFollowerId);

    // Update user caches consistently
    if (followingUser) {
      followingUser.followersCount = targetStats.followersCount;
      followingUser.updatedAt = new Date().toISOString();
    }
    if (followerUser) {
      followerUser.followingCount = actorStats.followingCount;
      followerUser.updatedAt = new Date().toISOString();
    }

    this.persist();
    return {
      isFollowing,
      followersCount: targetStats.followersCount,
      followingCount: actorStats.followingCount,
    };
  }

  getFollowers(userId: string): Follow[] {
    const user = this.findUserByIdentifier(userId);
    return this.getDedupedFollowGraph(user, userId).followers;
  }

  getFollowing(userId: string): Follow[] {
    const user = this.findUserByIdentifier(userId);
    return this.getDedupedFollowGraph(user, userId).following;
  }

  isUserFollowing(followerId: string, followingId: string): boolean {
    const followerAliases = this.getUserAliasIds(this.findUserByIdentifier(followerId), followerId);
    const followingAliases = this.getUserAliasIds(this.findUserByIdentifier(followingId), followingId);
    return this.data.follows.some(
      f => followerAliases.has(String(f.followerId || '').toLowerCase()) &&
           followingAliases.has(String(f.followingId || '').toLowerCase())
    );
  }

  // Realtime Live Chat Messages System
  sendChatMessage(params: {
    senderId: string;
    senderName: string;
    receiverId: string;
    receiverName?: string;
    message: string;
    mediaUrl?: string;
    mediaType?: 'image' | 'video' | 'audio';
  }): ChatMessage {
    const canonicalSenderId = this.resolveCanonicalUserId(params.senderId);
    const canonicalReceiverId = this.resolveCanonicalUserId(params.receiverId);
    const senderUser = this.findUserByIdentifier(canonicalSenderId);
    const receiverUser = this.findUserByIdentifier(canonicalReceiverId);
    const senderName = params.senderName || senderUser?.name || 'User';
    const receiverName = params.receiverName || receiverUser?.name || 'Contact';

    const chat: ChatMessage = {
      id: 'msg_' + uuidv4().slice(0, 8),
      senderId: canonicalSenderId,
      senderName,
      receiverId: canonicalReceiverId,
      receiverName,
      message: params.message.trim(),
      mediaUrl: params.mediaUrl,
      mediaType: params.mediaType,
      isRead: false,
      createdAt: new Date().toISOString()
    };

    this.data.chats.push(chat);

    // Trigger Notification for receiver
    if (canonicalReceiverId && canonicalReceiverId !== canonicalSenderId) {
      this.createNotification({
        userId: canonicalReceiverId,
        actorId: canonicalSenderId,
        actorName: senderName,
        actorAvatar: (senderUser as any)?.avatarUrl,
        type: 'chat',
        title: `New message from ${senderName}`,
        message: params.message.length > 50 ? params.message.substring(0, 47) + '...' : params.message
      });
    }

    this.persist();
    return chat;
  }

  clearConversation(userId: string, contactId: string): boolean {
    const userAliases = this.getUserAliasIds(this.findUserByIdentifier(userId), userId);
    const contactAliases = this.getUserAliasIds(this.findUserByIdentifier(contactId), contactId);
    this.data.chats = this.data.chats.filter(c => {
      const s = String(c.senderId || '').toLowerCase();
      const r = String(c.receiverId || '').toLowerCase();
      const isPair = (userAliases.has(s) && contactAliases.has(r)) || (contactAliases.has(s) && userAliases.has(r));
      return !isPair;
    });
    this.persist();
    return true;
  }

  getChatConversation(user1Id: string, user2Id: string): ChatMessage[] {
    const user1Aliases = this.getUserAliasIds(this.findUserByIdentifier(user1Id), user1Id);
    const user2Aliases = this.getUserAliasIds(this.findUserByIdentifier(user2Id), user2Id);
    return this.data.chats
      .filter(c => {
        const s = String(c.senderId || '').toLowerCase();
        const r = String(c.receiverId || '').toLowerCase();
        return (user1Aliases.has(s) && user2Aliases.has(r)) || (user2Aliases.has(s) && user1Aliases.has(r));
      })
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  }

  getUserChatThreads(userId: string): { contactId: string; contactName: string; lastMessage: ChatMessage; unreadCount: number }[] {
    const userAliases = this.getUserAliasIds(this.findUserByIdentifier(userId), userId);
    const userMessages = this.data.chats.filter(
      c => userAliases.has(String(c.senderId || '').toLowerCase()) || userAliases.has(String(c.receiverId || '').toLowerCase())
    );
    const contactMap = new Map<string, { contactName: string; lastMessage: ChatMessage; unreadCount: number }>();

    for (const msg of userMessages) {
      const sentByMe = userAliases.has(String(msg.senderId || '').toLowerCase());
      const rawContactId = sentByMe ? msg.receiverId : msg.senderId;
      const contactId = this.resolveCanonicalUserId(rawContactId);
      const contactUser = this.findUserByIdentifier(contactId);
      const contactName = sentByMe
        ? (contactUser?.name || msg.receiverName || 'User')
        : (contactUser?.name || msg.senderName || 'User');

      const existing = contactMap.get(contactId);
      const isUnread = !sentByMe && userAliases.has(String(msg.receiverId || '').toLowerCase()) && !msg.isRead;

      if (!existing || new Date(msg.createdAt).getTime() > new Date(existing.lastMessage.createdAt).getTime()) {
        contactMap.set(contactId, {
          contactName,
          lastMessage: msg,
          unreadCount: (existing?.unreadCount || 0) + (isUnread ? 1 : 0)
        });
      } else if (isUnread && existing) {
        existing.unreadCount++;
      }
    }

    return Array.from(contactMap.entries()).map(([contactId, data]) => {
      const contactUser = this.findUserByIdentifier(contactId);
      const contactAvatar = (contactUser as any)?.avatarUrl || (contactUser as any)?.userAvatar || '';
      return {
        contactId,
        contactName: data.contactName,
        contactAvatar,
        lastMessage: data.lastMessage,
        unreadCount: data.unreadCount
      };
    }).sort((a, b) => new Date(b.lastMessage.createdAt).getTime() - new Date(a.lastMessage.createdAt).getTime());
  }

  markChatRead(messageId: string, userId: string): boolean {
    const userAliases = this.getUserAliasIds(this.findUserByIdentifier(userId), userId);
    const msg = this.data.chats.find(c => c.id === messageId && userAliases.has(String(c.receiverId || '').toLowerCase()));
    if (msg) {
      msg.isRead = true;
      this.persist();
      return true;
    }
    return false;
  }

  // ---------------- Monetization & Creator Revenue Engine ---------------- //
  private appendWatchTelemetryEvent(
    media: MediaFile,
    viewerId?: string,
    telemetry?: WatchTelemetryInput,
    isInitialViewPing: boolean = false
  ): WatchEvent | null {
    const rawViewer = viewerId && viewerId !== 'usr_anonymous' && viewerId !== 'anonymous'
      ? String(viewerId).trim()
      : '';
    if (!rawViewer) return null;

    const viewerUser = this.findUserByIdentifier(rawViewer);
    const canonicalViewerId = viewerUser?.id || rawViewer;
    const viewerAliases = this.getUserAliasIds(viewerUser, rawViewer);

    if (!Array.isArray(this.data.watch_history)) {
      this.data.watch_history = [];
    }

    const durationSec = Math.max(
      1,
      Number(telemetry?.durationSec ?? media.duration ?? 15) || 15
    );
    const hasExplicitWatchTime =
      telemetry?.watchTimeSec !== undefined &&
      telemetry?.watchTimeSec !== null &&
      Number.isFinite(Number(telemetry.watchTimeSec));
    const watchTimeSec = hasExplicitWatchTime ? Math.max(0, Number(telemetry?.watchTimeSec)) : 0;

    let completionRate = 0;
    if (telemetry?.completionRate !== undefined && Number.isFinite(Number(telemetry.completionRate))) {
      completionRate = Math.max(0, Math.min(1, Number(telemetry.completionRate)));
    } else if (hasExplicitWatchTime && watchTimeSec > 0) {
      completionRate = Math.max(0, Math.min(1, watchTimeSec / durationSec));
    } else if (isInitialViewPing) {
      // Initial view ping without duration yet: give gentle baseline signal until full watch/skip arrives
      completionRate = 0.35;
    }

    const skipped =
      telemetry?.skipped !== undefined
        ? Boolean(telemetry.skipped)
        : (hasExplicitWatchTime && watchTimeSec < 2 && completionRate < 0.15 && !telemetry?.replayed);

    const loopCount = Math.max(
      telemetry?.replayed ? 2 : (skipped ? 0 : 1),
      Number(telemetry?.loopCount ?? 0) || 0
    );
    const replayed = Boolean(telemetry?.replayed) || loopCount > 1;

    // If a baseline initial view ping for this user+media happened within the last 10 minutes
    // and now detailed watch/skip telemetry arrives, refine that event instead of duplicating it.
    if (!isInitialViewPing || hasExplicitWatchTime || telemetry?.skipped !== undefined) {
      const nowMs = Date.now();
      for (let i = 0; i < Math.min(this.data.watch_history.length, 40); i++) {
        const recent = this.data.watch_history[i];
        if (
          recent.mediaId === media.id &&
          viewerAliases.has(String(recent.userId || '').toLowerCase()) &&
          nowMs - new Date(recent.createdAt).getTime() < 10 * 60 * 1000 &&
          recent.watchTimeSec === 0
        ) {
          recent.watchTimeSec = watchTimeSec;
          recent.durationSec = durationSec;
          recent.completionRate = Number(completionRate.toFixed(3));
          recent.replayed = replayed;
          recent.loopCount = loopCount;
          recent.skipped = skipped;
          recent.createdAt = new Date().toISOString();
          return recent;
        }
      }
    }

    const event: WatchEvent = {
      id: 'we_' + uuidv4().slice(0, 10),
      mediaId: media.id,
      userId: canonicalViewerId,
      watchTimeSec,
      durationSec,
      completionRate: Number(completionRate.toFixed(3)),
      replayed,
      loopCount,
      skipped,
      createdAt: new Date().toISOString(),
    };

    this.data.watch_history.unshift(event);
    if (this.data.watch_history.length > 5000) {
      this.data.watch_history = this.data.watch_history.slice(0, 5000);
    }
    return event;
  }

  recordWatchTelemetry(
    mediaId: string,
    viewerId?: string,
    telemetry?: WatchTelemetryInput
  ): { success: boolean; mediaId: string; completionRate: number; skipped: boolean; watchEvent?: WatchEvent } {
    const media = this.getMediaById(mediaId);
    if (!media) {
      return { success: false, mediaId, completionRate: 0, skipped: false };
    }
    const event = this.appendWatchTelemetryEvent(media, viewerId, telemetry, false);
    if (event) {
      this.persist();
      return {
        success: true,
        mediaId,
        completionRate: event.completionRate,
        skipped: Boolean(event.skipped),
        watchEvent: event,
      };
    }
    return {
      success: true,
      mediaId,
      completionRate: Math.max(0, Math.min(1, Number(telemetry?.completionRate ?? 0))),
      skipped: Boolean(telemetry?.skipped),
    };
  }

  private hashSecurityToken(rawToken: string): string {
    return Array.from(sha256(new TextEncoder().encode(rawToken)))
      .map(byte => byte.toString(16).padStart(2, '0'))
      .join('');
  }

  isInternalSessionTokenRevoked(rawToken: string): boolean {
    if (!rawToken || !Array.isArray(this.data.revoked_internal_tokens)) return false;
    const tokenHash = this.hashSecurityToken(rawToken);
    const now = Date.now();
    return this.data.revoked_internal_tokens.some(entry =>
      entry.tokenHash === tokenHash && Number(entry.expiresAt) > now
    );
  }

  revokeInternalSessionToken(rawToken: string, expiresAtMs?: number): boolean {
    if (!rawToken) return false;
    if (!Array.isArray(this.data.revoked_internal_tokens)) this.data.revoked_internal_tokens = [];
    const now = Date.now();
    this.data.revoked_internal_tokens = this.data.revoked_internal_tokens.filter(
      entry => Number(entry.expiresAt) > now
    );
    const tokenHash = this.hashSecurityToken(rawToken);
    if (!this.data.revoked_internal_tokens.some(entry => entry.tokenHash === tokenHash)) {
      this.data.revoked_internal_tokens.push({
        tokenHash,
        expiresAt: Number.isFinite(Number(expiresAtMs)) && Number(expiresAtMs) > now
          ? Number(expiresAtMs)
          : now + 365 * 24 * 60 * 60 * 1000,
      });
    }
    this.persist();
    return true;
  }

  startVerifiedWatchSession(mediaId: string, viewerIdentifier: string): string | null {
    const media = this.getMediaById(mediaId);
    const viewer = this.findUserByIdentifier(viewerIdentifier);
    const ownerIdentifier = media?.userId || media?.userEmail;
    const owner = ownerIdentifier ? this.findUserByIdentifier(ownerIdentifier) : undefined;
    if (!media || media.mediaType !== 'video' || !viewer || !this.isVerifiedAccount(viewer) || !owner || owner.role === 'admin') {
      return null;
    }

    const viewerAliases = this.getUserAliasIds(viewer, viewerIdentifier);
    const ownerAliases = this.getUserAliasIds(owner, ownerIdentifier);
    if (Array.from(viewerAliases).some(alias => ownerAliases.has(alias))) return null;

    if (!Array.isArray(this.data.verified_watch_sessions)) this.data.verified_watch_sessions = [];
    const now = Date.now();
    this.data.verified_watch_sessions = this.data.verified_watch_sessions.filter(
      session => Number(session.expiresAt) > now
    );
    const sessionId = uuidv4();
    this.data.verified_watch_sessions.push({
      tokenHash: this.hashSecurityToken(sessionId),
      mediaId: media.id,
      viewerId: viewer.id,
      startedAt: now,
      expiresAt: now + 60 * 60 * 1000,
    });
    if (this.data.verified_watch_sessions.length > 10_000) {
      this.data.verified_watch_sessions = this.data.verified_watch_sessions.slice(-10_000);
    }
    this.persist();
    return sessionId;
  }

  completeVerifiedWatchSession(
    mediaId: string,
    viewerIdentifier: string,
    sessionId: string
  ): { success: boolean; counted: boolean; reason?: 'invalid' | 'expired' | 'too_soon' } {
    if (!sessionId || !Array.isArray(this.data.verified_watch_sessions)) {
      return { success: false, counted: false, reason: 'invalid' };
    }
    const viewer = this.findUserByIdentifier(viewerIdentifier);
    if (!viewer) return { success: false, counted: false, reason: 'invalid' };
    const sessionHash = this.hashSecurityToken(sessionId);
    const sessionIndex = this.data.verified_watch_sessions.findIndex(session =>
      session.tokenHash === sessionHash && session.mediaId === mediaId && session.viewerId === viewer.id
    );
    if (sessionIndex < 0) return { success: false, counted: false, reason: 'invalid' };

    const session = this.data.verified_watch_sessions[sessionIndex];
    if (!session) return { success: false, counted: false, reason: 'invalid' };
    const now = Date.now();
    if (now > Number(session.expiresAt)) {
      this.data.verified_watch_sessions.splice(sessionIndex, 1);
      this.persist();
      return { success: false, counted: false, reason: 'expired' };
    }
    const elapsedSeconds = (now - Number(session.startedAt)) / 1000;
    if (!Number.isFinite(elapsedSeconds) || elapsedSeconds < 2) {
      return { success: false, counted: false, reason: 'too_soon' };
    }

    this.data.verified_watch_sessions.splice(sessionIndex, 1);
    const media = this.getMediaById(mediaId);
    if (!media) {
      this.persist();
      return { success: false, counted: false, reason: 'invalid' };
    }
    const result = this.recordMediaView(
      mediaId,
      viewer.id,
      { watchTimeSec: elapsedSeconds, durationSec: media.duration || elapsedSeconds, skipped: false },
      elapsedSeconds,
      false
    );
    return { success: true, counted: Boolean(result.challengeViewCounted) };
  }

  recordMediaView(
    mediaId: string,
    viewerId?: string,
    telemetry?: WatchTelemetryInput,
    serverVerifiedWatchTimeSec?: number,
    countView: boolean = true
  ): { viewsCount: number; earningsEarned: number; totalEarnings?: number; challengeViewCounted?: boolean } {
    const media = this.getMediaById(mediaId);
    if (!media) return { viewsCount: 0, earningsEarned: 0 };

    const hasExplicitWatchTime =
      telemetry?.watchTimeSec !== undefined &&
      telemetry?.watchTimeSec !== null &&
      Number.isFinite(Number(telemetry.watchTimeSec));
    const isPureEarlySkip =
      telemetry?.skipped === true &&
      (!hasExplicitWatchTime || Number(telemetry.watchTimeSec) < 1.5);

    let updatedTotalEarnings: number | undefined;
    let challengeViewCounted = false;

    if (!isPureEarlySkip) {
      if (countView) media.viewsCount = (media.viewsCount || 0) + 1;

      const ownerIdentifier = media.userId || media.userEmail;
      const ownerUser = ownerIdentifier ? this.findUserByIdentifier(ownerIdentifier) : undefined;
      const hasGenuineWatchEngagement =
        Number.isFinite(Number(serverVerifiedWatchTimeSec)) &&
        Number(serverVerifiedWatchTimeSec) >= 2 &&
        telemetry?.skipped !== true;
      const rawViewer = viewerId && viewerId !== 'usr_anonymous' && viewerId !== 'anonymous'
        ? String(viewerId).trim()
        : '';
      const viewerUser = rawViewer ? this.findUserByIdentifier(rawViewer) : undefined;
      const viewerAliases = viewerUser ? this.getUserAliasIds(viewerUser, rawViewer) : new Set<string>();
      const ownerAliases = this.getUserAliasIds(ownerUser, ownerIdentifier || '');
      if (media.userEmail) ownerAliases.add(media.userEmail.toLowerCase());
      const isSelfView = Array.from(viewerAliases).some(alias => ownerAliases.has(alias));
      const hasVerifiedViewerIdentity = Boolean(viewerUser && this.isVerifiedAccount(viewerUser));

      if (
        media.mediaType === 'video' &&
        viewerUser &&
        hasVerifiedViewerIdentity &&
        hasGenuineWatchEngagement &&
        !isSelfView &&
        ownerUser?.role !== 'admin'
      ) {
        if (!Array.isArray(this.data.challenge_view_events)) {
          this.data.challenge_view_events = [];
        }
        const nowMs = Date.now();
        const dedupeWindowMs = 24 * 60 * 60 * 1000;
        const alreadyCountedIn24h = this.data.challenge_view_events.some(ev => {
          if (ev.mediaId !== media.id) return false;
          const evMs = Date.parse(ev.viewedAt);
          if (!Number.isFinite(evMs) || nowMs - evMs >= dedupeWindowMs || evMs - nowMs >= dedupeWindowMs) {
            return false;
          }
          const rawEvViewer = String(ev.viewerId || '').trim();
          if (!rawEvViewer) return false;
          const evViewerUser = this.findUserByIdentifier(rawEvViewer);
          const evViewerCanonical = (evViewerUser?.id || this.resolveCanonicalUserId(rawEvViewer)).toLowerCase();
          return (
            evViewerCanonical === viewerUser.id.toLowerCase() ||
            viewerAliases.has(rawEvViewer.toLowerCase()) ||
            viewerAliases.has(evViewerCanonical)
          );
        });

        if (!alreadyCountedIn24h) {
          this.data.challenge_view_events.push({
            id: 'cve_' + uuidv4().slice(0, 10),
            mediaId: media.id,
            creatorId: ownerUser?.id || this.resolveCanonicalUserId(ownerIdentifier || 'usr_anonymous'),
            viewerId: viewerUser.id,
            isOriginal: this.isMediaOriginalVideo(media),
            viewedAt: new Date(nowMs).toISOString(),
          });
          challengeViewCounted = true;
          if (this.data.challenge_view_events.length > 50000) {
            this.data.challenge_view_events = this.data.challenge_view_events.slice(-50000);
          }
        }
      }

      if (ownerIdentifier && challengeViewCounted) {
        if (media.mediaType === 'video' && ownerUser && ownerUser.role !== 'admin') {
          try {
            this.evaluateActiveChallengesForUser(ownerUser.id);
          } catch (err) {
            console.warn('[CreatorChallenge] Post-view evaluation skipped:', err);
          }
        }
        if (ownerUser) updatedTotalEarnings = this.getMonetizationData(ownerUser.id).totalEarnings;
      }
    }

    this.appendWatchTelemetryEvent(media, viewerId, telemetry, true);
    this.persist();
    return {
      viewsCount: media.viewsCount || 0,
      earningsEarned: 0,
      challengeViewCounted,
      ...(updatedTotalEarnings !== undefined ? { totalEarnings: updatedTotalEarnings } : {}),
    };
  }

  creditUserEarnings(
    userIdOrEmail: string,
    amount: number,
    options?: {
      respectMonetizationStatus?: boolean;
      userName?: string;
      email?: string;
      firebaseUid?: string;
      actingAdmin?: { id?: string; email?: string; firebaseUid?: string; username?: string; role?: string };
    }
  ): { credited: number; totalEarnings: number; monetization: MonetizationData } {
    const cleanAmount = Number(amount);
    if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
      throw new Error('Earning amount must be greater than 0.');
    }

    let user = this.findUserByIdentifier(userIdOrEmail);
    if (!user && options?.email && options.email.includes('@')) {
      user = this.findUserByEmail(options.email);
    }
    if (!user) {
      user = this.resolveOrSyncActor({
        userId: userIdOrEmail,
        firebaseUid: options?.firebaseUid,
        email: options?.email,
        userName: options?.userName,
      });
    }
    if (!user) {
      throw new Error('User not found for earnings credit.');
    }
    if (options?.actingAdmin && this.isSelfTarget(options.actingAdmin, user)) {
      const err: any = new Error(SELF_TARGET_ADMIN_ERROR);
      err.statusCode = 403;
      throw err;
    }

    const before = this.getMonetizationData(user.id);
    const shouldCheckStatus = options?.respectMonetizationStatus !== false;
    if (shouldCheckStatus && (!before.isEnabled || before.monetizationStatus === 'disabled')) {
      return {
        credited: 0,
        totalEarnings: before.totalEarnings,
        monetization: before,
      };
    }

    const settings = { ...((user as any).monetizationSettings || {}) };
    const baseTotal = (settings.totalEarnings !== undefined && settings.totalEarnings !== null)
      ? Number(settings.totalEarnings)
      : Number(before.totalEarnings || 0);
    const nextTotal = Math.max(0, Number((baseTotal + cleanAmount).toFixed(6)));
    settings.totalEarnings = nextTotal;

    if (settings.walletBalance !== undefined && settings.walletBalance !== null) {
      settings.walletBalance = Math.max(0, Number((Number(settings.walletBalance) + cleanAmount).toFixed(6)));
    }

    (user as any).monetizationSettings = settings;
    user.updatedAt = new Date().toISOString();
    this.persist();

    const updated = this.getMonetizationData(user.id);
    return {
      credited: Number(cleanAmount.toFixed(2)),
      totalEarnings: updated.totalEarnings,
      monetization: updated,
    };
  }

  extractPayoutKycFields(raw: any = {}): PayoutBankKycDetails {
    if (!raw || typeof raw !== 'object') return {};
    const merged: Record<string, any> = {
      ...(typeof raw.address === 'object' && raw.address ? raw.address : {}),
      ...(typeof raw.kyc === 'object' && raw.kyc ? raw.kyc : {}),
      ...(typeof raw.panDetails === 'object' && raw.panDetails ? raw.panDetails : {}),
      ...(typeof raw.contact === 'object' && raw.contact ? raw.contact : {}),
      ...(typeof raw.bank === 'object' && raw.bank ? raw.bank : {}),
      ...(typeof raw.bankDetails === 'object' && raw.bankDetails ? raw.bankDetails : {}),
      ...(typeof raw.payoutSetup === 'object' && raw.payoutSetup ? raw.payoutSetup : {}),
      ...raw,
    };

    const str = (...keys: string[]): string | undefined => {
      for (const k of keys) {
        const v = merged[k];
        if (v !== undefined && v !== null) {
          const s = String(v).trim();
          if (s.length > 0) return s;
        }
      }
      return undefined;
    };

    const explicitOriginalName = str('originalName', 'original_name', 'realName', 'real_name', 'fullName', 'full_name', 'legalName', 'legal_name');
    const explicitHolderName = str('accountHolderName', 'account_holder_name', 'beneficiaryName', 'beneficiary_name', 'holderName', 'holder_name');
    const originalName = explicitOriginalName || explicitHolderName;
    const accountHolderName = explicitHolderName || explicitOriginalName;

    const bankName = str('bankName', 'bank_name', 'bankTitle');
    const rawAccountNumber = str('accountNumber', 'account_number', 'bankAccountNumber', 'bank_account_number', 'accNumber', 'acNo', 'accountNo');
    const accountNumber = rawAccountNumber ? rawAccountNumber.replace(/\s+/g, '') : undefined;

    const rawIfsc = str('ifsc', 'ifscCode', 'ifsc_code', 'bankIfsc', 'bank_ifsc', 'fciCode', 'fci');
    const ifsc = rawIfsc ? rawIfsc.toUpperCase().replace(/\s+/g, '') : undefined;

    const explicitPhonePe = str('phonepeUpiId', 'phonePeUpiId', 'phonepe_upi_id', 'phonepeId', 'phonePeId', 'phonepeUpi', 'phonePeUpi', 'phonepeNumber', 'phonePeNumber');
    const explicitUpi = str('upiId', 'upi_id', 'upi', 'vpa');
    const methodHint = String(merged.method || merged.payoutMethod || '').trim().toLowerCase();
    const phonepeUpiId = explicitPhonePe || (methodHint === 'phonepe' ? explicitUpi : undefined);
    const upiId = explicitUpi || phonepeUpiId;

    const rawPan = str('panNumber', 'pan_number', 'permanentAccountNumber', 'permanent_account_number', 'panCardNumber', 'pan_card_number', 'panCardNo', 'panCard', 'pan');
    const panNumber = rawPan ? rawPan.toUpperCase().replace(/\s+/g, '').slice(0, 10) : undefined;
    const panHolderName = str('panHolderName', 'pan_holder_name', 'panName', 'pan_name', 'panCardName', 'pan_card_name', 'nameOnPan');

    // SECURITY: Never accept client-supplied panVerified or panVerificationStatus flags from payout setup/request payloads.
    // Only an admin invoking verifyPayoutPan(...) on another creator's payout can mark a PAN as verified.
    const country = str('country', 'countryName', 'country_name');
    const state = str('state', 'stateName', 'state_name', 'province');
    const post = str('post', 'postOffice', 'post_office', 'po');
    const rawZip = str('zipCode', 'zip_code', 'zip', 'pinCode', 'pin_code', 'pincode', 'postalCode', 'postal_code');
    const zipCode = rawZip ? rawZip.replace(/\s+/g, '') : undefined;
    const district = str('district', 'dist', 'districtName', 'district_name');
    const rawMobile = str('mobileNumber', 'mobile_number', 'mobile', 'phoneNumber', 'phone_number', 'phone', 'contactNumber', 'contact_number');
    const mobileNumber = rawMobile ? rawMobile.replace(/\s+/g, '') : undefined;
    const rawGmail = str('gmailAddress', 'gmail_address', 'gmail', 'payoutEmail', 'payout_email', 'kycEmail', 'userEmail', 'email');
    const gmailAddress = rawGmail && rawGmail.includes('@') ? rawGmail.toLowerCase() : undefined;

    return {
      ...(originalName ? { originalName } : {}),
      ...(accountHolderName ? { accountHolderName } : {}),
      ...(bankName ? { bankName } : {}),
      ...(accountNumber ? { accountNumber } : {}),
      ...(ifsc ? { ifsc } : {}),
      ...(upiId ? { upiId } : {}),
      ...(phonepeUpiId ? { phonepeUpiId } : {}),
      ...(panNumber ? { panNumber } : {}),
      ...(panHolderName ? { panHolderName } : {}),
      ...(country ? { country } : {}),
      ...(state ? { state } : {}),
      ...(post ? { post } : {}),
      ...(zipCode ? { zipCode } : {}),
      ...(district ? { district } : {}),
      ...(mobileNumber ? { mobileNumber } : {}),
      ...(gmailAddress ? { gmailAddress } : {}),
    };
  }

  private enrichPayoutRecord(p: PayoutTransaction): PayoutTransaction {
    const genericNames = new Set(['masti user', 'masti creator', 'masti app creator', 'creator', 'user']);
    const user =
      this.findUserById(p.userId) ||
      this.findUserByIdentifier(p.userId) ||
      (p.userEmail ? this.findUserByEmail(p.userEmail) : undefined) ||
      (p.gmailAddress ? this.findUserByEmail(p.gmailAddress) : undefined);

    const bankDetails = ((user as any)?.monetizationSettings?.bankDetails || {}) as PayoutBankKycDetails;
    const resolvedName =
      (user?.name && !genericNames.has(user.name.trim().toLowerCase()) ? user.name.trim() : '') ||
      (p.userName && !genericNames.has(p.userName.trim().toLowerCase()) ? p.userName.trim() : '') ||
      user?.name ||
      p.userName;

    const parsed = this.parseOrFormatPayoutDetails({
      method: p.method,
      accountInfo: p.accountInfo,
      originalName: p.originalName || bankDetails.originalName || resolvedName,
      accountHolderName: p.accountHolderName || bankDetails.accountHolderName,
      bankName: p.bankName || bankDetails.bankName,
      accountNumber: p.accountNumber || bankDetails.accountNumber,
      ifsc: p.ifsc || bankDetails.ifsc,
      upiId: p.upiId || bankDetails.upiId,
      phonepeUpiId: p.phonepeUpiId || bankDetails.phonepeUpiId,
      panNumber: p.panNumber || bankDetails.panNumber,
      panHolderName: p.panHolderName || bankDetails.panHolderName,
      panVerified: p.panVerified ?? bankDetails.panVerified,
      panVerificationStatus: p.panVerificationStatus || bankDetails.panVerificationStatus,
      country: p.country || bankDetails.country,
      state: p.state || bankDetails.state,
      post: p.post || bankDetails.post,
      zipCode: p.zipCode || bankDetails.zipCode,
      district: p.district || bankDetails.district,
      mobileNumber: p.mobileNumber || bankDetails.mobileNumber || (user as any)?.mobileNumber,
      gmailAddress: p.gmailAddress || bankDetails.gmailAddress || (user as any)?.gmailAddress || p.userEmail || user?.email,
      userName: resolvedName
    });

    return {
      ...p,
      userId: user?.id || p.userId,
      accountInfo: p.accountInfo || parsed.accountInfo,
      originalName: p.originalName || parsed.originalName,
      accountHolderName: p.accountHolderName || parsed.accountHolderName,
      bankName: p.bankName || parsed.bankName,
      accountNumber: p.accountNumber || parsed.accountNumber,
      ifsc: p.ifsc || parsed.ifsc,
      upiId: p.upiId || parsed.upiId,
      phonepeUpiId: p.phonepeUpiId || parsed.phonepeUpiId,
      panNumber: p.panNumber || parsed.panNumber,
      panHolderName: p.panHolderName || parsed.panHolderName,
      panVerified: p.panVerified ?? parsed.panVerified,
      panVerificationStatus: p.panVerificationStatus || parsed.panVerificationStatus,
      country: p.country || parsed.country,
      state: p.state || parsed.state,
      post: p.post || parsed.post,
      zipCode: p.zipCode || parsed.zipCode,
      district: p.district || parsed.district,
      mobileNumber: p.mobileNumber || parsed.mobileNumber,
      gmailAddress: p.gmailAddress || parsed.gmailAddress,
      userName: resolvedName || 'Masti Creator',
      userEmail: user?.email || p.userEmail || parsed.gmailAddress || '',
      avatarUrl: (user as any)?.avatarUrl || p.avatarUrl || ''
    };
  }

  isUserMonetized(user?: User): boolean {
    if (!user) return false;
    const settings = ((user as any).monetizationSettings || {}) as Record<string, any>;
    const status = String(
      (user as any).monetizationStatus ||
      (settings.isEnabled === true ? 'active' : 'disabled')
    ).toLowerCase();
    return (status === 'active' || status === 'approved') && settings.isEnabled !== false;
  }

  getUserRewardRate(user?: User): {
    rewardViewsTarget: number;
    rewardAmount: number;
    rpm: number;
    perViewEarning: number;
  } {
    const custom = ((user as any)?.monetizationSettings || {}) as Record<string, any>;
    const globalCfg = this.data.admob_config;

    if (
      custom.rewardViewsTarget !== undefined &&
      custom.rewardViewsTarget !== null &&
      Number(custom.rewardViewsTarget) >= 1 &&
      custom.rewardAmount !== undefined &&
      custom.rewardAmount !== null &&
      Number(custom.rewardAmount) >= 0
    ) {
      const rewardViewsTarget = Math.max(1, Math.floor(Number(custom.rewardViewsTarget)));
      const rewardAmount = Math.max(0, Number(custom.rewardAmount));
      const perViewEarning = Number((rewardAmount / rewardViewsTarget).toFixed(6));
      const rpm = Number(((rewardAmount / rewardViewsTarget) * 1000).toFixed(6));
      return { rewardViewsTarget, rewardAmount, rpm, perViewEarning };
    }

    if (custom.rpm !== undefined && custom.rpm !== null && Number.isFinite(Number(custom.rpm))) {
      const rpm = Math.max(0, Number(custom.rpm));
      return {
        rewardViewsTarget: 1000,
        rewardAmount: rpm,
        rpm,
        perViewEarning: Number((rpm / 1000).toFixed(6)),
      };
    }

    if (
      globalCfg?.rewardViewsTarget !== undefined &&
      globalCfg.rewardViewsTarget !== null &&
      Number(globalCfg.rewardViewsTarget) >= 1 &&
      globalCfg.rewardAmount !== undefined &&
      globalCfg.rewardAmount !== null &&
      Number(globalCfg.rewardAmount) >= 0
    ) {
      const rewardViewsTarget = Math.max(1, Math.floor(Number(globalCfg.rewardViewsTarget)));
      const rewardAmount = Math.max(0, Number(globalCfg.rewardAmount));
      return {
        rewardViewsTarget,
        rewardAmount,
        rpm: Number(((rewardAmount / rewardViewsTarget) * 1000).toFixed(6)),
        perViewEarning: Number((rewardAmount / rewardViewsTarget).toFixed(6)),
      };
    }

    return {
      rewardViewsTarget: 1000,
      rewardAmount: 1.0,
      rpm: 1.0,
      perViewEarning: 0.001,
    };
  }

  getMonetizationData(userIdOrEmail: string): MonetizationData {
    const user = this.findUserByIdentifier(userIdOrEmail);
    const userId = user?.id || userIdOrEmail;
    const aliasSet = this.getUserAliasIds(user, userId);
    const storedGmail = String((user as any)?.monetizationSettings?.bankDetails?.gmailAddress || (user as any)?.gmailAddress || '').trim().toLowerCase();
    if (storedGmail) aliasSet.add(storedGmail);

    const userMedia = this.data.media_files.filter(
      m => aliasSet.has(String(m.userId || '').toLowerCase()) ||
           (user?.email && m.userEmail?.toLowerCase() === user.email.toLowerCase())
    );
    const totalViews = userMedia.reduce((sum, m) => sum + (m.viewsCount || 0), 0);
    const monetizedViews = totalViews;

    // Custom admin overrides if configured
    const custom = (user as any)?.monetizationSettings || {};
    const savedBank = (custom.bankDetails || {}) as PayoutBankKycDetails;
    const isExplicitlyDisabled = (user as any)?.monetizationStatus === 'disabled' || custom.isEnabled === false;

    const rateInfo = this.getUserRewardRate(user);
    const rpm = rateInfo.rpm;
    const cpm = custom.cpm !== undefined ? Number(custom.cpm) : rateInfo.rpm;

    // Monetization status: eligible / active / disabled
    let monetizationStatus: 'eligible' | 'approved' | 'active' | 'in_review' | 'disabled' | 'suspended' = 'disabled';
    if ((user as any)?.monetizationStatus) {
      monetizationStatus = (user as any).monetizationStatus;
    } else if (isExplicitlyDisabled) {
      monetizationStatus = 'disabled';
    }

    const isEnabled = monetizationStatus === 'active' || monetizationStatus === 'approved';

    const calculatedGross = isEnabled ? Number((monetizedViews * rateInfo.perViewEarning).toFixed(2)) : 0;
    const rawTotalEarnings = (custom.totalEarnings !== undefined && custom.totalEarnings !== null)
      ? Number(custom.totalEarnings)
      : calculatedGross;
    const totalEarnings = Math.max(0, Number(rawTotalEarnings.toFixed(2)));

    const userPayouts = this.data.payouts
      .filter(p =>
        aliasSet.has(String(p.userId || '').toLowerCase()) ||
        (p.userEmail && aliasSet.has(String(p.userEmail).toLowerCase())) ||
        (p.gmailAddress && aliasSet.has(String(p.gmailAddress).toLowerCase()))
      )
      .map(p => this.enrichPayoutRecord(p));

    const totalPaidOut = userPayouts.filter(p => p.status === 'completed').reduce((sum, p) => sum + p.amount, 0);
    const walletBalance = (custom.walletBalance !== undefined && custom.walletBalance !== null)
      ? Math.max(0, Number(Number(custom.walletBalance).toFixed(2)))
      : Math.max(0, Number((totalEarnings - totalPaidOut).toFixed(2)));

    const statusMessage = isEnabled
      ? 'Monetization is ACTIVE on Masti Video App. Earnings from views and payouts are enabled.'
      : 'Monetization is DISABLED on Masti Video App by Admin. Views will NOT earn revenue and payouts are blocked.';

    const panNumber = savedBank.panNumber || custom.panNumber || '';
    const panVerificationStatus: PanVerificationStatus =
      savedBank.panVerificationStatus ||
      (savedBank.panVerified === true ? 'verified' : panNumber ? 'pending' : 'unverified');
    const panVerified = savedBank.panVerified === true || panVerificationStatus === 'verified';

    const bankDetails: PayoutBankKycDetails = {
      originalName: savedBank.originalName || custom.originalName || (user as any)?.originalName || savedBank.accountHolderName || user?.name || '',
      accountHolderName: savedBank.accountHolderName || custom.accountHolderName || savedBank.originalName || user?.name || '',
      bankName: savedBank.bankName || custom.bankName || '',
      accountNumber: savedBank.accountNumber || custom.accountNumber || '',
      ifsc: savedBank.ifsc || custom.ifsc || '',
      upiId: savedBank.upiId || custom.upiId || (user as any)?.upiId || savedBank.phonepeUpiId || '',
      phonepeUpiId: savedBank.phonepeUpiId || custom.phonepeUpiId || savedBank.upiId || '',
      panNumber,
      panHolderName: savedBank.panHolderName || custom.panHolderName || '',
      panVerified,
      panVerificationStatus,
      country: savedBank.country || '',
      state: savedBank.state || '',
      post: savedBank.post || '',
      zipCode: savedBank.zipCode || '',
      district: savedBank.district || '',
      mobileNumber: savedBank.mobileNumber || (user as any)?.mobileNumber || '',
      gmailAddress: savedBank.gmailAddress || (user as any)?.gmailAddress || user?.email || '',
      updatedAt: savedBank.updatedAt || custom.payoutSetupUpdatedAt || undefined,
    };

    const payoutSetupCompleted = Boolean(
      bankDetails.accountNumber ||
      bankDetails.upiId ||
      bankDetails.phonepeUpiId ||
      bankDetails.panNumber
    );

    return {
      userId,
      userName: user?.name,
      userEmail: user?.email,
      monetizationStatus,
      isEnabled,
      statusMessage,
      appSyncStatus: isEnabled ? 'MONETIZED_ACTIVE' : 'MONETIZED_DISABLED',
      totalEarnings,
      walletBalance,
      hasWalletOverride: custom.walletBalance !== undefined && custom.walletBalance !== null,
      hasEarningsOverride: custom.totalEarnings !== undefined && custom.totalEarnings !== null,
      estimatedMonthlyRevenue: Number((totalEarnings * 1.4).toFixed(2)),
      rpm,
      cpm,
      rewardViewsTarget: rateInfo.rewardViewsTarget,
      rewardAmount: rateInfo.rewardAmount,
      perViewEarning: rateInfo.perViewEarning,
      totalViews,
      monetizedViews,
      currency: 'INR',
      payoutSetupCompleted,
      payoutSetupUpdatedAt: bankDetails.updatedAt,
      bankDetails,
      payouts: userPayouts,
      walletTransactions: this.getUserWalletTransactions(userId)
    };
  }

  savePayoutSetup(userIdOrEmail: string, setupInput: any): MonetizationData {
    const kyc = this.extractPayoutKycFields(setupInput);
    if (kyc.panNumber && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(kyc.panNumber)) {
      throw new Error('Valid 10-character PAN Card Number dalein (e.g. ABCDE1234F).');
    }

    const rawLoginEmail = (typeof setupInput?.userEmail === 'string' && setupInput.userEmail.includes('@') ? setupInput.userEmail : undefined)
      || (typeof setupInput?.email === 'string' && setupInput.email.includes('@') ? setupInput.email : undefined);
    const emailCandidate = rawLoginEmail || kyc.gmailAddress;
    let user = this.findUserByIdentifier(userIdOrEmail);
    if (!user) {
      user = this.resolveOrSyncActor({
        userId: userIdOrEmail,
        firebaseUid: setupInput?.firebaseUid || setupInput?.uid,
        email: emailCandidate,
        userName: setupInput?.userName || setupInput?.name || kyc.originalName || kyc.accountHolderName,
        userAvatar: setupInput?.userAvatar || setupInput?.avatarUrl,
      });
    }

    if (!user && emailCandidate) {
      user = this.findUserByEmail(emailCandidate);
    }

    if (!user) {
      const cleanId = String(userIdOrEmail || '').trim();
      const randomKey = 'mb_live_' + uuidv4().replace(/-/g, '').slice(0, 24);
      const fallbackEmail = emailCandidate || (cleanId.includes('@') ? cleanId.toLowerCase() : `${cleanId}@users.mastibase.app`);
      user = {
        id: cleanId,
        name: kyc.originalName || kyc.accountHolderName || (fallbackEmail.includes('@') ? fallbackEmail.split('@')[0] : 'Masti Creator'),
        email: fallbackEmail,
        role: 'user',
        passwordHash: 'synced_user',
        apiKey: randomKey,
        monetizationStatus: 'disabled',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      this.data.users.push(user);
      this.data.api_keys.push({
        id: 'key_' + uuidv4().slice(0, 8),
        userId: user.id,
        keyName: `Creator API Key (${user.email})`,
        key: randomKey,
        createdAt: new Date().toISOString()
      });
    }

    const genericNames = new Set(['masti user', 'masti creator', 'masti app creator', 'creator', 'user']);
    if (kyc.originalName && (!user.name || genericNames.has(user.name.trim().toLowerCase()))) {
      user.name = kyc.originalName;
    }

    const currentSettings = { ...((user as any).monetizationSettings || {}) };
    const existingBank = (currentSettings.bankDetails || {}) as PayoutBankKycDetails;
    const nowIso = new Date().toISOString();

    const nextPanNumber = kyc.panNumber ?? existingBank.panNumber;
    const panChanged = Boolean(kyc.panNumber && kyc.panNumber !== existingBank.panNumber);
    const nextPanStatus: PanVerificationStatus = panChanged
      ? 'pending'
      : (existingBank.panVerificationStatus || (nextPanNumber ? 'pending' : 'unverified'));
    const nextPanVerified = !panChanged && nextPanStatus === 'verified' && existingBank.panVerified === true;

    const nextBankDetails: PayoutBankKycDetails = {
      ...existingBank,
      ...kyc,
      originalName: kyc.originalName || existingBank.originalName || kyc.accountHolderName || existingBank.accountHolderName || user.name,
      accountHolderName: kyc.accountHolderName || existingBank.accountHolderName || kyc.originalName || existingBank.originalName || user.name,
      upiId: kyc.upiId || kyc.phonepeUpiId || existingBank.upiId || existingBank.phonepeUpiId,
      phonepeUpiId: kyc.phonepeUpiId || existingBank.phonepeUpiId || (String(setupInput?.method || '').toLowerCase() === 'phonepe' ? kyc.upiId : undefined),
      panNumber: nextPanNumber,
      panHolderName: kyc.panHolderName || existingBank.panHolderName,
      panVerified: nextPanVerified,
      panVerificationStatus: nextPanStatus,
      gmailAddress: kyc.gmailAddress || existingBank.gmailAddress || user.email,
      updatedAt: nowIso,
    };

    (user as any).monetizationSettings = {
      ...currentSettings,
      upiId: nextBankDetails.upiId || currentSettings.upiId,
      accountHolderName: nextBankDetails.accountHolderName || currentSettings.accountHolderName,
      payoutSetupUpdatedAt: nowIso,
      bankDetails: nextBankDetails,
    };
    if (nextBankDetails.upiId) (user as any).upiId = nextBankDetails.upiId;
    if (nextBankDetails.mobileNumber) (user as any).mobileNumber = nextBankDetails.mobileNumber;
    if (nextBankDetails.originalName) (user as any).originalName = nextBankDetails.originalName;
    if (nextBankDetails.gmailAddress) (user as any).gmailAddress = nextBankDetails.gmailAddress;
    user.updatedAt = nowIso;

    this.persist();
    return this.getMonetizationData(user.id);
  }

  verifyPayoutPan(
    payoutIdOrUserId: string,
    panVerified: boolean,
    panVerificationStatus?: PanVerificationStatus,
    actingAdmin?: { id?: string; email?: string; firebaseUid?: string; username?: string; role?: string }
  ): { payout?: PayoutTransaction; monetization?: MonetizationData } {
    if (actingAdmin && this.isSelfTarget(actingAdmin, payoutIdOrUserId)) {
      const err: any = new Error(SELF_TARGET_ADMIN_ERROR);
      err.statusCode = 403;
      throw err;
    }
    const nextStatus: PanVerificationStatus = panVerificationStatus || (panVerified ? 'verified' : 'rejected');
    const nextBool = nextStatus === 'verified' ? true : Boolean(panVerified);
    const nowIso = new Date().toISOString();

    const payout = this.data.payouts.find(p => p.id === payoutIdOrUserId);
    const targetUser = payout
      ? (this.findUserById(payout.userId) || this.findUserByIdentifier(payout.userId))
      : this.findUserByIdentifier(payoutIdOrUserId);

    if (actingAdmin && ((payout && this.isPayoutOwnedByUser(payout, actingAdmin)) || (targetUser && this.isSelfTarget(actingAdmin, targetUser)))) {
      const err: any = new Error(SELF_TARGET_ADMIN_ERROR);
      err.statusCode = 403;
      throw err;
    }

    if (payout) {
      payout.panVerified = nextBool;
      payout.panVerificationStatus = nextStatus;
      payout.updatedAt = nowIso;
      const txEntry = (this.data.transaction_history || []).find(t => t.payoutId === payout.id);
      if (txEntry) {
        txEntry.panVerified = nextBool;
        txEntry.panVerificationStatus = nextStatus;
      }
    }

    if (targetUser) {
      const settings = { ...((targetUser as any).monetizationSettings || {}) };
      const existingBank = { ...(settings.bankDetails || {}) };
      (targetUser as any).monetizationSettings = {
        ...settings,
        bankDetails: {
          ...existingBank,
          panVerified: nextBool,
          panVerificationStatus: nextStatus,
          updatedAt: nowIso,
        },
      };
      targetUser.updatedAt = nowIso;
    }

    if (!payout && !targetUser) {
      throw new Error('Payout request or user not found.');
    }

    this.persist();
    return {
      payout: payout ? this.enrichPayoutRecord(payout) : undefined,
      monetization: targetUser ? this.getMonetizationData(targetUser.id) : undefined,
    };
  }

  updateUserMonetization(userIdOrEmail: string, update: {
    isEnabled?: boolean;
    monetizationStatus?: 'active' | 'disabled' | 'in_review' | 'eligible' | 'suspended';
    walletBalance?: number | null;
    totalEarnings?: number | null;
    rpm?: number;
    cpm?: number;
    rewardViewsTarget?: number;
    rewardAmount?: number;
    upiId?: string;
    accountHolderName?: string;
    note?: string;
    bankDetails?: PayoutBankKycDetails;
    payoutSetup?: PayoutBankKycDetails;
  }, actingAdmin?: { id?: string; email?: string; firebaseUid?: string; username?: string; role?: string }): MonetizationData {
    if (actingAdmin && this.isSelfTarget(actingAdmin, userIdOrEmail)) {
      const err: any = new Error(SELF_TARGET_ADMIN_ERROR);
      err.statusCode = 403;
      throw err;
    }
    let user = this.findUserByIdentifier(userIdOrEmail);
    if (!user && userIdOrEmail.includes('@')) {
      user = this.findUserByEmail(userIdOrEmail);
    }
    if (actingAdmin && user && this.isSelfTarget(actingAdmin, user)) {
      const err: any = new Error(SELF_TARGET_ADMIN_ERROR);
      err.statusCode = 403;
      throw err;
    }
    if (!user) {
      const randomKey = 'mb_live_' + uuidv4().replace(/-/g, '').slice(0, 24);
      user = {
        id: userIdOrEmail,
        name: userIdOrEmail.includes('@') ? userIdOrEmail.split('@')[0] : 'Masti User',
        email: userIdOrEmail.includes('@') ? userIdOrEmail.toLowerCase() : `${userIdOrEmail}@users.mastibase.app`,
        role: 'user',
        passwordHash: 'synced_user',
        apiKey: randomKey,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      this.data.users.push(user);
      this.data.api_keys.push({
        id: 'key_' + uuidv4().slice(0, 8),
        userId: user.id,
        keyName: `Creator API Key (${user.email})`,
        key: randomKey,
        createdAt: new Date().toISOString()
      });
    }

    const wasMonetized = this.isUserMonetized(user);
    const currentSettings = { ...((user as any).monetizationSettings || {}) };
    if (update.walletBalance === null) {
      delete currentSettings.walletBalance;
    }
    if (update.totalEarnings === null) {
      delete currentSettings.totalEarnings;
    }

    const existingStatus = (user as any).monetizationStatus
      || (currentSettings.isEnabled === true ? 'active' : 'disabled');
    let newStatus: 'active' | 'disabled' | 'in_review' | 'eligible' | 'suspended' = existingStatus;
    const hasStatusChange = update.monetizationStatus !== undefined || update.isEnabled !== undefined;

    if (update.monetizationStatus) {
      newStatus = update.monetizationStatus;
    } else if (update.isEnabled === false) {
      newStatus = 'disabled';
    } else if (update.isEnabled === true) {
      newStatus = 'active';
    }

    let rateFields: Record<string, number> = {};
    if (update.rewardViewsTarget !== undefined || update.rewardAmount !== undefined) {
      const prevRate = this.getUserRewardRate(user);
      const nextViews = update.rewardViewsTarget !== undefined
        ? Math.max(1, Math.floor(Number(update.rewardViewsTarget)))
        : prevRate.rewardViewsTarget;
      const nextAmt = update.rewardAmount !== undefined
        ? Math.max(0, Number(update.rewardAmount))
        : prevRate.rewardAmount;
      if (!Number.isFinite(nextViews) || nextViews < 1 || !Number.isFinite(nextAmt) || nextAmt < 0) {
        throw new Error('Valid views target (>= 1) aur amount (>= 0) dalein.');
      }
      const computedRpm = Number(((nextAmt / nextViews) * 1000).toFixed(6));
      rateFields = {
        rewardViewsTarget: nextViews,
        rewardAmount: nextAmt,
        rpm: computedRpm,
      };
    } else if (update.rpm !== undefined && Number.isFinite(Number(update.rpm))) {
      const cleanRpm = Math.max(0, Number(update.rpm));
      rateFields = {
        rewardViewsTarget: 1000,
        rewardAmount: cleanRpm,
        rpm: cleanRpm,
      };
    }

    const willBeMonetized = (newStatus === 'active' || newStatus === 'approved');
    // Ensure old disabled views don't count retroactively when monetization is newly turned ON
    if (!wasMonetized && willBeMonetized) {
      if (currentSettings.totalEarnings === undefined && update.totalEarnings === undefined) {
        currentSettings.totalEarnings = 0;
      }
      if (currentSettings.walletBalance === undefined && update.walletBalance === undefined) {
        currentSettings.walletBalance = 0;
      }
    }

    (user as any).monetizationStatus = newStatus;
    (user as any).monetizationSettings = {
      ...currentSettings,
      isEnabled: newStatus !== 'disabled',
      ...(update.walletBalance !== undefined && update.walletBalance !== null ? { walletBalance: Math.max(0, Number(update.walletBalance)) } : {}),
      ...(update.totalEarnings !== undefined && update.totalEarnings !== null ? { totalEarnings: Math.max(0, Number(update.totalEarnings)) } : {}),
      ...rateFields,
      ...(update.cpm !== undefined ? { cpm: Number(update.cpm) } : {}),
      ...(update.upiId ? { upiId: update.upiId } : {}),
      ...(update.accountHolderName ? { accountHolderName: update.accountHolderName } : {}),
      ...(update.note ? { note: update.note } : {})
    };
    user.updatedAt = new Date().toISOString();

    if (update.bankDetails || update.payoutSetup) {
      this.savePayoutSetup(user.id, update.payoutSetup || update.bankDetails);
    }

    if (hasStatusChange && newStatus !== existingStatus) {
      this.createNotification({
        userId: user.id,
        actorId: 'masti_admin',
        actorName: 'Masti Bash Admin',
        type: 'monetization',
        title: newStatus === 'active' ? '💰 Monetization Activated!' : '⚠️ Monetization Status Changed',
        message: newStatus === 'active'
          ? 'Admin has approved & enabled your monetization! Earnings from video views and payouts are active.'
          : `Your creator monetization status has been set to: ${newStatus.toUpperCase()} by Admin.`
      });
    }

    if (!wasMonetized && this.isUserMonetized(user)) {
      this.syncActiveChallengesForUserOnboarding(user, 'masti_admin');
    }

    this.persist();
    return this.getMonetizationData(user.id);
  }

  bulkUpdateUserMonetization(
    params: {
      userIds?: string[];
      applyToAll?: boolean;
      applyGlobalDefault?: boolean;
      isEnabled?: boolean;
      monetizationStatus?: 'active' | 'disabled' | 'in_review' | 'eligible' | 'suspended';
      rewardViewsTarget?: number;
      rewardAmount?: number;
      rpm?: number;
    },
    adminActorId: string = 'masti_admin'
  ): {
    updatedCount: number;
    users: Array<{ id: string; monetization: MonetizationData }>;
    rateSummary?: { rewardViewsTarget: number; rewardAmount: number; rpm: number; perViewEarning: number };
  } {
    let targetUsers: User[] = [];
    if (params.applyToAll) {
      targetUsers = this.data.users.filter(
        u => u.role !== 'admin' && !(adminActorId && this.isSelfTarget({ id: adminActorId }, u))
      );
    } else if (Array.isArray(params.userIds) && params.userIds.length > 0) {
      const seen = new Set<string>();
      for (const rawId of params.userIds) {
        const cleanId = String(rawId || '').trim();
        if (!cleanId) continue;
        if (adminActorId && this.isSelfTarget({ id: adminActorId }, cleanId)) {
          const err: any = new Error(SELF_TARGET_ADMIN_ERROR);
          err.statusCode = 403;
          throw err;
        }
        const found = this.findUserByIdentifier(cleanId);
        if (found && !seen.has(found.id)) {
          if (adminActorId && this.isSelfTarget({ id: adminActorId }, found)) {
            const err: any = new Error(SELF_TARGET_ADMIN_ERROR);
            err.statusCode = 403;
            throw err;
          }
          seen.add(found.id);
          targetUsers.push(found);
        }
      }
    } else {
      throw new Error('Kam se kam ek user select karein ya applyToAll chunein.');
    }

    let rateSummary: { rewardViewsTarget: number; rewardAmount: number; rpm: number; perViewEarning: number } | undefined;
    if (params.rewardViewsTarget !== undefined || params.rewardAmount !== undefined) {
      const views = Math.floor(Number(params.rewardViewsTarget));
      const amt = Number(params.rewardAmount);
      if (!Number.isFinite(views) || views < 1) {
        throw new Error('Views target kam se kam 1 hona chahiye.');
      }
      if (!Number.isFinite(amt) || amt < 0) {
        throw new Error('Reward amount 0 ya usse zyada hona chahiye.');
      }
      rateSummary = {
        rewardViewsTarget: views,
        rewardAmount: amt,
        rpm: Number(((amt / views) * 1000).toFixed(6)),
        perViewEarning: Number((amt / views).toFixed(6)),
      };
    } else if (params.rpm !== undefined) {
      const rpmVal = Number(params.rpm);
      if (!Number.isFinite(rpmVal) || rpmVal < 0) {
        throw new Error('Valid RPM rate required.');
      }
      rateSummary = {
        rewardViewsTarget: 1000,
        rewardAmount: rpmVal,
        rpm: rpmVal,
        perViewEarning: Number((rpmVal / 1000).toFixed(6)),
      };
    }

    const hasStatusChange = params.isEnabled !== undefined || params.monetizationStatus !== undefined;
    const results: Array<{ id: string; monetization: MonetizationData }> = [];
    const nowIso = new Date().toISOString();

    for (const user of targetUsers) {
      const wasMonetized = this.isUserMonetized(user);
      const settings = { ...((user as any).monetizationSettings || {}) };
      const existingStatus = (user as any).monetizationStatus || (settings.isEnabled === true ? 'active' : 'disabled');
      let nextStatus = existingStatus;
      if (params.monetizationStatus) {
        nextStatus = params.monetizationStatus;
      } else if (params.isEnabled === false) {
        nextStatus = 'disabled';
      } else if (params.isEnabled === true) {
        nextStatus = 'active';
      }

      const willBeMonetized = nextStatus === 'active' || nextStatus === 'approved';
      if (!wasMonetized && willBeMonetized) {
        if (settings.totalEarnings === undefined) settings.totalEarnings = 0;
        if (settings.walletBalance === undefined) settings.walletBalance = 0;
      }

      (user as any).monetizationStatus = nextStatus;
      (user as any).monetizationSettings = {
        ...settings,
        isEnabled: nextStatus !== 'disabled',
        ...(rateSummary
          ? {
              rewardViewsTarget: rateSummary.rewardViewsTarget,
              rewardAmount: rateSummary.rewardAmount,
              rpm: rateSummary.rpm,
            }
          : {}),
      };
      user.updatedAt = nowIso;

      if (hasStatusChange && nextStatus !== existingStatus) {
        this.createNotification({
          userId: user.id,
          actorId: adminActorId || 'masti_admin',
          actorName: 'Masti Bash Admin',
          type: 'monetization',
          title: nextStatus === 'active' ? '💰 Monetization Activated!' : '⚠️ Monetization Status Changed',
          message:
            nextStatus === 'active'
              ? 'Admin has approved & enabled your monetization! Earnings from video views and payouts are active.'
              : `Your creator monetization status has been set to: ${String(nextStatus).toUpperCase()} by Admin.`,
        });
      }

      if (!wasMonetized && this.isUserMonetized(user)) {
        this.syncActiveChallengesForUserOnboarding(user, adminActorId);
      }

      results.push({ id: user.id, monetization: this.getMonetizationData(user.id) });
    }

    if ((params.applyToAll || params.applyGlobalDefault) && rateSummary) {
      this.updateAdMobConfig({
        rewardViewsTarget: rateSummary.rewardViewsTarget,
        rewardAmount: rateSummary.rewardAmount,
        earningRatePer1000Views: rateSummary.rpm,
      });
    }

    this.persist();
    return {
      updatedCount: results.length,
      users: results,
      ...(rateSummary ? { rateSummary } : {}),
    };
  }

  parseOrFormatPayoutDetails(params: {
    method: PayoutMethod;
    accountInfo?: string;
    originalName?: string;
    accountHolderName?: string;
    bankName?: string;
    accountNumber?: string;
    ifsc?: string;
    upiId?: string;
    phonepeUpiId?: string;
    panNumber?: string;
    panHolderName?: string;
    panVerified?: boolean;
    panVerificationStatus?: PanVerificationStatus;
    country?: string;
    state?: string;
    post?: string;
    zipCode?: string;
    district?: string;
    mobileNumber?: string;
    gmailAddress?: string;
    userName?: string;
  }) {
    const {
      method,
      panHolderName,
      originalName,
      userName,
      country,
      state,
      post,
      zipCode,
      district,
      mobileNumber,
      gmailAddress,
    } = params;
    let {
      accountInfo = '',
      accountHolderName,
      bankName,
      accountNumber,
      ifsc,
      upiId,
      phonepeUpiId,
      panNumber
    } = params;
    accountInfo = String(accountInfo || '').trim();

    if (!panNumber && accountInfo) {
      const panMatch = accountInfo.match(/(?:PAN(?:\s*No|\s*Card)?[:\s]+)?\b([A-Z]{5}[0-9]{4}[A-Z])\b/i);
      if (panMatch) panNumber = panMatch[1].toUpperCase();
    }
    const cleanPanNumber = panNumber
      ? String(panNumber).trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10)
      : undefined;
    const cleanPanHolderName = panHolderName ? String(panHolderName).trim() : undefined;

    const isBankExplicit = method === 'bank_transfer' || method === 'bank';
    const isUpiMethod = method === 'upi' || method === 'paytm' || method === 'phonepe' || (!isBankExplicit && !accountNumber && accountInfo.includes('@'));

    if (!phonepeUpiId && method === 'phonepe' && upiId) {
      phonepeUpiId = upiId;
    }
    if (!upiId && phonepeUpiId) {
      upiId = phonepeUpiId;
    }

    if (isUpiMethod) {
      if (!upiId) {
        const upiMatch = accountInfo.match(/([a-zA-Z0-9.\-_]{2,}@[a-zA-Z0-9.\-_]+)/);
        if (upiMatch) upiId = upiMatch[1];
        else if (accountInfo && !accountInfo.includes('A/C')) upiId = accountInfo.replace(/^(?:UPI|PhonePe(?:\s*UPI)?):\s*/i, '').replace(/\s*\([^)]*\)$/, '').trim();
      }
      if (!phonepeUpiId && upiId) {
        phonepeUpiId = method === 'phonepe' || /@(ybl|ibl|axl)/i.test(upiId) ? upiId : undefined;
      }
      if (!accountHolderName) {
        const holderMatch = accountInfo.match(/(?:Holder|Name|Beneficiary|A\/C Holder)[:\s]+([^,\n)]+)/i);
        if (holderMatch) accountHolderName = holderMatch[1].trim();
        else if (originalName) accountHolderName = originalName;
        else if (userName) accountHolderName = userName;
      }
    } else {
      // Bank transfer
      if (!accountNumber) {
        const acMatch = accountInfo.match(/(?:A\/C|AC|Account(?:\s*No|\s*Number)?|Acc)[:\s]+([0-9]{6,22})/i);
        if (acMatch) accountNumber = acMatch[1];
        else {
          const digits = accountInfo.match(/\b([0-9]{9,18})\b/);
          if (digits) accountNumber = digits[1];
        }
      }
      if (!ifsc) {
        const ifscMatch = accountInfo.match(/(?:IFSC|FCI|Code)[:\s]+([A-Z]{4}0[A-Z0-9]{6})/i) || accountInfo.match(/\b([A-Z]{4}0[A-Z0-9]{6})\b/i);
        if (ifscMatch) ifsc = ifscMatch[1].toUpperCase();
      }
      if (!bankName) {
        const bankMatch = accountInfo.match(/(?:Bank(?:\s*Name)?)[:\s]+([^,\n]+)/i);
        if (bankMatch) bankName = bankMatch[1].trim();
        else if (/SBI|State Bank/i.test(accountInfo)) bankName = 'State Bank of India (SBI)';
        else if (/HDFC/i.test(accountInfo)) bankName = 'HDFC Bank';
        else if (/ICICI/i.test(accountInfo)) bankName = 'ICICI Bank';
        else if (/PNB|Punjab National/i.test(accountInfo)) bankName = 'Punjab National Bank';
        else if (/Axis/i.test(accountInfo)) bankName = 'Axis Bank';
        else if (/Bank of Baroda|BOB/i.test(accountInfo)) bankName = 'Bank of Baroda';
        else if (/Canara/i.test(accountInfo)) bankName = 'Canara Bank';
        else bankName = 'Bank Account';
      }
      if (!accountHolderName) {
        const holderMatch = accountInfo.match(/(?:Holder|Name|Beneficiary|A\/C Holder)[:\s]+([^,\n)]+)/i);
        if (holderMatch) accountHolderName = holderMatch[1].trim();
        else if (originalName) accountHolderName = originalName;
        else if (userName) accountHolderName = userName;
      }
    }

    const cleanOriginalName = (originalName || accountHolderName || userName || 'Masti Creator').trim();
    const cleanHolderName = (accountHolderName || cleanOriginalName).trim();

    let cleanAccountInfo = '';
    if (isUpiMethod) {
      const displayUpi = phonepeUpiId || upiId || accountInfo || 'N/A';
      const label = method === 'phonepe' ? 'PhonePe UPI' : 'UPI';
      cleanAccountInfo = `${label}: ${displayUpi}${cleanHolderName ? ` (${cleanHolderName})` : ''}`;
    } else {
      cleanAccountInfo = `Bank: ${bankName || 'Bank'}, A/C: ${accountNumber || 'N/A'}, IFSC: ${ifsc || 'N/A'}${cleanHolderName ? `, Holder: ${cleanHolderName}` : ''}`;
    }

    const cleanStatus: PanVerificationStatus =
      params.panVerificationStatus ||
      (params.panVerified === true ? 'verified' : cleanPanNumber ? 'pending' : 'unverified');
    const cleanPanVerified = params.panVerified === true || cleanStatus === 'verified';

    return {
      accountInfo: cleanAccountInfo,
      originalName: cleanOriginalName,
      accountHolderName: cleanHolderName,
      bankName: bankName || (isUpiMethod ? undefined : 'Bank Transfer'),
      accountNumber: accountNumber || undefined,
      ifsc: ifsc ? ifsc.toUpperCase() : undefined,
      upiId: upiId || undefined,
      phonepeUpiId: phonepeUpiId || undefined,
      panNumber: cleanPanNumber || undefined,
      panHolderName: cleanPanHolderName || undefined,
      panVerified: cleanPanVerified,
      panVerificationStatus: cleanStatus,
      country: country ? String(country).trim() : undefined,
      state: state ? String(state).trim() : undefined,
      post: post ? String(post).trim() : undefined,
      zipCode: zipCode ? String(zipCode).trim() : undefined,
      district: district ? String(district).trim() : undefined,
      mobileNumber: mobileNumber ? String(mobileNumber).trim() : undefined,
      gmailAddress: gmailAddress ? String(gmailAddress).trim().toLowerCase() : undefined,
    };
  }

  requestPayout(
    userId: string,
    amount: number,
    method: PayoutMethod,
    accountInfo: string,
    extraDetails?: PayoutBankKycDetails & {
      userName?: string;
      userAvatar?: string;
      email?: string;
      userEmail?: string;
    }
  ): PayoutTransaction {
    const numericAmount = Number(amount);
    if (isNaN(numericAmount) || numericAmount < 1) {
      throw new Error('Minimum withdrawal amount is ₹1.00.');
    }

    const normalizedExtra = this.extractPayoutKycFields(extraDetails || {});
    if (normalizedExtra.panNumber && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(normalizedExtra.panNumber)) {
      throw new Error('Valid 10-character PAN Card Number dalein (e.g. ABCDE1234F).');
    }

    const monetization = this.getMonetizationData(userId);
    if (!monetization.isEnabled || monetization.monetizationStatus === 'disabled') {
      throw new Error('Monetization is disabled for this account on Masti Video App by Admin. Payouts and withdrawals are suspended.');
    }

    if (numericAmount > monetization.walletBalance) {
      throw new Error(`Insufficient wallet balance! Available: ₹${monetization.walletBalance.toFixed(2)}, Requested: ₹${numericAmount.toFixed(2)}`);
    }

    let user = this.findUserById(userId) || this.findUserByIdentifier(userId);
    if (!user && userId.includes('@')) {
      user = this.findUserByEmail(userId);
    }
    const canonicalUserId = user ? user.id : userId;

    const genericNames = new Set(['masti user', 'masti creator', 'masti app creator', 'creator', 'user']);
    const incomingMastiName = extraDetails?.userName ? String(extraDetails.userName).trim() : '';
    const incomingMastiAvatar = extraDetails?.userAvatar ? String(extraDetails.userAvatar).trim() : '';

    if (user) {
      const preferredName = (incomingMastiName && !genericNames.has(incomingMastiName.toLowerCase()))
        ? incomingMastiName
        : (normalizedExtra.originalName && !genericNames.has(normalizedExtra.originalName.toLowerCase()) ? normalizedExtra.originalName : '');
      if (preferredName && (!user.name || genericNames.has(user.name.trim().toLowerCase()))) {
        user.name = preferredName;
      }
      if (incomingMastiAvatar && !(user as any).avatarUrl) {
        (user as any).avatarUrl = incomingMastiAvatar;
      }
    }

    const mastiDisplayName =
      (user?.name && !genericNames.has(user.name.trim().toLowerCase()) ? user.name.trim() : '') ||
      (incomingMastiName && !genericNames.has(incomingMastiName.toLowerCase()) ? incomingMastiName : '') ||
      normalizedExtra.originalName ||
      user?.name?.trim() ||
      undefined;

    const savedBank = monetization.bankDetails || {};
    const effectivePan = normalizedExtra.panNumber || savedBank.panNumber;
    const panChanged = Boolean(normalizedExtra.panNumber && normalizedExtra.panNumber !== savedBank.panNumber);
    const serverPanVerified = Boolean(effectivePan) && !panChanged && savedBank.panVerified === true && savedBank.panVerificationStatus === 'verified';
    const serverPanStatus: PanVerificationStatus = !effectivePan
      ? 'unverified'
      : (serverPanVerified ? 'verified' : (savedBank.panVerificationStatus === 'rejected' && !panChanged ? 'rejected' : 'pending'));
    const parsed = this.parseOrFormatPayoutDetails({
      method,
      accountInfo: (accountInfo && accountInfo.trim().length > 0)
        ? accountInfo
        : (normalizedExtra.phonepeUpiId || normalizedExtra.upiId || savedBank.phonepeUpiId || savedBank.upiId || (user?.email ? `${user.email.split('@')[0]}@oksbi` : 'creator@oksbi')),
      originalName: normalizedExtra.originalName || savedBank.originalName || mastiDisplayName || user?.name,
      accountHolderName: normalizedExtra.accountHolderName || savedBank.accountHolderName || normalizedExtra.originalName || mastiDisplayName || user?.name,
      bankName: normalizedExtra.bankName || savedBank.bankName,
      accountNumber: normalizedExtra.accountNumber || savedBank.accountNumber,
      ifsc: normalizedExtra.ifsc || savedBank.ifsc,
      upiId: normalizedExtra.upiId || savedBank.upiId,
      phonepeUpiId: normalizedExtra.phonepeUpiId || savedBank.phonepeUpiId,
      panNumber: normalizedExtra.panNumber || savedBank.panNumber,
      panHolderName: normalizedExtra.panHolderName || savedBank.panHolderName,
      panVerified: serverPanVerified,
      panVerificationStatus: serverPanStatus,
      country: normalizedExtra.country || savedBank.country,
      state: normalizedExtra.state || savedBank.state,
      post: normalizedExtra.post || savedBank.post,
      zipCode: normalizedExtra.zipCode || savedBank.zipCode,
      district: normalizedExtra.district || savedBank.district,
      mobileNumber: normalizedExtra.mobileNumber || savedBank.mobileNumber,
      gmailAddress: normalizedExtra.gmailAddress || savedBank.gmailAddress || user?.email,
      userName: mastiDisplayName || user?.name
    });

    const isBankMethod = method === 'bank_transfer' || method === 'bank';
    const refPrefix = isBankMethod ? 'BANK_' : (method === 'phonepe' ? 'PHONEPE_' : 'UPI_');

    const payout: PayoutTransaction = {
      id: 'pay_' + uuidv4().slice(0, 8),
      userId: canonicalUserId,
      amount: numericAmount,
      currency: 'INR',
      status: 'pending',
      method,
      accountInfo: parsed.accountInfo,
      originalName: parsed.originalName,
      accountHolderName: parsed.accountHolderName,
      bankName: parsed.bankName,
      accountNumber: parsed.accountNumber,
      ifsc: parsed.ifsc,
      upiId: parsed.upiId,
      phonepeUpiId: parsed.phonepeUpiId,
      panNumber: parsed.panNumber,
      panHolderName: parsed.panHolderName,
      panVerified: parsed.panVerified,
      panVerificationStatus: parsed.panVerificationStatus,
      country: parsed.country,
      state: parsed.state,
      post: parsed.post,
      zipCode: parsed.zipCode,
      district: parsed.district,
      mobileNumber: parsed.mobileNumber,
      gmailAddress: parsed.gmailAddress,
      userName: mastiDisplayName || parsed.originalName || parsed.accountHolderName || 'Masti Creator',
      userEmail: user?.email || parsed.gmailAddress || '',
      avatarUrl: (user as any)?.avatarUrl || incomingMastiAvatar || '',
      transactionRef: 'MB_' + refPrefix + Math.floor(100000000 + Math.random() * 900000000),
      createdAt: new Date().toISOString()
    };

    const nowIso = new Date().toISOString();
    // Deduct from wallet balance in user's monetization settings and remember full bankDetails + KYC + address
    if (user) {
      if (!(user as any).monetizationSettings) {
        (user as any).monetizationSettings = {};
      }
      const prevBank = ((user as any).monetizationSettings.bankDetails || {}) as PayoutBankKycDetails;
      const updatedBalance = Math.max(0, Number((monetization.walletBalance - numericAmount).toFixed(2)));
      (user as any).monetizationSettings.walletBalance = updatedBalance;
      (user as any).monetizationSettings.payoutSetupUpdatedAt = nowIso;
      (user as any).monetizationSettings.bankDetails = {
        ...prevBank,
        originalName: parsed.originalName || prevBank.originalName,
        accountHolderName: parsed.accountHolderName || prevBank.accountHolderName,
        bankName: parsed.bankName || prevBank.bankName,
        accountNumber: parsed.accountNumber || prevBank.accountNumber,
        ifsc: parsed.ifsc || prevBank.ifsc,
        upiId: parsed.upiId || prevBank.upiId,
        phonepeUpiId: parsed.phonepeUpiId || prevBank.phonepeUpiId,
        panNumber: parsed.panNumber || prevBank.panNumber,
        panHolderName: parsed.panHolderName || prevBank.panHolderName,
        panVerified: parsed.panVerified ?? prevBank.panVerified,
        panVerificationStatus: parsed.panVerificationStatus || prevBank.panVerificationStatus,
        country: parsed.country || prevBank.country,
        state: parsed.state || prevBank.state,
        post: parsed.post || prevBank.post,
        zipCode: parsed.zipCode || prevBank.zipCode,
        district: parsed.district || prevBank.district,
        mobileNumber: parsed.mobileNumber || prevBank.mobileNumber,
        gmailAddress: parsed.gmailAddress || prevBank.gmailAddress,
        updatedAt: nowIso,
      };
      if (parsed.upiId) (user as any).upiId = parsed.upiId;
      if (parsed.mobileNumber) (user as any).mobileNumber = parsed.mobileNumber;
      if (parsed.originalName) (user as any).originalName = parsed.originalName;
      if (parsed.gmailAddress) (user as any).gmailAddress = parsed.gmailAddress;
      user.updatedAt = nowIso;
    }

    this.data.payouts.unshift(payout);

    // Send notification to creator
    this.createNotification({
      userId: canonicalUserId,
      actorId: 'masti_payout_bot',
      actorName: 'Masti Bash Payouts',
      type: 'monetization',
      title: '⏳ Withdrawal Request Submitted!',
      message: `₹${numericAmount.toFixed(2)} withdrawal request to ${parsed.accountInfo} (${method.toUpperCase()}) has been received and is under review. Ref: ${payout.transactionRef}`,
    });

    this.persist();
    return payout;
  }

  private resolveAccountLedgerKey(params: { userId?: string; email?: string; userName?: string }): string {
    const cleanUid = String(params.userId || '').trim();
    if (cleanUid && cleanUid !== 'usr_anonymous') {
      return cleanUid.toLowerCase();
    }
    const cleanEmail = String(params.email || '').trim().toLowerCase();
    if (cleanEmail) {
      return `email:${cleanEmail}`;
    }
    const cleanName = String(params.userName || 'masti creator').trim().toLowerCase();
    return `name:${cleanName}`;
  }

  private appendPermanentTransactionHistory(payout: PayoutTransaction, shouldPersist: boolean = true): TransactionHistoryEntry {
    if (!Array.isArray(this.data.transaction_history)) {
      this.data.transaction_history = [];
    }
    const existing = this.data.transaction_history.find(t => t.payoutId === payout.id);
    if (existing) {
      return existing;
    }

    const user =
      this.findUserById(payout.userId) ||
      this.findUserByIdentifier(payout.userId) ||
      (payout.userEmail ? this.findUserByEmail(payout.userEmail) : undefined) ||
      (payout.gmailAddress ? this.findUserByEmail(payout.gmailAddress) : undefined);

    const resolvedUserId = user?.id || payout.userId;
    const resolvedEmail = (user?.email || payout.userEmail || payout.gmailAddress || '').trim();
    const resolvedEmailLower = resolvedEmail.toLowerCase();
    const genericNames = new Set(['masti user', 'masti creator', 'masti app creator', 'creator', 'user']);
    const isNonGeneric = (val?: string) => Boolean(val && val.trim() && !genericNames.has(val.trim().toLowerCase()));

    // Find any prior approved entry for this exact Masti Video App account so second/future payouts stay in the SAME list
    const aliases = this.getUserAliasIds(user, resolvedUserId);
    if (resolvedEmailLower) aliases.add(resolvedEmailLower);
    const priorEntry = this.data.transaction_history.find(t =>
      aliases.has(String(t.userId || '').toLowerCase()) ||
      (resolvedEmailLower && String(t.userEmail || '').toLowerCase() === resolvedEmailLower)
    );

    const approvedIso = payout.processedAt || payout.updatedAt || new Date().toISOString();
    const dt = new Date(approvedIso);
    const validDate = isNaN(dt.getTime()) ? new Date() : dt;
    const monthNames = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December'
    ];
    const day = String(validDate.getDate()).padStart(2, '0');
    const month = monthNames[validDate.getMonth()] || 'January';
    const monthNumber = String(validDate.getMonth() + 1).padStart(2, '0');
    const year = String(validDate.getFullYear());
    const timePart = validDate.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
    const fullDateLabel = `${day} ${month} ${year}, ${timePart}`;

    const holderName = String(payout.accountHolderName || payout.originalName || user?.name || payout.userName || 'Masti Creator').trim();
    // Always prefer the Masti Video App ID's name & DP first!
    const creatorName = (
      (isNonGeneric(user?.name) ? user!.name.trim() : '') ||
      (isNonGeneric(payout.userName) ? String(payout.userName).trim() : '') ||
      (isNonGeneric(priorEntry?.userName) ? String(priorEntry!.userName).trim() : '') ||
      holderName ||
      'Masti Creator'
    );
    const creatorAvatar = (user as any)?.avatarUrl || payout.avatarUrl || priorEntry?.avatarUrl || '';
    const bankDetails = ((user as any)?.monetizationSettings?.bankDetails || {}) as PayoutBankKycDetails;
    const accountKey = priorEntry?.accountKey || this.resolveAccountLedgerKey({
      userId: resolvedUserId,
      email: resolvedEmail,
      userName: creatorName
    });

    const entry: TransactionHistoryEntry = {
      id: 'txh_' + uuidv4().slice(0, 10),
      payoutId: payout.id,
      accountKey,
      userId: resolvedUserId,
      userName: creatorName,
      userEmail: resolvedEmail,
      avatarUrl: creatorAvatar,
      originalName: payout.originalName || bankDetails.originalName || holderName,
      accountHolderName: holderName,
      amount: Number(payout.amount) || 0,
      currency: payout.currency || 'INR',
      method: payout.method,
      accountInfo: payout.accountInfo,
      bankName: payout.bankName || bankDetails.bankName,
      accountNumber: payout.accountNumber || bankDetails.accountNumber,
      ifsc: payout.ifsc || bankDetails.ifsc,
      upiId: payout.upiId || bankDetails.upiId,
      phonepeUpiId: payout.phonepeUpiId || bankDetails.phonepeUpiId,
      panNumber: payout.panNumber || bankDetails.panNumber || undefined,
      panHolderName: payout.panHolderName || bankDetails.panHolderName || undefined,
      panVerified: payout.panVerified ?? bankDetails.panVerified,
      panVerificationStatus: payout.panVerificationStatus || bankDetails.panVerificationStatus,
      country: payout.country || bankDetails.country,
      state: payout.state || bankDetails.state,
      post: payout.post || bankDetails.post,
      zipCode: payout.zipCode || bankDetails.zipCode,
      district: payout.district || bankDetails.district,
      mobileNumber: payout.mobileNumber || bankDetails.mobileNumber,
      gmailAddress: payout.gmailAddress || bankDetails.gmailAddress || resolvedEmail,
      transactionRef: payout.transactionRef,
      requestedAt: payout.createdAt || approvedIso,
      approvedAt: approvedIso,
      day,
      month,
      monthNumber,
      year,
      fullDateLabel,
      status: 'completed',
      immutable: true
    };

    // Append-only permanent record — never deleted
    this.data.transaction_history.unshift(entry);
    if (shouldPersist) {
      this.persist();
    }
    return entry;
  }

  getTransactionHistory(scopeUser?: { id?: string; email?: string; role?: string }): TransactionHistoryEntry[] {
    if (!Array.isArray(this.data.transaction_history)) {
      this.data.transaction_history = [];
    }
    // Backfill any approved payouts that aren't in transaction_history yet
    let backfilled = false;
    for (const p of (this.data.payouts || [])) {
      if (p.status === 'completed' && !this.data.transaction_history.some(t => t.payoutId === p.id)) {
        this.appendPermanentTransactionHistory(p, false);
        backfilled = true;
      }
    }
    if (backfilled) {
      this.persist();
    }

    const genericNames = new Set(['masti user', 'masti creator', 'masti app creator', 'creator', 'user']);
    const isNonGeneric = (val?: string) => Boolean(val && val.trim() && !genericNames.has(val.trim().toLowerCase()));

    // Live-enrich each permanent entry with the user's Masti Video App ID name, DP, KYC, and canonical accountKey
    const enriched = this.data.transaction_history.map(entry => {
      const liveUser =
        this.findUserById(entry.userId) ||
        this.findUserByIdentifier(entry.userId) ||
        (entry.userEmail ? this.findUserByEmail(entry.userEmail) : undefined) ||
        (entry.gmailAddress ? this.findUserByEmail(entry.gmailAddress) : undefined);

      const bankDetails = ((liveUser as any)?.monetizationSettings?.bankDetails || {}) as PayoutBankKycDetails;
      const resolvedUserId = liveUser?.id || entry.userId;
      const resolvedEmail = (liveUser?.email || entry.userEmail || entry.gmailAddress || '').trim();
      const mastiName = (
        (isNonGeneric(liveUser?.name) ? liveUser!.name.trim() : '') ||
        (isNonGeneric(entry.userName) ? entry.userName.trim() : '') ||
        entry.accountHolderName ||
        'Masti Creator'
      );
      const mastiAvatar = (liveUser as any)?.avatarUrl || entry.avatarUrl || '';
      const accountKey = this.resolveAccountLedgerKey({
        userId: resolvedUserId,
        email: resolvedEmail,
        userName: mastiName
      });

      return {
        ...entry,
        accountKey,
        userId: resolvedUserId,
        userName: mastiName,
        userEmail: resolvedEmail,
        avatarUrl: mastiAvatar,
        originalName: entry.originalName || bankDetails.originalName || entry.accountHolderName,
        phonepeUpiId: entry.phonepeUpiId || bankDetails.phonepeUpiId,
        panVerified: entry.panVerified ?? bankDetails.panVerified,
        panVerificationStatus: entry.panVerificationStatus || bankDetails.panVerificationStatus,
        country: entry.country || bankDetails.country,
        state: entry.state || bankDetails.state,
        post: entry.post || bankDetails.post,
        zipCode: entry.zipCode || bankDetails.zipCode,
        district: entry.district || bankDetails.district,
        mobileNumber: entry.mobileNumber || bankDetails.mobileNumber,
        gmailAddress: entry.gmailAddress || bankDetails.gmailAddress || resolvedEmail,
      };
    });

    const sorted = enriched.sort(
      (a, b) => new Date(b.approvedAt).getTime() - new Date(a.approvedAt).getTime()
    );

    if (!scopeUser || scopeUser.role === 'admin') {
      return sorted;
    }

    const selfUser = scopeUser.id ? (this.findUserById(scopeUser.id) || this.findUserByIdentifier(scopeUser.id)) : undefined;
    const aliases = this.getUserAliasIds(selfUser, scopeUser.id || scopeUser.email || '');
    const emailLower = (scopeUser.email || selfUser?.email || '').toLowerCase();
    if (emailLower) aliases.add(emailLower);

    return sorted.filter(entry =>
      aliases.has(String(entry.userId || '').toLowerCase()) ||
      (emailLower && (
        String(entry.userEmail || '').toLowerCase() === emailLower ||
        String(entry.gmailAddress || '').toLowerCase() === emailLower
      ))
    );
  }

  getSelfAdminOverview(userId: string) {
    const user = this.findUserByIdentifier(userId) || this.findUserById(userId);
    if (!user) {
      return {
        stats: {
          totalFiles: 0,
          totalVideos: 0,
          totalImages: 0,
          totalBytes: 0,
          totalUsers: 0,
          totalLikes: 0,
          totalComments: 0,
          totalShares: 0,
          totalChats: 0,
          folders: [],
          tags: []
        },
        users: [],
        recentMedia: []
      };
    }

    const myMedia = this.getAllMedia({ userId: user.id });
    const totalVideos = myMedia.filter(f => f.mediaType === 'video').length;
    const totalImages = myMedia.filter(f => f.mediaType === 'image').length;
    const totalBytes = myMedia.reduce((acc, f) => acc + (f.fileSize || 0), 0);
    const totalLikes = myMedia.reduce((acc, f) => acc + (Number((f as any).likesCount) || 0), 0);
    const totalComments = myMedia.reduce((acc, f) => acc + (Number((f as any).commentsCount) || 0), 0);
    const totalShares = myMedia.reduce((acc, f) => acc + (Number((f as any).sharesCount) || 0), 0);

    const selfUserRecord = {
      id: user.id,
      name: user.name,
      username: user.username,
      email: user.email,
      role: user.role,
      avatarUrl: (user as any).avatarUrl,
      bio: (user as any).bio,
      createdAt: user.createdAt,
      totalUploads: myMedia.length,
      isVerified: Boolean(user.isVerified),
      monetization: this.getMonetizationData(user.id)
    };

    return {
      stats: {
        totalFiles: myMedia.length,
        totalVideos,
        totalImages,
        totalBytes,
        totalUsers: 1,
        totalLikes,
        totalComments,
        totalShares,
        totalChats: this.data.chats.filter(c => c.senderId === user.id || c.receiverId === user.id).length,
        folders: Array.from(new Set(myMedia.map(f => f.folder || 'general'))).filter(Boolean),
        tags: Array.from(new Set(myMedia.flatMap(f => f.tags || []))).filter(Boolean)
      },
      users: [selfUserRecord],
      recentMedia: myMedia.slice(0, 10)
    };
  }

  updatePayoutStatus(
    payoutId: string,
    status: 'completed' | 'rejected' | 'approved',
    transactionRef?: string,
    adminMessage?: string,
    actingAdmin?: { id?: string; email?: string; firebaseUid?: string; username?: string }
  ): PayoutTransaction {
    const payout = this.data.payouts.find(p => p.id === payoutId);
    if (!payout) {
      const err: any = new Error('Payout request not found.');
      err.statusCode = 404;
      throw err;
    }
    if (actingAdmin && this.isPayoutOwnedByUser(payout, actingAdmin)) {
      const err: any = new Error(SELF_TARGET_ADMIN_ERROR);
      err.statusCode = 403;
      throw err;
    }
    if (status !== 'completed' && status !== 'rejected') {
      const err: any = new Error("Status must be 'completed' or 'rejected'");
      err.statusCode = 400;
      throw err;
    }
    if (payout.status !== 'pending') {
      const err: any = new Error(`Payout request already ${payout.status}.`);
      err.statusCode = 400;
      throw err;
    }

    const nowIso = new Date().toISOString();
    payout.status = status;
    payout.processedAt = nowIso;
    payout.updatedAt = nowIso;
    if (transactionRef) {
      payout.transactionRef = transactionRef;
    }
    if (adminMessage) {
      (payout as any).adminMessage = adminMessage;
    }

    const user = this.findUserById(payout.userId);

    if (status === 'completed') {
      // Permanently record approved withdrawal under user's name (Date / Month / Year — never deleted)
      this.appendPermanentTransactionHistory(payout, false);

      // Create success notification
      this.createNotification({
        userId: payout.userId,
        actorId: 'masti_payout_bot',
        actorName: 'Masti Bash Payouts',
        type: 'monetization',
        title: '🎉 Withdrawal Successful!',
        message: `Your withdrawal of ₹${payout.amount.toFixed(2)} to ${payout.accountInfo} (${payout.method.toUpperCase()}) has been APPROVED and processed. Ref: ${payout.transactionRef}`,
      });
    } else if (status === 'rejected') {
      // Refund user's balance
      if (user) {
        if (!(user as any).monetizationSettings) {
          (user as any).monetizationSettings = {};
        }
        const currentBal = (user as any).monetizationSettings.walletBalance || 0;
        (user as any).monetizationSettings.walletBalance = Number((currentBal + payout.amount).toFixed(2));
        user.updatedAt = nowIso;
      }

      // Create failure notification
      this.createNotification({
        userId: payout.userId,
        actorId: 'masti_payout_bot',
        actorName: 'Masti Bash Payouts',
        type: 'monetization',
        title: '❌ Withdrawal Rejected',
        message: `Your withdrawal of ₹${payout.amount.toFixed(2)} to ${payout.accountInfo} was rejected. The amount has been refunded back to your wallet.`,
      });
    }

    this.persist();
    return payout;
  }

  deletePayout(
    payoutId: string,
    actingAdmin?: { id?: string; email?: string; firebaseUid?: string; username?: string }
  ): boolean {
    const index = this.data.payouts.findIndex(p => p.id === payoutId);
    if (index === -1) {
      throw new Error('Payout request not found.');
    }
    if (actingAdmin && this.isPayoutOwnedByUser(this.data.payouts[index], actingAdmin)) {
      const err: any = new Error(SELF_TARGET_ADMIN_ERROR);
      err.statusCode = 403;
      throw err;
    }
    // Note: Only deletes from pending/active requests queue; NEVER deletes from permanent transaction_history
    this.data.payouts.splice(index, 1);
    this.persist();
    return true;
  }

  deletePayouts(
    payoutIds: string[],
    actingAdmin?: { id?: string; email?: string; firebaseUid?: string; username?: string }
  ): number {
    const idSet = new Set(payoutIds);
    if (actingAdmin) {
      const ownPayout = this.data.payouts.find(p => idSet.has(p.id) && this.isPayoutOwnedByUser(p, actingAdmin));
      if (ownPayout) {
        const err: any = new Error(SELF_TARGET_ADMIN_ERROR);
        err.statusCode = 403;
        throw err;
      }
    }
    const before = this.data.payouts.length;
    // Note: Never removes permanent transaction_history records
    this.data.payouts = this.data.payouts.filter(p => !idSet.has(p.id));
    const deletedCount = before - this.data.payouts.length;
    if (deletedCount > 0) {
      this.persist();
    }
    return deletedCount;
  }

  getPayouts(): PayoutTransaction[] {
    const list = this.data.payouts || [];
    return list.map(p => this.enrichPayoutRecord(p));
  }

  // Two-Way App Sync: Save and return real comprehensive data for Masti Video App users
  syncUserFromApp(userData: {
    userId: string;
    firebaseUid?: string;
    username?: string;
    userName: string;
    userAvatar?: string;
    email?: string;
    followersCount?: number;
    followingCount?: number;
    followerIds?: string[];
    followingIds?: string[];
    bio?: string;
    socialLinks?: {
      instagram?: string;
      youtube?: string;
      facebook?: string;
      twitter?: string;
      website?: string;
      whatsapp?: string;
      telegram?: string;
    };
    payoutSetup?: PayoutBankKycDetails;
    bankDetails?: PayoutBankKycDetails;
  }) {
    const cleanEmail = userData.email && userData.email.includes('@') ? userData.email.trim().toLowerCase() : '';
    const genericNames = new Set(['masti user', 'masti creator', 'masti app creator', 'creator', 'user']);
    const incomingName = userData.userName ? String(userData.userName).trim() : '';
    const hasSpecificName = Boolean(incomingName && !genericNames.has(incomingName.toLowerCase()));

    let user =
      this.resolveOrSyncActor({
        userId: userData.userId,
        firebaseUid: userData.firebaseUid,
        email: cleanEmail || undefined,
        userName: userData.userName,
        userAvatar: userData.userAvatar
      });

    if (!user) {
      const derivedUsername = userData.username
        ? String(userData.username).trim().toLowerCase().replace(/[^a-z0-9_]/g, '')
        : (cleanEmail ? cleanEmail.split('@')[0].replace(/[^a-zA-Z0-9_]/g, '').toLowerCase() : userData.userId.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase());
      const randomApiKey = 'mb_live_' + uuidv4().replace(/-/g, '').slice(0, 24);
      const initFollowers = userData.followersCount !== undefined && Number.isFinite(Number(userData.followersCount)) ? Math.max(0, Number(userData.followersCount)) : 0;
      const initFollowing = userData.followingCount !== undefined && Number.isFinite(Number(userData.followingCount)) ? Math.max(0, Number(userData.followingCount)) : 0;
      user = {
        id: userData.userId,
        firebaseUid: userData.firebaseUid,
        username: derivedUsername,
        name: hasSpecificName ? incomingName : (cleanEmail ? cleanEmail.split('@')[0] : 'Masti Creator'),
        email: cleanEmail || `${userData.userId}@users.mastibase.app`,
        role: 'user',
        passwordHash: 'masti_video_app_synced',
        apiKey: randomApiKey,
        followersCount: initFollowers,
        followingCount: initFollowing,
        isVerified: false,
        monetizationStatus: 'disabled',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      (user as any).externalFollowersOffset = initFollowers;
      (user as any).externalFollowingOffset = initFollowing;
      (user as any).avatarUrl = userData.userAvatar ? String(userData.userAvatar).trim() : '';
      (user as any).bio = userData.bio !== undefined ? String(userData.bio).trim() : '';
      (user as any).socialLinks = userData.socialLinks && typeof userData.socialLinks === 'object' ? userData.socialLinks : {};
      this.data.users.push(user);
      this.data.api_keys.push({
        id: 'key_' + uuidv4().slice(0, 8),
        userId: user.id,
        keyName: 'Personal Key',
        key: randomApiKey,
        createdAt: new Date().toISOString()
      });
    } else {
      if (userData.firebaseUid && !user.firebaseUid) {
        user.firebaseUid = userData.firebaseUid;
      }
      if (cleanEmail && (!user.email || user.email.endsWith('@mastiapp.io') || user.email.endsWith('@users.mastibase.app') || user.email.endsWith('@firebase.mastibash.io'))) {
        user.email = cleanEmail;
      }
      if (userData.username) {
        const cleanUsername = this.normalizeUsername(userData.username);
        if (cleanUsername) {
          this.assertUniqueIdentityFields({ username: cleanUsername }, user.id);
          user.username = cleanUsername;
        }
      }
      if (hasSpecificName || !user.name) {
        const nextName = incomingName || user.name || 'Masti Creator';
        if (nextName !== user.name) {
          user.name = nextName;
          const userAliases = this.getUserAliasIds(user, user.id);
          for (const m of this.data.media_files) {
            if (userAliases.has(String(m.userId || '').toLowerCase()) || (user.email && m.userEmail?.toLowerCase() === user.email.toLowerCase())) {
              m.userName = nextName;
            }
          }
          for (const c of this.data.comments) {
            if (userAliases.has(String(c.userId || '').toLowerCase())) c.userName = nextName;
          }
        }
      }
      if (typeof userData.userAvatar === 'string' && userData.userAvatar.trim()) {
        const nextAvatar = userData.userAvatar.trim();
        (user as any).avatarUrl = nextAvatar;
        const userAliases = this.getUserAliasIds(user, user.id);
        for (const m of this.data.media_files) {
          if (userAliases.has(String(m.userId || '').toLowerCase()) || (user.email && m.userEmail?.toLowerCase() === user.email.toLowerCase())) {
            m.userAvatar = nextAvatar;
          }
        }
        for (const c of this.data.comments) {
          if (userAliases.has(String(c.userId || '').toLowerCase())) c.userAvatar = nextAvatar;
        }
      }
      if (userData.bio !== undefined) {
        (user as any).bio = String(userData.bio).trim();
      }
      if (userData.socialLinks && typeof userData.socialLinks === 'object') {
        (user as any).socialLinks = {
          ...((user as any).socialLinks || {}),
          ...userData.socialLinks
        };
      }
      // If the app passes explicit real follower/following user IDs, materialize real deduplicated follow edges
      if (Array.isArray(userData.followerIds) && userData.followerIds.length > 0) {
        const existingFollowers = new Set(
          this.getFollowers(user.id).map(f => String(this.resolveCanonicalUserId(f.followerId)).toLowerCase())
        );
        for (const rawFId of userData.followerIds) {
          const cleanFId = String(rawFId || '').trim();
          if (!cleanFId || cleanFId === 'usr_anonymous') continue;
          const canonFId = this.resolveCanonicalUserId(cleanFId);
          if (canonFId.toLowerCase() === user.id.toLowerCase()) continue;
          if (!existingFollowers.has(canonFId.toLowerCase())) {
            const fUser = this.findUserByIdentifier(canonFId);
            this.data.follows.push({
              id: 'fol_' + uuidv4().slice(0, 8),
              followerId: fUser?.id || canonFId,
              followerName: fUser?.name || 'Masti User',
              followingId: user.id,
              followingName: user.name,
              createdAt: new Date().toISOString()
            });
            existingFollowers.add(canonFId.toLowerCase());
          }
        }
        (user as any).externalFollowersOffset = 0;
      }
      if (Array.isArray(userData.followingIds) && userData.followingIds.length > 0) {
        const existingFollowing = new Set(
          this.getFollowing(user.id).map(f => String(this.resolveCanonicalUserId(f.followingId)).toLowerCase())
        );
        for (const rawTId of userData.followingIds) {
          const cleanTId = String(rawTId || '').trim();
          if (!cleanTId || cleanTId === 'usr_anonymous') continue;
          const canonTId = this.resolveCanonicalUserId(cleanTId);
          if (canonTId.toLowerCase() === user.id.toLowerCase()) continue;
          if (!existingFollowing.has(canonTId.toLowerCase())) {
            const tUser = this.findUserByIdentifier(canonTId);
            this.data.follows.push({
              id: 'fol_' + uuidv4().slice(0, 8),
              followerId: user.id,
              followerName: user.name,
              followingId: tUser?.id || canonTId,
              followingName: tUser?.name || 'Creator',
              createdAt: new Date().toISOString()
            });
            existingFollowing.add(canonTId.toLowerCase());
          }
        }
        (user as any).externalFollowingOffset = 0;
      }

      const graphBefore = this.getDedupedFollowGraph(user, user.id);
      if (
        graphBefore.serverFollowersCount === 0 &&
        !user.followersCount &&
        (user as any).externalFollowersOffset === undefined &&
        userData.followersCount !== undefined &&
        userData.followersCount !== null &&
        Number.isFinite(Number(userData.followersCount))
      ) {
        (user as any).externalFollowersOffset = Math.max(0, Number(userData.followersCount));
      }
      if (
        graphBefore.serverFollowingCount === 0 &&
        !user.followingCount &&
        (user as any).externalFollowingOffset === undefined &&
        userData.followingCount !== undefined &&
        userData.followingCount !== null &&
        Number.isFinite(Number(userData.followingCount))
      ) {
        (user as any).externalFollowingOffset = Math.max(0, Number(userData.followingCount));
      }

      const syncedFollowCounts = this.computeUserFollowCounts(user, user.id);
      user.followersCount = syncedFollowCounts.followersCount;
      user.followingCount = syncedFollowCounts.followingCount;
      user.updatedAt = new Date().toISOString();
    }

    const setupPayload = userData.payoutSetup || userData.bankDetails;
    if (setupPayload && typeof setupPayload === 'object' && Object.keys(setupPayload).length > 0) {
      try {
        this.savePayoutSetup(user.id, setupPayload);
      } catch {
        // Do not block profile sync if an optional nested PAN field is incomplete
      }
    }

    this.persist();
    return this.getUserSyncedProfile(user.id);
  }

  getUserSyncedProfile(userIdOrEmail: string) {
    const user = this.findUserByIdentifier(userIdOrEmail);
    const targetUserId = user?.id || userIdOrEmail;
    const targetEmail = user?.email?.toLowerCase() || (userIdOrEmail.includes('@') ? userIdOrEmail.toLowerCase() : undefined);
    const aliasSet = this.getUserAliasIds(user, targetUserId);
    if (targetEmail) aliasSet.add(targetEmail);

    const userMedia = this.data.media_files.filter(
      m => aliasSet.has(String(m.userId || '').toLowerCase()) ||
           (targetEmail && m.userEmail?.toLowerCase() === targetEmail)
    );
    const likedMediaIds = Array.from(new Set(
      this.data.likes.filter(l => aliasSet.has(String(l.userId || '').toLowerCase())).map(l => l.mediaId)
    ));
    const savedMediaIds = Array.from(new Set(
      this.data.saves.filter(s => aliasSet.has(String(s.userId || '').toLowerCase())).map(s => s.mediaId)
    ));
    const followCounts = this.computeUserFollowCounts(user, targetUserId);
    const followers = followCounts.followers;
    const following = followCounts.following;
    const chatThreads = this.getUserChatThreads(targetUserId);
    const notifications = this.getUserNotifications(targetUserId);
    const monetization = this.getMonetizationData(targetUserId);

    const mediaIdSet = new Set(userMedia.map(m => m.id));
    const totalLikesReceived = this.data.likes.filter(l => mediaIdSet.has(l.mediaId)).length;
    const totalCommentsReceived = this.data.comments.filter(c => mediaIdSet.has(c.mediaId)).length;
    const totalSharesReceived = this.data.shares.filter(s => mediaIdSet.has(s.mediaId)).length;
    const totalSavesReceived = this.data.saves.filter(s => mediaIdSet.has(s.mediaId)).length;
    const totalViewsReceived = userMedia.reduce((acc, m) => acc + (m.viewsCount || 0), 0);
    const followersCount = followCounts.followersCount;
    const followingCount = followCounts.followingCount;
    const username = user?.username || (targetEmail ? targetEmail.split('@')[0] : targetUserId);

    return {
      syncedAt: new Date().toISOString(),
      user: {
        id: targetUserId,
        firebaseUid: user?.firebaseUid,
        username,
        name: user?.name || (targetEmail ? targetEmail.split('@')[0] : 'Masti Creator'),
        email: user?.email || targetEmail || `${targetUserId}@users.mastibase.app`,
        avatarUrl: (user as any)?.avatarUrl || '',
        bio: (user as any)?.bio || '',
        socialLinks: (user as any)?.socialLinks || {},
        followersCount,
        followingCount,
        postsCount: userMedia.length,
        mediaCount: userMedia.length,
        totalUploads: userMedia.length,
        savesCount: savedMediaIds.length,
        totalLikesReceived,
        totalCommentsReceived,
        totalSharesReceived,
        totalSavesReceived,
        totalViewsReceived,
        isMonetized: monetization.isEnabled,
        monetizationEnabled: monetization.isEnabled,
        monetizationStatus: monetization.monetizationStatus,
        isVerified: user ? Boolean(user.isVerified) : false,
        apiKey: user?.apiKey || ''
      },
      uploadedMedia: userMedia,
      savedMedia: this.data.media_files.filter(m => savedMediaIds.includes(m.id)),
      savedMediaIds,
      notifications,
      unreadNotificationsCount: notifications.filter(n => !n.isRead).length,
      monetization,
      followers,
      following,
      chatThreads,
      unreadChatsCount: chatThreads.reduce((sum, t) => sum + t.unreadCount, 0),
      likedMediaIds
    };
  }

  getPublicCreatorSummary(identifier: string) {
    const user = this.findUserByIdentifier(identifier);
    if (!user) return null;

    const targetUserId = user.id;
    const aliasSet = this.getUserAliasIds(user, targetUserId);
    if (user.email) aliasSet.add(user.email.toLowerCase());

    const publicMedia = this.data.media_files.filter(
      m =>
        m.visibility !== 'private' &&
        (aliasSet.has(String(m.userId || '').toLowerCase()) ||
          (user.email && m.userEmail?.toLowerCase() === user.email.toLowerCase()))
    );
    const followCounts = this.computeUserFollowCounts(user, targetUserId);
    const mediaIdSet = new Set(publicMedia.map(m => m.id));
    const totalLikesReceived = this.data.likes.filter(l => mediaIdSet.has(l.mediaId)).length;
    const totalCommentsReceived = this.data.comments.filter(c => mediaIdSet.has(c.mediaId)).length;
    const totalSharesReceived = this.data.shares.filter(s => mediaIdSet.has(s.mediaId)).length;
    const totalSavesReceived = this.data.saves.filter(s => mediaIdSet.has(s.mediaId)).length;
    const totalViewsReceived = publicMedia.reduce((acc, m) => acc + (m.viewsCount || 0), 0);
    const username = user.username || `creator_${targetUserId.slice(-6)}`;

    const sanitizedMedia = publicMedia.map((m) => {
      const { userEmail: _e, storedName: _s, ...rest } = m as any;
      return rest;
    });

    return {
      user: {
        id: targetUserId,
        username,
        name: user.name || 'Masti Creator',
        avatarUrl: (user as any).avatarUrl || '',
        bio: (user as any).bio || '',
        socialLinks: (user as any).socialLinks || {},
        followersCount: followCounts.followersCount,
        followingCount: followCounts.followingCount,
        postsCount: publicMedia.length,
        mediaCount: publicMedia.length,
        totalUploads: publicMedia.length,
        totalLikesReceived,
        totalCommentsReceived,
        totalSharesReceived,
        totalSavesReceived,
        totalViewsReceived,
        isVerified: Boolean(user.isVerified),
      },
      uploadedMedia: sanitizedMedia,
    };
  }

  getPublicCreators(): Array<{
    id: string;
    name: string;
    username: string;
    email: string;
    role: string;
    avatarUrl?: string;
    followersCount: number;
    followingCount: number;
    postsCount: number;
    mediaCount: number;
    likesCount: number;
    commentsCount: number;
    sharesCount: number;
    savesCount: number;
    viewsCount: number;
    totalViewsReceived: number;
    badge?: string;
    bio?: string;
    socialLinks?: any;
    monetization?: MonetizationData;
    isVerified?: boolean;
    createdAt: string;
  }> {
    const seenIds = new Set<string>();
    const uniqueUsers = this.data.users.filter(u => {
      if (!u.id || seenIds.has(u.id)) return false;
      seenIds.add(u.id);
      return true;
    });

    return uniqueUsers.map(u => {
      const aliasSet = this.getUserAliasIds(u, u.id);
      const userMedia = this.data.media_files.filter(
        m => aliasSet.has(String(m.userId || '').toLowerCase()) ||
             (u.email && m.userEmail?.toLowerCase() === u.email.toLowerCase())
      );
      const mediaIdSet = new Set(userMedia.map(m => m.id));
      const userLikes = this.data.likes.filter(l => mediaIdSet.has(l.mediaId)).length;
      const userComments = this.data.comments.filter(c => mediaIdSet.has(c.mediaId)).length;
      const userShares = this.data.shares.filter(s => mediaIdSet.has(s.mediaId)).length;
      const userSaves = this.data.saves.filter(s => mediaIdSet.has(s.mediaId)).length;
      const userViews = userMedia.reduce((sum, m) => sum + (m.viewsCount || 0), 0);
      const followStats = this.computeUserFollowCounts(u, u.id);

      let badge = 'Creator';
      if (u.role === 'admin') badge = 'Official Admin';
      else if (u.name.includes('DJ')) badge = 'Top DJ';
      else if (u.name.includes('Music') || u.name.includes('Star')) badge = 'Star Artist';
      else if (u.name.includes('Comedy')) badge = 'Popular Comedy';
      else if (u.name.includes('Tech')) badge = 'Developer Studio';

      const username = u.username || (u.email ? u.email.split('@')[0] : `user_${u.id.slice(0, 6)}`);

      return {
        id: u.id,
        name: u.name,
        username,
        email: u.email,
        role: u.role,
        avatarUrl: (u as any).avatarUrl || '',
        followersCount: followStats.followersCount,
        followingCount: followStats.followingCount,
        postsCount: userMedia.length,
        mediaCount: userMedia.length,
        likesCount: userLikes,
        commentsCount: userComments,
        sharesCount: userShares,
        savesCount: userSaves,
        viewsCount: userViews,
        totalViewsReceived: userViews,
        badge,
        isVerified: Boolean(u.isVerified),
        bio: (u as any).bio || '',
        monetization: this.getMonetizationData(u.id),
        socialLinks: (u as any).socialLinks || {},
        createdAt: u.createdAt
      };
    });
  }

  getSocialStats() {
    return {
      totalUsers: this.data.users.length,
      totalMedia: this.data.media_files.length,
      totalLikes: this.data.likes.length,
      totalSaves: this.data.saves.length,
      totalComments: this.data.comments.length,
      totalShares: this.data.shares.length,
      totalFollows: this.data.follows.length,
      totalChats: this.data.chats.length
    };
  }

  // ---------------- SAVES / BOOKMARKS / FAVORITES ---------------- //
  toggleSave(mediaId: string, userId: string): { isSaved: boolean; savesCount: number } {
    const resolvedId = this.resolveCanonicalUserId(userId);
    const actor = resolvedId !== 'usr_anonymous' ? this.ensureAppUser({ userId: resolvedId }) : undefined;
    const effectiveUserId = actor?.id || resolvedId;
    const aliasSet = this.getUserAliasIds(actor, effectiveUserId);

    const existingIndex = this.data.saves.findIndex(
      s => s.mediaId === mediaId && aliasSet.has(String(s.userId || '').toLowerCase())
    );
    let isSaved = false;

    if (existingIndex >= 0) {
      this.data.saves = this.data.saves.filter(
        s => !(s.mediaId === mediaId && aliasSet.has(String(s.userId || '').toLowerCase()))
      );
      isSaved = false;
    } else {
      this.data.saves.push({
        id: 'save_' + uuidv4().slice(0, 8),
        mediaId,
        userId: effectiveUserId,
        createdAt: new Date().toISOString()
      });
      isSaved = true;
    }

    const savesCount = this.data.saves.filter(s => s.mediaId === mediaId).length;
    const media = this.getMediaById(mediaId);
    if (media) {
      media.savesCount = savesCount;
      media.updatedAt = new Date().toISOString();
    }

    this.persist();

    if (isSaved && media && !aliasSet.has(String(media.userId || '').toLowerCase())) {
      this.createNotification({
        userId: media.userId,
        actorId: effectiveUserId,
        actorName: actor?.name || 'Someone',
        actorAvatar: (actor as any)?.avatarUrl || '',
        type: 'save',
        title: 'Video Saved',
        message: `${actor?.name || 'Someone'} saved your video to their bookmarks!`,
        mediaId: media.id,
        mediaThumbnail: media.thumbnailUrl || media.fileUrl
      });
    }

    return { isSaved, savesCount };
  }

  logCall(params: { callerId: string; callerName: string; receiverId: string; receiverName: string; callType: 'video' | 'audio' }): Notification {
    const caller = this.findUserById(params.callerId);
    const notif = this.createNotification({
      userId: params.receiverId,
      actorId: params.callerId,
      actorName: params.callerName || caller?.name || 'Someone',
      type: params.callType === 'video' ? 'video_call' : 'audio_call',
      title: params.callType === 'video' ? 'Incoming Video Call 📹' : 'Incoming Audio Call 📞',
      message: `initiated a ${params.callType} call with you.`
    });
    return notif;
  }

  initiateCall(callerId: string, callerName: string, receiverId: string, receiverName: string, callType: 'audio' | 'video') {
    const callId = 'call_' + uuidv4().slice(0, 8);
    const newCall = {
      callId,
      callerId,
      receiverId,
      status: 'ringing' as const,
      callType,
      createdAt: new Date().toISOString()
    };
    this.activeCallsList.push(newCall);

    // Also trigger logCall notification
    this.logCall({
      callerId,
      callerName,
      receiverId,
      receiverName,
      callType
    });

    return newCall;
  }

  addCallSignal(senderId: string, receiverId: string, type: string, payload: any) {
    const signal = {
      id: 'sig_' + uuidv4().slice(0, 8),
      senderId,
      receiverId,
      type,
      payload,
      createdAt: new Date().toISOString()
    };
    this.callSignals.push(signal);
    return signal;
  }

  getCallSignals(receiverId: string) {
    // Get and clear signals for this receiver
    const filtered = this.callSignals.filter(s => s.receiverId === receiverId);
    this.callSignals = this.callSignals.filter(s => s.receiverId !== receiverId);
    return filtered;
  }

  getCallById(callId: string) {
    return this.activeCallsList.find(c => c.callId === callId);
  }

  updateCallStatus(callId: string, status: 'connected' | 'ended') {
    if (status !== 'connected' && status !== 'ended') {
      return undefined;
    }
    const call = this.activeCallsList.find(c => c.callId === callId);
    if (call) {
      call.status = status;
    }
    return call;
  }

  getUserSaves(userIdOrEmail: string): MediaFile[] {
    const u = this.findUserByIdentifier(userIdOrEmail);
    const aliasSet = this.getUserAliasIds(u, userIdOrEmail);
    const savedMediaIds = new Set(
      this.data.saves
        .filter(s => aliasSet.has(String(s.userId || '').toLowerCase()))
        .map(s => s.mediaId)
    );
    return this.data.media_files.filter(m => savedMediaIds.has(m.id));
  }

  // ---------------- SEARCH HISTORY ---------------- //
  addSearchHistory(userId: string, query: string): SearchHistoryItem {
    const cleanQuery = query.trim();
    if (!cleanQuery) return null as any;

    // Remove duplicates for this user
    this.data.search_history = this.data.search_history.filter(s => !(s.userId === userId && s.query.toLowerCase() === cleanQuery.toLowerCase()));

    const item: SearchHistoryItem = {
      id: 'sh_' + uuidv4().slice(0, 8),
      userId,
      query: cleanQuery,
      createdAt: new Date().toISOString()
    };

    this.data.search_history.unshift(item);
    if (this.data.search_history.length > 500) {
      this.data.search_history = this.data.search_history.slice(0, 500);
    }
    this.persist();
    return item;
  }

  getSearchHistory(userId: string): SearchHistoryItem[] {
    return this.data.search_history.filter(s => s.userId === userId).slice(0, 20);
  }

  clearSearchHistory(userId: string): boolean {
    this.data.search_history = this.data.search_history.filter(s => s.userId !== userId);
    this.persist();
    return true;
  }

  // ---------------- BLOCK / MUTE / REPORT ---------------- //
  blockUser(userId: string, targetUserId: string): { isBlocked: boolean; blockedUsers: string[] } {
    const user = this.findUserById(userId);
    if (!user) return { isBlocked: false, blockedUsers: [] };

    user.blockedUsers = user.blockedUsers || [];
    const index = user.blockedUsers.indexOf(targetUserId);
    let isBlocked = false;

    if (index >= 0) {
      user.blockedUsers.splice(index, 1);
      isBlocked = false;
    } else {
      user.blockedUsers.push(targetUserId);
      isBlocked = true;
    }

    user.updatedAt = new Date().toISOString();
    this.persist();
    return { isBlocked, blockedUsers: user.blockedUsers };
  }

  muteUser(userId: string, targetUserId: string): { isMuted: boolean; mutedUsers: string[] } {
    const user = this.findUserById(userId);
    if (!user) return { isMuted: false, mutedUsers: [] };

    user.mutedUsers = user.mutedUsers || [];
    const index = user.mutedUsers.indexOf(targetUserId);
    let isMuted = false;

    if (index >= 0) {
      user.mutedUsers.splice(index, 1);
      isMuted = false;
    } else {
      user.mutedUsers.push(targetUserId);
      isMuted = true;
    }

    user.updatedAt = new Date().toISOString();
    this.persist();
    return { isMuted, mutedUsers: user.mutedUsers };
  }

  reportContent(reporterId: string, targetType: 'video' | 'user' | 'comment', targetId: string, reason: string): ReportItem {
    const report: ReportItem = {
      id: 'rep_' + uuidv4().slice(0, 8),
      reporterId,
      targetType,
      targetId,
      reason,
      createdAt: new Date().toISOString()
    };

    this.data.reports.push(report);
    this.persist();
    return report;
  }

  createSupportTicket(params: { userId: string; userName: string; userEmail?: string; subject: string; message: string }): SupportTicket {
    const user = this.findUserById(params.userId);
    const ticket: SupportTicket = {
      id: 'tkt_' + uuidv4().slice(0, 8),
      userId: params.userId,
      userName: params.userName || user?.name || 'User',
      userEmail: params.userEmail || user?.email,
      subject: params.subject,
      message: params.message,
      status: 'open',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    this.data.support_tickets.unshift(ticket);

    this.createNotification({
      userId: 'usr_rajkali_owner',
      actorId: params.userId,
      actorName: ticket.userName,
      type: 'system',
      title: '🆘 New Help / Support Ticket',
      message: `sent a support request: "${params.subject}"`
    });

    this.persist();
    return ticket;
  }

  getSupportTickets(): SupportTicket[] {
    return this.data.support_tickets.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  resolveSupportTicket(ticketId: string, adminReply: string): SupportTicket | null {
    const ticket = this.data.support_tickets.find(t => t.id === ticketId);
    if (ticket) {
      ticket.status = 'resolved';
      ticket.adminReply = adminReply;
      ticket.updatedAt = new Date().toISOString();

      this.createNotification({
        userId: ticket.userId,
        actorId: 'usr_rajkali_owner',
        actorName: 'Rajkali (Admin)',
        type: 'system',
        title: '✅ Support Ticket Resolved',
        message: `Admin replied: "${adminReply}"`
      });

      this.persist();
      return ticket;
    }
    return null;
  }

  // ---------------- LIVE STREAM VIEWER COUNT ---------------- //
  getLiveVideoViewerCount(videoId: string): { count: number; videoId: string } {
    const count = this.liveViewers.get(videoId) || 0;
    return { count, videoId };
  }

  setLiveVideoViewerCount(videoId: string, count: number): { count: number; videoId: string } {
    this.liveViewers.set(videoId, Math.max(0, count));
    return { count: this.liveViewers.get(videoId)!, videoId };
  }

  // ---------------- TIKTOK-STYLE PERSONALIZED & ZERO-FOLLOWER FAIR VIDEO FEED ---------------- //
  getUserInterestSummary(identifier: string) {
    const viewerUser = identifier ? this.findUserByIdentifier(identifier) : undefined;
    const viewerAliases = identifier ? this.getUserAliasIds(viewerUser, identifier) : new Set<string>();
    const mediaById = new Map<string, MediaFile>(this.data.media_files.map(m => [m.id, m]));

    const profile = buildUserInterestProfile({
      viewerAliases,
      resolveCanonicalUserId: (id?: string) => this.resolveCanonicalUserId(id || ''),
      mediaById,
      allMedia: this.data.media_files,
      watchHistory: this.data.watch_history || [],
      likes: this.data.likes || [],
      comments: this.data.comments || [],
      saves: this.data.saves || [],
      shares: this.data.shares || [],
      follows: this.data.follows || [],
      searchHistory: this.data.search_history || [],
    });

    return summarizeUserInterests(profile, 15);
  }

  getVideoFeed(
    currentUserId?: string,
    limit: number = 0,
    page: number = 1,
    baseUrl: string = '',
    mode: FeedMode = 'for_you'
  ): VideoFeedItem[] {
    const publicVideos = this.data.media_files.filter(
      m => m.mediaType === 'video' && m.visibility !== 'private'
    );

    const viewerUser = currentUserId ? this.findUserByIdentifier(currentUserId) : undefined;
    const viewerAliasSet = currentUserId ? this.getUserAliasIds(viewerUser, currentUserId) : new Set<string>();

    const mediaById = new Map<string, MediaFile>(this.data.media_files.map(m => [m.id, m]));

    // Aggregate per-media engagement metrics once for fast scoring & response hydration
    const likesCountMap = new Map<string, number>();
    const viewerLikedIds = new Set<string>();
    for (const l of this.data.likes || []) {
      likesCountMap.set(l.mediaId, (likesCountMap.get(l.mediaId) || 0) + 1);
      if (currentUserId && viewerAliasSet.has(String(l.userId || '').toLowerCase())) {
        viewerLikedIds.add(l.mediaId);
      }
    }

    const commentsCountMap = new Map<string, number>();
    for (const c of this.data.comments || []) {
      commentsCountMap.set(c.mediaId, (commentsCountMap.get(c.mediaId) || 0) + 1);
    }

    const sharesCountMap = new Map<string, number>();
    for (const s of this.data.shares || []) {
      sharesCountMap.set(s.mediaId, (sharesCountMap.get(s.mediaId) || 0) + 1);
    }

    const savesCountMap = new Map<string, number>();
    const viewerSavedIds = new Set<string>();
    for (const s of this.data.saves || []) {
      savesCountMap.set(s.mediaId, (savesCountMap.get(s.mediaId) || 0) + 1);
      if (currentUserId && viewerAliasSet.has(String(s.userId || '').toLowerCase())) {
        viewerSavedIds.add(s.mediaId);
      }
    }

    const watchHistoryByMedia = new Map<string, { completions: number; avgCompletion: number }>();
    const watchAcc = new Map<string, { completions: number; sum: number; count: number }>();
    for (const w of this.data.watch_history || []) {
      const prev = watchAcc.get(w.mediaId) || { completions: 0, sum: 0, count: 0 };
      const cr = Math.max(0, Math.min(1, Number(w.completionRate ?? 0)));
      prev.count += 1;
      prev.sum += cr;
      if (cr >= 0.75 || w.replayed) prev.completions += 1;
      watchAcc.set(w.mediaId, prev);
    }
    for (const [mediaId, acc] of watchAcc.entries()) {
      watchHistoryByMedia.set(mediaId, {
        completions: acc.completions,
        avgCompletion: acc.count > 0 ? acc.sum / acc.count : 0,
      });
    }

    const creatorMetaCache = new Map<
      string,
      {
        creator: User | undefined;
        creatorAliasSet: Set<string>;
        creatorName: string;
        creatorUsername: string;
        creatorAvatar: string;
        followersCount: number;
        followingCount: number;
        isFollowing: boolean;
      }
    >();

    const getCreatorMeta = (video: MediaFile) => {
      const cacheKey = String(video.userId || video.userEmail || video.id).toLowerCase();
      const cached = creatorMetaCache.get(cacheKey);
      if (cached) return cached;

      const creator = this.findUserByIdentifier(video.userId) || this.findUserByEmail(video.userEmail || '');
      const creatorAliasSet = this.getUserAliasIds(creator, video.userId);
      const creatorName = creator?.name || video.userName || 'Masti Creator';
      const creatorUsername =
        creator?.username ||
        (creator?.email ? creator.email.split('@')[0] : `user_${(video.userId || 'guest').slice(0, 6)}`);
      const creatorAvatar = (creator as any)?.avatarUrl || video.userAvatar || '';

      const followStats = this.computeUserFollowCounts(creator, video.userId);
      const followersCount = followStats.followersCount;
      const followingCount = followStats.followingCount;
      const isFollowing = currentUserId
        ? (this.data.follows || []).some(
            f =>
              (viewerAliasSet.has(String(f.followerId || '').toLowerCase()) ||
                String(this.resolveCanonicalUserId(f.followerId)).toLowerCase() === currentUserId.toLowerCase()) &&
              (creatorAliasSet.has(String(f.followingId || '').toLowerCase()) ||
                (creator?.id && String(this.resolveCanonicalUserId(f.followingId)).toLowerCase() === creator.id.toLowerCase()))
          )
        : false;

      const meta = {
        creator,
        creatorAliasSet,
        creatorName,
        creatorUsername,
        creatorAvatar,
        followersCount,
        followingCount,
        isFollowing,
      };
      creatorMetaCache.set(cacheKey, meta);
      return meta;
    };

    const profile = buildUserInterestProfile({
      viewerAliases: viewerAliasSet,
      resolveCanonicalUserId: (id?: string) => this.resolveCanonicalUserId(id || ''),
      mediaById,
      allMedia: this.data.media_files,
      watchHistory: this.data.watch_history || [],
      likes: this.data.likes || [],
      comments: this.data.comments || [],
      saves: this.data.saves || [],
      shares: this.data.shares || [],
      follows: this.data.follows || [],
      searchHistory: this.data.search_history || [],
    });

    const ranked = rankVideoFeed({
      videos: publicVideos,
      currentUserId,
      viewerUser,
      mode,
      profile,
      resolveCanonicalUserId: (id?: string) => this.resolveCanonicalUserId(id || ''),
      getCreatorFollowersCount: (media: MediaFile) => getCreatorMeta(media).followersCount,
      getEngagementCounts: (media: MediaFile) => ({
        likesCount: likesCountMap.get(media.id) || 0,
        commentsCount: commentsCountMap.get(media.id) || 0,
        sharesCount: sharesCountMap.get(media.id) || 0,
        savesCount: savesCountMap.get(media.id) || 0,
        viewsCount: media.viewsCount || 0,
      }),
      watchHistoryByMedia,
    });

    // Paginate AFTER ranking so page 1 always contains the top personalized + discovery reels
    const paginated =
      limit > 0
        ? ranked.slice((Math.max(1, page) - 1) * limit, (Math.max(1, page) - 1) * limit + limit)
        : ranked;

    return paginated.map((entry, idx) => {
      const video = entry.media;
      const meta = getCreatorMeta(video);
      const nextEntry = paginated[idx + 1];

      const likesCount = likesCountMap.get(video.id) || 0;
      const commentsCount = commentsCountMap.get(video.id) || 0;
      const sharesCount = sharesCountMap.get(video.id) || 0;
      const savesCount = savesCountMap.get(video.id) || 0;
      const viewsCount = video.viewsCount || 0;

      const isLiked = viewerLikedIds.has(video.id);
      const isSaved = viewerSavedIds.has(video.id);
      const isFollowing = meta.isFollowing;

      const fullVideoUrl = normalizeMediaBaseUrl(video.fileUrl || '', baseUrl);
      const fullThumbnailUrl = normalizeMediaBaseUrl(
        video.posterUrl || video.thumbnailUrl || video.fileUrl || '',
        baseUrl
      );

      const { qualities, qualityUrls } = buildQualityOptions(
        video.id,
        baseUrl,
        video.width,
        video.height,
        (video as any).qualityFiles,
        (video as any).hlsFiles
      );
      const adaptiveMeta = buildAdaptiveStreamMeta(video, baseUrl);
      const nextMeta = nextEntry ? buildAdaptiveStreamMeta(nextEntry.media, baseUrl) : null;
      const nextThumb = nextEntry
        ? normalizeMediaBaseUrl(
            nextEntry.media.posterUrl || nextEntry.media.thumbnailUrl || nextEntry.media.fileUrl || '',
            baseUrl
          )
        : '';

      return {
        id: video.id,
        userId: meta.creator?.id || video.userId,
        videoUrl: fullVideoUrl,
        thumbnailUrl: fullThumbnailUrl,
        qualities,
        qualityUrls,
        ...adaptiveMeta,
        preloadHints: nextEntry && nextMeta ? {
          nextVideoId: nextEntry.media.id,
          nextHlsMasterUrl: nextMeta.hlsMasterUrl,
          nextDataSaverUrl: nextMeta.dataSaverUrl,
          nextThumbnailUrl: nextThumb,
          recommendedPreloadBytes: 524288,
        } : undefined,
        title: video.title || video.originalName,
        caption: video.caption || video.tags?.join(' ') || video.originalName,
        hashtags: video.tags || [],
        mentions: video.mentions || [],
        music: video.music || { title: 'Original Sound', artist: meta.creatorName },
        duration: video.duration || 15,
        createdAt: video.createdAt,
        visibility: video.visibility || 'public',
        commentsEnabled: video.commentsEnabled !== false,
        duetEnabled: video.duetEnabled !== false,
        profile: {
          id: meta.creator?.id || video.userId,
          name: meta.creatorName,
          username: meta.creatorUsername,
          avatarUrl: meta.creatorAvatar,
          bio: (meta.creator as any)?.bio || '',
          socialLinks: (meta.creator as any)?.socialLinks || {},
          followersCount: meta.followersCount,
          followingCount: meta.followingCount,
          isVerified: Boolean(meta.creator?.isVerified),
        },
        social: {
          likes: likesCount,
          comments: commentsCount,
          views: viewsCount,
          shares: sharesCount,
          saves: savesCount,
          isLiked,
          isSaved,
          isBookmarked: isSaved,
          isFollowing,
          isFollowingCreator: isFollowing,
        },
        likesCount,
        commentsCount,
        sharesCount,
        savesCount,
        viewsCount,
        isLiked,
        isSaved,
        isBookmarked: isSaved,
        isFollowing: isFollowing,
        recommendation: {
          score: entry.score,
          reason: entry.reason,
          matchedTags: entry.matchedTags,
          isColdStartBoost: entry.isColdStartBoost,
          isDiscoverySlot: entry.isDiscoverySlot,
        },
      };
    });
  }

  // ---------------- GOOGLE ADMOB REVENUE & ADS ENGINE ---------------- //
  getAdMobConfig(): AdMobConfig {
    if (!this.data.admob_config) {
      this.data.admob_config = {
        appId: 'ca-app-pub-3940256099942544~3347511713',
        bannerAdUnitId: 'ca-app-pub-3940256099942544/6300978111',
        interstitialAdUnitId: 'ca-app-pub-3940256099942544/1033173712',
        rewardedAdUnitId: 'ca-app-pub-3940256099942544/5224354917',
        nativeAdUnitId: 'ca-app-pub-3940256099942544/2247696110',
        appOpenAdUnitId: 'ca-app-pub-3940256099942544/9257395921',
        customAdUnits: [],
        isAdMobEnabled: true,
        isMonetizationEnabled: true,
        testMode: true,
        adFrequency: 4,
        reelsAdFrequency: 4,
        isVideoCallingEnabled: true,
        isAudioCallingEnabled: true,
        isVirtualGiftingEnabled: false,
        isBadgesEnabled: false,
        isSubscriptionsEnabled: false,
        isStarsEnabled: false,
        isPremiumGoldEnabled: false,
        isVerificationEnabled: true,
        isLiveStreamingEnabled: false,
        isReferralEnabled: false,
        isCoinStoreEnabled: false,
        isMaintenanceMode: false,
        minWithdrawalAmount: 500,
        earningRatePer1000Views: 10,
        announcementText: 'Welcome to Masti Video App! Earn coins by watching and creating reels.',
        isUploadAllowed: true,
        appVersion: '1.0.0',
        forceUpdate: false,
        updateUrl: 'https://play.google.com/store',
        theme: {
          primaryColor: '#6366f1',
          secondaryColor: '#db2777',
          fontFamily: 'modern',
          borderRadius: 16,
          layoutType: 'reels',
          iconStyle: 'outline',
          isDarkMode: true,
          cameraEngine: 'expo'
        },
        updatedAt: new Date().toISOString()
      };
      this.persist();
    }
    const cfg = this.data.admob_config;
    const freq = Math.max(1, Math.min(100, Math.floor(Number(cfg.adFrequency ?? cfg.reelsAdFrequency ?? 4) || 4)));
    cfg.adFrequency = freq;
    cfg.reelsAdFrequency = freq;
    if (!Array.isArray(cfg.customAdUnits)) {
      cfg.customAdUnits = [];
    }
    if (cfg.appOpenAdUnitId === undefined) {
      cfg.appOpenAdUnitId = 'ca-app-pub-3940256099942544/9257395921';
    }
    return cfg;
  }

  updateAdMobConfig(updates: Partial<AdMobConfig>): AdMobConfig {
    const current = this.getAdMobConfig();
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
      const err: any = new Error('AdMob config payload must be a JSON object.');
      err.statusCode = 400;
      throw err;
    }

    const ALLOWED_ADMOB_KEYS = new Set([
      'appId',
      'bannerAdUnitId',
      'interstitialAdUnitId',
      'rewardedAdUnitId',
      'nativeAdUnitId',
      'appOpenAdUnitId',
      'customAdUnits',
      'isAdMobEnabled',
      'isMonetizationEnabled',
      'testMode',
      'adFrequency',
      'reelsAdFrequency',
      'isVideoCallingEnabled',
      'isAudioCallingEnabled',
      'isVirtualGiftingEnabled',
      'isBadgesEnabled',
      'isSubscriptionsEnabled',
      'isStarsEnabled',
      'isPremiumGoldEnabled',
      'isVerificationEnabled',
      'isLiveStreamingEnabled',
      'isReferralEnabled',
      'isCoinStoreEnabled',
      'isMaintenanceMode',
      'minWithdrawalAmount',
      'earningRatePer1000Views',
      'rewardViewsTarget',
      'rewardAmount',
      'announcementText',
      'isUploadAllowed',
      'appVersion',
      'forceUpdate',
      'updateUrl',
      'theme',
    ]);

    const ALLOWED_THEME_KEYS = new Set([
      'primaryColor',
      'secondaryColor',
      'fontFamily',
      'borderRadius',
      'layoutType',
      'iconStyle',
      'isDarkMode',
      'cameraEngine',
    ]);

    const ALLOWED_CUSTOM_UNIT_KEYS = new Set([
      'id',
      'name',
      'adType',
      'unitId',
      'enabled',
    ]);

    const validationError = (msg: string) => {
      const err: any = new Error(msg);
      err.statusCode = 400;
      return err;
    };

    const incoming = updates as Record<string, any>;
    for (const key of Object.keys(incoming)) {
      if (!Object.hasOwn(incoming, key)) continue;
      if (!ALLOWED_ADMOB_KEYS.has(key)) {
        throw validationError(`Unsupported AdMob configuration setting: "${key}".`);
      }
    }

    const appIdPattern = /^ca-app-pub-\d{16}~\d{10}$/;
    const unitIdPattern = /^ca-app-pub-\d{16}\/\d{10}$/;
    const hexColorPattern = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

    const validateStringField = (key: string, maxLen = 128, pattern?: RegExp): string | undefined => {
      if (incoming[key] === undefined) return undefined;
      if (typeof incoming[key] !== 'string') {
        throw validationError(`${key} must be a string.`);
      }
      const trimmed = incoming[key].trim();
      if (trimmed.length > maxLen) {
        throw validationError(`${key} exceeds maximum length (${maxLen}).`);
      }
      if (pattern && trimmed.length > 0 && !pattern.test(trimmed)) {
        throw validationError(`${key} has an invalid format.`);
      }
      return trimmed;
    };

    const validateBooleanField = (key: string): boolean | undefined => {
      if (incoming[key] === undefined) return undefined;
      if (typeof incoming[key] !== 'boolean') {
        throw validationError(`${key} must be a boolean.`);
      }
      return incoming[key];
    };

    const validateBoundedNumber = (key: string, min: number, max: number, integer = false): number | undefined => {
      if (incoming[key] === undefined) return undefined;
      const raw = incoming[key];
      if (typeof raw !== 'number' && (typeof raw !== 'string' || raw.trim() === '')) {
        throw validationError(`${key} must be a number between ${min} and ${max}.`);
      }
      const num = Number(raw);
      if (!Number.isFinite(num) || num < min || num > max) {
        throw validationError(`${key} must be a number between ${min} and ${max}.`);
      }
      return integer ? Math.floor(num) : num;
    };

    const validatedAppId = validateStringField('appId', 64, appIdPattern);
    const validatedBannerId = validateStringField('bannerAdUnitId', 64, unitIdPattern);
    const validatedInterstitialId = validateStringField('interstitialAdUnitId', 64, unitIdPattern);
    const validatedRewardedId = validateStringField('rewardedAdUnitId', 64, unitIdPattern);
    const validatedNativeId = validateStringField('nativeAdUnitId', 64, unitIdPattern);
    const validatedAppOpenId = validateStringField('appOpenAdUnitId', 64, unitIdPattern);
    const validatedAnnouncement = validateStringField('announcementText', 500);
    const validatedAppVersion = validateStringField('appVersion', 32, /^[0-9]+(\.[0-9]+){0,3}(-[a-zA-Z0-9.-]+)?$/);

    let validatedUpdateUrl: string | undefined;
    if (incoming.updateUrl !== undefined) {
      if (typeof incoming.updateUrl !== 'string') {
        throw validationError('updateUrl must be a string.');
      }
      const trimmedUpdateUrl = incoming.updateUrl.trim();
      if (trimmedUpdateUrl.length > 0) {
        const checkedUrl = validateRemoteMediaUrl(trimmedUpdateUrl);
        if (!checkedUrl.ok || !checkedUrl.url.startsWith('https://')) {
          throw validationError('updateUrl must be a valid public HTTPS URL.');
        }
        validatedUpdateUrl = checkedUrl.url;
      } else {
        validatedUpdateUrl = '';
      }
    }

    const freqInput = incoming.adFrequency ?? incoming.reelsAdFrequency;
    let adFrequency = current.adFrequency || 4;
    if (freqInput !== undefined) {
      if (typeof freqInput !== 'number' && (typeof freqInput !== 'string' || freqInput.trim() === '')) {
        throw validationError('adFrequency must be a number between 1 and 100.');
      }
      const parsedFreq = Number(freqInput);
      if (!Number.isFinite(parsedFreq) || parsedFreq < 1 || parsedFreq > 100) {
        throw validationError('adFrequency must be a number between 1 and 100.');
      }
      adFrequency = Math.floor(parsedFreq);
    }

    const allowedTypes = new Set(['banner', 'interstitial', 'rewarded', 'native', 'app_open']);
    let customAdUnits = Array.isArray(current.customAdUnits) ? current.customAdUnits : [];
    const hasCustomUnitsUpdate = incoming.customAdUnits !== undefined;
    if (hasCustomUnitsUpdate) {
      if (!Array.isArray(incoming.customAdUnits)) {
        throw validationError('customAdUnits must be an array.');
      }
      if (incoming.customAdUnits.length > 50) {
        throw validationError('customAdUnits cannot exceed 50 entries.');
      }
      customAdUnits = incoming.customAdUnits.map((u: any, idx: number) => {
        if (!u || typeof u !== 'object' || Array.isArray(u)) {
          throw validationError(`customAdUnits[${idx}] must be an object.`);
        }
        for (const ck of Object.keys(u)) {
          if (!Object.hasOwn(u, ck)) continue;
          if (!ALLOWED_CUSTOM_UNIT_KEYS.has(ck)) {
            throw validationError(`Unsupported customAdUnits[${idx}] field: "${ck}".`);
          }
        }
        if (typeof u.unitId !== 'string' || !unitIdPattern.test(u.unitId.trim())) {
          throw validationError(`customAdUnits[${idx}].unitId must be a valid AdMob ad unit ID.`);
        }
        const adType = typeof u.adType === 'string' && allowedTypes.has(u.adType) ? u.adType : null;
        if (!adType) {
          throw validationError(`customAdUnits[${idx}].adType is invalid.`);
        }
        if (u.id !== undefined && (typeof u.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(u.id.trim()))) {
          throw validationError(`customAdUnits[${idx}].id must be an alphanumeric identifier.`);
        }
        if (u.name !== undefined && (typeof u.name !== 'string' || !u.name.trim() || u.name.trim().length > 80 || /[<>]/.test(u.name))) {
          throw validationError(`customAdUnits[${idx}].name must be plain text under 80 characters.`);
        }
        if (u.enabled !== undefined && typeof u.enabled !== 'boolean') {
          throw validationError(`customAdUnits[${idx}].enabled must be a boolean.`);
        }
        return {
          id: typeof u.id === 'string' && u.id.trim() ? u.id.trim().slice(0, 64) : `unit_${Date.now()}_${idx}`,
          name: typeof u.name === 'string' && u.name.trim() ? u.name.trim().slice(0, 80) : `Custom Ad Unit ${idx + 1}`,
          adType,
          unitId: u.unitId.trim(),
          enabled: u.enabled !== false,
        };
      });
    }

    let nextTheme = current.theme;
    if (incoming.theme !== undefined) {
      if (!incoming.theme || typeof incoming.theme !== 'object' || Array.isArray(incoming.theme)) {
        throw validationError('theme must be an object.');
      }
      for (const tk of Object.keys(incoming.theme)) {
        if (!Object.hasOwn(incoming.theme, tk)) continue;
        if (!ALLOWED_THEME_KEYS.has(tk)) {
          throw validationError(`Unsupported AdMob theme key: "${tk}".`);
        }
      }
      const t = incoming.theme;
      if (t.primaryColor !== undefined && (typeof t.primaryColor !== 'string' || !hexColorPattern.test(t.primaryColor.trim()))) {
        throw validationError('theme.primaryColor must be a hex color.');
      }
      if (t.secondaryColor !== undefined && (typeof t.secondaryColor !== 'string' || !hexColorPattern.test(t.secondaryColor.trim()))) {
        throw validationError('theme.secondaryColor must be a hex color.');
      }
      if (t.fontFamily !== undefined && !['modern', 'classic', 'rounded'].includes(t.fontFamily)) {
        throw validationError('theme.fontFamily is invalid.');
      }
      if (t.layoutType !== undefined && !['reels', 'grid', 'list'].includes(t.layoutType)) {
        throw validationError('theme.layoutType is invalid.');
      }
      if (t.iconStyle !== undefined && !['outline', 'filled', 'duotone'].includes(t.iconStyle)) {
        throw validationError('theme.iconStyle is invalid.');
      }
      if (t.cameraEngine !== undefined && !['expo', 'vision'].includes(t.cameraEngine)) {
        throw validationError('theme.cameraEngine is invalid.');
      }
      if (t.isDarkMode !== undefined && typeof t.isDarkMode !== 'boolean') {
        throw validationError('theme.isDarkMode must be a boolean.');
      }
      if (t.borderRadius !== undefined) {
        if (typeof t.borderRadius !== 'number') {
          throw validationError('theme.borderRadius must be a number between 0 and 64.');
        }
        const br = Number(t.borderRadius);
        if (!Number.isFinite(br) || br < 0 || br > 64) {
          throw validationError('theme.borderRadius must be between 0 and 64.');
        }
      }
      nextTheme = {
        ...(current.theme || {}),
        ...(t.primaryColor !== undefined ? { primaryColor: t.primaryColor.trim() } : {}),
        ...(t.secondaryColor !== undefined ? { secondaryColor: t.secondaryColor.trim() } : {}),
        ...(t.fontFamily !== undefined ? { fontFamily: t.fontFamily } : {}),
        ...(t.layoutType !== undefined ? { layoutType: t.layoutType } : {}),
        ...(t.iconStyle !== undefined ? { iconStyle: t.iconStyle } : {}),
        ...(t.cameraEngine !== undefined ? { cameraEngine: t.cameraEngine } : {}),
        ...(t.isDarkMode !== undefined ? { isDarkMode: t.isDarkMode } : {}),
        ...(t.borderRadius !== undefined ? { borderRadius: Math.floor(Number(t.borderRadius)) } : {}),
      } as any;
    }

    const firstEnabledUnit = (type: string) =>
      customAdUnits.find((u: any) => u.adType === type && u.enabled)?.unitId || '';

    const boolKeys = [
      'isAdMobEnabled',
      'isMonetizationEnabled',
      'testMode',
      'isVideoCallingEnabled',
      'isAudioCallingEnabled',
      'isVirtualGiftingEnabled',
      'isBadgesEnabled',
      'isSubscriptionsEnabled',
      'isStarsEnabled',
      'isPremiumGoldEnabled',
      'isVerificationEnabled',
      'isLiveStreamingEnabled',
      'isReferralEnabled',
      'isCoinStoreEnabled',
      'isMaintenanceMode',
      'isUploadAllowed',
      'forceUpdate',
    ] as const;

    const validatedBools: Record<string, boolean> = {};
    for (const bk of boolKeys) {
      const bVal = validateBooleanField(bk);
      if (bVal !== undefined) validatedBools[bk] = bVal;
    }

    const minWithdrawalAmount = validateBoundedNumber('minWithdrawalAmount', 0, 1_000_000);
    const earningRatePer1000Views = validateBoundedNumber('earningRatePer1000Views', 0, 100_000);
    const rewardViewsTarget = validateBoundedNumber('rewardViewsTarget', 1, 10_000_000, true);
    const rewardAmount = validateBoundedNumber('rewardAmount', 0, 100_000);

    this.data.admob_config = {
      ...current,
      ...validatedBools,
      ...(minWithdrawalAmount !== undefined ? { minWithdrawalAmount } : {}),
      ...(earningRatePer1000Views !== undefined ? { earningRatePer1000Views } : {}),
      ...(rewardViewsTarget !== undefined ? { rewardViewsTarget } : {}),
      ...(rewardAmount !== undefined ? { rewardAmount } : {}),
      ...(validatedAnnouncement !== undefined ? { announcementText: validatedAnnouncement } : {}),
      ...(validatedAppVersion !== undefined ? { appVersion: validatedAppVersion } : {}),
      ...(validatedUpdateUrl !== undefined ? { updateUrl: validatedUpdateUrl } : {}),
      appId: validatedAppId !== undefined ? validatedAppId : current.appId,
      bannerAdUnitId: hasCustomUnitsUpdate && validatedBannerId === undefined
        ? firstEnabledUnit('banner')
        : (validatedBannerId !== undefined ? validatedBannerId : current.bannerAdUnitId),
      interstitialAdUnitId: hasCustomUnitsUpdate && validatedInterstitialId === undefined
        ? firstEnabledUnit('interstitial')
        : (validatedInterstitialId !== undefined ? validatedInterstitialId : current.interstitialAdUnitId),
      rewardedAdUnitId: hasCustomUnitsUpdate && validatedRewardedId === undefined
        ? firstEnabledUnit('rewarded')
        : (validatedRewardedId !== undefined ? validatedRewardedId : current.rewardedAdUnitId),
      nativeAdUnitId: hasCustomUnitsUpdate && validatedNativeId === undefined
        ? firstEnabledUnit('native')
        : (validatedNativeId !== undefined ? validatedNativeId : current.nativeAdUnitId),
      appOpenAdUnitId: hasCustomUnitsUpdate && validatedAppOpenId === undefined
        ? firstEnabledUnit('app_open')
        : (validatedAppOpenId !== undefined ? validatedAppOpenId : (current.appOpenAdUnitId || '')),
      customAdUnits,
      adFrequency,
      reelsAdFrequency: adFrequency,
      theme: nextTheme,
      updatedAt: new Date().toISOString()
    };
    this.persist();
    return this.data.admob_config;
  }

  // ---------------- FACEBOOK-STYLE CREATOR CHALLENGE & EXTRA BONUS ENGINE ---------------- //
  isMediaOriginalVideo(media: MediaFile): boolean {
    if (!media || media.mediaType !== 'video') return false;
    if (media.visibility === 'private') return false;
    if (media.isOriginal === false) return false;
    if ((media as any).isRepost === true || Boolean((media as any).repostedFromId)) return false;
    if (String(media.storedName || '').startsWith('external_')) return false;
    const blockedTags = new Set(['url_import', 'repost', 'duet_copy', 'copied']);
    if (Array.isArray(media.tags) && media.tags.some(t => blockedTags.has(String(t || '').toLowerCase()))) {
      return false;
    }
    return true;
  }

  private parseChallengeSchedule(input: {
    startDate?: string;
    startTime?: string;
    expiryDate?: string;
    expiryTime?: string;
    startsAt?: string;
    expiresAt?: string;
  }): {
    startDate: string;
    startTime: string;
    expiryDate: string;
    expiryTime: string;
    startsAt: string;
    expiresAt: string;
  } {
    const resolveTimestamp = (isoStr?: string, dateStr?: string, timeStr?: string, label = 'date/time'): { ms: number; iso: string; date: string; time: string } => {
      let dt: Date | null = null;
      if (isoStr && String(isoStr).trim()) {
        const parsed = new Date(String(isoStr).trim());
        if (!Number.isNaN(parsed.getTime())) dt = parsed;
      }
      if (!dt && dateStr && String(dateStr).trim()) {
        const cleanDate = String(dateStr).trim();
        const cleanTime = (timeStr && /^\d{2}:\d{2}(:\d{2})?$/.test(String(timeStr).trim()))
          ? String(timeStr).trim()
          : '00:00';
        const timeWithSec = cleanTime.length === 5 ? `${cleanTime}:00` : cleanTime;
        // Default to IST (+05:30) when only date + time strings are supplied without explicit timezone
        const parsed = new Date(`${cleanDate}T${timeWithSec}+05:30`);
        if (!Number.isNaN(parsed.getTime())) dt = parsed;
      }
      if (!dt || Number.isNaN(dt.getTime())) {
        throw new Error(`Valid ${label} is required.`);
      }
      const iso = dt.toISOString();
      const istFormatted = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).formatToParts(dt);
      const part = (t: string) => istFormatted.find(p => p.type === t)?.value || '00';
      const derivedDate = (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim()))
        ? dateStr.trim()
        : `${part('year')}-${part('month')}-${part('day')}`;
      const derivedTime = (timeStr && /^\d{2}:\d{2}/.test(timeStr.trim()))
        ? timeStr.trim().slice(0, 5)
        : `${part('hour')}:${part('minute')}`;
      return { ms: dt.getTime(), iso, date: derivedDate, time: derivedTime };
    };

    const start = resolveTimestamp(input.startsAt, input.startDate, input.startTime, 'Challenge Start Date & Time');
    const expiry = resolveTimestamp(input.expiresAt, input.expiryDate, input.expiryTime, 'Challenge Expiry Date & Time');
    if (expiry.ms <= start.ms) {
      throw new Error('Challenge Expiry Date & Time must be after Challenge Start Date & Time.');
    }

    return {
      startDate: start.date,
      startTime: start.time,
      expiryDate: expiry.date,
      expiryTime: expiry.time,
      startsAt: start.iso,
      expiresAt: expiry.iso,
    };
  }

  syncExpiredChallenges(nowMs: number = Date.now()): boolean {
    if (!Array.isArray(this.data.creator_challenges)) {
      this.data.creator_challenges = [];
      return false;
    }
    let changed = false;
    const nowIso = new Date(nowMs).toISOString();
    for (const ch of this.data.creator_challenges) {
      const expMs = Date.parse(ch.expiresAt);
      if (
        Number.isFinite(expMs) &&
        nowMs > expMs &&
        (ch.status === 'active' || ch.status === 'paused')
      ) {
        ch.status = 'expired';
        ch.updatedAt = nowIso;
        changed = true;
      }
    }
    if (changed) {
      this.persist();
    }
    return changed;
  }

  private getTargetedUsersForChallenge(challenge: CreatorChallenge): User[] {
    if (challenge.targetMode === 'single' && challenge.targetUserId) {
      const found = this.findUserByIdentifier(challenge.targetUserId);
      if (
        found &&
        found.role !== 'admin' &&
        !(challenge.createdBy && this.isSelfTarget({ id: challenge.createdBy }, found))
      ) {
        return [found];
      }
      return [];
    }
    // Only non-admin users with Monetization ENABLED receive All-Users Creator Challenges & Bonuses
    return this.data.users.filter(
      u =>
        u.role !== 'admin' &&
        this.isUserMonetized(u) &&
        !(challenge.createdBy && this.isSelfTarget({ id: challenge.createdBy }, u))
    );
  }

  private isChallengeTargetingUser(challenge: CreatorChallenge, userId: string): boolean {
    const user = this.findUserByIdentifier(userId);
    if (user?.role === 'admin') return false;
    if (challenge.createdBy && this.isSelfTarget({ id: challenge.createdBy }, user || userId)) {
      return false;
    }
    if (challenge.targetMode === 'all') {
      return Boolean(user && user.role !== 'admin' && this.isUserMonetized(user));
    }
    if (!challenge.targetUserId) return false;
    const aliases = this.getUserAliasIds(user, userId);
    const targetCanonical = this.resolveCanonicalUserId(challenge.targetUserId);
    return (
      aliases.has(String(challenge.targetUserId).toLowerCase()) ||
      aliases.has(targetCanonical.toLowerCase())
    );
  }

  private syncActiveChallengesForUserOnboarding(user: User, adminActorId: string = 'masti_admin') {
    if (!this.isUserMonetized(user)) return;
    this.syncExpiredChallenges();
    for (const challenge of this.data.creator_challenges || []) {
      if (challenge.status !== 'active') continue;
      if (!this.isChallengeTargetingUser(challenge, user.id)) continue;
      const alreadyNotifiedKey = `challenge_notify_${challenge.id}_activated`;
      const dup = this.data.notifications.some(
        n => n.userId === user.id && n.mediaId === alreadyNotifiedKey
      );
      if (!dup) {
        this.createNotification({
          userId: user.id,
          actorId: adminActorId || 'masti_challenge_bot',
          actorName: 'Masti Creator Challenges',
          type: 'monetization',
          title: `🎯 New Creator Challenge: ${challenge.challengeName}`,
          message: `Upload ${challenge.originalVideosTarget} original video(s) with ${challenge.viewsPerVideoTarget}+ views each & ${challenge.totalViewsTarget}+ total views before ${challenge.expiryDate} ${challenge.expiryTime} to earn ₹${challenge.bonusAmount.toFixed(2)} Extra Bonus!`,
          mediaId: alreadyNotifiedKey,
        });
      }
      this.evaluateChallengeForUser(challenge.id, user.id);
    }
  }

  private notifyChallengeUsers(challenge: CreatorChallenge, eventType: 'activated' | 'updated' | 'paused' | 'cancelled', adminActorId: string) {
    const targets = this.getTargetedUsersForChallenge(challenge).filter(u => this.isUserMonetized(u));
    if (targets.length === 0) return;

    const alreadyNotifiedKey = `challenge_notify_${challenge.id}_${eventType}`;
    for (const u of targets) {
      // Prevent duplicate activation spam to the same user for the same challenge
      if (eventType === 'activated') {
        const dup = this.data.notifications.some(
          n => n.userId === u.id && n.mediaId === alreadyNotifiedKey
        );
        if (dup) continue;
      }

      let title = `🎯 New Creator Challenge: ${challenge.challengeName}`;
      let message = `Upload ${challenge.originalVideosTarget} original video(s) with ${challenge.viewsPerVideoTarget}+ views each & ${challenge.totalViewsTarget}+ total views before ${challenge.expiryDate} ${challenge.expiryTime} to earn ₹${challenge.bonusAmount.toFixed(2)} Extra Bonus!`;

      if (eventType === 'paused') {
        title = `⏸️ Challenge Paused: ${challenge.challengeName}`;
        message = `Admin paused "${challenge.challengeName}". Progress tracking is temporarily paused.`;
      } else if (eventType === 'cancelled') {
        title = `❌ Challenge Cancelled: ${challenge.challengeName}`;
        message = `Creator challenge "${challenge.challengeName}" has been cancelled by Admin.`;
      }

      this.createNotification({
        userId: u.id,
        actorId: adminActorId || 'masti_challenge_bot',
        actorName: 'Masti Creator Challenges',
        type: 'monetization',
        title,
        message,
        mediaId: eventType === 'activated' ? alreadyNotifiedKey : undefined,
      });
    }
  }

  createChallenge(input: any, adminActorId: string = 'usr_rajkali_owner'): CreatorChallenge {
    this.syncExpiredChallenges();

    const challengeName = String(input?.challengeName ?? input?.name ?? '').trim();
    if (challengeName.length < 2) {
      throw new Error('Challenge Name kam se kam 2 characters ka hona chahiye.');
    }

    const rawMode = String(input?.targetMode || (input?.targetUserId ? 'single' : 'all')).toLowerCase();
    const targetMode: ChallengeTargetMode = rawMode === 'single' ? 'single' : 'all';

    let targetUserId: string | undefined;
    let targetUserName: string | undefined;
    if (targetMode === 'single') {
      const rawUid = String(input?.targetUserId ?? input?.userId ?? '').trim();
      if (!rawUid) {
        throw new Error('Single user challenge ke liye User ID select karein.');
      }
      if (adminActorId && this.isSelfTarget({ id: adminActorId }, rawUid)) {
        const err: any = new Error(SELF_TARGET_ADMIN_ERROR);
        err.statusCode = 403;
        throw err;
      }
      const targetUser = this.findUserByIdentifier(rawUid);
      if (!targetUser) {
        throw new Error(`User ID "${rawUid}" database mein nahi mila.`);
      }
      if (targetUser.role === 'admin' || (adminActorId && this.isSelfTarget({ id: adminActorId }, targetUser))) {
        const err: any = new Error(SELF_TARGET_ADMIN_ERROR);
        err.statusCode = 403;
        throw err;
      }
      targetUserId = targetUser.id;
      targetUserName = targetUser.name;
    }

    const originalVideosTarget = Math.floor(Number(input?.originalVideosTarget ?? 1));
    const viewsPerVideoTarget = Math.floor(Number(input?.viewsPerVideoTarget ?? 0));
    const totalViewsTarget = Math.floor(Number(input?.totalViewsTarget ?? 0));
    const bonusAmount = Number(Number(input?.bonusAmount ?? 0).toFixed(2));

    if (!Number.isFinite(originalVideosTarget) || originalVideosTarget < 1) {
      throw new Error('Original Videos Upload Target kam se kam 1 hona chahiye.');
    }
    if (!Number.isFinite(viewsPerVideoTarget) || viewsPerVideoTarget < 0) {
      throw new Error('Views Per Video Target 0 ya usse zyada hona chahiye.');
    }
    if (!Number.isFinite(totalViewsTarget) || totalViewsTarget < 0) {
      throw new Error('Total Views Target 0 ya usse zyada hona chahiye.');
    }
    if (!Number.isFinite(bonusAmount) || bonusAmount <= 0) {
      throw new Error('Extra Bonus Amount (₹) 0 se zyada hona chahiye.');
    }

    const schedule = this.parseChallengeSchedule(input || {});
    const allowedStatuses = new Set<ChallengeStatus>(['draft', 'active', 'paused', 'completed', 'cancelled', 'expired']);
    const rawStatus = String(input?.status || 'active').toLowerCase() as ChallengeStatus;
    const status: ChallengeStatus = allowedStatuses.has(rawStatus) ? rawStatus : 'active';

    if (status === 'active' && Date.parse(schedule.expiresAt) < Date.now()) {
      throw new Error('Active challenge ki Expiry Date & Time future mein honi chahiye.');
    }

    const nowIso = new Date().toISOString();
    const challenge: CreatorChallenge = {
      id: 'chg_' + uuidv4().slice(0, 10),
      challengeName,
      targetMode,
      ...(targetUserId ? { targetUserId, targetUserName } : {}),
      originalVideosTarget,
      viewsPerVideoTarget,
      totalViewsTarget,
      ...schedule,
      bonusAmount,
      status,
      createdBy: adminActorId || 'usr_rajkali_owner',
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    if (!Array.isArray(this.data.creator_challenges)) {
      this.data.creator_challenges = [];
    }
    this.data.creator_challenges.unshift(challenge);

    if (challenge.status === 'active') {
      this.notifyChallengeUsers(challenge, 'activated', adminActorId);
      for (const u of this.getTargetedUsersForChallenge(challenge)) {
        this.evaluateChallengeForUser(challenge.id, u.id);
      }
    }

    this.persist();
    return challenge;
  }

  updateChallenge(id: string, input: any, adminActorId: string = 'usr_rajkali_owner'): CreatorChallenge {
    this.syncExpiredChallenges();
    const idx = (this.data.creator_challenges || []).findIndex(c => c.id === id);
    if (idx === -1) {
      throw new Error('Challenge nahi mila.');
    }
    const existing = this.data.creator_challenges[idx];
    const prevStatus = existing.status;

    const challengeName = input?.challengeName !== undefined
      ? String(input.challengeName).trim()
      : existing.challengeName;
    if (challengeName.length < 2) {
      throw new Error('Challenge Name kam se kam 2 characters ka hona chahiye.');
    }

    const rawMode = input?.targetMode !== undefined ? String(input.targetMode).toLowerCase() : existing.targetMode;
    const targetMode: ChallengeTargetMode = rawMode === 'single' ? 'single' : 'all';

    let targetUserId = existing.targetUserId;
    let targetUserName = existing.targetUserName;
    if (targetMode === 'all') {
      targetUserId = undefined;
      targetUserName = undefined;
    } else if (input?.targetUserId !== undefined || input?.userId !== undefined) {
      const rawUid = String(input?.targetUserId ?? input?.userId ?? '').trim();
      if (adminActorId && this.isSelfTarget({ id: adminActorId }, rawUid)) {
        const err: any = new Error(SELF_TARGET_ADMIN_ERROR);
        err.statusCode = 403;
        throw err;
      }
      const targetUser = this.findUserByIdentifier(rawUid);
      if (!targetUser) {
        throw new Error(`User ID "${rawUid}" database mein nahi mila.`);
      }
      if (targetUser.role === 'admin' || (adminActorId && this.isSelfTarget({ id: adminActorId }, targetUser))) {
        const err: any = new Error(SELF_TARGET_ADMIN_ERROR);
        err.statusCode = 403;
        throw err;
      }
      targetUserId = targetUser.id;
      targetUserName = targetUser.name;
    } else if (!targetUserId) {
      throw new Error('Single user challenge ke liye User ID select karein.');
    } else {
      const existingTarget = this.findUserByIdentifier(targetUserId);
      if (
        (existingTarget && existingTarget.role === 'admin') ||
        (adminActorId && this.isSelfTarget({ id: adminActorId }, existingTarget || targetUserId))
      ) {
        const err: any = new Error(SELF_TARGET_ADMIN_ERROR);
        err.statusCode = 403;
        throw err;
      }
    }

    const originalVideosTarget = input?.originalVideosTarget !== undefined
      ? Math.floor(Number(input.originalVideosTarget))
      : existing.originalVideosTarget;
    const viewsPerVideoTarget = input?.viewsPerVideoTarget !== undefined
      ? Math.floor(Number(input.viewsPerVideoTarget))
      : existing.viewsPerVideoTarget;
    const totalViewsTarget = input?.totalViewsTarget !== undefined
      ? Math.floor(Number(input.totalViewsTarget))
      : existing.totalViewsTarget;
    const bonusAmount = input?.bonusAmount !== undefined
      ? Number(Number(input.bonusAmount).toFixed(2))
      : existing.bonusAmount;

    if (!Number.isFinite(originalVideosTarget) || originalVideosTarget < 1) {
      throw new Error('Original Videos Upload Target kam se kam 1 hona chahiye.');
    }
    if (!Number.isFinite(viewsPerVideoTarget) || viewsPerVideoTarget < 0) {
      throw new Error('Views Per Video Target 0 ya usse zyada hona chahiye.');
    }
    if (!Number.isFinite(totalViewsTarget) || totalViewsTarget < 0) {
      throw new Error('Total Views Target 0 ya usse zyada hona chahiye.');
    }
    if (!Number.isFinite(bonusAmount) || bonusAmount <= 0) {
      throw new Error('Extra Bonus Amount (₹) 0 se zyada hona chahiye.');
    }

    const scheduleChanged =
      input?.startDate !== undefined ||
      input?.startTime !== undefined ||
      input?.expiryDate !== undefined ||
      input?.expiryTime !== undefined ||
      input?.startsAt !== undefined ||
      input?.expiresAt !== undefined;

    const schedule = scheduleChanged
      ? this.parseChallengeSchedule({
          startDate: input?.startDate ?? existing.startDate,
          startTime: input?.startTime ?? existing.startTime,
          expiryDate: input?.expiryDate ?? existing.expiryDate,
          expiryTime: input?.expiryTime ?? existing.expiryTime,
          startsAt: input?.startsAt,
          expiresAt: input?.expiresAt,
        })
      : {
          startDate: existing.startDate,
          startTime: existing.startTime,
          expiryDate: existing.expiryDate,
          expiryTime: existing.expiryTime,
          startsAt: existing.startsAt,
          expiresAt: existing.expiresAt,
        };

    const allowedStatuses = new Set<ChallengeStatus>(['draft', 'active', 'paused', 'completed', 'cancelled', 'expired']);
    const nextStatus = input?.status && allowedStatuses.has(String(input.status).toLowerCase() as ChallengeStatus)
      ? (String(input.status).toLowerCase() as ChallengeStatus)
      : existing.status;

    if (nextStatus === 'active' && Date.parse(schedule.expiresAt) < Date.now()) {
      throw new Error('Active challenge ki Expiry Date & Time future mein honi chahiye.');
    }

    const updated: CreatorChallenge = {
      ...existing,
      challengeName,
      targetMode,
      targetUserId,
      targetUserName,
      originalVideosTarget,
      viewsPerVideoTarget,
      totalViewsTarget,
      ...schedule,
      bonusAmount,
      status: nextStatus,
      updatedAt: new Date().toISOString(),
    };

    this.data.creator_challenges[idx] = updated;

    if (updated.status === 'active') {
      if (prevStatus === 'draft') {
        this.notifyChallengeUsers(updated, 'activated', adminActorId);
      }
      for (const u of this.getTargetedUsersForChallenge(updated)) {
        this.evaluateChallengeForUser(updated.id, u.id);
      }
    } else if (updated.status === 'paused' && prevStatus === 'active') {
      this.notifyChallengeUsers(updated, 'paused', adminActorId);
    } else if (updated.status === 'cancelled' && prevStatus !== 'cancelled') {
      this.notifyChallengeUsers(updated, 'cancelled', adminActorId);
    }

    this.persist();
    return updated;
  }

  updateChallengeStatus(id: string, status: ChallengeStatus, adminActorId: string = 'usr_rajkali_owner'): CreatorChallenge {
    return this.updateChallenge(id, { status }, adminActorId);
  }

  private computeLiveChallengeMetricsForUser(challenge: CreatorChallenge, userId: string): {
    canonicalUserId: string;
    user?: User;
    originalVideosCount: number;
    qualifyingVideosCount: number;
    totalValidViews: number;
    isEligible: boolean;
    videoBreakdown: ChallengeVideoProgress[];
  } {
    const user = this.findUserByIdentifier(userId);
    const canonicalUserId = user?.id || this.resolveCanonicalUserId(userId);
    if (user?.role === 'admin' || (challenge.createdBy && this.isSelfTarget({ id: challenge.createdBy }, user || canonicalUserId))) {
      return {
        canonicalUserId,
        user,
        originalVideosCount: 0,
        qualifyingVideosCount: 0,
        totalValidViews: 0,
        isEligible: false,
        videoBreakdown: [],
      };
    }

    const aliases = this.getUserAliasIds(user, canonicalUserId);
    if (user?.email) aliases.add(user.email.toLowerCase());
    const startsAtMs = Date.parse(challenge.startsAt);
    const expiresAtMs = Date.parse(challenge.expiresAt);

    // 1. Only original videos uploaded by this creator strictly inside [startsAt, expiresAt]
    const qualifyingUploads = this.data.media_files.filter(m => {
      if (!this.isMediaOriginalVideo(m)) return false;
      const matchesOwner =
        aliases.has(String(m.userId || '').toLowerCase()) ||
        (user?.email && m.userEmail?.toLowerCase() === user.email.toLowerCase());
      if (!matchesOwner) return false;
      const createdMs = Date.parse(m.createdAt);
      return Number.isFinite(createdMs) && createdMs >= startsAtMs && createdMs <= expiresAtMs;
    });

    const uploadIds = new Set(qualifyingUploads.map(m => m.id));
    const dedupeWindowMs = 24 * 60 * 60 * 1000;
    const candidateEvents = (this.data.challenge_view_events || [])
      .filter(ev => {
        if (!uploadIds.has(ev.mediaId) || ev.isOriginal === false) return false;
        const evMs = Date.parse(ev.viewedAt);
        if (!Number.isFinite(evMs) || evMs < startsAtMs || evMs > expiresAtMs) return false;
        const rawEvViewer = String(ev.viewerId || '').trim();
        if (!rawEvViewer || rawEvViewer === 'usr_anonymous' || rawEvViewer === 'anonymous') {
          return false;
        }
        const evViewerUser = this.findUserByIdentifier(rawEvViewer);
        if (!evViewerUser || !this.isVerifiedAccount(evViewerUser)) {
          return false;
        }
        const evViewerCanonical = evViewerUser.id;
        const evViewerAliases = this.getUserAliasIds(evViewerUser, rawEvViewer);
        // Reject creator self-views (direct or via aliases/emails)
        if (aliases.has(evViewerCanonical.toLowerCase()) || Array.from(evViewerAliases).some(a => aliases.has(a))) {
          return false;
        }
        return true;
      })
      .sort((a, b) => Date.parse(a.viewedAt) - Date.parse(b.viewedAt));

    const viewCountsByMedia = new Map<string, number>();
    const lastAcceptedViewByPair = new Map<string, number>();
    for (const ev of candidateEvents) {
      const evMs = Date.parse(ev.viewedAt);
      const rawEvViewer = String(ev.viewerId || '').trim();
      const evViewerUser = this.findUserByIdentifier(rawEvViewer);
      const evViewerCanonical = (evViewerUser?.id || this.resolveCanonicalUserId(rawEvViewer)).toLowerCase();
      const pairKey = `${ev.mediaId}::${evViewerCanonical}`;
      const prevMs = lastAcceptedViewByPair.get(pairKey);
      if (prevMs !== undefined && evMs - prevMs < dedupeWindowMs) {
        continue;
      }
      lastAcceptedViewByPair.set(pairKey, evMs);
      viewCountsByMedia.set(ev.mediaId, (viewCountsByMedia.get(ev.mediaId) || 0) + 1);
    }

    const videoBreakdown: ChallengeVideoProgress[] = qualifyingUploads.map(m => {
      const validViews = viewCountsByMedia.get(m.id) || 0;
      return {
        mediaId: m.id,
        title: m.title || m.originalName || 'Original Video',
        thumbnailUrl: m.thumbnailUrl || m.posterUrl,
        uploadedAt: m.createdAt,
        validViews,
        requiredViews: challenge.viewsPerVideoTarget,
        meetsViewsTarget: validViews >= challenge.viewsPerVideoTarget,
      };
    });

    const originalVideosCount = videoBreakdown.length;
    const qualifyingVideosCount = videoBreakdown.filter(v => v.meetsViewsTarget).length;
    const totalValidViews = videoBreakdown.reduce((sum, v) => sum + v.validViews, 0);
    const isEligible =
      originalVideosCount >= challenge.originalVideosTarget &&
      qualifyingVideosCount >= challenge.originalVideosTarget &&
      totalValidViews >= challenge.totalViewsTarget;

    return {
      canonicalUserId,
      user,
      originalVideosCount,
      qualifyingVideosCount,
      totalValidViews,
      isEligible,
      videoBreakdown,
    };
  }

  private creditChallengeBonusOnce(
    challenge: CreatorChallenge,
    userId: string,
    progress: CreatorChallengeProgress
  ): { credited: boolean; transaction?: WalletTransaction } {
    if (!Array.isArray(this.data.wallet_transactions)) {
      this.data.wallet_transactions = [];
    }
    const user = this.findUserByIdentifier(userId);
    if (
      !user ||
      user.role === 'admin' ||
      (challenge.createdBy && this.isSelfTarget({ id: challenge.createdBy }, user)) ||
      !this.isUserMonetized(user)
    ) {
      return { credited: false };
    }
    const canonicalUserId = user.id;

    // Unique constraint guard: one bonus credit per (challengeId, userId)
    const alreadyInLedger = this.data.wallet_transactions.find(
      tx =>
        tx.userId === canonicalUserId &&
        tx.referenceType === 'creator_challenge' &&
        tx.referenceId === challenge.id
    );
    if (progress.bonusCredited || alreadyInLedger) {
      progress.bonusCredited = true;
      if (alreadyInLedger) {
        progress.walletTransactionId = alreadyInLedger.id;
        progress.creditedAmount = alreadyInLedger.amount;
        progress.creditedAt = progress.creditedAt || alreadyInLedger.createdAt;
      }
      return { credited: false, transaction: alreadyInLedger };
    }

    const nowIso = new Date().toISOString();
    const tx: WalletTransaction = {
      id: 'wtx_' + uuidv4().slice(0, 10),
      userId: canonicalUserId,
      title: 'Creator Challenge Bonus',
      description: `${challenge.challengeName} completed (+₹${challenge.bonusAmount.toFixed(2)})`,
      transactionType: 'creator_challenge_bonus',
      direction: 'credit',
      amount: Number(challenge.bonusAmount.toFixed(2)),
      currency: 'INR',
      referenceType: 'creator_challenge',
      referenceId: challenge.id,
      challengeId: challenge.id,
      challengeName: challenge.challengeName,
      status: 'completed',
      createdAt: nowIso,
    };
    this.data.wallet_transactions.unshift(tx);

    if (user) {
      const before = this.getMonetizationData(canonicalUserId);
      const settings = { ...((user as any).monetizationSettings || {}) };
      const baseTotal =
        settings.totalEarnings !== undefined && settings.totalEarnings !== null
          ? Number(settings.totalEarnings)
          : Number(before.totalEarnings || 0);
      const baseWallet =
        settings.walletBalance !== undefined && settings.walletBalance !== null
          ? Number(settings.walletBalance)
          : Number(before.walletBalance || 0);

      settings.totalEarnings = Number((baseTotal + tx.amount).toFixed(2));
      settings.walletBalance = Number((baseWallet + tx.amount).toFixed(2));
      (user as any).monetizationSettings = settings;
      user.updatedAt = nowIso;
    }

    progress.bonusCredited = true;
    progress.creditedAmount = tx.amount;
    progress.creditedAt = nowIso;
    progress.walletTransactionId = tx.id;
    progress.updatedAt = nowIso;

    // Single-target challenge transitions to Completed once its creator earns the bonus
    if (challenge.targetMode === 'single' && challenge.status === 'active') {
      challenge.status = 'completed';
      challenge.updatedAt = nowIso;
    }

    this.createNotification({
      userId: canonicalUserId,
      actorId: 'masti_challenge_bot',
      actorName: 'Masti Creator Challenges',
      type: 'monetization',
      title: '🏆 Creator Challenge Bonus Credited!',
      message: `Congratulations! "${challenge.challengeName}" complete ho gaya hai aur ₹${tx.amount.toFixed(2)} Extra Bonus aapke Masti Video Wallet mein credit kar diya gaya hai.`,
    });

    this.persist();
    return { credited: true, transaction: tx };
  }

  evaluateChallengeForUser(
    challengeId: string,
    userId: string,
    nowMs: number = Date.now()
  ): { challenge: CreatorChallenge; progress: CreatorChallengeProgress; newlyCredited: boolean; transaction?: WalletTransaction } {
    this.syncExpiredChallenges(nowMs);
    const challenge = (this.data.creator_challenges || []).find(c => c.id === challengeId);
    if (!challenge) {
      throw new Error('Challenge not found.');
    }

    const user = this.findUserByIdentifier(userId);
    const canonicalUserId = user?.id || this.resolveCanonicalUserId(userId);

    if (!this.isChallengeTargetingUser(challenge, canonicalUserId)) {
      throw new Error('Yeh challenge is user ke liye assigned nahi hai.');
    }

    if (!Array.isArray(this.data.creator_challenge_progress)) {
      this.data.creator_challenge_progress = [];
    }

    let progress = this.data.creator_challenge_progress.find(
      p => p.challengeId === challenge.id && p.userId === canonicalUserId
    );

    const startsAtMs = Date.parse(challenge.startsAt);
    const expiresAtMs = Date.parse(challenge.expiresAt);
    const inActiveWindow =
      challenge.status === 'active' &&
      Number.isFinite(startsAtMs) &&
      Number.isFinite(expiresAtMs) &&
      nowMs >= startsAtMs &&
      nowMs <= expiresAtMs;

    // Frozen if draft / paused / cancelled / expired / completed or outside window
    if (!inActiveWindow) {
      if (!progress) {
        progress = {
          id: 'cpg_' + uuidv4().slice(0, 10),
          challengeId: challenge.id,
          userId: canonicalUserId,
          userName: user?.name || 'Masti Creator',
          userEmail: user?.email,
          userAvatar: (user as any)?.avatarUrl,
          originalVideosCount: 0,
          qualifyingVideosCount: 0,
          totalValidViews: 0,
          isEligible: false,
          bonusCredited: false,
          creditedAmount: 0,
          videoBreakdown: [],
          updatedAt: new Date(nowMs).toISOString(),
        };
      }
      return { challenge, progress, newlyCredited: false };
    }

    const computed = this.computeLiveChallengeMetricsForUser(challenge, canonicalUserId);
    const nowIso = new Date(nowMs).toISOString();

    if (!progress) {
      progress = {
        id: 'cpg_' + uuidv4().slice(0, 10),
        challengeId: challenge.id,
        userId: canonicalUserId,
        userName: user?.name || 'Masti Creator',
        userEmail: user?.email,
        userAvatar: (user as any)?.avatarUrl,
        originalVideosCount: computed.originalVideosCount,
        qualifyingVideosCount: computed.qualifyingVideosCount,
        totalValidViews: computed.totalValidViews,
        isEligible: computed.isEligible,
        bonusCredited: false,
        creditedAmount: 0,
        videoBreakdown: computed.videoBreakdown,
        updatedAt: nowIso,
      };
      this.data.creator_challenge_progress.push(progress);
    } else {
      progress.userName = user?.name || progress.userName;
      progress.userEmail = user?.email || progress.userEmail;
      progress.userAvatar = (user as any)?.avatarUrl || progress.userAvatar;
      progress.originalVideosCount = computed.originalVideosCount;
      progress.qualifyingVideosCount = computed.qualifyingVideosCount;
      progress.totalValidViews = computed.totalValidViews;
      progress.isEligible = computed.isEligible || progress.bonusCredited;
      progress.videoBreakdown = computed.videoBreakdown;
      progress.updatedAt = nowIso;
    }

    let newlyCredited = false;
    let transaction: WalletTransaction | undefined;
    if (computed.isEligible && !progress.bonusCredited) {
      const creditResult = this.creditChallengeBonusOnce(challenge, canonicalUserId, progress);
      newlyCredited = creditResult.credited;
      transaction = creditResult.transaction;
    }

    this.persist();
    return { challenge, progress, newlyCredited, transaction };
  }

  evaluateActiveChallengesForUser(userId: string, nowMs: number = Date.now()): Array<{ challengeId: string; newlyCredited: boolean }> {
    this.syncExpiredChallenges(nowMs);
    const results: Array<{ challengeId: string; newlyCredited: boolean }> = [];
    for (const ch of this.data.creator_challenges || []) {
      if (ch.status !== 'active') continue;
      if (!this.isChallengeTargetingUser(ch, userId)) continue;
      const res = this.evaluateChallengeForUser(ch.id, userId, nowMs);
      results.push({ challengeId: ch.id, newlyCredited: res.newlyCredited });
    }
    return results;
  }

  getChallengesForUser(userIdOrEmail: string, nowMs: number = Date.now()) {
    this.syncExpiredChallenges(nowMs);
    const user = this.findUserByIdentifier(userIdOrEmail);
    if (!user || !this.isUserMonetized(user)) {
      return [];
    }
    const canonicalUserId = user.id;

    const visible = (this.data.creator_challenges || []).filter(ch => {
      if (ch.status === 'draft') return false;
      return this.isChallengeTargetingUser(ch, canonicalUserId);
    });

    return visible.map(ch => {
      const evaluated = this.evaluateChallengeForUser(ch.id, canonicalUserId, nowMs);
      const prog = evaluated.progress;
      return {
        challenge: ch,
        id: ch.id,
        challengeName: ch.challengeName,
        targetMode: ch.targetMode,
        targetUserId: ch.targetUserId,
        originalVideosTarget: ch.originalVideosTarget,
        viewsPerVideoTarget: ch.viewsPerVideoTarget,
        totalViewsTarget: ch.totalViewsTarget,
        startDate: ch.startDate,
        startTime: ch.startTime,
        expiryDate: ch.expiryDate,
        expiryTime: ch.expiryTime,
        startsAt: ch.startsAt,
        expiresAt: ch.expiresAt,
        bonusAmount: ch.bonusAmount,
        status: ch.status,
        progress: {
          originalVideosCount: prog.originalVideosCount,
          qualifyingVideosCount: prog.qualifyingVideosCount,
          totalValidViews: prog.totalValidViews,
          originalVideosRemaining: Math.max(0, ch.originalVideosTarget - prog.originalVideosCount),
          qualifyingVideosRemaining: Math.max(0, ch.originalVideosTarget - prog.qualifyingVideosCount),
          totalViewsRemaining: Math.max(0, ch.totalViewsTarget - prog.totalValidViews),
          isEligible: prog.isEligible,
          bonusCredited: prog.bonusCredited,
          creditedAmount: prog.creditedAmount,
          creditedAt: prog.creditedAt,
          walletTransactionId: prog.walletTransactionId,
          videoBreakdown: prog.videoBreakdown,
        },
      };
    });
  }

  getChallengeUserProgressList(challengeId: string, nowMs: number = Date.now()): {
    challenge: CreatorChallenge;
    userProgress: CreatorChallengeProgress[];
  } {
    this.syncExpiredChallenges(nowMs);
    const challenge = (this.data.creator_challenges || []).find(c => c.id === challengeId);
    if (!challenge) {
      throw new Error('Challenge not found.');
    }

    const targets = this.getTargetedUsersForChallenge(challenge);
    const storedForChallenge = (this.data.creator_challenge_progress || []).filter(
      p => p.challengeId === challenge.id
    );
    const seenIds = new Set<string>();
    const list: CreatorChallengeProgress[] = [];

    for (const u of targets) {
      seenIds.add(u.id);
      const res = this.evaluateChallengeForUser(challenge.id, u.id, nowMs);
      list.push({
        ...res.progress,
        userName: u.name,
        userEmail: u.email,
        userAvatar: (u as any).avatarUrl,
      });
    }

    for (const sp of storedForChallenge) {
      if (!seenIds.has(sp.userId)) {
        const u = this.findUserByIdentifier(sp.userId);
        list.push({
          ...sp,
          userName: u?.name || sp.userName || 'Creator',
          userEmail: u?.email || sp.userEmail,
          userAvatar: (u as any)?.avatarUrl || sp.userAvatar,
        });
      }
    }

    list.sort((a, b) => {
      if (a.bonusCredited !== b.bonusCredited) return a.bonusCredited ? -1 : 1;
      if (a.qualifyingVideosCount !== b.qualifyingVideosCount) {
        return b.qualifyingVideosCount - a.qualifyingVideosCount;
      }
      return b.totalValidViews - a.totalValidViews;
    });

    return { challenge, userProgress: list };
  }

  getAdminChallengesOverview(nowMs: number = Date.now()) {
    this.syncExpiredChallenges(nowMs);
    return (this.data.creator_challenges || []).map(ch => {
      const { userProgress } = this.getChallengeUserProgressList(ch.id, nowMs);
      const completedUsersCount = userProgress.filter(p => p.bonusCredited).length;
      const totalBonusPaid = Number(
        userProgress.reduce((sum, p) => sum + (p.bonusCredited ? Number(p.creditedAmount || 0) : 0), 0).toFixed(2)
      );
      return {
        ...ch,
        targetedUsersCount: userProgress.length,
        completedUsersCount,
        totalBonusPaid,
        userProgress,
      };
    });
  }

  getUserWalletTransactions(userIdOrEmail: string): WalletTransaction[] {
    const user = this.findUserByIdentifier(userIdOrEmail);
    const canonicalUserId = user?.id || this.resolveCanonicalUserId(userIdOrEmail);
    const aliases = this.getUserAliasIds(user, canonicalUserId);
    if (user?.email) aliases.add(user.email.toLowerCase());

    return (this.data.wallet_transactions || [])
      .filter(tx => aliases.has(String(tx.userId || '').toLowerCase()))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }
}

// Lazy: Workers forbid random values at global scope, so construct on first use (inside a request).
let __dbInstance: any = null;
const __getDb = () => (__dbInstance ??= new Database());
export const db: Database = new Proxy({} as any, {
  get(_t, prop) { const d = __getDb(); const v = d[prop]; return typeof v === 'function' ? v.bind(d) : v; },
  set(_t, prop, value) { __getDb()[prop] = value; return true; },
  has(_t, prop) { return prop in __getDb(); },
});

