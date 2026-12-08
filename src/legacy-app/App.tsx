// @ts-nocheck
import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext.js';
import { ToastProvider, useToast } from './components/Toast.js';
import { Navbar } from './components/Navbar.js';
import { Sidebar, ActiveTab } from './components/Sidebar.js';
import { DashboardOverview } from './components/DashboardOverview.js';
import { MediaLibrary } from './components/MediaLibrary.js';
import { UploadHub } from './components/UploadHub.js';
import { ConnectHub } from './components/ConnectHub.js';
import { AdminConsole } from './components/AdminConsole.js';
import { UserLoginDisplay } from './components/UserLoginDisplay.js';
import { WalletAndPayoutsHub } from './components/WalletAndPayoutsHub.js';
import { WithdrawalRequests } from './components/WithdrawalRequests.js';
import { MonetizeToolHub } from './components/MonetizeToolHub.js';
import { AdMobControlPanel } from './components/AdMobControlPanel.js';
import { SocialChatModal } from './components/SocialChatModal.js';
import { VideoPlayerModal } from './components/VideoPlayerModal.js';
import { ImagePreviewModal } from './components/ImagePreviewModal.js';
import { AudioPlayerModal } from './components/AudioPlayerModal.js';
import { AuthModal } from './components/AuthModal.js';
import { ServerConfigModal } from './components/ServerConfigModal.js';
import { PullToRefresh } from './components/PullToRefresh.js';
import { AutoQualityBanner } from './components/AutoQualityBanner.js';
import { MediaFile } from './types.js';
import { api } from './services/api.js';
import { countVideoQualityStats, getNextPendingQualityVideo } from './utils/autoQualityQueue.js';
import { Shield } from 'lucide-react';

