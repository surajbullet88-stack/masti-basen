export type UserRole = 'admin' | 'user';
export type MediaType = 'image' | 'video' | 'audio';

export type VideoQualityLevel = '1080p' | '720p' | '460p' | '360p' | '260p' | 'high' | 'medium' | 'low' | 'auto';

export interface VideoQualityOption {
  quality: VideoQualityLevel;
  label: string;
  resolution: string;
  height: number;
  url: string;
  bitrate?: string;
  isCurrent?: boolean;
}

export interface UserSocialLinks {
  instagram?: string;
  youtube?: string;
  facebook?: string;
  twitter?: string;
  website?: string;
  whatsapp?: string;
  telegram?: string;
}

export interface PrivacySettings {
  isPrivate?: boolean;
  allowComments?: boolean;
  allowDuet?: boolean;
  allowDirectMessages?: boolean;
}

export interface NotificationSettings {
  likes?: boolean;
  comments?: boolean;
  follows?: boolean;
  directMessages?: boolean;
  monetization?: boolean;
}

export interface User {
  id: string; // Permanent MastiBase User ID (e.g. usr_...)
  firebaseUid?: string; // Mapped Firebase Auth UID
  authUserId?: string; // Server-controlled mapping to the hosted account ID
  username?: string;
  name: string;
  email: string;
  phoneNumber?: string;
  authProvider?: 'email' | 'google' | 'phone' | 'firebase';
  avatarUrl?: string;
  bio?: string;
  socialLinks?: UserSocialLinks;
  followersCount?: number;
  followingCount?: number;
  postsCount?: number;
  totalLikes?: number;
  totalComments?: number;
  totalShares?: number;
  totalSaves?: number;
  totalVideos?: number;
  isVerified?: boolean;
  monetizationStatus?: 'active' | 'disabled' | 'in_review' | 'eligible' | 'suspended';
  privacySettings?: PrivacySettings;
  notificationSettings?: NotificationSettings;
  blockedUsers?: string[];
  mutedUsers?: string[];
  passwordHash: string;
  role: UserRole;
  apiKey: string;
  createdAt: string;
  updatedAt: string;
}

export interface MediaMusic {
  id?: string;
  title?: string;
  artist?: string;
  url?: string;
}

export interface MediaFile {
  id: string; // videoId
  userId: string; // owner MastiBase userId
  userEmail?: string;
  userName?: string;
  userAvatar?: string;
  originalName: string;
  storedName: string;
  mediaType: MediaType;
  mimeType: string;
  fileSize: number;
  fileUrl: string;
  videoUrl?: string;
  thumbnailUrl?: string;
  posterUrl?: string;
  title?: string;
  caption?: string;
  hashtags?: string[];
  mentions?: string[];
  music?: MediaMusic;
  audioUrl?: string;
  soundtrackTitle?: string;
  duration?: number;
  width?: number;
  height?: number;
  visibility?: 'public' | 'private' | 'unlisted';
  tokenVersion?: number;
  commentsEnabled?: boolean;
  duetEnabled?: boolean;
  tags: string[];
  folder: string;
  likesCount?: number;
  commentsCount?: number;
  sharesCount?: number;
  viewsCount?: number;
  savesCount?: number;
  downloadsCount?: number;
  likedBy?: string[];
  savedBy?: string[];
  qualities?: VideoQualityOption[];
  qualityUrls?: Record<string, string>;
  qualityFiles?: Record<string, string>;
  qualitySizes?: Record<string, number>;
  availableQualities?: string[];
  qualityStatus?: 'pending' | 'ready' | 'failed';
  hlsUrl?: string;
  hlsMasterUrl?: string;
  dataSaverUrl?: string;
  hlsFiles?: Record<string, {
    playlist: string;
    segments: string[];
    initSegment?: string;
    bandwidth?: number;
    duration?: number;
    totalSize?: number;
    format?: 'mpegts' | 'cmaf';
  }>;
  hlsStatus?: 'pending' | 'ready' | 'failed';
  adaptiveConfig?: {
    hlsMasterUrl: string;
    dataSaverMasterUrl: string;
    dataSaverStreamUrl?: string;
    originalUrl: string;
    targetSegmentDuration: number;
    preloadNextBytes: number;
    tiers: {
      slow: { maxMbps: number; qualities: string[] };
      normal: { minMbps: number; maxMbps: number; qualities: string[] };
      fast: { minMbps: number; qualities: string[] };
    };
  };
  sourceShortSide?: number;
  isOriginal?: boolean;
  isRepost?: boolean;
  repostedFromId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Like {
  id: string;
  mediaId: string;
  userId: string;
  userName?: string;
  createdAt: string;
}

export interface Save {
  id: string;
  mediaId: string;
  userId: string;
  createdAt: string;
}

export interface Comment {
  id: string;
  mediaId: string;
  userId: string;
  userName: string;
  userAvatar?: string;
  text: string;
  replyToCommentId?: string;
  createdAt: string;
}

export interface Share {
  id: string;
  mediaId: string;
  userId?: string;
  platform?: string;
  shareUrl?: string;
  createdAt: string;
}

export interface Follow {
  id: string;
  followerId: string;
  followerName?: string;
  followingId: string;
  followingName?: string;
  createdAt: string;
}

export interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  receiverId: string;
  receiverName?: string;
  message: string;
  mediaUrl?: string;
  mediaType?: MediaType;
  isRead?: boolean;
  isDeleted?: boolean;
  createdAt: string;
}

