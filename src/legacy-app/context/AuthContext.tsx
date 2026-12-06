// @ts-nocheck
import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import {
  signInWithPopup,
  signOut as firebaseSignOut,
  onAuthStateChanged,
  onIdTokenChanged,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  updateProfile,
  sendPasswordResetEmail,
  User as FirebaseUser
} from 'firebase/auth';
import { User } from '../types.js';
import { apiUrl, fetchWithOriginFallback } from '../utils/apiUrl.js';
import { auth, googleProvider, firebasePersistenceReady } from '../../lib/firebase';

export interface AuthActionResult {
  success: boolean;
  error?: string;
  needsRecovery?: boolean;
  recoveredAccount?: boolean;
  alreadyExistsOnFirebase?: boolean;
  code?: string;
}

interface AuthContextType {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  isAdmin: boolean;
  loading: boolean;
  login: (email: string, password: string) => Promise<AuthActionResult>;
  register: (name: string, email: string, password: string) => Promise<AuthActionResult>;
  recoverDeletedFirebaseAccount: (email: string, newPassword: string, name?: string) => Promise<AuthActionResult>;
  sendPasswordReset: (email: string) => Promise<AuthActionResult>;
  loginWithFirebase: (
    firebaseIdToken: string,
    email?: string,
    name?: string,
    avatarUrl?: string,
    phoneNumber?: string
  ) => Promise<AuthActionResult>;
  signInWithFirebaseGoogle: () => Promise<AuthActionResult>;
  updateSessionUser: (updatedUser: User, nextToken?: string) => void;
  logout: () => void;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [token, setToken] = useState<string | null>(() =>
    typeof window !== 'undefined' ? localStorage.getItem('mb_token') || localStorage.getItem('mb_api_key') : null
  );
  const [user, setUser] = useState<User | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const hasAuth = localStorage.getItem('mb_token') || localStorage.getItem('mb_api_key');
      const cached = localStorage.getItem('mb_user');
      if (hasAuth && cached) {
        return JSON.parse(cached) as User;
      }
    } catch {
      // Ignore malformed cached user JSON
    }
    return null;
  });
  const [loading, setLoading] = useState(true);
  const explicitLogoutRef = useRef(false);
  const userRef = useRef<User | null>(user);
  const restorePromiseRef = useRef<Promise<boolean> | null>(null);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const persistSession = (authToken: string, sessionUser: User) => {
    explicitLogoutRef.current = false;
    if (typeof window !== 'undefined') {
      localStorage.setItem('mb_token', authToken);
      localStorage.setItem('mb_user', JSON.stringify(sessionUser));
      if (sessionUser?.apiKey) {
        localStorage.setItem('mb_api_key', sessionUser.apiKey);
      } else {
        localStorage.removeItem('mb_api_key');
      }
    }
    setToken(authToken);
    setUser(sessionUser);
    userRef.current = sessionUser;
  };

  const clearSession = () => {
    if (typeof window !== 'undefined') {
      localStorage.removeItem('mb_token');
      localStorage.removeItem('mb_api_key');
      localStorage.removeItem('mb_user');
    }
    setToken(null);
    setUser(null);
    userRef.current = null;
  };

  const updateSessionUser = (updatedUser: User, nextToken?: string) => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('mb_user', JSON.stringify(updatedUser));
    }
    if (nextToken && typeof window !== 'undefined') {
      localStorage.setItem('mb_token', nextToken);
      setToken(nextToken);
    }
    if (updatedUser?.apiKey && typeof window !== 'undefined') {
      localStorage.setItem('mb_api_key', updatedUser.apiKey);
    }
    setUser(updatedUser);
    userRef.current = updatedUser;
  };

  const restoreFromFirebaseUser = async (fbUser: FirebaseUser | null, forceRefreshToken: boolean = false): Promise<boolean> => {
    if (!fbUser || explicitLogoutRef.current) return false;
    if (restorePromiseRef.current) {
      return restorePromiseRef.current;
    }

    const runner = (async () => {
      try {
        const idToken = await fbUser.getIdToken(forceRefreshToken);
        if (!idToken || explicitLogoutRef.current) return false;
        const result = await loginWithFirebase(
          idToken,
          fbUser.email || undefined,
          fbUser.displayName || undefined,
          fbUser.photoURL || undefined,
          fbUser.phoneNumber || undefined
        );
        return Boolean(result.success);
      } catch (err) {
        console.warn('Deferred Firebase session restore:', (err as any)?.message || err);
        return false;
      } finally {
        restorePromiseRef.current = null;
      }
    })();

    restorePromiseRef.current = runner;
    return runner;
  };

  const parseJsonResponse = async (res: Response): Promise<any> => {
    const text = await res.text().catch(() => '');
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      return {
        success: false,
        error: `Server returned non-JSON response (HTTP ${res.status})`
      };
    }
  };

  const fetchCurrentUserStatus = async (
    authToken: string,
    options: { silent?: boolean } = {}
  ): Promise<'ok' | 'unauthorized' | 'error'> => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return 'error';
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId =
      controller && typeof window !== 'undefined'
        ? window.setTimeout(() => controller.abort(), 10000)
        : null;

    try {
      const savedApiKey = typeof window !== 'undefined' ? localStorage.getItem('mb_api_key') : null;
      const res = await fetchWithOriginFallback('/api/auth/me', {
        signal: controller?.signal,
        headers: {
          Authorization: `Bearer ${authToken}`,
          ...(savedApiKey ? { 'x-api-key': savedApiKey } : {})
        }
      });
      if (res.ok) {
        const data = await parseJsonResponse(res);
        if (data.success && data.user) {
          persistSession(authToken, data.user);
          return 'ok';
        }
      }
      if (res.status === 401 || res.status === 403) {
        return 'unauthorized';
      }
    } catch (err: any) {
      if (!options.silent && err?.name !== 'AbortError') {
        console.warn('Session validation paused due to network state:', err?.message || err);
      }
    } finally {
      if (timeoutId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timeoutId);
      }
    }
    return 'error';
  };

  const fetchCurrentUser = async (authToken: string): Promise<boolean> => {
    const status = await fetchCurrentUserStatus(authToken);
    return status === 'ok';
  };

  useEffect(() => {
    let active = true;

    const waitForFirebaseReady = async () => {
      await firebasePersistenceReady;
      const anyAuth = auth as any;
      if (typeof anyAuth?.authStateReady === 'function') {
        await Promise.race([
          anyAuth.authStateReady().catch(() => undefined),
          new Promise(resolve => setTimeout(resolve, 2500))
        ]);
      }
    };

    const initAuth = async () => {
      await waitForFirebaseReady();
      if (!active) return;

      const storedToken = typeof window !== 'undefined'
        ? (localStorage.getItem('mb_token') || localStorage.getItem('mb_api_key'))
        : null;
      if (storedToken) {
        setToken(storedToken);
        let status = await fetchCurrentUserStatus(storedToken, { silent: true });

        // Retry once on transient network/5xx server restart error before deciding
        if (status === 'error' && active) {
          await new Promise(resolve => setTimeout(resolve, 900));
          if (active) {
            status = await fetchCurrentUserStatus(storedToken, { silent: true });
          }
        }

        if (status === 'unauthorized' && active) {
          const restored = await restoreFromFirebaseUser(auth.currentUser, true);
          if (!restored && active) {
            clearSession();
          }
        }
      } else if (auth.currentUser && !explicitLogoutRef.current) {
        await restoreFromFirebaseUser(auth.currentUser, false);
      }

      if (active) {
        setLoading(false);
      }
    };

    initAuth();

    const unsubscribeAuth = onAuthStateChanged(auth, async (fbUser) => {
      if (!active || explicitLogoutRef.current) return;
      if (fbUser && !userRef.current) {
        await restoreFromFirebaseUser(fbUser, false);
        if (active) setLoading(false);
      }
    });

    const unsubscribeIdToken = onIdTokenChanged(auth, async (fbUser) => {
      if (!active || explicitLogoutRef.current) return;
      if (fbUser && !userRef.current) {
        await restoreFromFirebaseUser(fbUser, false);
      }
    });

    const handleSessionRefreshEvent = (event: Event) => {
      const detail = (event as CustomEvent)?.detail;
      if (detail?.token && detail?.user) {
        persistSession(detail.token, detail.user);
      }
    };

    let lastSilentRefreshAt = 0;
    const refreshLiveSessionUser = () => {
      if (!active || explicitLogoutRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const activeToken = typeof window !== 'undefined'
        ? (localStorage.getItem('mb_token') || localStorage.getItem('mb_api_key'))
        : null;
      if (!activeToken || !userRef.current) return;
      const now = Date.now();
      if (now - lastSilentRefreshAt < 4000) return;
      lastSilentRefreshAt = now;
      fetchCurrentUserStatus(activeToken, { silent: true }).catch(() => {});
    };

    const handleWindowFocus = () => refreshLiveSessionUser();
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') refreshLiveSessionUser();
    };
    const refreshTimer = typeof window !== 'undefined' ? window.setInterval(refreshLiveSessionUser, 25000) : null;

    if (typeof window !== 'undefined') {
      window.addEventListener('mb-session-refreshed', handleSessionRefreshEvent);
      window.addEventListener('focus', handleWindowFocus);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    return () => {
      active = false;
      unsubscribeAuth();
      unsubscribeIdToken();
      if (refreshTimer !== null && typeof window !== 'undefined') {
        window.clearInterval(refreshTimer);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('mb-session-refreshed', handleSessionRefreshEvent);
        window.removeEventListener('focus', handleWindowFocus);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, []);

  const loginWithFirebase = async (
    firebaseIdToken: string,
    email?: string,
    name?: string,
    avatarUrl?: string,
    phoneNumber?: string
  ): Promise<AuthActionResult> => {
    try {
      const res = await fetch(apiUrl('/api/auth/firebase-login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          firebaseIdToken,
          email,
          name,
          avatarUrl,
          phoneNumber
        })
      });

      const data = await parseJsonResponse(res);
      if (res.ok && data.success && data.token && data.user) {
        persistSession(data.token, data.user);
        return {
          success: true,
          recoveredAccount: Boolean(data.recoveredAccount)
        };
      }
      return { success: false, error: data.error || `Firebase authentication failed (HTTP ${res.status})` };
    } catch (err: any) {
      return { success: false, error: err.message || 'Network error during Firebase login' };
    }
  };

  // Sign in via Firebase Email/Password, falling back to backend /api/auth/login if Firebase Email/Password is disabled
  const login = async (email: string, password: string): Promise<AuthActionResult> => {
    const cleanEmail = email.trim().toLowerCase();
    try {
      const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
      const idToken = await cred.user.getIdToken(true);
      return await loginWithFirebase(
        idToken,
        cred.user.email || cleanEmail,
        cred.user.displayName || undefined,
        cred.user.photoURL || undefined,
        cred.user.phoneNumber || undefined
      );
    } catch (err: any) {
      const code = err?.code || '';
      if (code === 'auth/operation-not-allowed') {
        try {
          const res = await fetch(apiUrl('/api/auth/login'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: cleanEmail, password })
          });
          const data = await parseJsonResponse(res);
          if (res.ok && data.success && data.token && data.user) {
            persistSession(data.token, data.user);
            return { success: true };
          }
          return {
            success: false,
            code,
            error: data.error || 'Firebase Email/Password enabled nahi hai. Google Sign-In ya Register tab use karein, ya Firebase Console me Email/Password enable karein.'
          };
        } catch (fallbackErr: any) {
          return {
            success: false,
            code,
            error: fallbackErr?.message || 'Login failed'
          };
        }
      }

      if (
        code === 'auth/user-not-found' ||
        code === 'auth/invalid-credential' ||
        code === 'auth/invalid-login-credentials' ||
        code === 'auth/wrong-password'
      ) {
        return {
          success: false,
          code,
          error: 'Email ya password sahi nahi hai. Agar purana Masti Base data hai, to wahi email Register mein use karein; sign-in par data reconnect ho jayega.'
        };
      }

      return { success: false, code, error: err?.message || 'Login failed' };
    }
  };

  // Register on Firebase Auth + sync permanent user, falling back to /api/auth/register if Firebase Email/Password is disabled
  const register = async (name: string, email: string, password: string): Promise<AuthActionResult> => {
    const cleanEmail = email.trim().toLowerCase();
    const cleanName = name.trim() || cleanEmail.split('@')[0];
    try {
      const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
      if (cleanName) {
        await updateProfile(cred.user, { displayName: cleanName }).catch(() => {});
      }
      const idToken = await cred.user.getIdToken(true);
      return await loginWithFirebase(
        idToken,
        cred.user.email || cleanEmail,
        cleanName,
        cred.user.photoURL || undefined
      );
    } catch (err: any) {
      const code = err?.code || '';
      if (code === 'auth/email-already-in-use') {
        return {
          success: false,
          code,
          error: 'Yeh Gmail pehle se Firebase par registered hai. Kripya Sign In karein ya Password Reset use karein.'
        };
      }
      if (code === 'auth/operation-not-allowed') {
        try {
          const res = await fetch(apiUrl('/api/auth/register'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: cleanName, email: cleanEmail, password })
          });
          const data = await parseJsonResponse(res);
          if (res.ok && data.success && data.token && data.user) {
            persistSession(data.token, data.user);
            return { success: true };
          }
          return {
            success: false,
            code,
            error: data.error || data.message || 'Could not create account.'
          };
        } catch (fallbackErr: any) {
          return {
            success: false,
            code,
            error: fallbackErr?.message || 'Registration failed'
          };
        }
      }
      return { success: false, code, error: err?.message || 'Registration failed' };
    }
  };

  // Re-register a deleted Firebase Gmail with a brand new password and recover all existing MastiBase data
  const recoverDeletedFirebaseAccount = async (
    email: string,
    newPassword: string,
    name?: string
  ): Promise<AuthActionResult> => {
    const cleanEmail = email.trim().toLowerCase();
    const cleanName = name?.trim();
    try {
      const cred = await createUserWithEmailAndPassword(auth, cleanEmail, newPassword);
      if (cleanName) {
        await updateProfile(cred.user, { displayName: cleanName }).catch(() => {});
      }
      const idToken = await cred.user.getIdToken(true);
      return await loginWithFirebase(
        idToken,
        cred.user.email || cleanEmail,
        cleanName || cred.user.displayName || undefined,
        cred.user.photoURL || undefined
      );
    } catch (err: any) {
      const code = err?.code || '';
      if (code === 'auth/email-already-in-use') {
        return {
          success: false,
          code,
          alreadyExistsOnFirebase: true,
          error: 'Is Gmail ka Firebase account abhi delete nahi hua hai — aapka dala hua password galat tha. Kripya sahi password dalein ya Reset Password email bhejein.'
        };
      }
      return { success: false, code, error: err?.message || 'Account recovery failed' };
    }
  };

  const sendPasswordReset = async (email: string): Promise<AuthActionResult> => {
    const cleanEmail = email.trim().toLowerCase();
    try {
      await sendPasswordResetEmail(auth, cleanEmail);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Could not send password reset email.' };
    }
  };

  const signInWithFirebaseGoogle = async (): Promise<AuthActionResult> => {
    try {
      const result = await signInWithPopup(auth, googleProvider);
      const fbUser = result.user;
      const idToken = await fbUser.getIdToken(true);
      return await loginWithFirebase(
        idToken,
        fbUser.email || undefined,
        fbUser.displayName || undefined,
        fbUser.photoURL || undefined,
        fbUser.phoneNumber || undefined
      );
    } catch (err: any) {
      const code = err?.code || '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return { success: false, error: 'Google sign-in popup was closed before completing login.' };
      }
      if (code === 'auth/popup-blocked') {
        return { success: false, error: 'Popup was blocked by your browser. Please allow popups and try again.' };
      }
      return { success: false, error: err?.message || 'Firebase Google sign-in failed' };
    }
  };

  const logout = () => {
    explicitLogoutRef.current = true;
    clearSession();
    firebaseSignOut(auth).catch(() => {});
  };

  const refreshUser = async () => {
    if (token) {
      await fetchCurrentUser(token);
    }
  };

  const isAdmin = user?.role === 'admin';
  const isAuthenticated = !!user && !!token;

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isAuthenticated,
        isAdmin,
        loading,
        login,
        register,
        recoverDeletedFirebaseAccount,
        sendPasswordReset,
        loginWithFirebase,
        signInWithFirebaseGoogle,
        updateSessionUser,
        logout,
        refreshUser
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
