// @ts-nocheck
import React, { useState, useEffect } from 'react';
import { useAuth } from '../context/AuthContext.js';
import { useToast } from './Toast.js';
import { api, formatDate } from '../services/api.js';
import { PUBLIC_SERVER_URL } from '../utils/apiUrl.js';
import { ApiKey, MediaFile } from '../types.js';
import { 
  Zap, Copy, Check, Smartphone, Flame, 
  Code, RefreshCw, Globe, CheckCircle2,
  Heart, MessageCircle, Share2, Play, Eye,
  Sparkles, ShieldCheck, ArrowUpRight, Key, Lock, Terminal, Layers,
  Plus, Trash2, Code2, Server, Database,
  IndianRupee, Bell, Users, Search, Film, CheckCircle, ExternalLink,
  Cpu, Radio, FileText, Send, UserCheck
} from 'lucide-react';

export const ConnectHub: React.FC = () => {
  const { user, isAuthenticated } = useAuth();
  const { showToast } = useToast();
  
  // Tab Navigation
  const [hubSection, setHubSection] = useState<'prompt' | 'sdk' | 'keys' | 'playground' | 'docs'>('prompt');
  
  // SDK Code tab state
  const [selectedTech, setSelectedTech] = useState<'expo_sdk54' | 'masti_360' | 'flutter' | 'android_native' | 'curl'>('expo_sdk54');
  const [copiedSection, setCopiedSection] = useState<string | null>(null);
  const [showKey, setShowKey] = useState<boolean>(false);
  
  // API Keys state
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [newKeyName, setNewKeyName] = useState('');
  const [isCreatingKey, setIsCreatingKey] = useState(false);
  
  // Playground state
  const [selectedEndpoint, setSelectedEndpoint] = useState<string>('GET /api/videos/feed');
  const [testUserId, setTestUserId] = useState(user?.email || '');
  const [playgroundResponse, setPlaygroundResponse] = useState<string | null>(null);
  const [isRunningPlayground, setIsRunningPlayground] = useState(false);
  const [responseStatus, setResponseStatus] = useState<number | null>(null);
  const [responseTime, setResponseTime] = useState<number | null>(null);
  
  // Real Database Videos from Server
  const [realVideos, setRealVideos] = useState<MediaFile[]>([]);
  const [loadingVideos, setLoadingVideos] = useState(false);
  const [serverStats, setServerStats] = useState<{ totalFiles: number; totalUsers: number; serverStatus: string }>({
    totalFiles: 0,
    totalUsers: 1,
    serverStatus: 'Online'
  });

  // Automatically detect current server host origin
  const currentBaseUrl = PUBLIC_SERVER_URL;
  
  const activeApiKey = isAuthenticated ? (keys[0]?.key || user?.apiKey || 'GENERATE_OR_COPY_YOUR_KEY') : 'SIGN_IN_TO_VIEW_YOUR_API_KEY';
  const currentUserEmail = user?.email || 'your-email@gmail.com';
  const currentUserName = user?.name || 'Creator';

  const copyText = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    setCopiedSection(label);
    showToast('success', 'Copied!', 'Copied to clipboard.');
    setTimeout(() => setCopiedSection(null), 2500);
  };

  useEffect(() => {
    setTestUserId(user?.email || '');
    if (isAuthenticated && user) {
      loadKeys();
    } else {
      setKeys([]);
    }
    fetchRealMedia();
  }, [isAuthenticated, user?.id, user?.email]);

  const loadKeys = async () => {
    if (!isAuthenticated) {
      setKeys([]);
      return;
    }
    try {
      const res = await api.getApiKeys();
      if (res.success && Array.isArray(res.data)) {
        setKeys(res.data);
      } else {
        setKeys([]);
      }
    } catch (err: any) {
      console.error(err);
    }
  };

  const fetchRealMedia = async () => {
    setLoadingVideos(true);
    try {
      const res = await fetch('/api/videos/feed');
      const rawText = await res.text().catch(() => '');
      let data: any;
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch {
        data = { success: false, status: res.status, error: `Non-JSON response (HTTP ${res.status})` };
      }
      if (data.success && Array.isArray(data.data)) {
        setRealVideos(data.data);
        setServerStats(prev => ({
          ...prev,
          totalFiles: data.data.length,
          serverStatus: 'Online (200 OK)'
        }));
      }
    } catch (err) {
      console.error('Failed to load real video feed', err);
    }
    setLoadingVideos(false);
  };

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKeyName.trim()) {
      showToast('Please enter a name for the API key', 'error');
      return;
    }

    setIsCreatingKey(true);
    try {
      const res = await api.createApiKey(newKeyName.trim());
      if (res.success && res.data) {
        setKeys(prev => [res.data, ...prev]);
        setNewKeyName('');
        showToast('API Key Created Successfully', 'success');
      } else {
        showToast(res.error || 'Could not generate API key.', 'error');
      }
    } catch (err: any) {
      showToast(err.message, 'error');
    }
    setIsCreatingKey(false);
  };

  const handleDeleteKey = async (id: string) => {
    try {
      const res = await api.deleteApiKey(id);
      if (res.success) {
        setKeys(prev => prev.filter(k => k.id !== id));
        showToast('API Key Revoked', 'success');
      }
    } catch (err: any) {
      showToast(err.message, 'error');
    }
  };

  const runPlaygroundTest = async () => {
    setIsRunningPlayground(true);
    setPlaygroundResponse('Sending live request to server...');
    setResponseStatus(null);
    const startTime = performance.now();

    try {
      const savedToken = typeof window !== 'undefined' ? localStorage.getItem('mb_token') : null;
      const baseHeaders: Record<string, string> = {};
      if (isAuthenticated && activeApiKey && !activeApiKey.includes('SIGN_IN') && !activeApiKey.includes('GENERATE')) {
        baseHeaders['x-api-key'] = activeApiKey;
      }
      if (savedToken) {
        baseHeaders['Authorization'] = `Bearer ${savedToken}`;
      }
      let url = '/api/videos/feed';
      let options: RequestInit = {
        headers: baseHeaders
      };

      if (selectedEndpoint === 'GET /api/videos/feed') {
        url = '/api/videos/feed';
      } else if (selectedEndpoint === 'GET /api/v1/social/synced-profile') {
        url = `/api/v1/social/user/${encodeURIComponent(testUserId || currentUserEmail)}/synced-profile`;
      } else if (selectedEndpoint === 'POST /api/auth/email-sync') {
        url = '/api/auth/email-sync';
        options = {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...baseHeaders
          },
          body: JSON.stringify({
            email: testUserId || currentUserEmail,
            name: currentUserName,
            avatarUrl: `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(testUserId || 'creator')}`
          })
        };
      } else if (selectedEndpoint === 'GET /api/v1/social/notifications') {
        url = `/api/v1/social/notifications/${encodeURIComponent(testUserId || currentUserEmail)}`;
      } else if (selectedEndpoint === 'GET /api/v1/social/monetization') {
        url = `/api/v1/social/monetization/${encodeURIComponent(testUserId || currentUserEmail)}`;
      } else if (selectedEndpoint === 'GET /api/videos/admob') {
        url = '/api/videos/admob';
      } else if (selectedEndpoint === 'GET /api/v1/media') {
        url = '/api/v1/media?limit=5';
      }

      const res = await fetch(url, options);
      const endTime = performance.now();
      setResponseTime(Math.round(endTime - startTime));
      setResponseStatus(res.status);

      const rawText = await res.text().catch(() => '');
      let data: any;
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch {
        data = { success: false, status: res.status, error: `Non-JSON response (HTTP ${res.status})` };
      }
      setPlaygroundResponse(JSON.stringify(data, null, 2));
    } catch (err: any) {
      setPlaygroundResponse(JSON.stringify({ error: err.message || 'Request failed' }, null, 2));
      setResponseStatus(500);
    }
    setIsRunningPlayground(false);
  };

  // Compact, Step-by-Step Replit AI Master Prompt (Easy 1-Shot Connection + Hardened Auth, Signed Media, Adaptive HLS, Social, Monetization, Challenges, Chat & Calls)
  const replitAiPrompt = `Connect this Masti Video App to our live MastiBase Backend API in one clean pass. Replace all mock data and local Firestore counts with real API calls.

0. DO THIS FIRST (SINGLE CLIENT + STARTUP CHECK):
- Create ONE shared API service file (e.g. src/services/mastiApi.ts or lib/services/masti_api.dart) and route every screen through it.
- Save MASTI_BASE_URL="${currentBaseUrl}" and MASTI_API_KEY="${activeApiKey}" in Replit Secrets / env config (never commit secrets to git).
- Attach these headers on EVERY API request:
  * "x-api-key": MASTI_API_KEY
  * "Authorization": "Bearer <savedMastiToken_or_FirebaseIdToken>" (after login)
  * "x-user-id": "<logged_in_user_id_or_email>"
- Unwrap responses safely via: res.data ?? res.videos ?? res.feed ?? res.user ?? res.challenges ?? res.
- Startup Health Check: Call GET ${currentBaseUrl}/api (expect 200) and GET ${currentBaseUrl}/api/videos/feed immediately after wiring to confirm live connection.

1. AUTH, CREDENTIALS & 2-WAY PROFILE SYNC:
- Admin / App Email: "${currentUserEmail}"
- Firebase Login (recommended): Call firebaseUser.getIdToken() and POST ${currentBaseUrl}/api/auth/firebase-login { firebaseIdToken, firebaseUid, email, name, avatarUrl, phoneNumber, username } -> save returned res.token ("mb_token"), res.user.id, and res.user.apiKey!
- Email Sync: POST ${currentBaseUrl}/api/auth/email-sync { email, name, username, avatarUrl, bio, firebaseIdToken? } -> save res.token & res.user.id.
- Edit Own Profile (call immediately on save; NEVER send userId in body): PUT ${currentBaseUrl}/api/videos/social/profile/me (Bearer token) { name, username, avatarUrl, bio, socialLinks } -> update local profile from res.user.
- Sync Profile Details: POST ${currentBaseUrl}/api/v1/social/user/sync { userId, firebaseUid, email, userName, username, userAvatar, bio, socialLinks }
- Own Full 360° Profile & Live Counts (requires auth): GET ${currentBaseUrl}/api/v1/social/user/:emailOrId/synced-profile
  -> Always render server user.id, name, username, avatarUrl, bio, socialLinks, isVerified (Blue Tick), followersCount, followingCount, postsCount, totalLikes, totalComments, totalShares, totalSaves, totalViews, unreadNotificationsCount, unreadChatsCount, uploadedMedia, savedMediaIds, likedMediaIds. Auto-refresh on open & every 6s (pause in background).
- Other Creator's Public Profile (requires auth): GET ${currentBaseUrl}/api/v1/social/user/:creatorId (returns safe creator info + uploadedMedia).
- NEVER read follower/like/view/wallet counts from Firestore.

2. REELS FEED, ADAPTIVE HLS PLAYER & SIGNED MEDIA URLS:
- Feed: GET ${currentBaseUrl}/api/videos/feed?userId=<emailOrId>&mode=for_you|following|latest
- Adaptive Quality (4G/5G Auto-Switch): Play item.hlsMasterUrl (append ?networkType=4g|5g|2g|3g&downlinkMbps=<speed>&dataSaver=1|0) else pick from item.qualityUrls: Data Saver ON or 2G/3G (<1.5 Mbps) -> 260p/360p; 4G (1.5-8 Mbps) -> 260p/360p; 5G/WiFi (>=8 Mbps) -> 1080p (720p fallback), calling seekTo(currentPos) on switch.
- Quality Picker: ONLY show options present in item.qualities / item.qualityUrls ("1080p","720p","460p","360p","260p","auto"); never serve Original if missing.
- CRITICAL Media URLs: Pass item.hlsMasterUrl / item.videoUrl / item.qualityUrls / item.posterUrl VERBATIM (do NOT strip "?st=" query tokens—private videos use signed "?st=" URLs). If calling GET ${currentBaseUrl}/api/v1/media/stream/:id, handle both HTTP 302 redirect and JSON { success: true, external: true, streamUrl }.
- Prefetch next reel via item.preloadHints?.nextHlsMasterUrl (skip if Data Saver ON).
- Bind item.profile (id, name, username, avatarUrl, isVerified, followersCount) & item.social (views, likes, comments, shares, saves, isLiked, isFollowingCreator, isBookmarked).

3. VIEWS, WATCH TELEMETRY, SOCIAL & SEARCH:
- Authenticated view count: POST ${currentBaseUrl}/api/v1/social/view (Bearer user token) { mediaId } -> increments view totals only; client-reported duration never qualifies rewards
- Challenge watch qualification: POST ${currentBaseUrl}/api/v1/social/view/start { mediaId } when playback starts, then POST ${currentBaseUrl}/api/v1/social/view/complete { mediaId, watchSessionId } on pause/end; the server checks elapsed time and the existing 24-hour duplicate limit
- Watch Telemetry (personalizes feed): POST ${currentBaseUrl}/api/v1/social/watch { mediaId, viewerId, watchTimeSec, durationSec, completionRate, replayed, skipped } (skipped: true if <2s)
- Like: POST ${currentBaseUrl}/api/v1/social/like { mediaId, userId, userName }
- Comments: GET ${currentBaseUrl}/api/v1/social/comments/:mediaId | POST ${currentBaseUrl}/api/v1/social/comment { mediaId, userId, userName, userAvatar, comment }
- Follow/Unfollow: POST ${currentBaseUrl}/api/v1/social/follow { followerId, followingId } | Lists (auth required): GET /api/v1/social/followers/:userId & /following/:userId
- Bookmark/Save: POST ${currentBaseUrl}/api/v1/social/bookmark { mediaId, userId } | List: GET ${currentBaseUrl}/api/v1/social/bookmarks/:emailOrId
- Share: POST ${currentBaseUrl}/api/v1/social/share { mediaId, userId, platform }
- Search (videos, users, hashtags): GET ${currentBaseUrl}/api/v1/search?query=<text>&type=all

4. VIDEO UPLOAD & MULTI-QUALITY VARIANTS:
- Upload Video (multipart/form-data): POST ${currentBaseUrl}/api/v1/media/upload (field "files", or "video" on /api/videos/upload)
  Fields: files, userId, userEmail, userName, userAvatar, title, description, isOriginal, visibility ("public"|"private"), width, height, duration
- Optional Quality/HLS upload: POST /api/v1/media/:id/quality/:quality (file), POST /api/v1/media/:id/hls/:quality (.m3u8 <=512KB, segments <=16MB), finalize POST /api/v1/media/:id/quality-status { qualityStatus: "ready" }.

5. MONETIZATION, REEL PAY, PAYOUTS & ADMOB:
- Global Switch & AdMob Config: GET ${currentBaseUrl}/api/v1/social/monetization/config & GET ${currentBaseUrl}/api/v1/admob
  -> Read isEnabled, isAdMobEnabled, appId, bannerAdUnitId, interstitialAdUnitId, rewardedAdUnitId, nativeAdUnitId, appOpenAdUnitId, customAdUnits, reelsAdFrequency, testMode.
- Creator Wallet & Exact Reel Pay Rate (auth required): GET ${currentBaseUrl}/api/v1/social/monetization/:emailOrId
  -> Shows isEnabled, monetizationStatus, walletBalance (₹), totalEarnings (₹), rewardViewsTarget, rewardAmount, perViewEarning, totalViews, monetizedViews, bankDetails, payouts, walletTransactions.
- Save Payout/KYC Setup (UPI/PhonePe/Bank/PAN): POST/PUT ${currentBaseUrl}/api/videos/social/monetization/payout-setup { method, originalName, accountHolderName, upiId, phonepeUpiId, bankName, accountNumber, ifsc, panNumber, mobileNumber, gmailAddress, country, state, district, post, zipCode }
- Withdraw Request: POST ${currentBaseUrl}/api/v1/social/monetization/payout { userId, amount, method: "upi"|"phonepe"|"bank_transfer", accountInfo } -> queues a request for manual payment
- NEVER calculate or edit walletBalance on client; server handles all earnings & payouts.

6. CREATOR CHALLENGES & EXTRA BONUS SYSTEM:
- Fetch Challenges & Wallet History: GET ${currentBaseUrl}/api/v1/challenges/my (or /api/v1/challenges/user/:userId)
  -> Returns challenges (challengeName, status, originalVideosTarget, viewsPerVideoTarget, totalViewsTarget, startAt, expiresAt, bonusAmount, progress { validOriginalVideosCount, qualifyingVideosCount, totalValidViews, isEligible, bonusCredited }), walletBalance, totalEarnings, walletTransactions.
- Verify & Auto-Credit Challenge: POST ${currentBaseUrl}/api/v1/challenges/:id/verify
- Wallet History Endpoint: GET ${currentBaseUrl}/api/v1/challenges/wallet/transactions
- Render Challenge Progress, Start/Expiry Date-Time, Bonus Amount (₹), notifications, and "Creator Challenge Bonus" entries in Wallet History.

7. REAL-TIME CHAT, NOTIFICATIONS & AUDIO/VIDEO CALLS:
- Chat: POST ${currentBaseUrl}/api/v1/social/chat/send { senderId, senderName, receiverId, message } | GET /api/v1/social/chat/threads/:userId | GET /api/v1/social/chat/conversation?user1=...&user2=...
- Notifications: GET ${currentBaseUrl}/api/v1/social/notifications/:userId | POST /api/v1/social/notifications/read/:id | POST /api/v1/social/notifications/read-all/:userId
- WebRTC Calls: POST ${currentBaseUrl}/api/v1/social/call { receiverId, receiverName, callType: "video"|"audio" } | POST /api/v1/social/call/signal | GET /api/v1/social/call/signals/:userId (poll 1.5s) | POST /api/v1/social/call/status { callId, status }.`;

  // Full 360 SDK Code
  const masti360FullCode = `import axios from 'axios';

const MASTI_BASE_URL = '${currentBaseUrl}';
const API_KEY = '${activeApiKey}';

const client = axios.create({
  baseURL: MASTI_BASE_URL,
  headers: {
    'x-api-key': API_KEY,
    'Content-Type': 'application/json'
  }
});

// 1. Sync User Login (Firebase/Email)
export const syncUserAuth = async (email, name, avatarUrl) => {
  const { data } = await client.post('/api/auth/email-sync', { email, name, avatarUrl });
  return data;
};

// 2. Fetch Live Reels Feed
export const getReelsFeed = async () => {
  const { data } = await client.get('/api/videos/feed');
  return data.data || [];
};

// 2.1 Resolve Adaptive HLS / Quality Video Source (1080p, 720p, 460p, 360p, 260p, auto)
export const getVideoQualityUrl = (videoItem, quality = 'auto', dataSaverEnabled = false) => {
  if (quality === 'auto') {
    if (dataSaverEnabled && videoItem.dataSaverUrl) {
      return videoItem.dataSaverUrl;
    }
    if (videoItem.hlsMasterUrl || videoItem.hlsUrl) {
      return videoItem.hlsMasterUrl || videoItem.hlsUrl;
    }
  }
  if (videoItem.qualityUrls && videoItem.qualityUrls[quality]) {
    return videoItem.qualityUrls[quality];
  }
  return videoItem.videoUrl || \`\${MASTI_BASE_URL}/api/v1/media/stream/\${videoItem.id}\`;
};

// 2.2 Upload a pre-encoded quality MP4 variant (260p, 360p, 460p, 720p, 1080p)
export const uploadVideoQualityVariant = async (mediaId, quality, mp4Blob) => {
  const formData = new FormData();
  formData.append('file', mp4Blob, \`\${mediaId}_\${quality}.mp4\`);
  const { data } = await client.post(\`/api/v1/media/\${mediaId}/quality/\${quality}\`, formData, {
    headers: { 'Content-Type': 'multipart/form-data' }
  });
  return data;
};

// 3. Social Interactions (Like, Comment, Save, Share)
export const likeReel = async (mediaId, userId, userName) => {
  const { data } = await client.post('/api/v1/social/like', { mediaId, userId, userName });
  return data;
};

export const commentReel = async (mediaId, userId, userName, comment) => {
  const { data } = await client.post('/api/v1/social/comment', { mediaId, userId, userName, comment });
  return data;
};

export const bookmarkReel = async (mediaId, userId) => {
  const { data } = await client.post('/api/v1/social/bookmark', { mediaId, userId });
  return data;
};

export const getBookmarks = async (email) => {
  const { data } = await client.get(\`/api/v1/social/bookmarks/\${encodeURIComponent(email)}\`);
  return data.bookmarks || [];
};

export const shareReel = async (mediaId, userId, platform = 'whatsapp') => {
  const { data } = await client.post('/api/v1/social/share', { mediaId, userId, platform });
  return data;
};

// 4. Live Search
export const searchContent = async (query) => {
  const { data } = await client.get(\`/api/v1/search?query=\${encodeURIComponent(query)}&type=all\`);
  return data;
};

// 5. Creator Wallet & Earnings
export const getWalletData = async (userEmail) => {
  const { data } = await client.get(\`/api/v1/social/monetization/\${encodeURIComponent(userEmail)}\`);
  return data.data;
};

// 6. Save Payout Setup & Request Withdrawal (Bank, PhonePe UPI, PAN Verification, Full KYC Address)
export const savePayoutSetup = async (userId, setup) => {
  const { data } = await client.post('/api/v1/social/monetization/payout-setup', {
    userId,
    ...setup,
  });
  return data;
};

export const requestPayout = async (userId, amount, details) => {
  const { data } = await client.post('/api/v1/social/monetization/payout', {
    userId,
    amount,
    ...details,
  });
  return data;
};

// 7. Google AdMob (Ads Config)
export const getAdMobConfig = async () => {
  const { data } = await client.get('/api/v1/admob');
  return data.data;
};`;

  const flutterCode = `// lib/masti_service.dart
import 'dart:convert';
import 'package:http/http.dart' as http;

class MastiService {
  static const String baseUrl = '${currentBaseUrl}';
  static const String apiKey = '${activeApiKey}';

  static Map<String, String> get headers => {
    'x-api-key': apiKey,
    'Content-Type': 'application/json',
  };

  static Future<List<dynamic>> fetchFeed() async {
    final res = await http.get(Uri.parse('\$baseUrl/api/videos/feed'), headers: headers);
    if (res.statusCode == 200) {
      final body = jsonDecode(res.body);
      return body['data'] ?? [];
    }
    return [];
  }

  // Switch video stream quality (1080p, 720p, 460p, 360p, 260p, auto)
  static String getQualityUrl(String videoId, String quality) {
    return '$baseUrl/api/v1/media/stream/$videoId?quality=$quality';
  }

  static Future<Map<String, dynamic>> syncUser(String email, String name, String avatarUrl) async {
    final res = await http.post(
      Uri.parse('\$baseUrl/api/auth/email-sync'),
      headers: headers,
      body: jsonEncode({'email': email, 'name': name, 'avatarUrl': avatarUrl}),
    );
    return jsonDecode(res.body);
  }

  // Like video
  static Future<bool> toggleLike(String mediaId, String userId, String userName) async {
    final res = await http.post(
      Uri.parse('\$baseUrl/api/v1/social/like'),
      headers: headers,
      body: jsonEncode({'mediaId': mediaId, 'userId': userId, 'userName': userName}),
    );
    final data = jsonDecode(res.body);
    return data['isLiked'] ?? false;
  }

  // Bookmark / Save video
  static Future<bool> toggleBookmark(String mediaId, String userId) async {
    final res = await http.post(
      Uri.parse('\$baseUrl/api/v1/social/bookmark'),
      headers: headers,
      body: jsonEncode({'mediaId': mediaId, 'userId': userId}),
    );
    final data = jsonDecode(res.body);
    return data['isBookmarked'] ?? false;
  }

  // Share tracking
  static Future<int> recordShare(String mediaId, String userId, String platform) async {
    final res = await http.post(
      Uri.parse('\$baseUrl/api/v1/social/share'),
      headers: headers,
      body: jsonEncode({'mediaId': mediaId, 'userId': userId, 'platform': platform}),
    );
    final data = jsonDecode(res.body);
    return data['sharesCount'] ?? 0;
  }
}`;

  const expoSdk54Code = `// ============================================================================
// Masti Video - Expo SDK 54 Adaptive HLS Streaming Engine & Reels Player
// Compatible with existing Splash Screen, Logo, Login & Profile Design.
// Install: npx expo install expo-video @react-native-community/netinfo @react-native-async-storage/async-storage
// ============================================================================
import React, { useEffect, useRef, useState, useCallback } from 'react';
import { View, Text, TouchableOpacity, ActivityIndicator, StyleSheet } from 'react-native';
import { useVideoPlayer, VideoView, type VideoSource } from 'expo-video';
import NetInfo, { NetInfoStateType } from '@react-native-community/netinfo';
import AsyncStorage from '@react-native-async-storage/async-storage';

const MASTI_BASE_URL = '${currentBaseUrl}';
const API_KEY = '${activeApiKey}';
const STORAGE_DATA_SAVER_KEY = 'masti_expo_data_saver';
const STORAGE_QUALITY_KEY = 'masti_expo_preferred_quality';

export type NetworkTier = 'slow' | 'normal' | 'fast';
export type QualityChoice = 'auto' | '1080p' | '720p' | '460p' | '360p' | '260p';

const prefetchedNextIds = new Set<string>();

export function classifyNetInfoTier(
  state: {
    type?: NetInfoStateType;
    details?: { cellularGeneration?: string; linkSpeed?: number; rxLinkSpeedMbps?: number } | null;
  },
  bufferHealthSec: number = 4.0
): { tier: NetworkTier; networkType: string; downlinkMbps: number } {
  const rxMbps = state.details?.rxLinkSpeedMbps ?? state.details?.linkSpeed ?? 5.0;
  if (state.type === NetInfoStateType.wifi || state.type === NetInfoStateType.ethernet) {
    const healthy = bufferHealthSec >= 2.0 && rxMbps >= 8.0;
    return { tier: healthy ? 'fast' : 'normal', networkType: healthy ? '5g' : '4g', downlinkMbps: rxMbps };
  }
  const gen = state.details?.cellularGeneration;
  if (gen === '2g' || gen === '3g') {
    return { tier: 'slow', networkType: gen, downlinkMbps: Math.min(rxMbps, 1.2) };
  }
  if (gen === '5g') {
    // Weak 5G or low buffer health (< 2s) downgrades to 4G tier instead of forcing 1080p
    const strong5g = rxMbps >= 8.0 && bufferHealthSec >= 2.0;
    return { tier: strong5g ? 'fast' : 'normal', networkType: '5g', downlinkMbps: rxMbps };
  }
  // 4G default: strictly 260p-360p
  return { tier: 'normal', networkType: '4g', downlinkMbps: rxMbps };
}

export async function prefetchNextReelHls(
  nextItem: {
    id: string;
    hlsMasterUrl?: string;
    dataSaverUrl?: string;
    preloadHints?: { nextHlsMasterUrl?: string };
  } | null | undefined,
  dataSaverEnabled: boolean
) {
  if (!nextItem?.id || dataSaverEnabled || prefetchedNextIds.has(nextItem.id)) return;
  const masterUrl = nextItem.preloadHints?.nextHlsMasterUrl || nextItem.hlsMasterUrl;
  if (!masterUrl) return;
  prefetchedNextIds.add(nextItem.id);
  try {
    const headers = { 'x-api-key': API_KEY };
    const masterRes = await fetch(masterUrl, { headers });
    if (!masterRes.ok) return;
    const masterText = await masterRes.text();
    const variantUri = masterText
      .split(/\\r?\\n/)
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#'));
    if (!variantUri) return;
    const variantRes = await fetch(variantUri, { headers });
    if (!variantRes.ok) return;
    const variantText = await variantRes.text();
    const firstSegUri = variantText
      .split(/\\r?\\n/)
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#'));
    if (firstSegUri) {
      await fetch(firstSegUri, { headers });
    }
  } catch {
    prefetchedNextIds.delete(nextItem.id);
  }
}

export function useAdaptiveStreamingPrefs() {
  const [dataSaverEnabled, setDataSaverEnabled] = useState(false);
  const [selectedQuality, setSelectedQuality] = useState<QualityChoice>('auto');
  const [bufferHealthSec, setBufferHealthSec] = useState(4.0);
  const [netState, setNetState] = useState<{ tier: NetworkTier; networkType: string; downlinkMbps: number }>({
    tier: 'normal',
    networkType: '4g',
    downlinkMbps: 5.0,
  });

  useEffect(() => {
    AsyncStorage.getItem(STORAGE_DATA_SAVER_KEY).then((v) => {
      if (v === 'true') setDataSaverEnabled(true);
    });
    AsyncStorage.getItem(STORAGE_QUALITY_KEY).then((v) => {
      if (v) setSelectedQuality(v as QualityChoice);
    });
    const unsub = NetInfo.addEventListener((state) => {
      setNetState(classifyNetInfoTier(state as any, bufferHealthSec));
    });
    return () => unsub();
  }, [bufferHealthSec]);

  const toggleDataSaver = useCallback(async () => {
    const next = !dataSaverEnabled;
    setDataSaverEnabled(next);
    await AsyncStorage.setItem(STORAGE_DATA_SAVER_KEY, String(next));
    if (next) {
      setSelectedQuality('auto');
      await AsyncStorage.setItem(STORAGE_QUALITY_KEY, 'auto');
    }
  }, [dataSaverEnabled]);

  const selectQuality = useCallback(async (q: QualityChoice) => {
    setSelectedQuality(q);
    await AsyncStorage.setItem(STORAGE_QUALITY_KEY, q);
    if (q !== 'auto' && dataSaverEnabled) {
      setDataSaverEnabled(false);
      await AsyncStorage.setItem(STORAGE_DATA_SAVER_KEY, 'false');
    }
  }, [dataSaverEnabled]);

  return {
    dataSaverEnabled,
    selectedQuality,
    networkTier: netState.tier,
    networkType: netState.networkType,
    downlinkMbps: netState.downlinkMbps,
    bufferHealthSec,
    setBufferHealthSec,
    toggleDataSaver,
    selectQuality,
  };
}

export const MastiAdaptiveVideoPlayer: React.FC<{
  item: any;
  nextItem?: any;
  isActive: boolean;
}> = ({ item, nextItem, isActive }) => {
  const {
    dataSaverEnabled,
    selectedQuality,
    networkTier,
    networkType,
    downlinkMbps,
    bufferHealthSec,
    setBufferHealthSec,
    toggleDataSaver,
    selectQuality,
  } = useAdaptiveStreamingPrefs();
  const [isBuffering, setIsBuffering] = useState(true);
  const resumePositionRef = useRef(0);
  const activeItemIdRef = useRef<string | null>(item?.id || null);

  const buildVideoSource = (): VideoSource => {
    const maxQualityParam =
      selectedQuality === 'auto'
        ? dataSaverEnabled || networkTier === 'slow' || networkTier === 'normal'
          ? '&maxQuality=360p'
          : downlinkMbps >= 8.0 && bufferHealthSec >= 2.0
          ? ''
          : '&maxQuality=720p'
        : '';

    if (selectedQuality !== 'auto' && item?.qualityUrls?.[selectedQuality]) {
      return {
        uri: item.qualityUrls[selectedQuality],
        headers: { 'x-api-key': API_KEY },
      };
    }

    const hlsUri = \`\${MASTI_BASE_URL}/api/v1/hls/\${item.id}/master.m3u8?dataSaver=\${dataSaverEnabled ? '1' : '0'}&networkType=\${networkType}&downlinkMbps=\${downlinkMbps}&bufferHealth=\${bufferHealthSec}\${maxQualityParam}\`;
    return {
      uri: hlsUri,
      contentType: 'hls',
      headers: { 'x-api-key': API_KEY },
    };
  };

  const player = useVideoPlayer(buildVideoSource(), (p) => {
    p.loop = true;
    p.muted = false;
    p.volume = 1.0;
    p.staysActiveInBackground = false;
  });

  useEffect(() => {
    const sub = player.addListener('statusChange', ({ status }) => {
      setIsBuffering(status === 'loading');
      if (status === 'loading') {
        setBufferHealthSec(1.0);
      } else if (status === 'readyToPlay') {
        const bufferedAhead = Math.max(0, (player.bufferedPosition || 0) - (player.currentTime || 0));
        setBufferHealthSec(Number(bufferedAhead.toFixed(2)));
        if (isActive) {
          if (resumePositionRef.current > 0) {
            player.currentTime = resumePositionRef.current;
            resumePositionRef.current = 0;
          }
          player.play();
          if (nextItem) {
            prefetchNextReelHls(nextItem, dataSaverEnabled);
          }
        }
      }
    });
    return () => sub.remove();
  }, [player, isActive, nextItem?.id, dataSaverEnabled]);

  useEffect(() => {
    if (isActive) {
      player.play();
    } else {
      player.pause();
    }
  }, [isActive, player]);

  useEffect(() => {
    const isSameVideo = activeItemIdRef.current === (item?.id || null);
    resumePositionRef.current = isSameVideo ? (player.currentTime || 0) : 0;
    activeItemIdRef.current = item?.id || null;
    player.replace(buildVideoSource());
  }, [selectedQuality, dataSaverEnabled, networkTier, item?.id]);

  return (
    <View style={styles.container}>
      <VideoView
        player={player}
        style={styles.video}
        contentFit="cover"
        nativeControls={false}
      />

      {isBuffering && (
        <View style={styles.loaderOverlay}>
          <ActivityIndicator size="large" color="#A855F7" />
        </View>
      )}

      {/* Compact Top-Right Quality & Data Saver Controls */}
      <View style={styles.controlsBar}>
        <TouchableOpacity style={styles.chip} onPress={toggleDataSaver}>
          <Text style={styles.chipText}>
            {dataSaverEnabled ? 'Data Saver: ON' : \`Net: \${networkTier.toUpperCase()}\`}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.chip}
          onPress={() => selectQuality(selectedQuality === 'auto' ? '720p' : 'auto')}
        >
          <Text style={styles.chipText}>
            {selectedQuality === 'auto' ? 'Quality: Auto HLS' : selectedQuality}
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#000' },
  video: { flex: 1 },
  loaderOverlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  controlsBar: { position: 'absolute', top: 48, right: 12, flexDirection: 'row', gap: 8 },
  chip: { backgroundColor: 'rgba(15,23,42,0.82)', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10 },
  chipText: { color: '#F8FAFC', fontSize: 11, fontWeight: '700' },
});`;

  const androidCode = `// MastiApi.kt
package com.mastivideo.app

import okhttp3.*
import org.json.JSONObject

object MastiApi {
    const val BASE_URL = "${currentBaseUrl}"
    const val API_KEY = "${activeApiKey}"
    private val client = OkHttpClient()

    fun getReelsFeed(callback: (String) -> Unit) {
        val request = Request.Builder()
            .url("$BASE_URL/api/videos/feed")
            .addHeader("x-api-key", API_KEY)
            .build()

        client.newCall(request).enqueue(object : Callback {
            override fun onFailure(call: Call, e: java.io.IOException) {}
            override fun onResponse(call: Call, response: Response) {
                callback(response.body?.string() ?: "")
            }
        })
    }
}`;

  const curlCode = `# 1. Fetch Real Video Feed
curl -X GET "${currentBaseUrl}/api/videos/feed" \\
  -H "x-api-key: ${activeApiKey}"

# 2. Sync User
curl -X POST "${currentBaseUrl}/api/auth/email-sync" \\
  -H "Content-Type: application/json" \\
  -d '{"email": "${currentUserEmail}", "name": "${currentUserName}"}'

# 3. Creator Synced Profile (with Blue Tick)
curl -X GET "${currentBaseUrl}/api/v1/social/user/${encodeURIComponent(currentUserEmail)}/synced-profile" \\
  -H "x-api-key: ${activeApiKey}"

# 4. Save / Bookmark Video
curl -X POST "${currentBaseUrl}/api/v1/social/bookmark" \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: ${activeApiKey}" \\
  -d '{"mediaId": "VIDEO_ID", "userId": "${currentUserEmail}"}'

# 5. Share Tracking
curl -X POST "${currentBaseUrl}/api/v1/social/share" \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: ${activeApiKey}" \\
  -d '{"mediaId": "VIDEO_ID", "userId": "${currentUserEmail}", "platform": "whatsapp"}'

# 6. Google AdMob Config
curl -X GET "${currentBaseUrl}/api/v1/admob" \\
  -H "x-api-key: ${activeApiKey}"`;

  return (
    <div className="space-y-6">
      {/* 🌟 Top Live Credentials & Server Status Header */}
      <div className="relative overflow-hidden rounded-3xl bg-slate-900 border border-slate-800 p-6 sm:p-8 shadow-2xl">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <div className="px-3 py-1 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 text-xs font-bold flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                <span>MastiBase Live Server</span>
              </div>
              <div className="px-3 py-1 rounded-full bg-indigo-500/10 text-indigo-400 border border-indigo-500/30 text-xs font-mono">
                {currentUserEmail}
              </div>
            </div>

            <h1 className="text-2xl sm:text-3xl font-black text-white tracking-tight">
              Connect <span className="text-transparent bg-clip-text bg-gradient-to-r from-amber-400 to-indigo-400">Masti Video App</span>
            </h1>
            <p className="text-xs sm:text-sm text-slate-400 max-w-2xl leading-relaxed">
              Real API endpoints, real database sync, real Replit integration prompt, and active API credentials.
            </p>
          </div>

          {/* Quick Real Credentials Box */}
          <div className="p-4 rounded-2xl bg-slate-950 border border-slate-800 shadow-xl space-y-3 min-w-[300px]">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1.5">
                <Key className="w-3.5 h-3.5 text-amber-400" />
                Active API Key
              </span>
              <button
                onClick={() => setShowKey(!showKey)}
                className="text-[11px] text-indigo-400 hover:text-indigo-300 font-semibold"
              >
                {showKey ? 'Hide' : 'Show'}
              </button>
            </div>
            
            <div className="flex items-center gap-2">
              <code className="flex-1 px-3 py-1.5 rounded-lg bg-slate-900 text-amber-300 text-xs font-mono border border-slate-800 truncate">
                {showKey ? activeApiKey : `${activeApiKey.slice(0, 12)}••••••••`}
              </code>
              <button
                onClick={() => copyText(activeApiKey, 'api_key_header')}
                className="p-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg transition-all"
                title="Copy API Key"
              >
                {copiedSection === 'api_key_header' ? <Check className="w-4 h-4 text-emerald-300" /> : <Copy className="w-4 h-4" />}
              </button>
            </div>

            <div className="pt-2 border-t border-slate-800 flex items-center justify-between text-[11px]">
              <span className="text-slate-400">Base Server URL</span>
              <button
                onClick={() => copyText(currentBaseUrl, 'base_url_header')}
                className="text-cyan-400 hover:text-cyan-300 font-mono text-xs flex items-center gap-1"
              >
                <span>{currentBaseUrl.replace(/^https?:\/\//, '').slice(0, 24)}...</span>
                <Copy className="w-3 h-3" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 🧭 Clean Section Tabs */}
      <div className="flex items-center gap-2 p-1.5 bg-slate-900 rounded-2xl border border-slate-800 overflow-x-auto">
        <button
          onClick={() => setHubSection('prompt')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${
            hubSection === 'prompt'
              ? 'bg-amber-500 text-slate-950 shadow-md font-black'
              : 'text-slate-400 hover:text-white hover:bg-slate-800'
          }`}
        >
          <Sparkles className="w-4 h-4" />
          <span>📋 Replit AI Master Prompt</span>
        </button>

        <button
          onClick={() => setHubSection('sdk')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${
            hubSection === 'sdk'
              ? 'bg-indigo-600 text-white shadow-md'
              : 'text-slate-400 hover:text-white hover:bg-slate-800'
          }`}
        >
          <Code className="w-4 h-4" />
          <span>💻 SDKs & Code (JS, Flutter, Android)</span>
        </button>

        <button
          onClick={() => setHubSection('keys')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${
            hubSection === 'keys'
              ? 'bg-indigo-600 text-white shadow-md'
              : 'text-slate-400 hover:text-white hover:bg-slate-800'
          }`}
        >
          <Key className="w-4 h-4" />
          <span>🔑 Manage API Keys ({keys.length})</span>
        </button>

        <button
          onClick={() => setHubSection('playground')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${
            hubSection === 'playground'
              ? 'bg-indigo-600 text-white shadow-md'
              : 'text-slate-400 hover:text-white hover:bg-slate-800'
          }`}
        >
          <Terminal className="w-4 h-4" />
          <span>⚡ Live Server Tester</span>
        </button>

        <button
          onClick={() => setHubSection('docs')}
          className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap ${
            hubSection === 'docs'
              ? 'bg-indigo-600 text-white shadow-md'
              : 'text-slate-400 hover:text-white hover:bg-slate-800'
          }`}
        >
          <FileText className="w-4 h-4" />
          <span>📖 REST Endpoints ({8})</span>
        </button>
      </div>

      {/* 📋 TAB 1: REPLIT AI MASTER PROMPT */}
      {hubSection === 'prompt' && (
        <div className="space-y-6">
          <div className="p-6 rounded-2xl bg-slate-900 border border-slate-800 shadow-xl space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-bold text-white flex items-center gap-2">
                  <Sparkles className="w-5 h-5 text-amber-400" />
                  1-Click Replit AI Integration Prompt
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  Copy this complete prompt and paste it directly into your Replit AI chat to connect your mobile/web app.
                </p>
              </div>

              <button
                onClick={() => copyText(replitAiPrompt, 'replit_prompt_main')}
                className="px-5 py-2.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black rounded-xl text-xs flex items-center gap-2 shadow-lg transition-all"
              >
                {copiedSection === 'replit_prompt_main' ? <Check className="w-4 h-4 text-emerald-950" /> : <Copy className="w-4 h-4" />}
                <span>{copiedSection === 'replit_prompt_main' ? 'Prompt Copied!' : 'Copy Replit Prompt'}</span>
              </button>
            </div>

            <div className="rounded-xl bg-slate-950 border border-slate-800 p-4">
              <pre className="text-xs font-mono text-amber-300/90 whitespace-pre-wrap leading-relaxed overflow-x-auto">
                {replitAiPrompt}
              </pre>
            </div>

            {/* Step-by-Step Instructions */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
              <div className="p-4 rounded-xl bg-slate-950/60 border border-slate-800 space-y-2">
                <div className="w-7 h-7 rounded-lg bg-indigo-600/20 text-indigo-400 font-bold flex items-center justify-center text-xs">
                  1
                </div>
                <h4 className="text-xs font-bold text-white">Copy Prompt</h4>
                <p className="text-[11px] text-slate-400">Click the button above to copy the real server URL and API credentials.</p>
              </div>

              <div className="p-4 rounded-xl bg-slate-950/60 border border-slate-800 space-y-2">
                <div className="w-7 h-7 rounded-lg bg-indigo-600/20 text-indigo-400 font-bold flex items-center justify-center text-xs">
                  2
                </div>
                <h4 className="text-xs font-bold text-white">Paste in Replit Chat</h4>
                <p className="text-[11px] text-slate-400">Open your Masti Video project on Replit, open AI Chat, and paste.</p>
              </div>

              <div className="p-4 rounded-xl bg-slate-950/60 border border-slate-800 space-y-2">
                <div className="w-7 h-7 rounded-lg bg-indigo-600/20 text-indigo-400 font-bold flex items-center justify-center text-xs">
                  3
                </div>
                <h4 className="text-xs font-bold text-white">Live Real Sync</h4>
                <p className="text-[11px] text-slate-400">Replit will automatically wire up all API routes, video feed, and login sync.</p>
              </div>
            </div>
          </div>

          {/* Real Media Videos in Database */}
          <div className="p-6 rounded-2xl bg-slate-900 border border-slate-800 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Film className="w-4 h-4 text-indigo-400" />
                <span>Real Videos Ready in Database Feed ({realVideos.length})</span>
              </h3>
              <button
                onClick={fetchRealMedia}
                disabled={loadingVideos}
                className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold rounded-lg border border-slate-700 flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingVideos ? 'animate-spin text-indigo-400' : ''}`} />
                <span>Refresh Feed</span>
              </button>
            </div>

            {realVideos.length === 0 ? (
              <div className="p-8 text-center bg-slate-950 rounded-xl border border-slate-800 text-slate-400 text-xs">
                No videos uploaded yet. Use the Upload tab to add real videos.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                {realVideos.slice(0, 6).map((vid: any, i: number) => (
                  <div key={vid.id || i} className="p-3 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-white truncate max-w-[140px]">{vid.title || vid.originalName || `Video #${i + 1}`}</span>
                      <span className="px-2 py-0.5 rounded bg-indigo-950 text-indigo-300 text-[10px] font-mono">
                        {vid.size ? `${(vid.size / (1024 * 1024)).toFixed(1)} MB` : 'Stream Ready'}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 truncate">
                      Stream: <code className="text-cyan-400">{vid.videoUrl || vid.url || `/api/v1/media/stream/${vid.id}`}</code>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 💻 TAB 2: SDKS & CODE */}
      {hubSection === 'sdk' && (
        <div className="p-6 rounded-2xl bg-slate-900 border border-slate-800 shadow-xl space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-3">
            {/* Tech Selector */}
            <div className="flex items-center gap-2 p-1 bg-slate-950 rounded-xl border border-slate-800 flex-wrap">
              <button
                onClick={() => setSelectedTech('expo_sdk54')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  selectedTech === 'expo_sdk54' ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                Expo SDK 54 (Adaptive HLS)
              </button>
              <button
                onClick={() => setSelectedTech('masti_360')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  selectedTech === 'masti_360' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                JavaScript / TypeScript (Full 360°)
              </button>
              <button
                onClick={() => setSelectedTech('flutter')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  selectedTech === 'flutter' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                Flutter (Dart)
              </button>
              <button
                onClick={() => setSelectedTech('android_native')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  selectedTech === 'android_native' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                Android (Kotlin)
              </button>
              <button
                onClick={() => setSelectedTech('curl')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  selectedTech === 'curl' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                Terminal (cURL)
              </button>
            </div>

            <button
              onClick={() => {
                const code =
                  selectedTech === 'expo_sdk54'
                    ? expoSdk54Code
                    : selectedTech === 'masti_360'
                    ? masti360FullCode
                    : selectedTech === 'flutter'
                    ? flutterCode
                    : selectedTech === 'android_native'
                    ? androidCode
                    : curlCode;
                copyText(code, 'sdk_code_copy');
              }}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold rounded-xl flex items-center gap-2 transition-all shadow-md"
            >
              {copiedSection === 'sdk_code_copy' ? <Check className="w-4 h-4 text-emerald-300" /> : <Copy className="w-4 h-4" />}
              <span>{copiedSection === 'sdk_code_copy' ? 'Copied!' : 'Copy Code'}</span>
            </button>
          </div>

          <div className="rounded-xl bg-slate-950 border border-slate-800 overflow-hidden">
            <pre className="p-4 text-xs font-mono text-emerald-400 overflow-x-auto max-h-[500px] overflow-y-auto leading-relaxed">
              {selectedTech === 'expo_sdk54' && expoSdk54Code}
              {selectedTech === 'masti_360' && masti360FullCode}
              {selectedTech === 'flutter' && flutterCode}
              {selectedTech === 'android_native' && androidCode}
              {selectedTech === 'curl' && curlCode}
            </pre>
          </div>
        </div>
      )}

      {/* 🔑 TAB 3: MANAGE API KEYS */}
      {hubSection === 'keys' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Create Key */}
          <div className="lg:col-span-5 space-y-4">
            <div className="p-6 rounded-2xl bg-slate-900 border border-slate-800 shadow-xl space-y-4">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Plus className="w-4 h-4 text-indigo-400" />
                Generate New API Key
              </h3>
              <p className="text-xs text-slate-400">
                Create dedicated keys for production apps, development environments, or test clients.
              </p>

              <form onSubmit={handleCreateKey} className="space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    API Key Name / App Label
                  </label>
                  <input
                    type="text"
                    value={newKeyName}
                    onChange={(e) => setNewKeyName(e.target.value)}
                    placeholder="e.g. Masti Video Android App"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <button
                  type="submit"
                  disabled={isCreatingKey}
                  className="w-full py-2.5 bg-gradient-to-r from-indigo-600 to-cyan-600 hover:from-indigo-500 hover:to-cyan-500 text-white text-xs font-bold rounded-xl shadow-md transition-all flex items-center justify-center gap-2"
                >
                  <Key className="w-4 h-4" />
                  <span>{isCreatingKey ? 'Creating...' : 'Generate Key'}</span>
                </button>
              </form>
            </div>
          </div>

          {/* Active Keys List */}
          <div className="lg:col-span-7 space-y-4">
            <div className="p-6 rounded-2xl bg-slate-900 border border-slate-800 shadow-xl space-y-4">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Key className="w-4 h-4 text-amber-400" />
                Active API Keys ({keys.length})
              </h3>

              <div className="space-y-3">
                {/* Default Master Key */}
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-white">Default Master Key</span>
                      <span className="px-2 py-0.5 rounded-full bg-emerald-950 text-emerald-400 border border-emerald-800 text-[9px] font-bold">
                        Active
                      </span>
                    </div>
                    <code className="text-xs font-mono text-amber-300">
                      {activeApiKey}
                    </code>
                  </div>
                  <button
                    onClick={() => copyText(activeApiKey, 'active_key_row')}
                    className="p-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg transition-all"
                    title="Copy Key"
                  >
                    {copiedSection === 'active_key_row' ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                  </button>
                </div>

                {/* Additional Keys */}
                {keys.map((k) => (
                  <div key={k.id} className="p-4 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-white">{k.name}</span>
                        <span className="text-[10px] text-slate-500">{formatDate(k.createdAt)}</span>
                      </div>
                      <code className="text-xs font-mono text-indigo-300">
                        {k.key}
                      </code>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => copyText(k.key, k.id)}
                        className="p-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg transition-all"
                        title="Copy Key"
                      >
                        {copiedSection === k.id ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                      </button>
                      <button
                        onClick={() => handleDeleteKey(k.id)}
                        className="p-2 bg-rose-950/40 hover:bg-rose-900/60 text-rose-400 rounded-lg border border-rose-800/40 transition-all"
                        title="Revoke Key"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ⚡ TAB 4: LIVE SERVER TESTER */}
      {hubSection === 'playground' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Controls */}
          <div className="lg:col-span-5 space-y-4">
            <div className="p-6 rounded-2xl bg-slate-900 border border-slate-800 shadow-xl space-y-4">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Terminal className="w-4 h-4 text-emerald-400" />
                Live API Request Runner
              </h3>

              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    Target Endpoint
                  </label>
                  <select
                    value={selectedEndpoint}
                    onChange={(e) => setSelectedEndpoint(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-indigo-500"
                  >
                    <option value="GET /api/videos/feed">GET /api/videos/feed (Video Reels Feed)</option>
                    <option value="GET /api/v1/social/synced-profile">GET /api/v1/social/user/:email/synced-profile</option>
                    <option value="POST /api/auth/email-sync">POST /api/auth/email-sync (User Login Sync)</option>
                    <option value="GET /api/v1/social/notifications">GET /api/v1/social/notifications/:email</option>
                    <option value="GET /api/v1/social/monetization">GET /api/v1/social/monetization/:email</option>
                    <option value="GET /api/videos/admob">GET /api/videos/admob (Google AdMob Ads Config)</option>
                    <option value="GET /api/v1/media">GET /api/v1/media (Media Files List)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                    User Email / ID
                  </label>
                  <input
                    type="text"
                    value={testUserId}
                    onChange={(e) => setTestUserId(e.target.value)}
                    placeholder="your-email@gmail.com"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-500"
                  />
                </div>

                <button
                  onClick={runPlaygroundTest}
                  disabled={isRunningPlayground}
                  className="w-full py-3 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold rounded-xl text-xs transition-all flex items-center justify-center gap-2 shadow-lg"
                >
                  <Send className={`w-4 h-4 ${isRunningPlayground ? 'animate-spin' : ''}`} />
                  <span>{isRunningPlayground ? 'Executing...' : 'Execute Live API Request'}</span>
                </button>
              </div>
            </div>
          </div>

          {/* Response Box */}
          <div className="lg:col-span-7 space-y-4">
            <div className="p-6 rounded-2xl bg-slate-900 border border-slate-800 shadow-xl space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Code2 className="w-4 h-4 text-indigo-400" />
                    Server Response
                  </h3>
                  {responseStatus && (
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      responseStatus === 200 ? 'bg-emerald-950 text-emerald-400 border border-emerald-800' : 'bg-rose-950 text-rose-400 border border-rose-800'
                    }`}>
                      {responseStatus} OK ({responseTime}ms)
                    </span>
                  )}
                </div>

                {playgroundResponse && (
                  <button
                    onClick={() => copyText(playgroundResponse, 'playground_json')}
                    className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg text-xs font-bold flex items-center gap-1.5"
                  >
                    {copiedSection === 'playground_json' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>Copy JSON</span>
                  </button>
                )}
              </div>

              <pre className="p-4 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono text-emerald-400 overflow-x-auto max-h-[420px] overflow-y-auto leading-relaxed">
                {playgroundResponse || '// Click "Execute Live API Request" above to test the live server response...'}
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* 📖 TAB 5: REST ENDPOINTS REFERENCE */}
      {hubSection === 'docs' && (
        <div className="p-6 rounded-2xl bg-slate-900 border border-slate-800 shadow-xl space-y-4">
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <FileText className="w-4 h-4 text-cyan-400" />
            Complete REST API Endpoints Reference
          </h3>
          <p className="text-xs text-slate-400">
            Pass <code className="text-amber-300">x-api-key: {activeApiKey}</code> in headers or use Bearer token.
          </p>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2.5 px-3">Method</th>
                  <th className="py-2.5 px-3">Endpoint</th>
                  <th className="py-2.5 px-3">Description</th>
                  <th className="py-2.5 px-3">Return Data</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono text-[11px]">
                <tr>
                  <td className="py-3 px-3"><span className="px-2 py-0.5 rounded bg-emerald-950 text-emerald-400 font-bold">GET</span></td>
                  <td className="py-3 px-3 text-indigo-300 font-bold">/api/videos/feed</td>
                  <td className="py-3 px-3 text-slate-300 font-sans">Fetch unlimited video reels feed</td>
                  <td className="py-3 px-3 text-slate-400 font-sans">Video URL, Creator DP, Likes, Comments</td>
                </tr>
                <tr>
                  <td className="py-3 px-3"><span className="px-2 py-0.5 rounded bg-blue-950 text-blue-400 font-bold">POST</span></td>
                  <td className="py-3 px-3 text-indigo-300 font-bold">/api/auth/email-sync</td>
                  <td className="py-3 px-3 text-slate-300 font-sans">Sync Firebase / Google login user</td>
                  <td className="py-3 px-3 text-slate-400 font-sans">User ID, DP, Email, API Key, Token</td>
                </tr>
                <tr>
                  <td className="py-3 px-3"><span className="px-2 py-0.5 rounded bg-emerald-950 text-emerald-400 font-bold">GET</span></td>
                  <td className="py-3 px-3 text-indigo-300 font-bold">/api/v1/social/user/:email/synced-profile</td>
                  <td className="py-3 px-3 text-slate-300 font-sans">Get 360° profile, DP, followers, reels, wallet</td>
                  <td className="py-3 px-3 text-slate-400 font-sans">Complete creator profile & stats</td>
                </tr>
                <tr>
                  <td className="py-3 px-3"><span className="px-2 py-0.5 rounded bg-blue-950 text-blue-400 font-bold">POST</span></td>
                  <td className="py-3 px-3 text-indigo-300 font-bold">/api/v1/media/upload</td>
                  <td className="py-3 px-3 text-slate-300 font-sans">Upload video & auto-probe dimensions + queue 260p–1080p</td>
                  <td className="py-3 px-3 text-slate-400 font-sans">Media record with width/height, qualityStatus & stream URL</td>
                </tr>
                <tr>
                  <td className="py-3 px-3"><span className="px-2 py-0.5 rounded bg-blue-950 text-blue-400 font-bold">POST</span></td>
                  <td className="py-3 px-3 text-indigo-300 font-bold">/api/v1/media/:id/quality/:quality</td>
                  <td className="py-3 px-3 text-slate-300 font-sans">Save verified MP4 variant (260p, 360p, 460p, 720p, 1080p)</td>
                  <td className="py-3 px-3 text-slate-400 font-sans">Updated qualityFiles, qualities & qualityUrls</td>
                </tr>
                <tr>
                  <td className="py-3 px-3"><span className="px-2 py-0.5 rounded bg-emerald-950 text-emerald-400 font-bold">GET</span></td>
                  <td className="py-3 px-3 text-indigo-300 font-bold">/api/v1/hls/:id/master.m3u8</td>
                  <td className="py-3 px-3 text-slate-300 font-sans">HLS Adaptive Bitrate master playlist (?dataSaver=1, ?maxQuality=720p)</td>
                  <td className="py-3 px-3 text-slate-400 font-sans">application/vnd.apple.mpegurl ABR manifest</td>
                </tr>
                <tr>
                  <td className="py-3 px-3"><span className="px-2 py-0.5 rounded bg-blue-950 text-blue-400 font-bold">POST</span></td>
                  <td className="py-3 px-3 text-indigo-300 font-bold">/api/v1/media/:id/hls/:quality</td>
                  <td className="py-3 px-3 text-slate-300 font-sans">Upload HLS variant index.m3u8 & 2s TS/CMAF segments to storage</td>
                  <td className="py-3 px-3 text-slate-400 font-sans">Saved hlsFiles, hlsMasterUrl & dataSaverUrl</td>
                </tr>
                <tr>
                  <td className="py-3 px-3"><span className="px-2 py-0.5 rounded bg-blue-950 text-blue-400 font-bold">POST</span></td>
                  <td className="py-3 px-3 text-indigo-300 font-bold">/api/v1/social/like</td>
                  <td className="py-3 px-3 text-slate-300 font-sans">Like / Heart a video reel</td>
                  <td className="py-3 px-3 text-slate-400 font-sans">Updated like count & isLiked state</td>
                </tr>
                <tr>
                  <td className="py-3 px-3"><span className="px-2 py-0.5 rounded bg-blue-950 text-blue-400 font-bold">POST</span></td>
                  <td className="py-3 px-3 text-indigo-300 font-bold">/api/v1/social/comment</td>
                  <td className="py-3 px-3 text-slate-300 font-sans">Post comment on video</td>
                  <td className="py-3 px-3 text-slate-400 font-sans">New comment object</td>
                </tr>
                <tr>
                  <td className="py-3 px-3"><span className="px-2 py-0.5 rounded bg-emerald-950 text-emerald-400 font-bold">GET</span></td>
                  <td className="py-3 px-3 text-indigo-300 font-bold">/api/v1/social/monetization/:email</td>
                  <td className="py-3 px-3 text-slate-300 font-sans">Get creator wallet balance & views</td>
                  <td className="py-3 px-3 text-slate-400 font-sans">Wallet balance (₹), RPM, Total Earnings</td>
                </tr>
                <tr>
                  <td className="py-3 px-3"><span className="px-2 py-0.5 rounded bg-blue-950 text-blue-400 font-bold">POST</span></td>
                  <td className="py-3 px-3 text-indigo-300 font-bold">/api/v1/social/monetization/payout-setup</td>
                  <td className="py-3 px-3 text-slate-300 font-sans">Save Bank, PhonePe UPI, PAN Verification, Original Name & Address KYC</td>
                  <td className="py-3 px-3 text-slate-400 font-sans">Saved creator payout setup object</td>
                </tr>
                <tr>
                  <td className="py-3 px-3"><span className="px-2 py-0.5 rounded bg-blue-950 text-blue-400 font-bold">POST</span></td>
                  <td className="py-3 px-3 text-indigo-300 font-bold">/api/v1/social/monetization/payout</td>
                  <td className="py-3 px-3 text-slate-300 font-sans">Request Bank / PhonePe / UPI withdrawal with full KYC</td>
                  <td className="py-3 px-3 text-slate-400 font-sans">Payout transaction & updated wallet</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