function MainLayout() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<'login' | 'register'>('login');
  const [socialModalOpen, setSocialModalOpen] = useState(false);
  const [serverConfigModalOpen, setServerConfigModalOpen] = useState(false);

  // Media Data State
  const [media, setMedia] = useState<MediaFile[]>([]);
  const [loadingMedia, setLoadingMedia] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Active Modals
  const [selectedVideo, setSelectedVideo] = useState<MediaFile | null>(null);
  const [selectedImage, setSelectedImage] = useState<MediaFile | null>(null);
  const [selectedAudio, setSelectedAudio] = useState<MediaFile | null>(null);

  // Automatic 260p-1080p quality builder state (always active)
  const [autoQualityEnabled, setAutoQualityEnabled] = useState<boolean>(true);
  const [serverAutoQualityActive, setServerAutoQualityActive] = useState<boolean>(false);
  const [activeQualityJob, setActiveQualityJob] = useState<{
    mediaId: string;
    title: string;
    quality: string;
    percent: number;
  } | null>(null);
  const isProcessingQualityRef = useRef(false);
  const skippedAutoQualityIdsRef = useRef<Set<string>>(new Set());

  const { isAuthenticated, user, isAdmin } = useAuth();
  const { showToast } = useToast();

  const fetchMedia = useCallback(async (showSuccessToast = false, silent = false) => {
    if (!isAuthenticated) {
      setMedia([]);
      setSelectedVideo(null);
      setSelectedImage(null);
      setSelectedAudio(null);
      setLoadingMedia(false);
      setIsRefreshing(false);
      return;
    }
    if (!silent) {
      setLoadingMedia(true);
      setIsRefreshing(true);
    }
    try {
      const res = await api.getMedia({ limit: 100, sort: 'newest' });
      if (res.success && res.data) {
        setMedia(res.data);
        setSelectedVideo(prev => (prev ? res.data.find((m: MediaFile) => m.id === prev.id) || prev : null));
        setSelectedImage(prev => (prev ? res.data.find((m: MediaFile) => m.id === prev.id) || prev : null));
        setSelectedAudio(prev => (prev ? res.data.find((m: MediaFile) => m.id === prev.id) || prev : null));
        if (showSuccessToast) {
          showToast('Media library refreshed successfully', 'success');
        }
      } else if (showSuccessToast) {
        showToast(res?.error || 'Failed to refresh media', 'error');
      }
    } catch (err) {
      if (!silent) console.error('Error loading media:', err);
      if (showSuccessToast) {
        showToast('Failed to refresh media', 'error');
      }
    }
    if (!silent) {
      setLoadingMedia(false);
      setIsRefreshing(false);
    }
  }, [isAuthenticated, showToast]);

  useEffect(() => {
    fetchMedia();
    fetch('/api/v1/health')
      .then((r) => r.json())
      .then((d) => {
        if (d?.config?.serverAutoQuality) {
          setServerAutoQualityActive(true);
        }
      })
      .catch(() => undefined);
    const handleUrlChange = () => {
      fetchMedia(false);
    };
    window.addEventListener('masti_server_url_changed', handleUrlChange);
    return () => window.removeEventListener('masti_server_url_changed', handleUrlChange);
  }, [isAuthenticated, fetchMedia]);

  const qualityStats = useMemo(() => countVideoQualityStats(media, user), [media, user]);

  // Background poll (4s while videos are auto-building, 15s otherwise) so newly encoded qualities appear automatically
  useEffect(() => {
    if (typeof window === 'undefined' || !isAuthenticated) return;
    const intervalMs = qualityStats.pendingCount > 0 || qualityStats.failedCount > 0 ? 4000 : 15000;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchMedia(false, true);
      }
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [isAuthenticated, fetchMedia, qualityStats.pendingCount, qualityStats.failedCount]);

  const processSingleVideoQuality = useCallback(async (target: MediaFile, notifyOnError = false) => {
    if (isProcessingQualityRef.current) return false;
    isProcessingQualityRef.current = true;
    const label = target.title || target.originalName || target.id;
    setActiveQualityJob({ mediaId: target.id, title: label, quality: '260p', percent: 0 });
    try {
      const updated = await api.generateQualities(target, undefined, ({ quality, percent }) => {
        setActiveQualityJob({ mediaId: target.id, title: label, quality, percent });
      });
      if (updated) {
        setMedia(prev => prev.map(m => (m.id === updated.id ? updated : m)));
        setSelectedVideo(prev => (prev?.id === updated.id ? updated : prev));
      }
      skippedAutoQualityIdsRef.current.delete(target.id);
      return true;
    } catch (err: any) {
      skippedAutoQualityIdsRef.current.add(target.id);
      const refreshed = await api.getMediaById(target.id).catch(() => null);
      if (refreshed?.success && refreshed.data) {
        setMedia(prev => prev.map(m => (m.id === refreshed.data.id ? refreshed.data : m)));
        setSelectedVideo(prev => (prev?.id === refreshed.data.id ? refreshed.data : prev));
      }
      if (notifyOnError) {
        showToast('error', 'Quality generation incomplete', err?.message || 'Could not build qualities');
      }
      return false;
    } finally {
      isProcessingQualityRef.current = false;
      setActiveQualityJob(null);
    }
  }, [showToast]);

  // Browser-only automatic fallback processor when server-side FFmpeg is unavailable
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (serverAutoQualityActive || !autoQualityEnabled || !isAuthenticated || !user || isProcessingQualityRef.current) return;
    const next = getNextPendingQualityVideo(media, user, skippedAutoQualityIdsRef.current);
    if (!next) return;
    void processSingleVideoQuality(next, false);
  }, [serverAutoQualityActive, autoQualityEnabled, isAuthenticated, user, media, activeQualityJob, processSingleVideoQuality]);

  const handleToggleAutoQuality = () => {
    setAutoQualityEnabled(prev => {
      const next = !prev;
      if (typeof window !== 'undefined') {
        localStorage.setItem('masti_auto_quality_enabled', String(next));
      }
      return next;
    });
  };

  const handleBuildPendingNow = () => {
    skippedAutoQualityIdsRef.current.clear();
    const next = getNextPendingQualityVideo(media, user);
    if (next) {
      void processSingleVideoQuality(next, true);
    }
  };

  const handleRetryFailedQualities = async () => {
    skippedAutoQualityIdsRef.current.clear();
    const failedTargets = media.filter(m => m.mediaType === 'video' && m.qualityStatus === 'failed');
    if (failedTargets.length === 0) return;
    for (const item of failedTargets) {
      await processSingleVideoQuality(item, true);
    }
  };

  const handleOpenAuth = (mode: 'login' | 'register' = 'login') => {
    setAuthModalMode(mode);
    setAuthModalOpen(true);
  };

  const handlePullRefresh = async () => {
    await fetchMedia(true);
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans w-full max-w-full overflow-x-hidden">
      {/* Sidebar Navigation */}
      <Sidebar
        activeTab={activeTab}
        onTabChange={setActiveTab}
        isOpen={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        totalMediaCount={media.length}
        onOpenAuth={handleOpenAuth}
      />

      {/* Main Workspace (Offset for desktop sidebar) */}
      <div className="lg:pl-64 flex flex-col min-h-screen w-full max-w-full overflow-x-hidden min-w-0">
        {/* Top Navbar */}
        <Navbar
          onOpenUpload={() => setActiveTab('upload')}
          onOpenAuth={handleOpenAuth}
          onToggleSidebar={() => setSidebarOpen(prev => !prev)}
          onNavigateToConnect={() => setActiveTab('connect')}
          onOpenSocial={() => setSocialModalOpen(true)}
          onRefresh={() => fetchMedia(true)}
          isRefreshing={isRefreshing}
          onOpenServerConfig={() => setServerConfigModalOpen(true)}
        />


        {/* Dynamic Page Views Wrapped in Gesture-Based PullToRefresh */}
        <PullToRefresh onRefresh={handlePullRefresh}>
          <main className="flex-1 p-3 sm:p-5 lg:p-8 max-w-7xl w-full mx-auto min-w-0 overflow-x-hidden">
            {isAuthenticated && (
              <AutoQualityBanner
                stats={qualityStats}
                autoEnabled={autoQualityEnabled}
                onToggleAuto={handleToggleAutoQuality}
                activeJob={activeQualityJob}
                onBuildPendingNow={handleBuildPendingNow}
                onRetryFailed={handleRetryFailedQualities}
              />
            )}

            {activeTab === 'overview' && (
              <DashboardOverview
                media={media}
                loading={loadingMedia}
                onNavigateToUpload={() => setActiveTab('upload')}
                onNavigateToLibrary={() => setActiveTab('library')}
                onNavigateToConnect={() => setActiveTab('connect')}
                onSelectVideo={(item) => setSelectedVideo(item)}
                onSelectImage={(item) => setSelectedImage(item)}
                onSelectAudio={(item) => setSelectedAudio(item)}
              />
            )}

            {(activeTab === 'connect' || activeTab === 'easyconnect' || activeTab === 'api') && <ConnectHub />}

            {activeTab === 'library' && (
              <MediaLibrary
                media={media}
                loading={loadingMedia}
                onRefresh={fetchMedia}
                onSelectVideo={(item) => setSelectedVideo(item)}
                onSelectImage={(item) => setSelectedImage(item)}
                onSelectAudio={(item) => setSelectedAudio(item)}
                onNavigateToUpload={() => setActiveTab('upload')}
                activeQualityJob={activeQualityJob}
                onBuildVideoQualities={(item) => void processSingleVideoQuality(item, true)}
              />
            )}

            {activeTab === 'upload' && (
              <UploadHub
                onUploadComplete={fetchMedia}
                onNavigateToLibrary={() => setActiveTab('library')}
              />
            )}

            {activeTab === 'social' && (
              <div className="space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-6 rounded-2xl bg-gradient-to-r from-indigo-950/60 via-slate-900 to-purple-950/40 border border-indigo-500/20 shadow-xl">
                  <div>
                    <h2 className="text-xl sm:text-2xl font-black text-white flex items-center gap-2.5">
                      <span>Masti Community & Live Chat</span>
                    </h2>
                    <p className="text-xs sm:text-sm text-slate-300 mt-1">
                      Real-time chats, followers, creator interactions, and live social network in Masti Bash.
                    </p>
                  </div>
                  <button
                    onClick={() => setSocialModalOpen(true)}
                    className="px-4 py-2.5 bg-gradient-to-r from-indigo-600 to-pink-600 hover:from-indigo-500 hover:to-pink-500 text-white text-xs font-bold rounded-xl shadow-lg transition-all"
                  >
                    Open Fullscreen Hub
                  </button>
                </div>

                {/* Inline preview or quick launcher */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div
                    onClick={() => setSocialModalOpen(true)}
                    className="p-5 rounded-2xl bg-slate-900 border border-slate-800 hover:border-indigo-500/50 cursor-pointer transition-all hover:scale-[1.01]"
                  >
                    <div className="w-10 h-10 rounded-xl bg-indigo-600/20 text-indigo-400 flex items-center justify-center font-bold mb-3">
                      💬
                    </div>
                    <h4 className="text-sm font-bold text-white">Live Realtime Chat</h4>
                    <p className="text-xs text-slate-400 mt-1">
                      Chat in real-time with creators and friends. All messages are securely saved.
                    </p>
                  </div>

                  <div
                    onClick={() => setSocialModalOpen(true)}
                    className="p-5 rounded-2xl bg-slate-900 border border-slate-800 hover:border-pink-500/50 cursor-pointer transition-all hover:scale-[1.01]"
                  >
                    <div className="w-10 h-10 rounded-xl bg-pink-600/20 text-pink-400 flex items-center justify-center font-bold mb-3">
                      👥
                    </div>
                    <h4 className="text-sm font-bold text-white">Followers & Following</h4>
                    <p className="text-xs text-slate-400 mt-1">
                      Build your creator network, follow favorite channels and gain subscribers.
                    </p>
                  </div>

                  <div
                    onClick={() => setSocialModalOpen(true)}
                    className="p-5 rounded-2xl bg-slate-900 border border-slate-800 hover:border-rose-500/50 cursor-pointer transition-all hover:scale-[1.01]"
                  >
                    <div className="w-10 h-10 rounded-xl bg-rose-600/20 text-rose-400 flex items-center justify-center font-bold mb-3">
                      ❤️
                    </div>
                    <h4 className="text-sm font-bold text-white">Likes, Comments & Shares</h4>
                    <p className="text-xs text-slate-400 mt-1">
                      Track your social engagement across all media uploads and files.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'monetize' && (
              <MonetizeToolHub onOpenAuth={handleOpenAuth} />
            )}

            {activeTab === 'admob' && (
              <AdMobControlPanel standalone onOpenAuth={handleOpenAuth} />
            )}

            {activeTab === 'wallet' && <WalletAndPayoutsHub />}

            {activeTab === 'payouts' && <WithdrawalRequests />}

            {activeTab === 'account' && <UserLoginDisplay />}

            {activeTab === 'admin' && (
              isAuthenticated ? (
                <AdminConsole onNavigateToPayouts={() => setActiveTab('payouts')} />
              ) : (
                <div className="max-w-xl mx-auto p-6 sm:p-8 bg-slate-900 border border-amber-500/30 rounded-3xl text-center space-y-6 shadow-2xl mt-4">
                  <div className="w-16 h-16 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center mx-auto text-amber-400 shadow-lg shadow-amber-500/10">
                    <Shield className="w-8 h-8" />
                  </div>
                  <div>
                    <span className="px-3 py-1 rounded-full bg-amber-500/10 border border-amber-500/30 text-amber-400 text-xs font-bold uppercase tracking-wider">
                      Sign In Required
                    </span>
                    <h3 className="text-xl sm:text-2xl font-black text-white mt-3">
                      Sign In to Open Your Admin Console
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-400 mt-2 leading-relaxed">
                      Apne Gmail account se Firebase login karein. Har Gmail account ko apna personal aur secure Admin Console milta hai.
                    </p>
                  </div>
                  <div className="space-y-2.5">
                    <button
                      type="button"
                      onClick={() => handleOpenAuth('login')}
                      className="w-full py-3 px-4 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs transition-all cursor-pointer"
                    >
                      Sign In with Gmail
                    </button>
                  </div>
                </div>
              )
            )}
          </main>
        </PullToRefresh>
      </div>

      {/* Modals */}
      <SocialChatModal
        isOpen={socialModalOpen || activeTab === 'social'}
        onClose={() => {
          setSocialModalOpen(false);
          if (activeTab === 'social') {
            setActiveTab('library');
          }
        }}
      />

      <VideoPlayerModal
        media={selectedVideo}
        onClose={() => setSelectedVideo(null)}
        onMediaUpdated={(updated) => {
          setMedia(prev => prev.map(m => m.id === updated.id ? updated : m));
          if (selectedVideo?.id === updated.id) {
            setSelectedVideo(updated);
          }
        }}
      />

      <ImagePreviewModal
        media={selectedImage}
        onClose={() => setSelectedImage(null)}
      />

      <AudioPlayerModal
        media={selectedAudio}
        onClose={() => setSelectedAudio(null)}
        availableImages={media.filter(m => m.mediaType === 'image')}
        onMediaUpdated={(updated) => {
          setMedia(prev => prev.map(m => m.id === updated.id ? updated : m));
          if (selectedAudio?.id === updated.id) {
            setSelectedAudio(updated);
          }
        }}
      />

      <AuthModal
        isOpen={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        initialMode={authModalMode}
      />

      <ServerConfigModal
        isOpen={serverConfigModalOpen}
        onClose={() => setServerConfigModalOpen(false)}
        onServerChanged={() => fetchMedia(true)}
      />
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <ToastProvider>
        <MainLayout />
      </ToastProvider>
    </AuthProvider>
  );
}
