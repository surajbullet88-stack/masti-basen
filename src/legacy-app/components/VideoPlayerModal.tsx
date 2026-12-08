// @ts-nocheck
import React, { useRef, useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { MediaFile, VideoQualityLevel } from '../types.js';
import { useToast } from './Toast.js';
import { formatBytes, formatDate, resolveMediaUrl, api, apiUrl, toAbsoluteShareUrl } from '../services/api.js';
import { useAuth } from '../context/AuthContext.js';
import { CommentsDrawer } from './CommentsDrawer.js';
import { RichCaption } from './RichCaption.js';
import { Button } from '@/components/ui/button';
import { restorePlaybackQuality } from '../utils/playbackQuality';
import { getEligibleQualitiesForMedia } from '../utils/autoQualityQueue';
import Hls from 'hls.js';
import {
  readBrowserNetworkSnapshot,
  selectAdaptiveQuality,
  computeBufferHealthSeconds,
  computeHlsAutoLevelCapIndex,
  getSavedDataSaverEnabled,
  setSavedDataSaverEnabled,
  buildHlsMasterStreamUrl,
  prebufferNextVideo,
  type NetworkSnapshot,
} from '../utils/adaptiveStreaming';
import {
  X,
  Play,
  Pause,
  Volume2,
  VolumeX,
  Maximize,
  Copy,
  Download,
  Code,
  Check,
  Film,
  Layers,
  Sparkles,
  AlertCircle,
  RefreshCw,
  ExternalLink,
  RotateCcw,
  RotateCw,
  Tv,
  Monitor,
  Heart,
  MessageSquare,
  Share2,
  Bookmark,
  User as UserIcon,
  UserPlus,
  UserCheck,
  CheckCircle2,
  Globe,
  MessageCircle,
  Music,
  Link as LinkIcon,
  Edit2,
  Save,
  Settings,
  Sliders,
  Eye,
  Wifi,
  ChevronLeft,
  ChevronRight
} from 'lucide-react';

const UniqueMastiVerifiedBadge = ({ className = "w-3.5 h-3.5" }: { className?: string }) => (
  <svg 
    aria-label="Verified" 
    className={`shrink-0 drop-shadow-[0_0_3px_rgba(168,85,247,0.6)] ${className}`} 
    viewBox="0 0 100 100" 
    fill="none" 
    xmlns="http://www.w3.org/2000/svg"
  >
    <defs>
      <linearGradient id="mastiPremiumGrad" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stopColor="#00F0FF" />
        <stop offset="50%" stopColor="#8A2BE2" />
        <stop offset="100%" stopColor="#FF1493" />
      </linearGradient>
    </defs>
    <path d="M50 0L64.4 12.5H82.5V30.6L100 50L82.5 69.4V87.5H64.4L50 100L35.6 87.5H17.5V69.4L0 50L17.5 30.6V12.5H35.6L50 0Z" fill="url(#mastiPremiumGrad)" />
    <path d="M35 50L45 60L65 40" stroke="white" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>
);

interface VideoPlayerModalProps {
  media: MediaFile | null;
  onClose: () => void;
  onMediaUpdated?: (updated: MediaFile) => void;
  nextVideo?: MediaFile | null;
  prevVideo?: MediaFile | null;
  onSelectVideo?: (media: MediaFile) => void;
}

export const VideoPlayerModal: React.FC<VideoPlayerModalProps> = ({
  media,
  onClose,
  onMediaUpdated,
  nextVideo,
  prevVideo,
  onSelectVideo,
}) => {
  const [currentMedia, setCurrentMedia] = useState<MediaFile | null>(media);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [hasError, setHasError] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState<number>(media?.duration || 0);
  const [videoDimensions, setVideoDimensions] = useState<{ width: number; height: number } | null>(
    media?.width && media?.height ? { width: media.width, height: media.height } : null
  );
  const [playbackRate, setPlaybackRate] = useState(1);
  const [copiedType, setCopiedType] = useState<string | null>(null);
  const [isLiked, setIsLiked] = useState(false);
  const [isBookmarked, setIsBookmarked] = useState(false);
  const [bookmarksCount, setBookmarksCount] = useState(0);
  const [likesCount, setLikesCount] = useState(media?.likesCount || 0);
  const [commentsCount, setCommentsCount] = useState(media?.commentsCount || 0);
  const [sharesCount, setSharesCount] = useState(media?.sharesCount || 0);
  const [viewsCount, setViewsCount] = useState(media?.viewsCount || 0);
  const recordedViewIdsRef = useRef<Set<string>>(new Set());
  const watchTrackerRef = useRef<{
    mediaId: string;
    viewerId?: string;
    watchedSeconds: number;
    lastPlaybackTime: number;
    duration: number;
    loopCount: number;
    sent: boolean;
    watchSessionId: string | null;
    watchSessionPromise: Promise<string | null> | null;
    watchSessionFinishPromise: Promise<void> | null;
  }>({
    mediaId: '',
    viewerId: undefined,
    watchedSeconds: 0,
    lastPlaybackTime: 0,
    duration: 0,
    loopCount: 0,
    sent: false,
    watchSessionId: null,
    watchSessionPromise: null,
    watchSessionFinishPromise: null,
  });

  const startVerifiedWatchSession = (tracker: any) => {
    if (!tracker?.mediaId || tracker.watchSessionPromise || tracker.watchSessionId) return;
    if (tracker.watchSessionFinishPromise) {
      void tracker.watchSessionFinishPromise.finally(() => startVerifiedWatchSession(tracker));
      return;
    }
    tracker.watchSessionPromise = api.startVerifiedWatchSession(tracker.mediaId)
      .then((response: any) => {
        const sessionId = response?.success && typeof response.watchSessionId === 'string'
          ? response.watchSessionId
          : null;
        tracker.watchSessionId = sessionId;
        return sessionId;
      })
      .catch(() => null);
  };

  const finishVerifiedWatchSession = (tracker: any) => {
    if (!tracker || (!tracker.watchSessionPromise && !tracker.watchSessionId)) return Promise.resolve();
    if (tracker.watchSessionFinishPromise) return tracker.watchSessionFinishPromise;
    tracker.watchSessionFinishPromise = (async () => {
      const sessionId = tracker.watchSessionId || await tracker.watchSessionPromise;
      if (sessionId) {
        await api.completeVerifiedWatchSession(tracker.mediaId, sessionId).catch(() => {});
      }
      tracker.watchSessionId = null;
      tracker.watchSessionPromise = null;
    })().finally(() => {
      tracker.watchSessionFinishPromise = null;
    });
    return tracker.watchSessionFinishPromise;
  };
  const [showCommentsDrawer, setShowCommentsDrawer] = useState(false);

  // Video Quality Control State (Low, High, Medium, Auto, 260p, 360p, 460p, 720p, 1080p)
  const [selectedQuality, setSelectedQuality] = useState<VideoQualityLevel | 'auto'>('auto');
  const [dataSaverEnabled, setDataSaverEnabled] = useState<boolean>(() => getSavedDataSaverEnabled());
  const [measuredMbps, setMeasuredMbps] = useState<number | undefined>(undefined);
  const [bufferHealthSec, setBufferHealthSec] = useState<number>(4.0);
  const [stallCount, setStallCount] = useState<number>(0);
  const [networkSnapshot, setNetworkSnapshot] = useState<NetworkSnapshot>(() => readBrowserNetworkSnapshot());
  const [hlsActiveQuality, setHlsActiveQuality] = useState<string | null>(null);
  const [hlsModeActive, setHlsModeActive] = useState<boolean>(false);
  const [hlsFallbackMp4, setHlsFallbackMp4] = useState<boolean>(false);
  const [fallbackStage, setFallbackStage] = useState<'none' | 'auto' | 'direct'>('none');
  const [hasPlaybackStarted, setHasPlaybackStarted] = useState<boolean>(false);
  const [prebufferStatus, setPrebufferStatus] = useState<string | null>(null);
  const autoMutedByPolicyRef = useRef<boolean>(false);
  const prevMp4TrackRef = useRef<{ mediaId: string; url: string }>({ mediaId: '', url: '' });

  useEffect(() => {
    const refreshNetwork = () => {
      setNetworkSnapshot(readBrowserNetworkSnapshot(measuredMbps, bufferHealthSec, stallCount));
    };
    refreshNetwork();
    const nav = typeof navigator !== 'undefined' ? (navigator as any) : null;
    const conn = nav?.connection || nav?.mozConnection || nav?.webkitConnection;
    if (conn && typeof conn.addEventListener === 'function') {
      conn.addEventListener('change', refreshNetwork);
      return () => conn.removeEventListener('change', refreshNetwork);
    }
  }, [measuredMbps, bufferHealthSec, stallCount]);

  const [showQualityMenu, setShowQualityMenu] = useState(false);
  const targetSeekTimeRef = useRef<number | null>(null);
  const wasPlayingRef = useRef<boolean>(false);
  const shouldAutoPlayRef = useRef<boolean>(true);

  // Quick edit title & caption state
  const [isEditingMeta, setIsEditingMeta] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editCaption, setEditCaption] = useState('');
  const [editSoundtrackTitle, setEditSoundtrackTitle] = useState('');
  const [editAudioUrl, setEditAudioUrl] = useState('');
  const [isSavingMeta, setIsSavingMeta] = useState(false);

  // Follow / Unfollow & Creator state
  const [isFollowing, setIsFollowing] = useState(false);
  const [followersCount, setFollowersCount] = useState(0);
  const [creatorProfile, setCreatorProfile] = useState<{
    id: string;
    name: string;
    username: string;
    avatarUrl: string;
    bio: string;
    postsCount: number;
    followersCount: number;
    followingCount: number;
    isVerified?: boolean;
    socialLinks?: {
      instagram?: string;
      youtube?: string;
      facebook?: string;
      twitter?: string;
      website?: string;
      whatsapp?: string;
    };
  } | null>(null);

  const { user } = useAuth();
  const { showToast } = useToast();
  const currentMediaRef = useRef<MediaFile | null>(media);

  useEffect(() => {
    currentMediaRef.current = media;
    setCurrentMedia(media);
  }, [media]);

  const updateMediaAndNotify = (targetId: string, patch: Partial<MediaFile>) => {
    const base = currentMediaRef.current || media;
    if (!base || base.id !== targetId) return;
    const updated = { ...base, ...patch };
    currentMediaRef.current = updated;
    setCurrentMedia(updated);
    onMediaUpdated?.(updated);
  };

  const activeItem = currentMedia || media;
  const resolvedUrl = activeItem ? resolveMediaUrl(activeItem.fileUrl) : '';
  const streamUrl = activeItem ? apiUrl(`/api/v1/media/stream/${activeItem.id}`) : '';
  const availablePersistedQualities = activeItem
    ? Object.keys(activeItem.qualityUrls || {}).filter((q) => q !== 'auto')
    : [];
  const eligibleQualities = activeItem ? getEligibleQualitiesForMedia(activeItem) : [];
  const hasMissingEligibleQuality = Boolean(
    activeItem &&
      activeItem.mediaType === 'video' &&
      !activeItem.storedName?.startsWith('external_') &&
      eligibleQualities.some((q) => !activeItem.qualityUrls?.[q] || !activeItem.hlsFiles?.[q]?.playlist)
  );
  const autoTargetQuality = selectAdaptiveQuality({
    availableQualities: availablePersistedQualities,
    selectedQuality: 'auto',
    dataSaverEnabled,
    network: networkSnapshot,
  });
  const hasDirectExternalHls = Boolean(
    resolvedUrl && resolvedUrl.toLowerCase().includes('.m3u8')
  );
  const hasSavedHls = Boolean(activeItem?.hlsMasterUrl || activeItem?.hlsUrl);

  // Auto uses HLS only when stored segments exist; otherwise it selects a saved MP4 stream.
  const useHlsEngine = Boolean(
    activeItem?.id &&
      selectedQuality === 'auto' &&
      !hlsFallbackMp4 &&
      (hasSavedHls || hasDirectExternalHls) &&
      (Hls.isSupported() ||
        (typeof document !== 'undefined' &&
          Boolean(document.createElement('video').canPlayType('application/vnd.apple.mpegurl'))))
  );

  const lockedAutoMp4Ref = useRef<{ key: string; quality: string }>({ key: '', quality: 'auto' });
  const mp4LockKey = `${activeItem?.id || ''}:${dataSaverEnabled ? '1' : '0'}:${availablePersistedQualities.join(',')}`;
  if (lockedAutoMp4Ref.current.key !== mp4LockKey) {
    lockedAutoMp4Ref.current = { key: mp4LockKey, quality: autoTargetQuality };
  }
  const stableAutoMp4Quality = lockedAutoMp4Ref.current.quality;

  const isExternalMedia = Boolean(
    activeItem && (!activeItem.storedName || activeItem.storedName.startsWith('external_'))
  );
  const autoStreamCandidate = activeItem
    ? isExternalMedia && resolvedUrl
      ? resolvedUrl
      : activeItem.visibility === 'private' && resolvedUrl
      ? resolvedUrl
      : streamUrl
      ? `${streamUrl}?quality=auto`
      : resolvedUrl
    : '';

  const primaryMp4Url = activeItem
    ? (() => {
        if (selectedQuality !== 'auto') {
          const qUrl = resolveMediaUrl(activeItem.qualityUrls?.[selectedQuality]);
          if (qUrl) return qUrl;
        }
        if (stableAutoMp4Quality !== 'auto' && activeItem.qualityUrls?.[stableAutoMp4Quality]) {
          const qUrl = resolveMediaUrl(activeItem.qualityUrls[stableAutoMp4Quality]);
          if (qUrl) return qUrl;
        }
        return autoStreamCandidate;
      })()
    : '';

  const activeMp4Url =
    fallbackStage === 'direct'
      ? resolvedUrl || autoStreamCandidate
      : fallbackStage === 'auto'
      ? autoStreamCandidate || resolvedUrl
      : primaryMp4Url;

  const activeVideoUrl = useHlsEngine ? '' : activeMp4Url;

  useEffect(() => {
    // Preserve user preferred quality if set
    const saved = typeof window !== 'undefined' ? (localStorage.getItem('masti_preferred_video_quality') as VideoQualityLevel | null) : null;
    setSelectedQuality(restorePlaybackQuality(saved, media?.qualityUrls));
    if (saved && saved !== 'auto' && !media?.qualityUrls?.[saved]) {
      showToast('info', 'Auto quality selected', `${saved} ki file is video mein nahi hai; Auto select hua hai.`);
    }
    setShowQualityMenu(false);
    setHlsFallbackMp4(false);
    setFallbackStage('none');
    setHlsActiveQuality(null);
    setHasPlaybackStarted(false);
    setPrebufferStatus(null);
    setBufferHealthSec(4.0);
    setStallCount(0);
    setIsMuted(false);
    autoMutedByPolicyRef.current = false;
    if (videoRef.current) {
      videoRef.current.muted = false;
      videoRef.current.volume = volume;
    }
    targetSeekTimeRef.current = null;
    shouldAutoPlayRef.current = Boolean(media?.id);
  }, [media?.id]);

  // Automatically poll backend while video qualities / HLS are still building so UI updates live without manual clicks
  useEffect(() => {
    if (!activeItem?.id || !hasMissingEligibleQuality) return;
    let cancelled = false;
    const poll = async () => {
      const refreshed = await api.getMediaById(activeItem.id).catch(() => null);
      if (!cancelled && refreshed?.success && refreshed.data) {
        updateMediaAndNotify(activeItem.id, refreshed.data);
      }
    };
    const timer = window.setInterval(poll, 3500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeItem?.id, hasMissingEligibleQuality]);

  // Keep current playback position & playing state when MP4 fallback resolution switches automatically on 4G <-> 5G
  useEffect(() => {
    if (!activeItem?.id || useHlsEngine) {
      prevMp4TrackRef.current = { mediaId: activeItem?.id || '', url: '' };
      return;
    }
    const prev = prevMp4TrackRef.current;
    if (
      prev.mediaId === activeItem.id &&
      prev.url &&
      activeVideoUrl &&
      prev.url !== activeVideoUrl &&
      videoRef.current
    ) {
      if (targetSeekTimeRef.current === null && videoRef.current.currentTime > 0.25) {
        targetSeekTimeRef.current = videoRef.current.currentTime;
        wasPlayingRef.current = !videoRef.current.paused;
      }
    }
    prevMp4TrackRef.current = { mediaId: activeItem.id, url: activeVideoUrl };
  }, [activeItem?.id, useHlsEngine, activeVideoUrl]);

  // Attach/detach HLS.js Adaptive Bitrate Engine when playing in Auto Adaptive mode
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!activeItem?.id || !videoEl || !useHlsEngine) {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      setHlsModeActive(false);
      return;
    }

    const isDirectExternalHls = Boolean(
      resolvedUrl && resolvedUrl.toLowerCase().includes('.m3u8')
    );
    const masterUrl = isDirectExternalHls
      ? resolvedUrl
      : buildHlsMasterStreamUrl(activeItem.id, { dataSaverEnabled });
    setIsLoading(true);
    setHasError(false);

    if (Hls.isSupported()) {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      let networkRecoverTries = 0;
      const hls = new Hls({
        enableWorker: false,
        lowLatencyMode: false,
        maxBufferLength: 16,
        maxMaxBufferLength: 32,
        backBufferLength: 10,
        maxBufferSize: 30 * 1000 * 1000,
        startLevel: -1,
        startFragPrefetch: true,
        fragLoadingMaxRetry: 4,
        manifestLoadingMaxRetry: 3,
        nudgeMaxRetry: 5,
        capLevelToPlayerSize: false,
        abrEwmaDefaultEstimate: Math.max(350_000, Math.round(networkSnapshot.downlinkMbps * 1_000_000)),
        abrBandWidthFactor: 0.9,
        abrBandWidthUpFactor: 0.7,
        defaultAudioCodec: 'mp4a.40.2',
        xhrSetup: (xhr) => {
          if (typeof window === 'undefined' || isDirectExternalHls) return;
          try {
            const token = localStorage.getItem('mb_token');
            const apiKey = localStorage.getItem('mb_api_key');
            if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
            if (apiKey) xhr.setRequestHeader('x-api-key', apiKey);
          } catch {
            // ignore storage errors
          }
        },
      });
      hlsRef.current = hls;
      setHlsModeActive(true);

      const applyLevelCap = () => {
        if (!hls.levels || hls.levels.length === 0) return;
        const capIdx = computeHlsAutoLevelCapIndex(hls.levels, {
          dataSaverEnabled,
          network: networkSnapshot,
        });
        hls.autoLevelCapping = capIdx;
      };

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        applyLevelCap();
        setIsLoading(false);
        if (videoEl) {
          videoEl.volume = volume;
          videoEl.muted = isMuted;
        }
        if (targetSeekTimeRef.current !== null && videoEl) {
          const seekTarget = targetSeekTimeRef.current;
          targetSeekTimeRef.current = null;
          videoEl.currentTime = seekTarget;
          if (wasPlayingRef.current) {
            videoEl.play().catch((err) => {
              if (err?.name === 'NotAllowedError') {
                autoMutedByPolicyRef.current = true;
                videoEl.muted = true;
                setIsMuted(true);
                videoEl.play().catch(() => {});
              }
            });
          }
        } else if (shouldAutoPlayRef.current) {
          shouldAutoPlayRef.current = false;
          videoEl.play().catch((err) => {
            if (err?.name === 'NotAllowedError') {
              autoMutedByPolicyRef.current = true;
              videoEl.muted = true;
              setIsMuted(true);
              videoEl.play().catch(() => {});
            }
          });
        }
      });

      hls.on(Hls.Events.LEVEL_SWITCHED, (_, data) => {
        const lvl = hls.levels?.[data.level];
        if (lvl) {
          const h = lvl.height || 0;
          const label =
            h >= 1000 ? '1080p' : h >= 700 ? '720p' : h >= 440 ? '460p' : h >= 340 ? '360p' : h > 0 ? '260p' : 'Auto';
          setHlsActiveQuality(label);
        }
      });

      hls.on(Hls.Events.FRAG_LOADED, (_, data: any) => {
        const stats = data?.frag?.stats;
        if (stats) {
          const elapsedMs = Math.max(1, (stats.loading?.end || 0) - (stats.loading?.start || 0));
          const bytes = Number(stats.total || stats.loaded || 0);
          if (bytes > 8192 && elapsedMs > 5) {
            const mbps = (bytes * 8) / (elapsedMs * 1000);
            if (Number.isFinite(mbps) && mbps > 0.05) {
              setMeasuredMbps(Number(mbps.toFixed(2)));
            }
          }
        }
      });

      hls.on(Hls.Events.ERROR, (_, data) => {
        if (data.fatal) {
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRecoverTries < 1) {
            networkRecoverTries += 1;
            hls.startLoad();
            return;
          }
          hls.destroy();
          if (hlsRef.current === hls) hlsRef.current = null;
          setHlsModeActive(false);
          setHlsFallbackMp4(true);
        }
      });

      if (videoEl.src && !videoEl.src.includes('.m3u8')) {
        videoEl.removeAttribute('src');
        videoEl.load();
      }
      hls.loadSource(masterUrl);
      hls.attachMedia(videoEl);

      return () => {
        hls.destroy();
        if (hlsRef.current === hls) hlsRef.current = null;
      };
    }

    // Native HLS fallback (iOS/macOS Safari)
    setHlsModeActive(true);
    videoEl.src = masterUrl;
    return () => {
      if (videoEl.src && videoEl.src.includes('.m3u8')) {
        videoEl.removeAttribute('src');
      }
    };
  }, [activeItem?.id, useHlsEngine, dataSaverEnabled, activeItem?.hlsStatus]);

  // Dynamically re-cap / adjust ABR level on live 4G <-> 5G & Buffer Health changes without interrupting playback
  useEffect(() => {
    const hls = hlsRef.current;
    if (!hls || !hls.levels || hls.levels.length === 0) return;
    hls.autoLevelCapping = computeHlsAutoLevelCapIndex(hls.levels, {
      dataSaverEnabled,
      network: networkSnapshot,
    });
  }, [networkSnapshot.tier, networkSnapshot.downlinkMbps, networkSnapshot.bufferHealthSec, networkSnapshot.stallCount, dataSaverEnabled]);

  // Pre-buffer the next video's HLS manifest + first 2s segment after current playback starts
  useEffect(() => {
    if (!hasPlaybackStarted || !nextVideo || !activeItem?.id || nextVideo.id === activeItem.id) {
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void prebufferNextVideo(nextVideo, {
        dataSaverEnabled,
        signal: controller.signal,
      }).then((res) => {
        if (res.status === 'skipped_data_saver') {
          setPrebufferStatus('Paused (Data Saver)');
        } else if (res.status === 'prefetched_hls' || res.status === 'prefetched_range' || res.status === 'already_cached') {
          setPrebufferStatus(`Next Ready (${res.bytesLoaded ? Math.round(res.bytesLoaded / 1024) + ' KB' : 'Cached'})`);
        }
      });
    }, 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [hasPlaybackStarted, nextVideo?.id, activeItem?.id, dataSaverEnabled]);

  useEffect(() => {
    if (typeof document === 'undefined' || !media) return;
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
    };
  }, [media?.id]);

  useEffect(() => {
    setHasError(false);
    setIsLoading(true);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(activeItem?.duration || 0);
    setLikesCount(activeItem?.likesCount ?? 0);
    setCommentsCount(activeItem?.commentsCount ?? 0);
    setSharesCount(activeItem?.sharesCount ?? 0);
    setBookmarksCount(activeItem?.savesCount ?? 0);
    setViewsCount(activeItem?.viewsCount ?? 0);
    setIsEditingMeta(false);
    if (activeItem?.width && activeItem?.height) {
      setVideoDimensions({ width: activeItem.width, height: activeItem.height });
    } else {
      setVideoDimensions(null);
    }

    if (activeItem) {
      setEditTitle(activeItem.title || '');
      setEditCaption(activeItem.caption || '');
      setEditSoundtrackTitle(activeItem.music?.title || activeItem.soundtrackTitle || '');
      setEditAudioUrl(activeItem.music?.url || activeItem.audioUrl || '');
    }

    if (activeItem) {
      // Determine creator info from media
      const targetUserId = activeItem.userId || 'usr_creator';
      const targetEmail = activeItem.userEmail || (targetUserId.includes('@') ? targetUserId : '');
      const targetName = activeItem.userName || (targetEmail ? targetEmail.split('@')[0] : 'Masti Creator');
      const formattedUsername = targetName.toLowerCase().replace(/[^a-z0-9_]/g, '');

      const initialCreator = {
        id: targetUserId,
        name: targetName.charAt(0).toUpperCase() + targetName.slice(1),
        username: `@${formattedUsername || 'creator'}`,
        avatarUrl: activeItem.userAvatar || `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(targetEmail || targetUserId)}`,
        bio: 'Masti Video Creator & Content Publisher',
        postsCount: 0,
        followersCount: 0,
        followingCount: 0,
        isVerified: false,
        socialLinks: {
          instagram: formattedUsername ? `https://instagram.com/${formattedUsername}` : '',
          youtube: '',
          facebook: '',
          twitter: '',
          website: '',
          whatsapp: ''
        }
      };

      setCreatorProfile(initialCreator);
      setFollowersCount(0);

      // Initialize watch telemetry tracker for this video session
      const viewerId = user?.id || user?.email;
      watchTrackerRef.current = {
        mediaId: activeItem.id,
        viewerId,
        watchedSeconds: 0,
        lastPlaybackTime: 0,
        duration: activeItem.duration || 0,
        loopCount: 0,
        sent: false,
        watchSessionId: null,
        watchSessionPromise: null,
        watchSessionFinishPromise: null,
      };

      // Record 1 real view per modal open on this media
      if (activeItem.id && !recordedViewIdsRef.current.has(activeItem.id)) {
        const viewedMediaId = activeItem.id;
        recordedViewIdsRef.current.add(viewedMediaId);
        api.recordView(viewedMediaId, viewerId, {
          durationSec: activeItem.duration || undefined,
        }).then((vRes) => {
          if (vRes?.success && typeof vRes.viewsCount === 'number') {
            setViewsCount(vRes.viewsCount);
            updateMediaAndNotify(viewedMediaId, { viewsCount: vRes.viewsCount });
          }
        }).catch(() => {});
      }

      // Fetch live media engagement counts (likes, comments, shares, saves, views)
      if (activeItem.id) {
        api.getMediaById(activeItem.id).then((res) => {
          if (res?.success && res?.data) {
            const fresh = res.data;
            setLikesCount(fresh.likesCount ?? 0);
            setCommentsCount(fresh.commentsCount ?? 0);
            setSharesCount(fresh.sharesCount ?? 0);
            setBookmarksCount(fresh.savesCount ?? 0);
            if (typeof fresh.viewsCount === 'number') {
              setViewsCount(prev => Math.max(prev, fresh.viewsCount));
            }
          }
        }).catch((e: any) => console.warn('Could not refresh media counts:', e?.message));
      }

      // Fetch dynamic creator profile and follow state
      api.getUserSyncedProfile(targetEmail || targetUserId).then((res) => {
        if (res?.success && res?.data?.user) {
          const u = res.data.user;
          const realFollowers = u.followersCount ?? 0;
          const realFollowing = u.followingCount ?? 0;
          const realPosts = u.postsCount ?? u.totalUploads ?? u.mediaCount ?? (Array.isArray(res.data.uploadedMedia) ? res.data.uploadedMedia.length : 0);
          setCreatorProfile((prev) => ({
            id: u.id || targetUserId,
            name: u.name || prev?.name || 'Masti Creator',
            username: `@${(u.name || formattedUsername || 'creator').toLowerCase().replace(/[^a-z0-9_]/g, '')}`,
            avatarUrl: u.avatarUrl || prev?.avatarUrl || '',
            bio: u.bio || prev?.bio || 'Masti Video Creator',
            postsCount: realPosts,
            followersCount: realFollowers,
            followingCount: realFollowing,
            isVerified: u.isVerified !== undefined ? Boolean(u.isVerified) : false,
            socialLinks: u.socialLinks || prev?.socialLinks
          }));
          setFollowersCount(realFollowers);
        }
      }).catch((e: any) => console.warn('Could not fetch creator profile:', e?.message));

      // Check if current user follows this creator
      if (user?.id) {
        api.getFollowing(user.id).then((res) => {
          if (res.success && Array.isArray(res.data)) {
            const alreadyFollowing = res.data.some((f: any) =>
              f.followingId === targetUserId ||
              (targetEmail && f.followingId === targetEmail) ||
              f.followingName === targetName
            );
            setIsFollowing(alreadyFollowing);
          }
        }).catch((e: any) => console.warn('Could not check following status:', e?.message));
      }
    }

    if (media?.id && user?.id) {
      api.getUserLikedMediaIds(user.id).then((res) => {
        if (res.success && Array.isArray(res.likedMediaIds)) {
          setIsLiked(res.likedMediaIds.includes(media.id));
        }
      }).catch((e: any) => console.warn('Could not fetch like status:', e?.message));

      api.getUserBookmarks(user.email || user.id).then((res) => {
        if (res.success && Array.isArray(res.data)) {
          const isSaved = res.data.some((item: any) => item.id === media.id || item._id === media.id);
          setIsBookmarked(isSaved);
        }
      }).catch((e: any) => console.warn('Could not fetch bookmark status:', e?.message));
    }

    return () => {
      const t = watchTrackerRef.current;
      void finishVerifiedWatchSession(t);
      if (t.mediaId && t.viewerId && !t.sent) {
        t.sent = true;
        const durationSec = Math.max(1, t.duration || 15);
        const watchTimeSec = Number(t.watchedSeconds.toFixed(2));
        const completionRate = Math.max(0, Math.min(1, watchTimeSec / durationSec));
        const skipped = watchTimeSec > 0 && watchTimeSec < 2 && completionRate < 0.15 && t.loopCount === 0;
        api.recordWatchTelemetry(t.mediaId, t.viewerId, {
          watchTimeSec,
          durationSec,
          completionRate,
          replayed: t.loopCount > 1,
          loopCount: Math.max(1, t.loopCount),
          skipped,
        }).catch(() => {});
      }
    };
  }, [media?.id, user?.id]);

  const handleToggleLike = async () => {
    if (!media) return;
    const targetId = media.id;
    try {
      const res = await api.toggleLike(targetId, user?.id, user?.name);
      if (res.success && res.data) {
        setIsLiked(res.data.isLiked);
        setLikesCount(res.data.likesCount);
        updateMediaAndNotify(targetId, { likesCount: res.data.likesCount });
        showToast('info', res.data.isLiked ? 'Liked' : 'Unliked', res.data.isLiked ? 'Saved to your favorites' : 'Like removed');
      }
    } catch (err: any) {
      showToast('error', 'Error', err?.message || 'Could not toggle like');
    }
  };

  const handleToggleBookmark = async () => {
    if (!media) return;
    const targetId = media.id;
    try {
      const res = await api.toggleBookmark(targetId, user?.email || user?.id);
      if (res.success) {
        const nextSaved = res.isBookmarked ?? !isBookmarked;
        const nextSavesCount = res.savesCount ?? (nextSaved ? bookmarksCount + 1 : Math.max(0, bookmarksCount - 1));
        setIsBookmarked(nextSaved);
        setBookmarksCount(nextSavesCount);
        updateMediaAndNotify(targetId, { savesCount: nextSavesCount });
        showToast('success', nextSaved ? 'Saved to Bookmarks' : 'Removed from Bookmarks', nextSaved ? 'Video saved to your collection.' : 'Video removed from saved collection.');
      }
    } catch (err: any) {
      showToast('error', 'Error', err?.message || 'Could not toggle bookmark');
    }
  };

  const handleToggleFollow = async (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (!media) return;

    const targetId = creatorProfile?.id || media.userId || 'usr_creator';
    const targetName = creatorProfile?.name || media.userId || 'Creator';
    const nextState = !isFollowing;

    setIsFollowing(nextState);
    setFollowersCount((prev) => (nextState ? prev + 1 : Math.max(0, prev - 1)));

    try {
      const res = await api.toggleFollow(targetId, targetName, user?.id || user?.email || 'anon_user', user?.name || 'Masti Viewer');
      if (res.success && res.data) {
        setIsFollowing(res.data.isFollowing);
        if (res.data.followersCount !== undefined) {
          setFollowersCount(res.data.followersCount);
          setCreatorProfile(prev => prev ? { ...prev, followersCount: res.data.followersCount } : prev);
        }
        showToast(
          'success',
          res.data.isFollowing ? `Following ${targetName}` : `Unfollowed ${targetName}`,
          res.data.isFollowing ? 'You will now receive updates on new videos from this creator.' : 'Removed from your following list.'
        );
      }
    } catch (err: any) {
      showToast('error', 'Error', err?.message || 'Could not update follow state');
    }
  };

  const handleShareVideo = async () => {
    if (!media) return;
    const targetId = media.id;
    const url = window.location.origin + resolveMediaUrl(media.fileUrl);
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(url);
      }
      const res = await api.recordShare(targetId, 'clipboard', url, user?.id);
      if (res.success && res.data) {
        setSharesCount(res.data.totalShares);
        updateMediaAndNotify(targetId, { sharesCount: res.data.totalShares });
      }
      showToast('success', 'Link Copied & Share Saved', 'Video streaming URL copied to clipboard.');
    } catch (err: any) {
      showToast('info', 'Link Copied', url);
    }
  };

  if (!media || typeof document === 'undefined') return null;

  const attemptAutoPlay = (videoEl: HTMLVideoElement | null) => {
    if (!videoEl || !shouldAutoPlayRef.current) return;
    shouldAutoPlayRef.current = false;
    const playPromise = videoEl.play();
    if (playPromise !== undefined) {
      playPromise
        .then(() => {
          setIsPlaying(true);
          setHasError(false);
        })
        .catch((err) => {
          if (err?.name === 'AbortError') return;
          if (err?.name === 'NotAllowedError') {
            autoMutedByPolicyRef.current = true;
            videoEl.muted = true;
            setIsMuted(true);
            videoEl
              .play()
              .then(() => {
                setIsPlaying(true);
                setHasError(false);
              })
              .catch(() => {});
          }
        });
    }
  };

  const togglePlay = () => {
    if (videoRef.current) {
      shouldAutoPlayRef.current = false;
      if (!videoRef.current.paused) {
        if (autoMutedByPolicyRef.current && videoRef.current.muted) {
          autoMutedByPolicyRef.current = false;
          videoRef.current.muted = false;
          setIsMuted(false);
          return;
        }
        videoRef.current.pause();
        setIsPlaying(false);
      } else {
        if (autoMutedByPolicyRef.current) {
          autoMutedByPolicyRef.current = false;
          videoRef.current.muted = false;
          setIsMuted(false);
        }
        const playPromise = videoRef.current.play();
        if (playPromise !== undefined) {
          playPromise
            .then(() => {
              setIsPlaying(true);
              setHasError(false);
            })
            .catch(err => {
              if (err?.name === 'AbortError') {
                // Ignore harmless interruption caused by quick pause or seek
                return;
              }
              if (err?.name === 'NotAllowedError') {
                console.warn('Video playback requires user permission');
                return;
              }
              console.warn('Video play error:', err?.message || 'Playback failed');
            });
        }
      }
    }
  };

  const toggleMute = () => {
    if (videoRef.current) {
      const nextMute = !isMuted;
      autoMutedByPolicyRef.current = false;
      videoRef.current.muted = nextMute;
      if (!nextMute && videoRef.current.volume === 0) {
        videoRef.current.volume = 1;
        setVolume(1);
      }
      setIsMuted(nextMute);
    }
  };

  const handleVolumeChange = (newVol: number) => {
    if (videoRef.current) {
      videoRef.current.volume = newVol;
      setVolume(newVol);
      if (newVol === 0) {
        setIsMuted(true);
        videoRef.current.muted = true;
      } else if (isMuted) {
        setIsMuted(false);
        videoRef.current.muted = false;
      }
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const time = parseFloat(e.target.value);
    if (videoRef.current) {
      videoRef.current.currentTime = time;
      setCurrentTime(time);
    }
  };

  const skipTime = (seconds: number) => {
    if (videoRef.current) {
      const newTime = Math.min(Math.max(0, videoRef.current.currentTime + seconds), duration || videoRef.current.duration || 0);
      videoRef.current.currentTime = newTime;
      setCurrentTime(newTime);
    }
  };

  const handleFullScreen = () => {
    if (videoRef.current) {
      if (videoRef.current.requestFullscreen) {
        videoRef.current.requestFullscreen();
      }
    }
  };

  const togglePiP = async () => {
    if (videoRef.current && document.pictureInPictureEnabled) {
      try {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
        } else {
          await videoRef.current.requestPictureInPicture();
        }
      } catch (err) {
        console.warn('PiP error:', err);
      }
    }
  };

  const handleSpeedChange = (rate: number) => {
    if (videoRef.current) {
      videoRef.current.playbackRate = rate;
      setPlaybackRate(rate);
    }
  };

  const handleToggleDataSaver = () => {
    const next = !dataSaverEnabled;
    setDataSaverEnabled(next);
    setSavedDataSaverEnabled(next);
    if (next && selectedQuality !== 'auto') {
      setSelectedQuality('auto');
      if (typeof window !== 'undefined') {
        localStorage.setItem('masti_preferred_video_quality', 'auto');
      }
    }
    showToast(
      'info',
      next ? 'Data Saver ON' : 'Data Saver OFF',
      next
        ? 'Playback capped to 260p/360p & next-video pre-buffering paused to save MB.'
        : 'Adaptive HLS streaming unlocked up to 1080p Full HD with smart pre-buffering.'
    );
  };

  const handleQualityChange = (newQuality: VideoQualityLevel | 'auto') => {
    if (newQuality !== 'auto' && !activeItem?.qualityUrls?.[newQuality]) {
      showToast('info', 'Yeh quality abhi tayyar ho rahi hai', `${newQuality} background mein automatically ban rahi hai; kuchh hi der mein tayyar ho jayegi.`);
      return;
    }
    if (newQuality === selectedQuality) {
      setShowQualityMenu(false);
      return;
    }

    if (newQuality !== 'auto' && dataSaverEnabled) {
      setDataSaverEnabled(false);
      setSavedDataSaverEnabled(false);
    }

    if (videoRef.current) {
      targetSeekTimeRef.current = videoRef.current.currentTime;
      wasPlayingRef.current = !videoRef.current.paused;
      videoRef.current.muted = false;
      setIsMuted(false);
      autoMutedByPolicyRef.current = false;
    } else {
      targetSeekTimeRef.current = currentTime;
      wasPlayingRef.current = isPlaying;
      setIsMuted(false);
      autoMutedByPolicyRef.current = false;
    }

    setHlsFallbackMp4(false);
    setFallbackStage('none');
    setSelectedQuality(newQuality);
    setShowQualityMenu(false);
    setIsLoading(true);

    if (typeof window !== 'undefined') {
      localStorage.setItem('masti_preferred_video_quality', newQuality);
    }

    const qualityNames: Record<string, string> = {
      'high': '🚀 High Quality (1080p HD)',
      '1080p': '🚀 1080p Full HD (Crystal Clear)',
      '720p': '🚀 720p HD (Sharp)',
      'medium': '⚖️ Medium Quality (460p)',
      '460p': '⚖️ 460p Standard (Normal Data)',
      'low': '🔋 Low Quality (Data Saver 360p)',
      '360p': '🔋 360p Data Saver (Fast Load)',
      '260p': '🔋 260p Super Saver (2G/3G)',
      'auto': '⚡ Auto Quality (HLS Adaptive ABR)'
    };

    showToast('info', 'Video Quality Selected', `Selected: ${qualityNames[newQuality] || newQuality}`);
  };

  const handleRetry = () => {
    setHasError(false);
    setFallbackStage('none');
    setIsLoading(true);
    if (videoRef.current) {
      videoRef.current.load();
      const playPromise = videoRef.current.play();
      if (playPromise !== undefined) {
        playPromise
          .then(() => {
            setIsPlaying(true);
            setHasError(false);
          })
          .catch((err) => {
            if (err.name === 'AbortError') return;
            console.warn('Retry playback notice:', err);
          });
      }
    }
  };

  const handleCopy = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    setCopiedType(label);
    showToast('success', 'Copied to Clipboard', label);
    setTimeout(() => setCopiedType(null), 2000);
  };

  const formatTime = (secs: number) => {
    if (!secs || isNaN(secs)) return '00:00';
    const totalSecs = Math.floor(secs);
    const m = Math.floor(totalSecs / 60);
    const s = totalSecs % 60;
    const h = Math.floor(m / 60);
    if (h > 0) {
      const remM = m % 60;
      return `${h}:${remM.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
    }
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  // Determine resolution and 4K quality
  const w = videoDimensions?.width || media.width || 0;
  const h = videoDimensions?.height || media.height || 0;

  let qualityLabel = 'Full HD 1080p';
  let is4K = false;
  if (w >= 3800 || h >= 2000) {
    qualityLabel = '4K Ultra HD (2160p)';
    is4K = true;
  } else if (w >= 2400 || h >= 1400) {
    qualityLabel = '2K Quad HD (1440p)';
  } else if (w >= 1800 || h >= 1000) {
    qualityLabel = 'Full HD (1080p)';
  } else if (w >= 1200 || h >= 700) {
    qualityLabel = 'HD (720p)';
  } else if (w > 0) {
    qualityLabel = 'SD Video';
  }

  const absolutePublicUrl = toAbsoluteShareUrl(resolvedUrl);

  const embedHtml = `<video controls width="100%" preload="metadata" playsinline>
  <source src="${absolutePublicUrl}" type="${media.mimeType || 'video/mp4'}">
  <source src="${streamUrl}" type="${media.mimeType || 'video/mp4'}">
  Your browser does not support HTML5 video streaming.
</video>`;

  const cleanHeaderTitle = activeItem ? (activeItem.title || (activeItem.caption ? activeItem.caption.split('\n')[0] : activeItem.originalName)) : '';

  const handleSaveQuickEdit = async () => {
    if (!activeItem) return;
    setIsSavingMeta(true);
    try {
      const res = await api.updateMedia(activeItem.id, {
        title: editTitle.trim(),
        caption: editCaption.trim(),
        soundtrackTitle: editSoundtrackTitle.trim(),
        audioUrl: editAudioUrl.trim()
      });

      if (res.success && res.data) {
        const updated = res.data;
        setCurrentMedia(updated);
        setIsEditingMeta(false);
        showToast('success', 'Video Details Saved', 'Unique title & caption saved for this video.');
        if (onMediaUpdated) {
          onMediaUpdated(updated);
        }
      } else {
        showToast('error', 'Update Failed', res.error || 'Failed to update video details');
      }
    } catch (err: any) {
      showToast('error', 'Error', err.message || 'Failed to update video');
    } finally {
      setIsSavingMeta(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-2.5 sm:p-6 bg-slate-950/90 backdrop-blur-xl animate-in fade-in duration-200">
      <div className="relative w-full max-w-5xl bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92dvh]">
        {/* Header Bar */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3 sm:py-4 border-b border-slate-800 bg-slate-900/90 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 rounded-xl bg-purple-600/20 text-purple-400 border border-purple-500/30 shrink-0">
              <Film className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-base font-semibold text-white truncate" title={cleanHeaderTitle}>
                  {cleanHeaderTitle}
                </h3>
                {is4K && (
                  <span className="px-2 py-0.5 rounded-md bg-gradient-to-r from-purple-500 to-indigo-600 text-white font-extrabold text-[10px] tracking-wider shadow-sm uppercase shrink-0">
                    4K UHD
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 truncate">
                {activeItem.originalName !== cleanHeaderTitle && (
                  <span className="text-slate-400 mr-1.5 font-mono">[{activeItem.originalName}] •</span>
                )}
                {formatBytes(activeItem.fileSize)} • {duration > 0 ? `${formatTime(duration)} duration • ` : ''}Uploaded {formatDate(activeItem.createdAt)}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-white rounded-xl hover:bg-slate-800 transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto grid grid-cols-1 lg:grid-cols-3 gap-6 p-6">
          {/* Video Player Column */}
          <div className="lg:col-span-2 flex flex-col items-center justify-center bg-black rounded-xl overflow-hidden border border-slate-800 relative group min-h-[360px]">
            {/* Video Resolution & Quality Badge Overlay */}
            <div className="absolute top-3 left-3 z-10 flex flex-wrap items-center gap-1.5 pointer-events-none">
              <div className="px-2.5 py-1 rounded-lg bg-slate-950/80 backdrop-blur-md border border-purple-500/40 flex items-center gap-1.5 shadow-lg">
                <span className={`w-2 h-2 rounded-full animate-pulse ${dataSaverEnabled ? 'bg-amber-400' : 'bg-emerald-400'}`} />
                <span className="text-[11px] font-bold text-white tracking-wide uppercase">
                  {selectedQuality !== 'auto'
                    ? `${selectedQuality} ${selectedQuality === '1080p' ? 'Full HD' : selectedQuality === '720p' ? 'HD' : selectedQuality === '460p' ? 'Standard' : 'Saver'}`
                    : dataSaverEnabled
                    ? `DATA SAVER • ${hlsActiveQuality || autoTargetQuality}`
                    : `${hlsModeActive ? 'HLS AUTO' : 'AUTO'} • ${hlsActiveQuality || (autoTargetQuality !== 'auto' ? autoTargetQuality : is4K ? '4K ULTRA HD' : qualityLabel)}`}
                </span>
              </div>
              <div className="px-2 py-1 rounded-lg bg-slate-950/80 backdrop-blur-md border border-slate-800 text-[10px] font-mono text-cyan-300 flex items-center gap-1">
                <Wifi className="w-3 h-3" />
                <span>{networkSnapshot.networkLabel} • {networkSnapshot.downlinkMbps} Mbps • Buf {bufferHealthSec.toFixed(1)}s</span>
              </div>
              {w > 0 && h > 0 && (
                <div className="px-2 py-1 rounded-lg bg-slate-950/80 backdrop-blur-md border border-slate-800 text-[10px] font-mono text-slate-300">
                  {`${w}×${h}`}
                </div>
              )}
            </div>

            {/* Top Right Creator Floating Pill on Video */}
            {creatorProfile && (
              <div className="absolute top-3 right-3 z-10 flex items-center gap-2">
                <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-full bg-slate-950/85 backdrop-blur-md border border-slate-700/80 shadow-lg">
                  {creatorProfile.avatarUrl?.trim() ? (
                    <img
                      src={creatorProfile.avatarUrl.trim()}
                      alt={creatorProfile.name}
                      className="w-6 h-6 rounded-full border border-purple-400/60 object-cover bg-slate-800"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <div className="w-6 h-6 rounded-full border border-purple-400/60 bg-gradient-to-br from-purple-600 to-indigo-700 flex items-center justify-center text-white font-bold text-[10px]">
                      {(creatorProfile.name || 'C').charAt(0).toUpperCase()}
                    </div>
                  )}
                  <div className="flex flex-col">
                    <span className="text-[11px] font-bold text-white leading-tight flex items-center gap-1">
                      {creatorProfile.name}
                      {creatorProfile.isVerified && <UniqueMastiVerifiedBadge className="w-3 h-3" />}
                    </span>
                    <span className="text-[9px] text-purple-300 font-mono">
                      UID: {creatorProfile.id}
                    </span>
                    <span className="text-[9px] text-purple-300 font-mono">
                      {followersCount} {followersCount === 1 ? 'follower' : 'followers'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleToggleFollow}
                    className={`ml-1 px-2.5 py-1 rounded-full text-[10px] font-bold transition-all flex items-center gap-1 ${
                      isFollowing
                        ? 'bg-slate-800 hover:bg-slate-700 text-emerald-400 border border-emerald-500/40 shadow-sm'
                        : 'bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white shadow-md'
                    }`}
                  >
                    {isFollowing ? (
                      <>
                        <UserCheck className="w-3 h-3" />
                        <span>Following</span>
                      </>
                    ) : (
                      <>
                        <UserPlus className="w-3.5 h-3.5" />
                        <span>Follow</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}

            {/* Prev / Next Reel Navigation Chevrons when Playlist Available */}
            {prevVideo && onSelectVideo && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectVideo(prevVideo);
                }}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 z-10 p-2 rounded-full bg-slate-950/75 hover:bg-purple-600/90 text-white border border-slate-700/80 backdrop-blur-md opacity-75 group-hover:opacity-100 transition-all shadow-lg"
                title={`Previous Video: ${prevVideo.title || prevVideo.originalName}`}
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            )}
            {nextVideo && onSelectVideo && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectVideo(nextVideo);
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 z-10 p-2 rounded-full bg-slate-950/75 hover:bg-purple-600/90 text-white border border-slate-700/80 backdrop-blur-md opacity-75 group-hover:opacity-100 transition-all shadow-lg"
                title={`Next Video (Pre-buffered): ${nextVideo.title || nextVideo.originalName}`}
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            )}

            {/* Adaptive HLS / MP4 Video Stream */}
            <video
              ref={videoRef}
              key={activeItem?.id || 'video-stream'}
              src={useHlsEngine ? undefined : (activeVideoUrl?.trim() || undefined)}
              muted={isMuted}
              autoPlay
              playsInline
              preload="auto"
              onProgress={() => {
                if (videoRef.current) {
                  setBufferHealthSec(computeBufferHealthSeconds(videoRef.current));
                }
              }}
              onWaiting={() => {
                setStallCount(prev => prev + 1);
                if (videoRef.current) {
                  setBufferHealthSec(computeBufferHealthSeconds(videoRef.current));
                }
              }}
              onTimeUpdate={() => {
                if (videoRef.current) {
                  const nowSec = videoRef.current.currentTime;
                  setCurrentTime(nowSec);
                  setBufferHealthSec(computeBufferHealthSeconds(videoRef.current));
                  const tracker = watchTrackerRef.current;
                  if (tracker.mediaId === activeItem?.id) {
                    const delta = nowSec - tracker.lastPlaybackTime;
                    if (delta > 0 && delta < 2.5) {
                      tracker.watchedSeconds += delta;
                    }
                    tracker.lastPlaybackTime = nowSec;
                  }
                }
              }}
              onLoadedMetadata={() => {
                if (videoRef.current) {
                  videoRef.current.muted = isMuted;
                  videoRef.current.volume = volume;
                  setDuration(videoRef.current.duration);
                  if (watchTrackerRef.current.mediaId === activeItem?.id && Number.isFinite(videoRef.current.duration)) {
                    watchTrackerRef.current.duration = videoRef.current.duration;
                  }
                  if (videoRef.current.videoWidth && videoRef.current.videoHeight) {
                    setVideoDimensions({
                      width: videoRef.current.videoWidth,
                      height: videoRef.current.videoHeight
                    });
                  }
                }
                setIsLoading(false);
              }}
              onLoadStart={() => setIsLoading(true)}
              onLoadedData={() => {
                setIsLoading(false);
                setHasError(false);
                if (targetSeekTimeRef.current !== null && videoRef.current) {
                  const targetTime = targetSeekTimeRef.current;
                  targetSeekTimeRef.current = null;
                  videoRef.current.currentTime = targetTime;
                  if (wasPlayingRef.current) {
                    videoRef.current.play().catch(e => console.warn('Quality resume notice:', e));
                  }
                } else {
                  attemptAutoPlay(videoRef.current);
                }
              }}
              onCanPlay={() => {
                setIsLoading(false);
                setHasPlaybackStarted(true);
                if (videoRef.current) {
                  setBufferHealthSec(computeBufferHealthSeconds(videoRef.current));
                }
                if (targetSeekTimeRef.current === null && videoRef.current?.paused) {
                  attemptAutoPlay(videoRef.current);
                }
              }}
              onPlay={() => {
                shouldAutoPlayRef.current = false;
                setIsPlaying(true);
                setHasPlaybackStarted(true);
                const tracker = watchTrackerRef.current;
                if (tracker.mediaId === activeItem?.id) startVerifiedWatchSession(tracker);
                if (videoRef.current) {
                  setBufferHealthSec(computeBufferHealthSeconds(videoRef.current));
                }
              }}
              onPause={() => {
                setIsPlaying(false);
                const tracker = watchTrackerRef.current;
                if (tracker.mediaId === activeItem?.id) void finishVerifiedWatchSession(tracker);
              }}
              onEnded={() => {
                if (watchTrackerRef.current.mediaId === activeItem?.id) {
                  watchTrackerRef.current.loopCount += 1;
                }
              }}
              onError={() => {
                if (useHlsEngine) {
                  setHlsModeActive(false);
                  setHlsFallbackMp4(true);
                  return;
                }
                const currentSrc = activeMp4Url;
                if (fallbackStage === 'none' && autoStreamCandidate && autoStreamCandidate !== currentSrc) {
                  setFallbackStage('auto');
                  setIsLoading(true);
                  setHasError(false);
                  return;
                }
                if (fallbackStage !== 'direct' && resolvedUrl && resolvedUrl !== currentSrc) {
                  setFallbackStage('direct');
                  setIsLoading(true);
                  setHasError(false);
                  return;
                }
                setIsLoading(false);
                setHasError(true);
              }}
              className="w-full h-full max-h-[460px] object-contain cursor-pointer"
              onClick={togglePlay}
            />

            {/* Floating Unmute / Sound Prompt when muted */}
            {isMuted && !hasError && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleMute();
                }}
                className="absolute bottom-24 right-3 z-20 px-3 py-1.5 rounded-full bg-slate-950/90 hover:bg-purple-600 text-white border border-purple-400/50 text-xs font-bold flex items-center gap-1.5 shadow-lg backdrop-blur-md transition-all cursor-pointer"
                title="Tap to turn sound ON"
              >
                <VolumeX className="w-3.5 h-3.5 text-rose-400" />
                <span>Tap for Sound</span>
              </button>
            )}

            {/* Loading Spinner */}
            {isLoading && (
              <div className="absolute inset-0 bg-black/50 backdrop-blur-sm flex flex-col items-center justify-center z-10">
                <div className="w-10 h-10 border-3 border-purple-500/30 border-t-purple-500 rounded-full animate-spin mb-2" />
                <span className="text-xs text-purple-300 font-medium">Buffering 4K Stream...</span>
              </div>
            )}

            {/* Error Overlay with Fallback & Direct Controls */}
            {hasError && (
              <div className="absolute inset-0 bg-slate-950/95 flex flex-col items-center justify-center p-6 text-center z-20 space-y-4">
                <div className="w-12 h-12 rounded-2xl bg-rose-500/20 border border-rose-500/40 flex items-center justify-center text-rose-400">
                  <AlertCircle className="w-6 h-6" />
                </div>
                <div className="max-w-md">
                  <h4 className="text-sm font-bold text-white">Video Playback Notice</h4>
                  <p className="text-xs text-slate-400 mt-1">
                    Your browser or player may require an alternate streaming channel or direct link to decode this video codec ({media.mimeType || 'video/mp4'}).
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    onClick={handleRetry}
                    className="flex items-center gap-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-semibold shadow-md transition-all"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Retry Stream</span>
                  </button>
                  <a
                    href={resolvedUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-1.5 px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-xl text-xs font-semibold transition-all"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Open in New Tab</span>
                  </a>
                  <a
                    href={resolvedUrl}
                    download={media.originalName}
                    className="flex items-center gap-1.5 px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-xl text-xs font-semibold transition-all"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download File</span>
                  </a>
                </div>
              </div>
            )}

            {/* Custom Scrub Timeline & Player Controls */}
            <div className="w-full bg-slate-950/90 backdrop-blur-md border-t border-slate-800 px-4 py-3 flex flex-col gap-2 text-xs text-slate-300">
              {/* Scrub Seek Bar */}
              <div className="flex items-center gap-3">
                <span className="text-[11px] font-mono text-slate-300 w-12 text-right">
                  {formatTime(currentTime)}
                </span>
                <input
                  type="range"
                  min="0"
                  max={duration || 100}
                  step="0.1"
                  value={currentTime}
                  onChange={handleSeek}
                  className="flex-1 h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-purple-500 hover:accent-purple-400 transition-all"
                />
                <span className="text-[11px] font-mono text-slate-400 w-12">
                  {formatTime(duration)}
                </span>
              </div>

              {/* Bottom Controls Row */}
              <div className="flex items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => skipTime(-10)}
                    className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
                    title="Rewind 10s"
                  >
                    <RotateCcw className="w-4 h-4" />
                  </button>

                  <button
                    onClick={togglePlay}
                    className="p-2 bg-purple-600 hover:bg-purple-500 text-white rounded-xl shadow-md transition-all flex items-center justify-center"
                    title={isPlaying ? 'Pause' : 'Play'}
                  >
                    {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 fill-current ml-0.5" />}
                  </button>

                  <button
                    onClick={() => skipTime(10)}
                    className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
                    title="Forward 10s"
                  >
                    <RotateCw className="w-4 h-4" />
                  </button>

                  {/* Volume Control */}
                  <div className="flex items-center gap-1.5 ml-2 group/vol">
                    <button
                      onClick={toggleMute}
                      className="p-1.5 text-slate-400 hover:text-white transition-colors"
                      title={isMuted ? 'Unmute' : 'Mute'}
                    >
                      {isMuted || volume === 0 ? (
                        <VolumeX className="w-4 h-4 text-rose-400" />
                      ) : (
                        <Volume2 className="w-4 h-4" />
                      )}
                    </button>
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.05"
                      value={isMuted ? 0 : volume}
                      onChange={(e) => handleVolumeChange(parseFloat(e.target.value))}
                      className="w-16 h-1 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                    />
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {/* Speed Selector */}
                  <div className="flex items-center gap-1 bg-slate-900 px-2 py-0.5 rounded-lg border border-slate-800 text-[11px]">
                    {[0.75, 1, 1.25, 1.5, 2].map(speed => (
                      <button
                        key={speed}
                        onClick={() => handleSpeedChange(speed)}
                        className={`px-1.5 py-0.5 rounded transition-colors ${
                          playbackRate === speed ? 'bg-purple-600 text-white font-bold' : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {speed}x
                      </button>
                    ))}
                  </div>

                  {/* Direct 1-Click Adaptive Presets: Data Saver, Low, High, Auto */}
                  <div className="flex items-center gap-0.5 bg-slate-900/90 p-0.5 rounded-lg border border-slate-800 text-[11px]">
                    <button
                      type="button"
                      onClick={handleToggleDataSaver}
                      className={`px-2 py-0.5 rounded-md font-semibold transition-all flex items-center gap-1 ${
                        dataSaverEnabled
                          ? 'bg-emerald-600 text-white font-bold shadow-sm'
                          : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                      }`}
                      title="Data Saver Mode ON/OFF (260p-360p cap & pause pre-buffer)"
                    >
                      <span>{dataSaverEnabled ? 'Saver ON' : 'Saver OFF'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleQualityChange('low')}
                      className={`px-2 py-0.5 rounded-md font-semibold transition-all flex items-center gap-1 ${
                        selectedQuality === 'low' || selectedQuality === '360p' || selectedQuality === '260p'
                          ? 'bg-amber-600 text-white font-bold shadow-sm'
                          : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                      }`}
                      title="Low Quality (डेटा सेवर / कम डेटा खपत)"
                    >
                      <span>Low</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleQualityChange('high')}
                      className={`px-2 py-0.5 rounded-md font-semibold transition-all flex items-center gap-1 ${
                        selectedQuality === 'high' || selectedQuality === '1080p' || selectedQuality === '720p'
                          ? 'bg-gradient-to-r from-purple-600 to-indigo-600 text-white font-bold shadow-sm'
                          : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                      }`}
                      title="High Quality (हाई क्वालिटी HD / साफ वीडियो)"
                    >
                      <span>High</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleQualityChange('auto')}
                      className={`px-1.5 py-0.5 rounded-md font-semibold transition-all flex items-center gap-1 ${
                        selectedQuality === 'auto'
                          ? 'bg-indigo-600 text-white font-bold shadow-sm'
                          : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                      }`}
                      title="Auto Adaptive HLS Quality"
                    >
                      <span>Auto</span>
                    </button>
                  </div>

                  {/* Quality Selector Dropdown (Low, High, 1080p, 720p, 460p, 360p, 260p, Auto) */}
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setShowQualityMenu(!showQualityMenu)}
                      className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-bold transition-all shadow-sm cursor-pointer ${
                        selectedQuality !== 'auto'
                          ? 'bg-gradient-to-r from-purple-600 to-indigo-600 text-white border-purple-400 shadow-purple-900/30'
                          : 'bg-slate-900 text-slate-300 border-slate-700 hover:text-white hover:border-slate-600'
                      }`}
                      title="Video Quality Manager (High, Medium, Low, 1080p, 720p, 460p, 360p)"
                    >
                      <Settings className="w-3.5 h-3.5 text-purple-300" />
                      <span className="uppercase tracking-wider">
                        {selectedQuality === 'auto' ? 'Quality' : selectedQuality}
                      </span>
                    </button>

                    {/* Quality Selection Dropdown Menu */}
                    {showQualityMenu && (
                      <div className="absolute bottom-full right-0 mb-2 w-64 bg-slate-900/95 backdrop-blur-xl border border-slate-700 rounded-2xl shadow-2xl p-2 z-40 animate-in fade-in zoom-in-95 duration-150">
                        <div className="px-2 py-1.5 border-b border-slate-800 flex items-center justify-between mb-1.5">
                          <span className="text-[10px] font-bold text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
                            <Sliders className="w-3.5 h-3.5 text-purple-400" />
                            <span>Video Quality Manager</span>
                          </span>
                          <span className="text-[9px] px-1.5 py-0.5 rounded bg-purple-950/80 text-purple-300 font-mono border border-purple-800/40">
                            H.264 MP4
                          </span>
                        </div>

                        {/* Presets Grid */}
                        <div className="grid grid-cols-2 gap-1 mb-2 pb-2 border-b border-slate-800">
                          <button
                            type="button"
                            onClick={() => handleQualityChange('high')}
                            className={`p-1.5 rounded-xl text-left border transition-all ${
                              selectedQuality === 'high' || selectedQuality === '1080p' || selectedQuality === '720p'
                                ? 'bg-purple-600/30 border-purple-500 text-white'
                                : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:border-slate-700'
                            }`}
                          >
                            <span className="text-xs font-bold block text-purple-300">🚀 High Quality</span>
                            <span className="text-[9px] text-slate-400 block">Full HD • Crystal Clear</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleQualityChange('low')}
                            className={`p-1.5 rounded-xl text-left border transition-all ${
                              selectedQuality === 'low' || selectedQuality === '360p' || selectedQuality === '260p'
                                ? 'bg-amber-600/30 border-amber-500 text-white'
                                : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:border-slate-700'
                            }`}
                          >
                            <span className="text-xs font-bold block text-amber-300">🔋 Low Quality</span>
                            <span className="text-[9px] text-slate-400 block">Data Saver • Fast Load</span>
                          </button>
                        </div>

                        {/* Resolutions list */}
                        <div className="space-y-0.5 max-h-56 overflow-y-auto pr-0.5">
                          {[
                            { q: 'auto', label: '⚡ Auto (Adaptive)', desc: 'Network स्पीड के अनुसार अपने आप अडैप्ट' },
                            { q: '1080p', label: '1080p Full HD', desc: '1920×1080 • Best High Quality' },
                            { q: '720p', label: '720p HD', desc: '1280×720 • Fast & Sharp High Quality' },
                            { q: '460p', label: '460p Standard', desc: '854×460 • Balanced Medium Quality' },
                            { q: '360p', label: '360p Low Quality', desc: '640×360 • Data Saver & Fast Play' },
                            { q: '260p', label: '260p Super Saver', desc: '426×260 • 2G/3G Slow Net Saver' }
                          ].map(item => {
                            const isCurrent = selectedQuality === item.q || 
                              (item.q === '1080p' && selectedQuality === 'high') ||
                              (item.q === '360p' && selectedQuality === 'low');
                            return (
                              <button
                                key={item.q}
                                type="button"
                                onClick={() => handleQualityChange(item.q as any)}
                                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-left transition-all ${
                                  isCurrent
                                    ? 'bg-purple-600 text-white font-bold shadow-md'
                                    : 'text-slate-300 hover:bg-slate-800/90 hover:text-white'
                                }`}
                              >
                                <div className="flex flex-col">
                                  <span className="text-xs font-semibold leading-tight">{item.label}</span>
                                  <span className={`text-[10px] leading-tight mt-0.5 ${isCurrent ? 'text-purple-100' : 'text-slate-400'}`}>
                                    {item.desc}
                                  </span>
                                </div>
                                {isCurrent && (
                                  <Check className="w-3.5 h-3.5 shrink-0 ml-1.5 text-white" />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* PiP Button */}
                  <button
                    onClick={togglePiP}
                    className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
                    title="Picture in Picture"
                  >
                    <Tv className="w-4 h-4" />
                  </button>

                  {/* Fullscreen Button */}
                  <button
                    onClick={handleFullScreen}
                    className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg transition-colors"
                    title="Fullscreen"
                  >
                    <Maximize className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* Details & Delivery Sidebar */}
          <div className="flex flex-col gap-4">
            {/* Title & Caption Card */}
            <div className="p-4 rounded-xl bg-slate-900/90 border border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">Video Title & Caption</span>
                <button
                  type="button"
                  onClick={() => setIsEditingMeta(!isEditingMeta)}
                  className="flex items-center gap-1 text-[11px] font-semibold text-purple-400 hover:text-purple-300 transition-colors"
                >
                  <Edit2 className="w-3 h-3" />
                  <span>{isEditingMeta ? 'Cancel' : 'Quick Edit'}</span>
                </button>
              </div>

              {isEditingMeta ? (
                <div className="space-y-2.5 pt-1">
                  <div>
                    <label className="text-[10px] text-slate-400 uppercase font-semibold block mb-1">Title</label>
                    <input
                      type="text"
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      placeholder="e.g. प्यार वाले को गाली देते"
                      className="w-full px-3 py-1.5 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white focus:outline-none focus:border-purple-500"
                    />
                  </div>

                  <div>
                    <label className="text-[10px] text-slate-400 uppercase font-semibold block mb-1">Caption & Hashtags</label>
                    <textarea
                      rows={3}
                      value={editCaption}
                      onChange={(e) => setEditCaption(e.target.value)}
                      placeholder="e.g. @real #lipstick #shadowsense #mysenelook"
                      className="w-full px-3 py-1.5 bg-slate-950 border border-slate-700 rounded-lg text-xs text-white focus:outline-none focus:border-purple-500 leading-relaxed"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[10px] text-slate-400 uppercase font-semibold block mb-1">Soundtrack Title</label>
                      <input
                        type="text"
                        value={editSoundtrackTitle}
                        onChange={(e) => setEditSoundtrackTitle(e.target.value)}
                        placeholder="Soundtrack name"
                        className="w-full px-2.5 py-1 bg-slate-950 border border-slate-700 rounded-lg text-xs text-amber-300 focus:outline-none focus:border-amber-500"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] text-slate-400 uppercase font-semibold block mb-1">Audio URL</label>
                      <input
                        type="text"
                        value={editAudioUrl}
                        onChange={(e) => setEditAudioUrl(e.target.value)}
                        placeholder="https://..."
                        className="w-full px-2.5 py-1 bg-slate-950 border border-slate-700 rounded-lg text-xs text-slate-300 focus:outline-none focus:border-amber-500"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      disabled={isSavingMeta}
                      onClick={() => setIsEditingMeta(false)}
                      className="px-3 py-1 text-xs text-slate-400 hover:text-white"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={isSavingMeta}
                      onClick={handleSaveQuickEdit}
                      className="flex items-center gap-1.5 px-3 py-1 bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold rounded-lg transition-all shadow-md"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{isSavingMeta ? 'Saving...' : 'Save Details'}</span>
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {activeItem.title && activeItem.title !== activeItem.originalName && (
                    <div className="text-sm font-bold text-white leading-snug">
                      <RichCaption
                        text={activeItem.title}
                        showAll={true}
                        className="text-sm font-bold text-white leading-snug"
                      />
                    </div>
                  )}
                  <RichCaption
                    text={activeItem.caption || activeItem.title || activeItem.originalName}
                    showAll={true}
                    className="text-xs font-medium text-slate-200 leading-relaxed"
                  />
                </>
              )}
            </div>

            {/* Audio Soundtrack Info */}
            <div className="p-3.5 rounded-xl bg-slate-950 border border-amber-900/40 flex items-center justify-between gap-3 shadow-md">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-amber-500/20 text-amber-300 border border-amber-500/30 flex items-center justify-center shrink-0">
                  <Music className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <span className="text-[10px] uppercase font-bold text-amber-400/80 block">Soundtrack / Audio Link</span>
                  <span className="text-xs font-bold text-amber-200 truncate block">
                    {activeItem.music?.title || activeItem.soundtrackTitle || `Original Audio - ${activeItem.userName || 'Creator'}`}
                  </span>
                  <span className="text-[10px] text-slate-400 font-mono truncate block">
                    {resolveMediaUrl(activeItem.music?.url || activeItem.audioUrl) || toAbsoluteShareUrl(streamUrl)}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  const audioLink = resolveMediaUrl(activeItem.music?.url || activeItem.audioUrl) || toAbsoluteShareUrl(streamUrl);
                  handleCopy(audioLink, 'Audio Track URL');
                }}
                className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 text-xs font-bold shrink-0 flex items-center gap-1.5 transition-all"
              >
                {copiedType === 'Audio Track URL' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <LinkIcon className="w-3.5 h-3.5" />}
                <span>{copiedType === 'Audio Track URL' ? 'Copied' : 'Audio Link'}</span>
              </button>
            </div>

            {/* Multi-Bitrate Adaptive HLS & Quality Controls (260p, 360p, 460p, 720p, 1080p, Auto, Data Saver) */}
            <div className="p-3.5 rounded-xl bg-slate-950 border border-purple-900/40 space-y-2.5 shadow-md">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-[10px] uppercase font-bold text-purple-300 tracking-wider">
                  <Sliders className="w-3.5 h-3.5 text-purple-400" />
                  <span>Adaptive HLS & Quality</span>
                </div>
                <span className="px-1.5 py-0.5 rounded bg-purple-900/40 text-purple-200 text-[10px] font-mono border border-purple-700/40 uppercase">
                  {selectedQuality === 'auto'
                    ? `${hlsModeActive ? 'HLS' : 'Auto'} • ${hlsActiveQuality || autoTargetQuality}`
                    : activeItem.qualityUrls?.[selectedQuality]
                    ? selectedQuality
                    : 'Auto'}
                </span>
              </div>

              {/* Data Saver + Network Tier Row */}
              <div className="flex items-center justify-between gap-2 p-2 rounded-lg bg-slate-900/80 border border-slate-800">
                <div className="min-w-0">
                  <div className="text-[11px] font-bold text-white flex items-center gap-1.5">
                    <span>Data Saver Mode</span>
                    <span className="text-[10px] font-mono text-cyan-400">
                      ({networkSnapshot.tier.toUpperCase()} • {networkSnapshot.downlinkMbps} Mbps)
                    </span>
                  </div>
                  <p className="text-[10px] text-slate-400 truncate">
                    {dataSaverEnabled
                      ? '260p/360p capped • Low MB consumption'
                      : prebufferStatus
                      ? `Adaptive ABR • ${prebufferStatus}`
                      : '4G par 260p-360p • 5G par 1080p Auto'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleToggleDataSaver}
                  className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all shrink-0 border ${
                    dataSaverEnabled
                      ? 'bg-emerald-600 text-white border-emerald-400'
                      : 'bg-slate-800 text-slate-300 border-slate-700 hover:text-white'
                  }`}
                >
                  {dataSaverEnabled ? 'ON' : 'OFF'}
                </button>
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                {[
                  { q: 'auto', label: 'Auto', res: 'Adaptive HLS' },
                  { q: '1080p', label: '1080p', res: 'Full HD' },
                  { q: '720p', label: '720p', res: 'HD' },
                  { q: '460p', label: '460p', res: '480p SD' },
                  { q: '360p', label: '360p', res: 'Saver' },
                  { q: '260p', label: '260p', res: 'Super Saver' }
                ]
                  .filter((item) => item.q === 'auto' || eligibleQualities.includes(item.q as any))
                  .map((item) => (
                  <Button
                    key={item.q}
                    type="button"
                    variant="outline"
                    onClick={() => handleQualityChange(item.q as any)}
                    className={`h-12 px-2 text-center flex flex-col items-center justify-center ${
                      selectedQuality === item.q ? 'border-purple-500 bg-purple-950/50 text-white' : ''
                    }`}
                  >
                    <span className="text-xs font-bold leading-tight">{item.label}</span>
                    <span className="text-[9px] leading-tight mt-0.5">
                      {item.q === 'auto'
                        ? 'HLS Auto'
                        : activeItem.qualityUrls?.[item.q]
                        ? 'Taiyar'
                        : 'Ban rahi hai...'}
                    </span>
                  </Button>
                ))}
              </div>

              {hasMissingEligibleQuality && (
                <div className="w-full px-3 py-2 rounded-lg bg-purple-950/40 border border-purple-700/40 text-purple-200 text-xs font-medium flex items-center justify-center gap-2">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-purple-400" />
                  <span>Sabhi qualities + HLS automatically ban rahi hain...</span>
                </div>
              )}

              <div className="pt-1 flex items-center justify-between text-[11px] text-slate-400">
                <span>HLS Master Playlist:</span>
                <button
                  type="button"
                  onClick={() => {
                    const masterUrl = toAbsoluteShareUrl(
                      buildHlsMasterStreamUrl(activeItem.id, { dataSaverEnabled })
                    );
                    handleCopy(masterUrl, 'HLS Master .m3u8 URL');
                  }}
                  className="text-purple-400 hover:text-purple-300 font-semibold flex items-center gap-1"
                >
                  <Copy className="w-3 h-3" />
                  <span>Copy HLS .m3u8</span>
                </button>
              </div>
            </div>

            {/* Creator Channel & Follow Card */}
            {creatorProfile && (
              <div className="p-4 rounded-xl bg-gradient-to-b from-slate-900 to-slate-950 border border-purple-900/40 shadow-lg space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    {creatorProfile.avatarUrl?.trim() ? (
                      <img
                        src={creatorProfile.avatarUrl.trim()}
                        alt={creatorProfile.name}
                        className="w-12 h-12 rounded-2xl border-2 border-purple-500/50 shadow-md object-cover bg-slate-800 shrink-0"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <div className="w-12 h-12 rounded-2xl border-2 border-purple-500/50 shadow-md bg-gradient-to-br from-purple-600 to-indigo-700 shrink-0 flex items-center justify-center text-white font-bold text-base">
                        {(creatorProfile.name || 'C').charAt(0).toUpperCase()}
                      </div>
                    )}
                    <div>
                      <h3 className="text-sm font-bold text-white flex items-center gap-1.5 leading-tight">
                        {creatorProfile.name}
                        {creatorProfile.isVerified && <UniqueMastiVerifiedBadge className="w-4 h-4" />}
                      </h3>
                      <div className="flex flex-col gap-0.5 mt-0.5">
                        <span className="text-xs text-purple-400 font-medium">
                          {creatorProfile.username}
                        </span>
                        <span className="text-[10px] font-mono text-slate-500">
                          UID: {creatorProfile.id}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 mt-0.5 line-clamp-1">
                        {creatorProfile.bio}
                      </p>
                    </div>
                  </div>

                  {/* Follow / Unfollow Action Button */}
                  <button
                    type="button"
                    onClick={handleToggleFollow}
                    className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all shrink-0 flex items-center gap-1.5 shadow-md ${
                      isFollowing
                        ? 'bg-slate-800 hover:bg-slate-700 text-emerald-400 border border-emerald-500/50 hover:border-emerald-400'
                        : 'bg-gradient-to-r from-purple-600 via-indigo-600 to-pink-600 hover:from-purple-500 hover:to-pink-500 text-white shadow-purple-900/30'
                    }`}
                  >
                    {isFollowing ? (
                      <>
                        <UserCheck className="w-3.5 h-3.5" />
                        <span>Following</span>
                      </>
                    ) : (
                      <>
                        <UserPlus className="w-3.5 h-3.5" />
                        <span>Follow</span>
                      </>
                    )}
                  </button>
                </div>

                {/* Creator Stats */}
                <div className="grid grid-cols-3 gap-2 pt-1 border-t border-slate-800/80 text-center">
                  <div className="p-2 bg-slate-900/80 rounded-lg border border-slate-800">
                    <span className="text-xs font-bold text-white block">{creatorProfile.postsCount ?? 0}</span>
                    <span className="text-[10px] text-slate-400 uppercase tracking-wider">Posts</span>
                  </div>
                  <div className="p-2 bg-slate-900/80 rounded-lg border border-slate-800">
                    <span className="text-xs font-bold text-purple-300 block">{followersCount}</span>
                    <span className="text-[10px] text-slate-400 uppercase tracking-wider">Followers</span>
                  </div>
                  <div className="p-2 bg-slate-900/80 rounded-lg border border-slate-800">
                    <span className="text-xs font-bold text-slate-200 block">{creatorProfile.followingCount ?? 0}</span>
                    <span className="text-[10px] text-slate-400 uppercase tracking-wider">Following</span>
                  </div>
                </div>

                {/* Social Media Links if present */}
                {creatorProfile.socialLinks && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {creatorProfile.socialLinks.instagram && (
                      <a
                        href={creatorProfile.socialLinks.instagram}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-pink-950/50 hover:bg-pink-900/60 text-pink-300 border border-pink-800/40 text-[11px] font-semibold transition-colors"
                      >
                        <span className="text-pink-400">📸</span> Instagram
                      </a>
                    )}
                    {creatorProfile.socialLinks.youtube && (
                      <a
                        href={creatorProfile.socialLinks.youtube}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-950/50 hover:bg-rose-900/60 text-rose-300 border border-rose-800/40 text-[11px] font-semibold transition-colors"
                      >
                        <span className="text-rose-400">▶</span> YouTube
                      </a>
                    )}
                    {creatorProfile.socialLinks.website && (
                      <a
                        href={creatorProfile.socialLinks.website}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-950/50 hover:bg-indigo-900/60 text-indigo-300 border border-indigo-800/40 text-[11px] font-semibold transition-colors"
                      >
                        <Globe className="w-3 h-3 text-indigo-400" /> Website
                      </a>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Direct URL Box */}
            <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-2">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span className="font-semibold uppercase tracking-wider text-[11px] text-purple-400 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" /> 4K Direct Streaming URL
                </span>
                <span className="text-emerald-400 text-[11px] font-semibold flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                  Active CDN
                </span>
              </div>
              <div className="flex items-center gap-2 bg-slate-900 p-2 rounded-lg border border-slate-800 font-mono text-xs text-slate-300 break-all">
                <span className="truncate flex-1">{absolutePublicUrl}</span>
                <button
                  onClick={() => handleCopy(absolutePublicUrl, 'Direct Streaming URL')}
                  className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-md transition-colors shrink-0"
                  title="Copy Direct URL"
                >
                  {copiedType === 'Direct Streaming URL' ? (
                    <Check className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <Copy className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>

            {/* Social Engagement Actions */}
            <div className="p-3.5 rounded-xl bg-slate-900 border border-slate-800 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-300 flex items-center gap-2">
                  <span>Social Engagement</span>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 text-[10px] font-mono">
                    <Eye className="w-3 h-3" />
                    <span>{viewsCount} {viewsCount === 1 ? 'View' : 'Views'}</span>
                  </span>
                </span>
                <span className="text-[10px] font-mono text-slate-500">
                  Uploaded by: {media.userId ? media.userId.slice(0, 10) : 'creator'}
                </span>
              </div>

              <div className="grid grid-cols-4 gap-2">
                {/* Like Button */}
                <button
                  type="button"
                  onClick={handleToggleLike}
                  className={`flex flex-col items-center justify-center gap-1 py-2 px-1.5 rounded-xl text-xs font-bold transition-all border ${
                    isLiked
                      ? 'bg-rose-500/20 text-rose-300 border-rose-500/40 shadow-sm shadow-rose-500/20'
                      : 'bg-slate-950 text-slate-300 hover:text-rose-400 border-slate-800 hover:border-slate-700'
                  }`}
                >
                  <Heart className={`w-4 h-4 ${isLiked ? 'fill-rose-500 text-rose-500' : ''}`} />
                  <span className="truncate text-[11px]">{likesCount} {likesCount === 1 ? 'Like' : 'Likes'}</span>
                </button>

                {/* Comments Button */}
                <button
                  type="button"
                  onClick={() => setShowCommentsDrawer(true)}
                  className="flex flex-col items-center justify-center gap-1 py-2 px-1.5 bg-slate-950 hover:bg-indigo-600/20 text-slate-300 hover:text-indigo-300 border border-slate-800 hover:border-indigo-500/40 rounded-xl text-xs font-bold transition-all"
                >
                  <MessageSquare className="w-4 h-4 text-indigo-400" />
                  <span className="truncate text-[11px]">{commentsCount} {commentsCount === 1 ? 'Comment' : 'Comments'}</span>
                </button>

                {/* Bookmark / Save Button */}
                <button
                  type="button"
                  onClick={handleToggleBookmark}
                  className={`flex flex-col items-center justify-center gap-1 py-2 px-1.5 rounded-xl text-xs font-bold transition-all border ${
                    isBookmarked
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 shadow-sm shadow-amber-500/20'
                      : 'bg-slate-950 text-slate-300 hover:text-amber-400 border-slate-800 hover:border-slate-700'
                  }`}
                >
                  <Bookmark className={`w-4 h-4 ${isBookmarked ? 'fill-amber-400 text-amber-400' : ''}`} />
                  <span className="truncate text-[11px]">{bookmarksCount} {isBookmarked ? 'Saved' : (bookmarksCount === 1 ? 'Save' : 'Saves')}</span>
                </button>

                {/* Share Button */}
                <button
                  type="button"
                  onClick={handleShareVideo}
                  className="flex flex-col items-center justify-center gap-1 py-2 px-1.5 bg-slate-950 hover:bg-emerald-600/20 text-slate-300 hover:text-emerald-300 border border-slate-800 hover:border-emerald-500/40 rounded-xl text-xs font-bold transition-all"
                >
                  <Share2 className="w-4 h-4 text-emerald-400" />
                  <span className="truncate text-[11px]">{sharesCount} {sharesCount === 1 ? 'Share' : 'Shares'}</span>
                </button>
              </div>
            </div>

            {/* Quick Actions */}
            <div className="grid grid-cols-2 gap-2">

              <button
                onClick={() => handleCopy(embedHtml, 'HTML5 Embed Snippet')}
                className="flex items-center justify-center gap-2 p-2.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-semibold border border-slate-700 transition-all"
              >
                <Code className="w-3.5 h-3.5 text-cyan-400" />
                <span>Copy 4K Embed</span>
              </button>

              <a
                href={resolvedUrl}
                download={media.originalName}
                target="_blank"
                rel="noreferrer"
                className="flex items-center justify-center gap-2 p-2.5 bg-purple-600/20 hover:bg-purple-600/30 text-purple-300 border border-purple-500/30 rounded-xl text-xs font-semibold transition-all"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Original</span>
              </a>
            </div>

            {/* File & Stream Metadata */}
            <div className="p-4 rounded-xl bg-slate-950/60 border border-slate-800/80 space-y-3">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5" /> Video Specifications
              </h4>
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="p-2 bg-slate-900 rounded-lg border border-slate-800/80">
                  <span className="text-slate-500 block text-[10px] uppercase">Resolution</span>
                  <span className="font-semibold text-purple-300">
                    {w > 0 && h > 0 ? `${w} × ${h} (${is4K ? '4K UHD' : 'HD'})` : qualityLabel}
                  </span>
                </div>
                <div className="p-2 bg-slate-900 rounded-lg border border-slate-800/80">
                  <span className="text-slate-500 block text-[10px] uppercase">Duration</span>
                  <span className="font-semibold text-slate-200">
                    {duration > 0 ? formatTime(duration) : 'Stream live'}
                  </span>
                </div>
                <div className="p-2 bg-slate-900 rounded-lg border border-slate-800/80">
                  <span className="text-slate-500 block text-[10px] uppercase">File Size</span>
                  <span className="font-semibold text-slate-200">{formatBytes(media.fileSize)}</span>
                </div>
                <div className="p-2 bg-slate-900 rounded-lg border border-slate-800/80">
                  <span className="text-slate-500 block text-[10px] uppercase">Codec / Format</span>
                  <span className="font-semibold text-slate-200">{media.mimeType || 'video/mp4'}</span>
                </div>
                <div className="p-2 bg-slate-900 rounded-lg border border-slate-800/80">
                  <span className="text-slate-500 block text-[10px] uppercase">Folder</span>
                  <span className="font-semibold text-slate-200 capitalize">{media.folder || 'general'}</span>
                </div>
                <div className="p-2 bg-slate-900 rounded-lg border border-slate-800/80">
                  <span className="text-slate-500 block text-[10px] uppercase">Asset ID</span>
                  <span className="font-mono text-[11px] text-slate-300 truncate block">{media.id}</span>
                </div>
              </div>

              {/* Tags */}
              {media.tags && media.tags.length > 0 && (
                <div>
                  <span className="text-slate-500 block text-[10px] uppercase mb-1.5">Tags</span>
                  <div className="flex flex-wrap gap-1.5">
                    {media.tags.map((t, idx) => (
                      <span
                        key={idx}
                        className="px-2 py-0.5 rounded-md bg-purple-950/80 text-purple-300 border border-purple-800/50 text-[11px]"
                      >
                        #{t}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      {/* Comments Drawer for Video Player */}
      {showCommentsDrawer && activeItem && (
        <CommentsDrawer
          media={activeItem}
          isOpen={showCommentsDrawer}
          onClose={() => setShowCommentsDrawer(false)}
          onCommentsUpdated={(updatedMediaId, count) => {
            setCommentsCount(count);
            updateMediaAndNotify(updatedMediaId, { commentsCount: count });
          }}
        />
      )}
    </div>,
    document.body
  );
};