export interface Notification {
  id: string;
  userId: string; // recipient MastiBase userId
  actorId: string;
  actorName: string;
  actorAvatar?: string;
  type: 'like' | 'comment' | 'follow' | 'share' | 'chat' | 'monetization' | 'system' | 'save' | 'video_call' | 'audio_call';
  title: string;
  message: string;
  mediaId?: string;
  mediaThumbnail?: string;
  isRead: boolean;
  createdAt: string;
}

export interface SearchHistoryItem {
  id: string;
  userId: string;
  query: string;
  createdAt: string;
}

export interface WatchEvent {
  id: string;
  mediaId: string;
  userId: string;
  watchTimeSec: number;
  durationSec?: number;
  completionRate: number;
  replayed?: boolean;
  loopCount?: number;
  skipped?: boolean;
  createdAt: string;
}

export interface ReportItem {
  id: string;
  reporterId: string;
  targetType: 'video' | 'user' | 'comment';
  targetId: string;
  reason: string;
  createdAt: string;
}

export interface SupportTicket {
  id: string;
  userId: string;
  userName: string;
  userEmail?: string;
  subject: string;
  message: string;
  status: 'open' | 'in_progress' | 'resolved';
  adminReply?: string;
  createdAt: string;
  updatedAt: string;
}

export type PayoutMethod = 'upi' | 'bank_transfer' | 'bank' | 'paytm' | 'phonepe';

export type PanVerificationStatus = 'verified' | 'pending' | 'unverified' | 'rejected';

export interface PayoutBankKycDetails {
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
  updatedAt?: string;
}

export interface PayoutTransaction {
  id: string;
  userId: string;
  amount: number;
  currency: string;
  status: 'completed' | 'processing' | 'pending' | 'rejected';
  method: PayoutMethod;
  accountInfo: string;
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
  transactionRef: string;
  createdAt: string;
  updatedAt?: string;
  processedAt?: string;
  adminNotes?: string;
  userName?: string;
  userEmail?: string;
  avatarUrl?: string;
}

export interface TransactionHistoryEntry {
  id: string;
  payoutId: string;
  accountKey?: string;
  userId: string;
  userName: string;
  userEmail?: string;
  avatarUrl?: string;
  originalName?: string;
  accountHolderName: string;
  amount: number;
  currency: string;
  method: PayoutMethod;
  accountInfo: string;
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
  transactionRef: string;
  requestedAt: string;
  approvedAt: string;
  day: string;
  month: string;
  monthNumber: string;
  year: string;
  fullDateLabel: string;
  status: 'completed';
  immutable: true;
}

