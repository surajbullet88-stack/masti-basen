// @ts-nocheck
import React, { useState, useEffect } from 'react';
import { 
  Zap, Copy, Check, Smartphone, Flame, 
  Code, RefreshCw, Globe, CheckCircle2,
  Heart, MessageCircle, Bookmark, Share2, UserCheck, Play, Eye,
  Sparkles, ShieldCheck, ArrowUpRight, Key, Lock, Terminal, Layers
} from 'lucide-react';
import { useToast } from './Toast';
import { useAuth } from '../context/AuthContext.js';
import { PUBLIC_SERVER_URL } from '../utils/apiUrl.js';

export const EasyConnectWizard: React.FC = () => {
  const { user, isAuthenticated, token } = useAuth();
  const { showToast } = useToast();
  const [copiedSection, setCopiedSection] = useState<string | null>(null);
  const [selectedTech, setSelectedTech] = useState<'masti_360' | 'replit_prompt' | 'flutter' | 'android_native' | 'reactnative' | 'curl'>('masti_360');
  const [testResult, setTestResult] = useState<any | null>(null);
  const [testingEndpoint, setTestingEndpoint] = useState(false);
  const [feedVideos, setFeedVideos] = useState<any[]>([]);
  const [apiKey, setApiKey] = useState<string>(user?.apiKey || 'SIGN_IN_TO_VIEW_YOUR_API_KEY');
  const [showKey, setShowKey] = useState<boolean>(false);

  // Automatically detect current server host origin
  const currentBaseUrl = PUBLIC_SERVER_URL;

  const copyCode = (code: string, label: string) => {
    navigator.clipboard.writeText(code);
    setCopiedSection(label);
    showToast('success', 'Copied!', 'Copied to clipboard.');
    setTimeout(() => setCopiedSection(null), 2500);
  };

  const masti360FullCode = `// ==============================================================
// 🌟 MASTI VIDEO APP -> MASTI BASH FULL 360° SYNC & INTEGRATION
// Includes: User ID, DP, Notifications, Likes, Comments, Shares,
// Followers, Following, Direct Chat, Monetization (₹) & UPI Payouts
// ==============================================================
import axios from 'axios';

const MASTI_BASH_API_URL = '${currentBaseUrl}';
let currentUserToken = null;
let currentApiKey = '${apiKey}';

/**
 * 1. AUTHENTICATE / LOGIN WITH USER EMAIL (Google / Phone / Email)
 * When a user logs in on Masti Video, sync email with Masti Base:
 */
export const loginOrSyncUserWithEmail = async (email, name, avatarUrl = '') => {
  const response = await axios.post(\`\${MASTI_BASH_API_URL}/api/auth/email-sync\`, {
    email,
    name,
    avatarUrl
  });

  if (response.data.success) {
    currentUserToken = response.data.token;
    currentApiKey = response.data.user.apiKey || currentApiKey;
    return response.data.user; // Contains id, email, name, avatarUrl, apiKey
  }
  throw new Error(response.data.error || 'Authentication failed');
};

/** Call immediately after Masti Video saves an edited profile. */
export const updateMyProfile = async ({ name, username, avatarUrl, bio }) => {
  if (!currentUserToken) throw new Error('Sign in to Masti Base before syncing your profile');
  const response = await axios.put(
    \`\${MASTI_BASH_API_URL}/api/videos/social/profile/me\`,
    { name, username, avatarUrl, bio },
    { headers: { Authorization: \`Bearer \${currentUserToken}\`, 'Content-Type': 'application/json' } }
  );
  return response.data.user; // Same permanent Masti Base ID, with the latest profile fields
};

/**
 * 2. GET FULL 360° SYNCED DATA FOR LOGGED-IN USER
 * Returns: User ID, DP, Notifications, Likes, Comments, Shares,
 * Followers, Following, Chat Threads & Monetization Wallet!
 */
export const getFullUserSyncedData = async (userEmailOrId) => {
  const response = await axios.get(\`\${MASTI_BASH_API_URL}/api/v1/social/user/\${encodeURIComponent(userEmailOrId)}/synced-profile\`, {
    headers: { 'x-api-key': currentApiKey }
  });
  return response.data.data;
};

/**
 * 3. GET UNLIMITED VIDEO REELS FEED
 * Returns: Video URL, Creator DP, Name, Likes Count, IsLiked, Followers
 */
export const getVideoFeed = async () => {
  const response = await axios.get(\`\${MASTI_BASH_API_URL}/api/videos/feed\`, {
    headers: { 'x-api-key': currentApiKey }
  });
  return response.data.data || [];
};

/**
 * 4. UPLOAD VIDEO LINKED TO USER EMAIL (Unlimited Size)
 */
export const uploadUserVideo = async (fileUri, fileName, userEmail, userName = '', title = '') => {
  const formData = new FormData();
  formData.append('files', {
    uri: fileUri,
    name: fileName,
    type: 'video/mp4'
  });
  formData.append('userEmail', userEmail); // 👈 Binds video to creator's profile
  formData.append('userName', userName);
  formData.append('title', title || fileName);
  formData.append('folder', 'mastivideo_feed');

  const response = await axios.post(\`\${MASTI_BASH_API_URL}/api/v1/media/upload\`, formData, {
    headers: {
      'x-api-key': currentApiKey,
      'Content-Type': 'multipart/form-data'
    }
  });
  return response.data;
};

/**
 * 5. SOCIAL ACTIONS (LIKE, COMMENT, SHARE, FOLLOW)
 */
export const likeVideo = async (mediaId, userId, userName) => {
  const res = await axios.post(\`\${MASTI_BASH_API_URL}/api/v1/social/like\`, { mediaId, userId, userName });
  return res.data;
};

export const commentOnVideo = async (mediaId, userId, userName, comment) => {
  const res = await axios.post(\`\${MASTI_BASH_API_URL}/api/v1/social/comment\`, { mediaId, userId, userName, comment });
  return res.data;
};

// 📌 Save / Bookmark Video (Live Toggle)
export const bookmarkVideo = async (mediaId, userId) => {
  const res = await axios.post(\`\${MASTI_BASH_API_URL}/api/v1/social/bookmark\`, { mediaId, userId });
  return res.data; // { success: true, isBookmarked: true/false, savesCount: number }
};

// 📌 Get All Saved Videos of a User
export const getUserSavedVideos = async (userEmailOrId) => {
  const res = await axios.get(\`\${MASTI_BASH_API_URL}/api/v1/social/bookmarks/\${encodeURIComponent(userEmailOrId)}\`, {
    headers: { 'x-api-key': currentApiKey }
  });
  return res.data.data || [];
};

// ↗️ Share Video (Increment Share Count & Track Platform)
export const shareVideo = async (mediaId, platform = 'whatsapp', userId = '', userName = '') => {
  const res = await axios.post(\`\${MASTI_BASH_API_URL}/api/v1/social/share\`, { mediaId, platform, userId, userName });
  return res.data; // { success: true, sharesCount: number }
};

export const followCreator = async (creatorId, creatorName, myUserId, myName) => {
  const res = await axios.post(\`\${MASTI_BASH_API_URL}/api/v1/social/follow\`, {
    targetUserId: creatorId,
    targetUserName: creatorName,
    followerId: myUserId,
    followerName: myName
  });
  return res.data;
};

/**
 * 6. DIRECT 1-TO-1 CHAT MESSAGES
 */
export const sendChatMessage = async (senderId, senderName, receiverId, receiverName, message) => {
  const res = await axios.post(\`\${MASTI_BASH_API_URL}/api/v1/social/chat/send\`, {
    senderId,
    senderName,
    receiverId,
    receiverName,
    message
  });
  return res.data;
};

/**
 * 7. USER NOTIFICATIONS
 */
export const getUserNotifications = async (userId) => {
  const res = await axios.get(\`\${MASTI_BASH_API_URL}/api/v1/social/notifications/\${userId}\`);
  return res.data.data;
};

/**
 * 8. MONETIZATION EARNINGS & MANUAL PAYOUT REQUESTS (₹)
 */
export const getMonetizationData = async (userEmailOrId) => {
  const res = await axios.get(\`\${MASTI_BASH_API_URL}/api/v1/social/monetization/\${encodeURIComponent(userEmailOrId)}\`);
  return res.data.data; // { walletBalance, totalEarnings, rpm: 28.50, totalViews, payouts }
};

export const requestUpiPayout = async (userId, amount, upiId, panNumber, panHolderName) => {
  const res = await axios.post(\`\${MASTI_BASH_API_URL}/api/v1/social/monetization/payout\`, {
    userId,
    amount,
    method: 'upi',
    accountInfo: upiId,
    panNumber,
    panHolderName
  });
  return res.data;
};`;

  const fetchQuickKey = async () => {
    if (!isAuthenticated || !user) {
      setApiKey('SIGN_IN_TO_VIEW_YOUR_API_KEY');
      return;
    }
    if (user.apiKey) {
      setApiKey(user.apiKey);
    }
    try {
      const savedToken = token || (typeof window !== 'undefined' ? localStorage.getItem('mb_token') : null);
      if (!savedToken) return;
      const res = await fetch('/api/auth/quick-key', {
        headers: { Authorization: `Bearer ${savedToken}` }
      });
      const data = await res.json();
      if (data.apiKey) {
        setApiKey(data.apiKey);
      }
    } catch {
      // keep user key if already present
    }
  };

  const handleTestConnection = async () => {
    setTestingEndpoint(true);
    try {
      const headers: Record<string, string> = {};
      if (isAuthenticated && apiKey && !apiKey.includes('SIGN_IN')) {
        headers['x-api-key'] = apiKey;
      }
      const res = await fetch('/api/videos/feed', {
        headers
      });
      const data = await res.json();
      setTestResult(data);
      if (data.data && Array.isArray(data.data)) {
        setFeedVideos(data.data);
      }
      showToast('API Key Valid! Live Video Feed Loaded.', 'success');
    } catch (err: any) {
      setTestResult({ error: err.message || 'Failed to reach server' });
      showToast('Connection failed. Check network.', 'error');
    } finally {
      setTestingEndpoint(false);
    }
  };

  useEffect(() => {
    fetchQuickKey();
    handleTestConnection();
  }, [isAuthenticated, user?.id, user?.apiKey]);

  // Compact, Step-by-Step Replit One-Prompt Integration (Matches ConnectHub Master Prompt)
  const replitAiPrompt = `Connect this Masti Video App to our live MastiBase Backend API in one clean pass. Replace all mock data and local Firestore counts with real API calls.

0. DO THIS FIRST (SINGLE CLIENT + STARTUP CHECK):
- Create ONE shared API service file (e.g. src/services/mastiApi.ts or lib/services/masti_api.dart) and route every screen through it.
- Save MASTI_BASE_URL="${currentBaseUrl}" and MASTI_API_KEY="${apiKey}" in Replit Secrets / env config (never commit secrets to git).
- Attach these headers on EVERY API request:
  * "x-api-key": MASTI_API_KEY
  * "Authorization": "Bearer <savedMastiToken_or_FirebaseIdToken>" (after login)
  * "x-user-id": "<logged_in_user_id_or_email>"
- Unwrap responses safely via: res.data ?? res.videos ?? res.feed ?? res.user ?? res.challenges ?? res.
- Startup Health Check: Call GET ${currentBaseUrl}/api (expect 200) and GET ${currentBaseUrl}/api/videos/feed immediately after wiring to confirm live connection.

1. AUTH, CREDENTIALS & 2-WAY PROFILE SYNC:
- Creator Email: "${user?.email || 'your-email@gmail.com'}"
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

  const flutterOneFileCode = `// ==============================================================
// 📱 MASTI VIDEO APP (APK / REPLIT) -> FLUTTER CONNECTOR
// File Location: lib/services/masti_api.dart
// ==============================================================

import 'dart:convert';
import 'package:http/http.dart' as http;
import 'package:firebase_auth/firebase_auth.dart';

class MastiApi {
  // 🌐 1. Live MastiBase Server URL
  static const String baseUrl = '${currentBaseUrl}';

  // 🔑 2. Live MastiBase API Key
  static const String apiKey = '${apiKey}';

  // 🛡️ 3. Request Headers with API Key & Firebase Token
  static Future<Map<String, String>> _getHeaders() async {
    final user = FirebaseAuth.instance.currentUser;
    final token = await user?.getIdToken();
    return {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'x-api-key': apiKey, // 🔑 Direct API Key Authorization
      if (token != null) 'Authorization': 'Bearer $token',
    };
  }

  // 🎬 4. UNLIMITED VIDEO FEED (Includes Likes, Comments, Creator DP, Name, Caption & Followers)
  static Future<List<dynamic>> getVideoFeed() async {
    try {
      final response = await http.get(
        Uri.parse('$baseUrl/api/videos/feed'),
        headers: await _getHeaders(),
      );
      if (response.statusCode == 200) {
        final json = jsonDecode(response.body);
        return json['data'] ?? [];
      }
    } catch (e) {
      print('Error fetching feed: $e');
    }
    return [];
  }

  // 📤 5. UPLOAD VIDEO (Unlimited 4K/HD Video Size)
  static Future<bool> uploadVideo({
    required String filePath,
    required String title,
    String description = '',
  }) async {
    try {
      final user = FirebaseAuth.instance.currentUser;
      final token = await user?.getIdToken();

      var request = http.MultipartRequest('POST', Uri.parse('$baseUrl/api/videos/upload'));
      request.headers['x-api-key'] = apiKey;
      if (token != null) request.headers['Authorization'] = 'Bearer $token';
      request.fields['title'] = title;
      request.fields['description'] = description;
      request.files.add(await http.MultipartFile.fromPath('file', filePath));

      var streamedResponse = await request.send();
      return streamedResponse.statusCode == 200 || streamedResponse.statusCode == 201;
    } catch (e) {
      print('Error uploading video: $e');
      return false;
    }
  }

  // ❤️ 6. LIKE / UNLIKE VIDEO
  static Future<bool> toggleLike(String videoId) async {
    final response = await http.post(
      Uri.parse('$baseUrl/api/videos/social/videos/$videoId/like'),
      headers: await _getHeaders(),
    );
    return response.statusCode == 200;
  }

  // 🔖 7. SAVE / BOOKMARK VIDEO
  static Future<bool> toggleSave(String videoId) async {
    final response = await http.post(
      Uri.parse('$baseUrl/api/videos/social/videos/$videoId/save'),
      headers: await _getHeaders(),
    );
    return response.statusCode == 200;
  }

  // 💬 8. POST COMMENT
  static Future<bool> postComment(String videoId, String text) async {
    final response = await http.post(
      Uri.parse('$baseUrl/api/videos/social/videos/$videoId/comments'),
      headers: await _getHeaders(),
      body: jsonEncode({'text': text}),
    );
    return response.statusCode == 200 || response.statusCode == 201;
  }

  // 👥 9. FOLLOW / UNFOLLOW CREATOR
  static Future<bool> toggleFollow(String creatorUserId) async {
    final response = await http.post(
      Uri.parse('$baseUrl/api/videos/social/users/$creatorUserId/follow'),
      headers: await _getHeaders(),
    );
    return response.statusCode == 200;
  }

  // 👤 10. PROFILE & EARNINGS
  static Future<Map<String, dynamic>?> getMyProfile() async {
    final response = await http.get(
      Uri.parse('$baseUrl/api/videos/social/profile/me'),
      headers: await _getHeaders(),
    );
    if (response.statusCode == 200) {
      return jsonDecode(response.body)['data'];
    }
    return null;
  }

  // Call after saving the profile in Masti Video; use the signed-in user's token, not the shared API key.
  static Future<Map<String, dynamic>> updateMyProfile({
    required String name,
    required String username,
    required String avatarUrl,
    String bio = '',
  }) async {
    final user = FirebaseAuth.instance.currentUser;
    final token = await user?.getIdToken();
    if (token == null) throw StateError('Sign in before syncing your profile');
    final response = await http.put(
      Uri.parse('$baseUrl/api/videos/social/profile/me'),
      headers: {
        'Authorization': 'Bearer $token',
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: jsonEncode({'name': name, 'username': username, 'avatarUrl': avatarUrl, 'bio': bio}),
    );
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw Exception('Profile sync failed: HTTP 4{response.statusCode}');
    }
    return jsonDecode(response.body)['user'];
  }
}
`;

  const androidNativeCode = `// ==============================================================
// 📱 ANDROID APK (KOTLIN) -> CONNECTOR WITH API KEY
// File Location in Android / Replit: MastiApi.kt
// ==============================================================

package com.mastivideo.app

import com.google.firebase.auth.FirebaseAuth
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import java.io.IOException
import org.json.JSONObject

object MastiApi {
    const val BASE_URL = "${currentBaseUrl}"
    const val API_KEY = "${apiKey}"
    private val client = OkHttpClient()

    private fun buildRequest(url: String): Request.Builder {
        val builder = Request.Builder().url(url)
        builder.header("x-api-key", API_KEY)
        val user = FirebaseAuth.getInstance().currentUser
        if (user != null) {
            user.getIdToken(false).addOnSuccessListener { res ->
                if (res.token != null) builder.header("Authorization", "Bearer \${res.token}")
            }
        }
        return builder
    }

    // 1. Fetch Unlimited Video Feed with Profile, DP, Likes
    fun fetchFeed(onSuccess: (String) -> Unit, onError: (String) -> Unit) {
        val req = buildRequest("$BASE_URL/api/videos/feed").build()
        client.newCall(req).enqueue(object : Callback {
            override fun onResponse(call: Call, response: Response) {
                onSuccess(response.body?.string() ?: "[]")
            }
            override fun onFailure(call: Call, e: IOException) {
                onError(e.message ?: "Network error")
            }
        })
    }

    // 2. Upload Video with API Key
    fun uploadVideo(file: File, title: String, onSuccess: () -> Unit, onError: (String) -> Unit) {
        val mediaType = "video/mp4".toMediaTypeOrNull()
        val requestBody = MultipartBody.Builder()
            .setType(MultipartBody.FORM)
            .addFormDataPart("title", title)
            .addFormDataPart("file", file.name, file.asRequestBody(mediaType))
            .build()

        val req = Request.Builder()
            .url("$BASE_URL/api/videos/upload")
            .header("x-api-key", API_KEY)
            .post(requestBody)
            .build()

        client.newCall(req).enqueue(object : Callback {
            override fun onResponse(call: Call, response: Response) {
                if (response.isSuccessful) onSuccess() else onError("HTTP \${response.code}")
            }
            override fun onFailure(call: Call, e: IOException) {
                onError(e.message ?: "Upload failed")
            }
        })
    }

    // Call after saving the profile in Masti Video; the signed-in Firebase user selects the same account.
    fun updateMyProfile(name: String, username: String, avatarUrl: String, bio: String = "", onResult: (String?) -> Unit) {
        val user = FirebaseAuth.getInstance().currentUser
        if (user == null) { onResult("Sign in before syncing your profile"); return }
        user.getIdToken(false).addOnSuccessListener { result ->
            val token = result.token
            if (token == null) { onResult("Could not get the signed-in user's token"); return@addOnSuccessListener }
            val payload = JSONObject().put("name", name).put("username", username).put("avatarUrl", avatarUrl).put("bio", bio)
            val body = payload.toString().toRequestBody("application/json; charset=utf-8".toMediaTypeOrNull())
            val request = Request.Builder()
                .url("$BASE_URL/api/videos/social/profile/me")
                .header("Authorization", "Bearer $token")
                .put(body)
                .build()
            client.newCall(request).enqueue(object : Callback {
                override fun onResponse(call: Call, response: Response) {
                    onResult(if (response.isSuccessful) response.body?.string() else "HTTP 4{response.code}")
                }
                override fun onFailure(call: Call, e: IOException) { onResult(e.message ?: "Profile sync failed") }
            })
        }.addOnFailureListener { error -> onResult(error.message ?: "Profile sync failed") }
    }

    // 3. Like Video
    fun toggleLike(videoId: String, callback: () -> Unit) {
        val req = Request.Builder()
            .url("$BASE_URL/api/videos/social/videos/$videoId/like")
            .header("x-api-key", API_KEY)
            .post(RequestBody.create(null, ByteArray(0)))
            .build()
        client.newCall(req).enqueue(object: Callback {
            override fun onResponse(call: Call, response: Response) { callback() }
            override fun onFailure(call: Call, e: IOException) {}
        })
    }
}
`;

  const reactNativeCode = `// ==============================================================
// 📱 REACT NATIVE / EXPO APK -> CONNECTOR WITH API KEY
// File Location in Replit: services/mastiApi.js
// ==============================================================

import auth from '@react-native-firebase/auth';

const BASE_URL = '${currentBaseUrl}';
const API_KEY = '${apiKey}';

async function getHeaders() {
  const user = auth().currentUser;
  const token = user ? await user.getIdToken() : null;
  return {
    'Content-Type': 'application/json',
    'x-api-key': API_KEY,
    ...(token ? { Authorization: \`Bearer \${token}\` } : {}),
  };
}

export const MastiApi = {
  // 1. Get Unlimited Video Feed
  getVideoFeed: async () => {
    const headers = await getHeaders();
    const res = await fetch(\`\${BASE_URL}/api/videos/feed\`, { headers });
    const json = await res.json();
    return json.data || [];
  },

  // 2. Like Video
  toggleLike: async (videoId) => {
    const headers = await getHeaders();
    const res = await fetch(\`\${BASE_URL}/api/videos/social/videos/\${videoId}/like\`, {
      method: 'POST',
      headers,
    });
    return res.json();
  },

  // 3. Save / Bookmark Video
  toggleSave: async (videoId) => {
    const headers = await getHeaders();
    const res = await fetch(\`\${BASE_URL}/api/videos/social/videos/\${videoId}/save\`, {
      method: 'POST',
      headers,
    });
    return res.json();
  },

  // 4. Get Current User Profile
  getMyProfile: async () => {
    const headers = await getHeaders();
    const res = await fetch(\`\${BASE_URL}/api/videos/social/profile/me\`, { headers });
    return res.json();
  },

  // Call after Masti Video saves the profile. Omitting the shared API key keeps the update tied to this signed-in user.
  updateMyProfile: async ({ name, username, avatarUrl, bio = '' }) => {
    const user = auth().currentUser;
    if (!user) throw new Error('Sign in before syncing your profile');
    const token = await user.getIdToken();
    const res = await fetch(\`\${BASE_URL}/api/videos/social/profile/me\`, {
      method: 'PUT',
      headers: { Authorization: \`Bearer \${token}\`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, username, avatarUrl, bio }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || 'Profile sync failed');
    return json.user;
  }
};
`;

  const curlCode = `# 1. Fetch Video Feed with API Key
curl -X GET "${currentBaseUrl}/api/videos/feed" \\
  -H "x-api-key: ${apiKey}"

# 2. Like a Video with API Key
curl -X POST "${currentBaseUrl}/api/videos/social/videos/med_video1/like" \\
  -H "x-api-key: ${apiKey}"

# 3. Post a Comment
curl -X POST "${currentBaseUrl}/api/videos/social/videos/med_video1/comments" \\
  -H "x-api-key: ${apiKey}" \\
  -H "Content-Type: application/json" \\
  -d '{"text": "Bhai mast video hai! 🔥"}'

# 4. Sync a profile edit using the signed-in user's token (never a shared API key)
curl -X PUT "${currentBaseUrl}/api/videos/social/profile/me" \\
  -H "Authorization: Bearer $MASTI_USER_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"name":"Masti Creator","username":"masti_creator","avatarUrl":"https://example.com/dp.jpg","bio":""}'
`;

  // Sample or live video item
  const sampleVideo = feedVideos.length > 0 ? feedVideos[0] : {
    id: "med_video1",
    title: "Super Dance Reel 💃",
    caption: "#masti #trending #dance viral short by Masti Creator",
    videoUrl: "/sample_video_1.mp4",
    thumbnailUrl: "/sample_thumb_1.jpg",
    profile: {
      id: user?.id || "usr_creator",
      name: user?.name || "Masti Creator",
      username: "masti_creator",
      avatarUrl: "https://api.dicebear.com/7.x/bottts/svg?seed=creator",
      followersCount: 1420,
      followingCount: 230,
      isVerified: true
    },
    social: {
      likes: 540,
      comments: 62,
      shares: 110,
      saves: 85,
      isLiked: true,
      isSaved: false,
      isFollowingCreator: true
    }
  };

  return (
    <div id="apk-connect-wizard" className="w-full max-w-6xl mx-auto space-y-6">
      {/* Top Banner */}
      <div className="p-6 sm:p-8 rounded-3xl bg-gradient-to-r from-emerald-950 via-slate-900 to-indigo-950 border border-emerald-500/40 shadow-2xl relative overflow-hidden">
        <div className="relative z-10 space-y-4">
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-500/20 border border-emerald-500/50 text-emerald-300 text-xs font-black uppercase tracking-wider">
            <Key className="w-4 h-4 text-emerald-400" />
            Live API Key & Replit Connect
          </div>

          <h1 className="text-2xl sm:text-4xl font-black text-white tracking-tight">
            MastiBase Live API Key & Replit Connection
          </h1>
          <p className="text-sm sm:text-base text-slate-300 max-w-2xl leading-relaxed">
            Replit ya kisi bhi mobile app me ye <span className="text-emerald-400 font-bold">Live API Key</span> daalein — aapka video feed, likes, comments, DP aur user data turant connect ho jayega!
          </p>

          {/* Quick Server Details & Test */}
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <div className="flex items-center gap-2 bg-slate-950/90 border border-slate-700/80 rounded-xl px-4 py-2.5">
              <Globe className="w-4 h-4 text-emerald-400" />
              <span className="text-xs text-slate-400">Base URL:</span>
              <span className="text-xs font-mono font-bold text-emerald-300 select-all">{currentBaseUrl}</span>
              <button
                onClick={() => copyCode(currentBaseUrl, 'server-url')}
                className="ml-1 p-1 hover:bg-slate-800 rounded text-slate-400 hover:text-white transition-colors"
                title="Copy URL"
              >
                {copiedSection === 'server-url' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>

            <button
              onClick={handleTestConnection}
              disabled={testingEndpoint}
              className="flex items-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white text-xs font-bold rounded-xl shadow-lg shadow-emerald-600/30 transition-all cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${testingEndpoint ? 'animate-spin' : ''}`} />
              <span>{testingEndpoint ? 'Verifying Key...' : 'Test API Key Connection'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* HIGHLIGHTED API KEY BOX */}
      <div className="bg-gradient-to-b from-slate-900 to-slate-950 border-2 border-emerald-500/60 rounded-3xl p-6 shadow-xl space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-emerald-500/20 border border-emerald-500/50 flex items-center justify-center text-emerald-400 shadow-md shadow-emerald-500/20">
              <Key className="w-5 h-5" />
            </div>
            <div>
              <div className="text-xs font-mono font-bold text-emerald-400 uppercase tracking-wider">
                MastiBase Live Project Secret API Key
              </div>
              <div className="text-sm font-bold text-white">
                Replit Secrets (`MASTI_API_KEY`) ya `x-api-key` header me use karein
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowKey(!showKey)}
              className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-300 hover:text-white transition-colors"
            >
              {showKey ? 'Hide Key' : 'Show Key'}
            </button>
            <button
              onClick={() => copyCode(apiKey, 'master-api-key')}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-lg shadow-emerald-600/30 transition-all cursor-pointer"
            >
              {copiedSection === 'master-api-key' ? <Check className="w-4 h-4 text-emerald-200" /> : <Copy className="w-4 h-4" />}
              <span>{copiedSection === 'master-api-key' ? 'API Key Copied!' : 'Copy API Key'}</span>
            </button>
          </div>
        </div>

        {/* Key Display & Replit Secret Config */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pt-1">
          <div className="md:col-span-8 p-3 rounded-2xl bg-slate-950 border border-slate-800 flex items-center justify-between">
            <div className="space-y-0.5 overflow-hidden">
              <div className="text-[10px] text-slate-400 uppercase font-mono">API Key Value</div>
              <div className="font-mono text-xs sm:text-sm font-bold text-emerald-300 truncate">
                {showKey ? apiKey : `${apiKey.slice(0, 10)}••••••••••••••••••••`}
              </div>
            </div>
            <button
              onClick={() => copyCode(apiKey, 'api-key-val')}
              className="p-2 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-white transition-colors"
              title="Copy"
            >
              {copiedSection === 'api-key-val' ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
            </button>
          </div>

          <div className="md:col-span-4 p-3 rounded-2xl bg-slate-950 border border-slate-800 space-y-0.5">
            <div className="text-[10px] text-slate-400 uppercase font-mono">Header Name</div>
            <div className="font-mono text-xs font-bold text-cyan-300">
              x-api-key: {isAuthenticated ? (showKey ? apiKey.slice(0, 12) + '...' : 'mb_live_...') : 'SIGN_IN_TO_VIEW'}
            </div>
          </div>
        </div>
      </div>

      {/* 3 Step Replit Quick Guide */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="p-5 rounded-2xl bg-slate-900/70 border border-slate-800 flex flex-col justify-between">
          <div className="space-y-2">
            <div className="w-8 h-8 rounded-xl bg-orange-500/20 text-orange-400 flex items-center justify-center font-black text-sm">
              1
            </div>
            <h3 className="text-sm font-bold text-white">Replit Open Karein</h3>
            <p className="text-xs text-slate-400">
              Apne Replit project me jayein aur Replit AI / Assistant chat open karein.
            </p>
          </div>
          <div className="mt-3 text-[11px] text-orange-400 font-semibold">replit.com</div>
        </div>

        <div className="p-5 rounded-2xl bg-slate-900/70 border border-slate-800 flex flex-col justify-between">
          <div className="space-y-2">
            <div className="w-8 h-8 rounded-xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center font-black text-sm">
              2
            </div>
            <h3 className="text-sm font-bold text-white">Copy Replit Prompt (With Key)</h3>
            <p className="text-xs text-slate-400">
              Neeche diya gaya Replit AI Prompt copy karke Replit Chat me bhej dein.
            </p>
          </div>
          <div className="mt-3 text-[11px] text-emerald-400 font-semibold">Pre-Configured with API Key</div>
        </div>

        <div className="p-5 rounded-2xl bg-slate-900/70 border border-slate-800 flex flex-col justify-between">
          <div className="space-y-2">
            <div className="w-8 h-8 rounded-xl bg-cyan-500/20 text-cyan-400 flex items-center justify-center font-black text-sm">
              3
            </div>
            <h3 className="text-sm font-bold text-white">Replit Connect Kar Dega</h3>
            <p className="text-xs text-slate-400">
              Replit saari video screens, like buttons aur profile data ko turant connect kar dega!
            </p>
          </div>
          <div className="mt-3 text-[11px] text-cyan-400 font-semibold">Done in 30 Seconds!</div>
        </div>
      </div>

      {/* Main Code & Replit Prompt Section */}
      <div className="bg-slate-900/90 border border-slate-800 rounded-3xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-800">
          <div>
            <h2 className="text-lg font-bold text-white flex items-center gap-2">
              <Code className="w-5 h-5 text-emerald-400" />
              <span>Replit AI Prompt & Connector Codes (Pre-loaded with API Key)</span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Replit AI Prompt select karein aur copy karke Replit me paste kar dein:
            </p>
          </div>

          {/* Platform Switcher */}
          <div className="flex items-center gap-1.5 p-1 bg-slate-950 rounded-xl border border-slate-800 flex-wrap">
            <button
              onClick={() => setSelectedTech('masti_360')}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
                selectedTech === 'masti_360' 
                  ? 'bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-md' 
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <span>📱 Masti Video App (Full 360°)</span>
            </button>
            <button
              onClick={() => setSelectedTech('replit_prompt')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
                selectedTech === 'replit_prompt' 
                  ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow-md' 
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              ⚡ Replit AI Prompt
            </button>
            <button
              onClick={() => setSelectedTech('flutter')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
                selectedTech === 'flutter' 
                  ? 'bg-gradient-to-r from-emerald-600 to-cyan-600 text-white shadow-md' 
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Flutter (Dart)
            </button>
            <button
              onClick={() => setSelectedTech('android_native')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
                selectedTech === 'android_native' 
                  ? 'bg-gradient-to-r from-emerald-600 to-green-600 text-white shadow-md' 
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Android (Kotlin)
            </button>
            <button
              onClick={() => setSelectedTech('reactnative')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
                selectedTech === 'reactnative' 
                  ? 'bg-gradient-to-r from-indigo-600 to-purple-600 text-white shadow-md' 
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              React Native
            </button>
            <button
              onClick={() => setSelectedTech('curl')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
                selectedTech === 'curl' 
                  ? 'bg-gradient-to-r from-slate-700 to-slate-600 text-white shadow-md' 
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              cURL / Terminal
            </button>
          </div>
        </div>

        {/* Code Box */}
        <div className="relative rounded-2xl bg-slate-950 border border-slate-800/90 overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 bg-slate-900/80 border-b border-slate-800 text-xs font-mono text-slate-400">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
              <span className="text-white font-bold">
                {selectedTech === 'masti_360' && '🌟 Masti Video App Full 360° SDK (User ID, DP, Notifs, Monetization & Feed)'}
                {selectedTech === 'replit_prompt' && '💬 Copy & Paste into Replit Chat'}
                {selectedTech === 'flutter' && '📁 lib/services/masti_api.dart'}
                {selectedTech === 'android_native' && '📁 MastiApi.kt'}
                {selectedTech === 'reactnative' && '📁 services/mastiApi.js'}
                {selectedTech === 'curl' && '💻 Terminal / cURL Commands'}
              </span>
            </div>

            <button
              onClick={() => {
                const code = selectedTech === 'masti_360'
                  ? masti360FullCode
                  : selectedTech === 'replit_prompt' 
                  ? replitAiPrompt 
                  : selectedTech === 'flutter' 
                  ? flutterOneFileCode 
                  : selectedTech === 'android_native' 
                  ? androidNativeCode 
                  : selectedTech === 'reactnative' 
                  ? reactNativeCode 
                  : curlCode;
                copyCode(code, 'apk-file');
              }}
              className="flex items-center gap-1.5 px-4 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-lg shadow transition-all cursor-pointer"
            >
              {copiedSection === 'apk-file' ? <Check className="w-3.5 h-3.5 text-emerald-200" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedSection === 'apk-file' ? 'Copied!' : selectedTech === 'replit_prompt' ? 'Copy Replit Prompt' : 'Copy Full File'}</span>
            </button>
          </div>

          <pre className="p-4 text-xs font-mono text-emerald-400/90 overflow-x-auto max-h-[460px] overflow-y-auto leading-relaxed">
            {selectedTech === 'masti_360' && masti360FullCode}
            {selectedTech === 'replit_prompt' && replitAiPrompt}
            {selectedTech === 'flutter' && flutterOneFileCode}
            {selectedTech === 'android_native' && androidNativeCode}
            {selectedTech === 'reactnative' && reactNativeCode}
            {selectedTech === 'curl' && curlCode}
          </pre>
        </div>
      </div>
    </div>
  );
};