export type ChallengeStatus = 'draft' | 'active' | 'paused' | 'completed' | 'cancelled' | 'expired';

export type ChallengeTargetMode = 'all' | 'single';

export interface ChallengeVideoProgress {
  mediaId: string;
  title: string;
  thumbnailUrl?: string;
  uploadedAt: string;
  validViews: number;
  requiredViews: number;
  meetsViewsTarget: boolean;
}

export interface CreatorChallenge {
  id: string;
  challengeName: string;
  targetMode: ChallengeTargetMode;
  targetUserId?: string;
  targetUserName?: string;
  originalVideosTarget: number;
  viewsPerVideoTarget: number;
  totalViewsTarget: number;
  startDate: string;
  startTime: string;
  expiryDate: string;
  expiryTime: string;
  startsAt: string;
  expiresAt: string;
  bonusAmount: number;
  status: ChallengeStatus;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreatorChallengeProgress {
  id: string;
  challengeId: string;
  userId: string;
  userName?: string;
  userEmail?: string;
  userAvatar?: string;
  originalVideosCount: number;
  qualifyingVideosCount: number;
  totalValidViews: number;
  isEligible: boolean;
  bonusCredited: boolean;
  creditedAmount: number;
  creditedAt?: string;
  walletTransactionId?: string;
  videoBreakdown: ChallengeVideoProgress[];
  updatedAt: string;
}

export interface ChallengeViewEvent {
  id: string;
  mediaId: string;
  creatorId: string;
  viewerId?: string;
  isOriginal: boolean;
  viewedAt: string;
}

export interface WalletTransaction {
  id: string;
  userId: string;
  title: string;
  description?: string;
  transactionType: 'creator_challenge_bonus' | 'payout_withdrawal' | 'view_earning' | 'manual_adjustment';
  direction: 'credit' | 'debit';
  amount: number;
  currency: string;
  referenceType: string;
  referenceId: string;
  challengeId?: string;
  challengeName?: string;
  status: 'pending' | 'completed' | 'rejected';
  createdAt: string;
}

export interface MonetizationData {
  userId: string;
  userName?: string;
  userEmail?: string;
  monetizationStatus: 'eligible' | 'approved' | 'active' | 'in_review' | 'disabled' | 'suspended';
  isEnabled?: boolean;
  statusMessage?: string;
  appSyncStatus?: string;
  totalEarnings: number; // in INR (₹)
  walletBalance: number;
  hasWalletOverride?: boolean;
  hasEarningsOverride?: boolean;
  estimatedMonthlyRevenue: number;
  rpm: number; // Revenue per 1k views
  cpm: number;
  rewardViewsTarget?: number; // e.g. 1000 views
  rewardAmount?: number; // e.g. ₹10 for rewardViewsTarget views
  perViewEarning?: number; // exact ₹ per valid view = rewardAmount / rewardViewsTarget
  totalViews: number;
  monetizedViews: number;
  currency: 'INR' | 'USD';
  payoutSetupCompleted?: boolean;
  payoutSetupUpdatedAt?: string;
  bankDetails?: PayoutBankKycDetails;
  payouts: PayoutTransaction[];
  walletTransactions?: WalletTransaction[];
}

export interface CreatorProfileItem {
  id: string;
  name: string;
  username: string;
  email: string;
  role: string;
  avatarUrl: string;
  followersCount: number;
  followingCount: number;
  postsCount?: number;
  mediaCount: number;
  likesCount: number;
  commentsCount?: number;
  sharesCount?: number;
  savesCount?: number;
  viewsCount?: number;
  totalViewsReceived?: number;
  isVerified?: boolean;
  badge?: string;
  bio?: string;
  monetization?: any;
  socialLinks?: {
    instagram?: string;
    youtube?: string;
    facebook?: string;
    twitter?: string;
    website?: string;
  };
}

export interface ApiKey {
  id: string;
  userId: string;
  keyName: string;
  key: string;
  createdAt: string;
  lastUsedAt?: string;
}

export interface AuthResponse {
  user: {
    id: string;
    firebaseUid?: string;
    username?: string;
    name: string;
    email: string;
    avatarUrl?: string;
    bio?: string;
    role: UserRole;
    apiKey: string;
    followersCount?: number;
    followingCount?: number;
    totalLikes?: number;
    totalVideos?: number;
  };
  token: string;
}

export interface VideoFeedItem {
  id: string;
  userId: string;
  videoUrl: string;
  thumbnailUrl: string;
  title: string;
  caption: string;
  hashtags?: string[];
  mentions?: string[];
  music?: MediaMusic;
  duration?: number;
  createdAt: string;
  visibility?: 'public' | 'private' | 'unlisted';
  commentsEnabled?: boolean;
  duetEnabled?: boolean;
  qualities?: VideoQualityOption[];
  qualityUrls?: Record<string, string>;
  availableQualities?: string[];
  qualitySizes?: Record<string, number>;
  hlsUrl?: string;
  hlsMasterUrl?: string;
  dataSaverUrl?: string;
  adaptiveConfig?: MediaFile['adaptiveConfig'];
  preloadHints?: {
    nextVideoId?: string;
    nextHlsMasterUrl?: string;
    nextDataSaverUrl?: string;
    nextThumbnailUrl?: string;
    recommendedPreloadBytes?: number;
  };
  profile: {
    id: string;
    firebaseUid?: string;
    name: string;
    username: string;
    avatarUrl: string;
    bio?: string;
    followersCount?: number;
    followingCount?: number;
    isVerified?: boolean;
  };
  social: {
    likes: number;
    comments: number;
    views: number;
    shares: number;
    saves: number;
    isLiked?: boolean;
    isSaved?: boolean;
    isFollowing?: boolean;
  };
  recommendation?: {
    score: number;
    reason: string;
    matchedTags: string[];
    isColdStartBoost: boolean;
    isDiscoverySlot: boolean;
  };
}

export interface PromotionRequest {
  id: string;
  userId: string;
  userName: string;
  mediaId: string;
  mediaTitle: string;
  amount: number;
  durationDays: number;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
}

export interface CustomAdMobUnit {
  id: string;
  name: string;
  adType: 'banner' | 'interstitial' | 'rewarded' | 'native' | 'app_open';
  unitId: string;
  enabled: boolean;
}

export interface AdMobConfig {
  appId: string;
  bannerAdUnitId: string;
  interstitialAdUnitId: string;
  rewardedAdUnitId: string;
  nativeAdUnitId: string;
  appOpenAdUnitId?: string;
  customAdUnits?: CustomAdMobUnit[];
  isAdMobEnabled: boolean;
  isMonetizationEnabled: boolean;
  testMode: boolean;
  adFrequency: number; // Show ad every N videos
  reelsAdFrequency?: number;
  updatedAt: string;
  // Dynamic App Features
  isVideoCallingEnabled?: boolean;
  isAudioCallingEnabled?: boolean;
  isVirtualGiftingEnabled?: boolean;
  isBadgesEnabled?: boolean;
  isSubscriptionsEnabled?: boolean;
  isStarsEnabled?: boolean;
  isPremiumGoldEnabled?: boolean;
  isVerificationEnabled?: boolean;
  isLiveStreamingEnabled?: boolean;
  isReferralEnabled?: boolean;
  isCoinStoreEnabled?: boolean;
  isMaintenanceMode?: boolean;
  minWithdrawalAmount?: number;
  earningRatePer1000Views?: number;
  rewardViewsTarget?: number;
  rewardAmount?: number;
  announcementText?: string;
  isUploadAllowed?: boolean;
  appVersion?: string;
  forceUpdate?: boolean;
  updateUrl?: string;
  // Visual Styling & Theme Engine
  theme?: {
    primaryColor: string;
    secondaryColor: string;
    fontFamily: 'modern' | 'classic' | 'gothic' | 'bold';
    borderRadius: number;
    layoutType: 'reels' | 'grid' | 'list';
    iconStyle: 'outline' | 'solid' | 'gradient' | 'neon';
    isDarkMode: boolean;
    cameraEngine?: 'expo' | 'vision';
  };
}
