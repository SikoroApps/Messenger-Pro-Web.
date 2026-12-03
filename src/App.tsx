import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  Bot,
  CheckSquare,
  Fingerprint,
  Globe,
  Hash,
  LayoutGrid,
  Lock,
  Megaphone,
  MessageSquare,
  Phone,
  Search,
  Settings,
  ShieldAlert,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, createWebSocketClient, setAccessToken, tryRefreshSession } from './lib/api';
import { isWebAuthnSupported, signBrowserPasskeyAssertion } from './lib/webauthnClient';
import { AuthFlow } from './components/AuthFlow';
import { PatternPad } from './components/PatternPad';
import { ChatsWorkspace } from './components/ChatsWorkspace';
import { ContactsView } from './components/ContactsView';
import { CallsWorkspace, type ActiveCallState } from './components/CallsWorkspace';
import { CommunitiesView } from './components/CommunitiesView';
import { SocialAndStatusView } from './components/SocialAndStatusView';
import { ProductivityView } from './components/ProductivityView';
import { AiAssistantView } from './components/AiAssistantView';
import { SettingsView } from './components/SettingsView';
import { AdminDashboard } from './components/AdminDashboard';
import type {
  CallSignalPayload,
  ContactRecord,
  ConversationSummary,
  NotificationRecord,
  PlatformAnnouncement,
  UserProfile,
  UserSettings,
} from './lib/types';

type NavDestination =
  | 'chats'
  | 'contacts'
  | 'calls'
  | 'communities'
  | 'social'
  | 'productivity'
  | 'ai'
  | 'settings'
  | 'admin';

export default function App() {
  const [booting, setBooting] = useState(true);
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(null);
  const [settings, setSettings] = useState<UserSettings | null>(null);
  const [activeNav, setActiveNav] = useState<NavDestination>('chats');

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [contacts, setContacts] = useState<ContactRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [typingMap, setTypingMap] = useState<Record<string, string>>({});
  const [wsConnected, setWsConnected] = useState(false);
  const [wsLastEventTs, setWsLastEventTs] = useState(0);

  const [showNotifs, setShowNotifs] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [globalQuery, setGlobalQuery] = useState('');
  const [globalResults, setGlobalResults] = useState<{
    messages: Array<{ id: string; conversation_id: string; body: string; sender_name: string }>;
    contacts: Array<{ id: string; display_name: string; phone_e164: string }>;
    communities: Array<{ id: string; name: string; description: string }>;
    tasks: Array<{ id: string; title: string; completed: number }>;
  } | null>(null);

  const [appLocked, setAppLocked] = useState(false);
  const [unlockPin, setUnlockPin] = useState('');
  const [unlockPattern, setUnlockPattern] = useState('');
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [ariaAnnouncement, setAriaAnnouncement] = useState('');

  const [activeCall, setActiveCall] = useState<ActiveCallState | null>(null);
  const [incomingCallSignal, setIncomingCallSignal] = useState<CallSignalPayload | null>(null);
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [roomParticipants, setRoomParticipants] = useState<Array<{ userId: string; displayName: string; handRaised: boolean }>>([]);
  const [announcements, setAnnouncements] = useState<PlatformAnnouncement[]>([]);
  const [dismissedAnnouncementIds, setDismissedAnnouncementIds] = useState<string[]>([]);
  const [showMobileMore, setShowMobileMore] = useState(false);

  const [incomingCall, setIncomingCall] = useState<{
    callId: string;
    callerId: string;
    callerName: string;
    callType: 'voice' | 'video';
  } | null>(null);

  const wsRef = useRef<ReturnType<typeof createWebSocketClient> | null>(null);

  const refreshData = useCallback(async () => {
    try {
      const [convRes, cntRes, ntfRes, annRes] = await Promise.all([
        apiFetch<{ conversations: ConversationSummary[] }>('/api/conversations'),
        apiFetch<{ contacts: ContactRecord[] }>('/api/contacts'),
        apiFetch<{ notifications: NotificationRecord[] }>('/api/notifications'),
        apiFetch<{ announcements: PlatformAnnouncement[] }>('/api/announcements'),
      ]);
      setConversations(convRes.conversations);
      setContacts(cntRes.contacts);
      setNotifications(ntfRes.notifications);
      setAnnouncements(annRes.announcements || []);
      setActiveConversationId((prev) => prev || convRes.conversations[0]?.id || null);
    } catch {
      // Handled by apiFetch
    }
  }, []);

  // Boot: restore session from HttpOnly refresh cookie or handle ?autostart=1
  useEffect(() => {
    const boot = async () => {
      const restored = await tryRefreshSession();
      if (restored) {
        setCurrentUser(restored.user);
        setSettings(restored.settings);
        if (restored.user.app_lock_enabled || restored.user.pin_enabled) setAppLocked(true);
        setBooting(false);
        return;
      }
      setBooting(false);
    };
    boot();
  }, []);

  // Register PWA Service Worker
  useEffect(() => {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }
  }, []);

  // Apply theme, accent color, RTL, high contrast, reduced motion, font size
  useEffect(() => {
    const root = document.documentElement;
    if (!settings) {
      root.classList.remove('dark', 'high-contrast', 'reduced-motion');
      root.dir = 'ltr';
      root.style.setProperty('--accent-color', '#2563eb');
      return;
    }
    const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    const isDark = settings.theme === 'dark' || (settings.theme === 'system' && prefersDark);
    root.classList.toggle('dark', isDark);
    root.classList.toggle('high-contrast', settings.high_contrast);
    root.classList.toggle('reduced-motion', settings.reduced_motion);
    root.dir = settings.rtl_enabled ? 'rtl' : 'ltr';
    root.style.fontSize = settings.font_size === 'sm' ? '14px' : settings.font_size === 'lg' ? '17px' : '16px';
    root.style.setProperty('--accent-color', settings.accent_color || '#2563eb');
  }, [settings]);

  // Connect WebSocket when authenticated
  useEffect(() => {
    if (!currentUser) {
      wsRef.current?.close();
      wsRef.current = null;
      return;
    }

    refreshData();

    const client = createWebSocketClient(
      (event, payload) => {
        if (event === 'message:new' || event === 'message:edited' || event === 'message:deleted' || event === 'message:reacted' || event === 'conversation:read') {
          setWsLastEventTs(Date.now());
          if (event === 'message:new') {
            setAriaAnnouncement('New message received');
            if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted' && document.hidden && !settings?.notifications.quiet_hours) {
              new Notification('Messenger Pro', {
                body: settings?.notifications.preview_text ? String(payload.body || 'New encrypted message') : 'New encrypted message received',
              });
            }
          }
          refreshData();
        } else if (event === 'notification:new') {
          setAriaAnnouncement(String(payload.title || 'New notification'));
          if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted' && !settings?.notifications.quiet_hours) {
            new Notification(String(payload.title || 'Messenger Pro'), { body: String(payload.body || '') });
          }
          refreshData();
        } else if (event === 'typing:start') {
          const cid = String(payload.conversationId || '');
          const name = String(payload.displayName || 'Someone');
          setTypingMap((prev) => ({ ...prev, [cid]: name }));
        } else if (event === 'typing:stop') {
          const cid = String(payload.conversationId || '');
          setTypingMap((prev) => {
            const copy = { ...prev };
            delete copy[cid];
            return copy;
          });
        } else if (event === 'presence:update') {
          refreshData();
        } else if (event === 'call:incoming') {
          setIncomingCall({
            callId: String(payload.callId),
            callerId: String(payload.callerId),
            callerName: String(payload.callerName),
            callType: (payload.callType as 'voice' | 'video') || 'voice',
          });
        } else if (event === 'call:signal') {
          const signalPayload = payload as unknown as CallSignalPayload;
          setIncomingCallSignal(signalPayload);
          if (signalPayload.signalType === 'offer' || signalPayload.signalType === 'answer') {
            setActiveCall((prev) => (prev && prev.status === 'ringing' ? { ...prev, status: 'connected' } : prev));
          }
        } else if (event === 'call:room-state') {
          setActiveRoomId(String(payload.roomId || '') || null);
          setRoomParticipants(
            Array.isArray(payload.participants)
              ? (payload.participants as Array<{ userId: string; displayName: string; handRaised: boolean }>)
              : []
          );
        } else if (event === 'call:status') {
          const st = String(payload.status || '');
          const cid = String(payload.callId || '');
          if (st === 'ended' || st === 'rejected') {
            setActiveCall((prev) => (prev && prev.callId === cid ? null : prev));
            setIncomingCall((prev) => (prev && prev.callId === cid ? null : prev));
          } else if (st === 'connected') {
            setActiveCall((prev) => (prev && prev.callId === cid ? { ...prev, status: 'connected' } : prev));
          }
        } else if (event === 'device:approval_request') {
          refreshData();
          window.dispatchEvent(new CustomEvent('mp:device-approval'));
        }
      },
      setWsConnected
    );
    wsRef.current = client;
    return () => {
      client.close();
    };
  }, [currentUser?.id, refreshData]);

  // Handle ?call=<roomId> deep links when authenticated and WS connected
  useEffect(() => {
    if (!currentUser || !wsConnected) return;
    const params = new URLSearchParams(window.location.search);
    const callRoom = params.get('call');
    if (callRoom && callRoom.trim()) {
      const roomId = callRoom.trim();
      setActiveRoomId(roomId);
      setActiveNav('calls');
      wsRef.current?.send('call:room-join', { roomId });
      params.delete('call');
      const nextUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}`;
      window.history.replaceState({}, '', nextUrl);
    }
  }, [currentUser?.id, wsConnected]);

  const handleStartCall = async (peerId: string, peerName: string, callType: 'voice' | 'video', conversationId: string | null = null) => {
    const res = await apiFetch<{ callId: string }>('/api/calls', {
      method: 'POST',
      body: JSON.stringify({ peerId, conversationId, callType }),
    });
    setIncomingCallSignal(null);
    setActiveCall({ callId: res.callId, peerId, peerName, callType, status: 'connected', isInitiator: true });
    setActiveNav('calls');
  };

  const handleEndCall = async (durationSec: number) => {
    if (!activeCall) return;
    await apiFetch(`/api/calls/${activeCall.callId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'ended', duration_sec: durationSec }),
    });
    setActiveCall(null);
    setIncomingCallSignal(null);
  };

  const handleLogout = async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setAccessToken(null);
    setCurrentUser(null);
    setSettings(null);
    setConversations([]);
  };

  const handleLogoutAll = async () => {
    await apiFetch('/api/auth/logout-all', { method: 'POST' }).catch(() => {});
    setAccessToken(null);
    setCurrentUser(null);
    setSettings(null);
    setConversations([]);
  };

  if (booting) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
        <div className="w-12 h-12 rounded-2xl bg-blue-600 text-white flex items-center justify-center font-display font-bold text-lg mb-3">
          MP
        </div>
        <div className="font-display text-lg font-bold">Messenger Pro</div>
        <p className="text-xs text-slate-500 mt-1">Initializing secure session...</p>
      </div>
    );
  }

  if (!currentUser || !settings) {
    return (
      <AuthFlow
        onAuthenticated={(user, userSettings) => {
          setCurrentUser(user);
          setSettings(userSettings);
          setActiveNav('chats');
        }}
      />
    );
  }

  if (appLocked) {
    const appLockMode = currentUser.app_lock_mode || 'pin';
    const submitUnlock = async () => {
      setUnlockError(null);
      try {
        await apiFetch('/api/auth/app-lock/verify', {
          method: 'POST',
          body: JSON.stringify(appLockMode === 'pattern' ? { secret: unlockPattern } : { secret: unlockPin }),
        });
        setAppLocked(false);
        setUnlockPin('');
        setUnlockPattern('');
      } catch (err) {
        setUnlockError((err as Error).message);
      }
    };
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-slate-950 text-white">
        <div className="w-full max-w-sm p-8 rounded-2xl bg-slate-900 border border-slate-800 space-y-5 text-center">
          <Lock className="w-8 h-8 text-blue-500 mx-auto" />
          <h1 className="font-display text-xl font-bold">Messenger Pro Locked</h1>
          <p className="text-xs text-slate-400">
            {appLockMode === 'pattern' ? 'Draw your App Lock pattern to unlock conversations.' : 'Enter your App Lock PIN to unlock conversations.'}
          </p>
          {unlockError && <p className="text-xs text-red-400">{unlockError}</p>}
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await submitUnlock();
            }}
            className="space-y-3"
          >
            {appLockMode === 'pattern' ? (
              <PatternPad value={unlockPattern} onChange={setUnlockPattern} label="Tap 4–9 dots in order" />
            ) : (
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={unlockPin}
                onChange={(e) => setUnlockPin(e.target.value.replace(/\D/g, ''))}
                placeholder="PIN"
                className="w-full min-h-[46px] px-4 rounded-xl bg-slate-950 border border-slate-700 text-center font-mono text-lg tracking-widest"
                required
              />
            )}
            <button type="submit" className="w-full min-h-[46px] bg-blue-600 rounded-xl font-semibold text-sm">
              {appLockMode === 'pattern' ? 'Unlock with Pattern' : 'Unlock with PIN'}
            </button>
          </form>
          {isWebAuthnSupported() && (
            <button
              type="button"
              onClick={async () => {
                setUnlockError(null);
                try {
                  const opts = await apiFetch<{ challenge: string; challengeToken: string; rpId?: string; allowCredentials: string[] }>(
                    '/api/auth/webauthn/auth-options',
                    { method: 'POST' }
                  );
                  const assertion = await signBrowserPasskeyAssertion({
                    challenge: opts.challenge,
                    rpId: opts.rpId,
                    allowCredentials: opts.allowCredentials,
                  });
                  await apiFetch('/api/auth/webauthn/auth-verify', {
                    method: 'POST',
                    body: JSON.stringify({ challengeToken: opts.challengeToken, ...assertion }),
                  });
                  setAppLocked(false);
                } catch (err) {
                  setUnlockError((err as Error).message);
                }
              }}
              className="w-full min-h-[44px] border border-slate-700 hover:bg-slate-800 rounded-xl font-semibold text-xs inline-flex items-center justify-center gap-2"
            >
              <Fingerprint className="w-4 h-4 text-blue-400" />
              <span>Unlock with Fingerprint / Biometrics</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  const unreadNotifs = notifications.filter((n) => !n.is_read).length;
  const unreadMsgs = conversations.reduce((s, c) => s + c.unread_count, 0);

  const navItems: Array<{ id: NavDestination; label: string; icon: React.ComponentType<{ className?: string }>; badge?: number }> = [
    { id: 'chats', label: 'Chats', icon: MessageSquare, badge: unreadMsgs },
    { id: 'contacts', label: 'Contacts', icon: Users },
    { id: 'calls', label: 'Calls', icon: Phone },
    { id: 'communities', label: 'Guilds', icon: Hash },
    { id: 'social', label: 'Social', icon: Globe },
    { id: 'productivity', label: 'Tasks', icon: CheckSquare },
    { id: 'ai', label: 'AI', icon: Bot },
    { id: 'settings', label: 'Settings', icon: Settings },
    { id: 'admin', label: 'Registry', icon: ShieldAlert },
  ];

  return (
    <div className="h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 overflow-hidden">
      <a href="#main-workspace" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:p-3 focus:bg-blue-600 focus:text-white">
        Skip to workspace
      </a>
      <div role="status" aria-live="polite" className="sr-only">
        {ariaAnnouncement}
      </div>
      {/* Top Workspace Bar */}
      <header className="h-14 px-4 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 whitespace-nowrap shrink-0">
          <div className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center font-display font-bold text-xs">
            MP
          </div>
          <span className="font-display font-bold text-base tracking-tight">Messenger Pro</span>
          <span className="hidden sm:inline text-xs font-mono text-slate-500">
            · {wsConnected ? 'Live Sync' : 'Reconnecting'}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowSearch(true)}
            aria-label="Global Search"
            className="min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs inline-flex items-center gap-2 whitespace-nowrap"
          >
            <Search className="w-3.5 h-3.5 text-slate-500" />
            <span className="hidden sm:inline text-slate-500">Search messages & people...</span>
          </button>

          <button
            type="button"
            onClick={() => setShowNotifs((s) => !s)}
            aria-label="Notification Center"
            className="min-h-[38px] min-w-[38px] px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 inline-flex items-center justify-center gap-1.5 text-xs"
          >
            <Bell className="w-4 h-4" />
            {unreadNotifs > 0 && <span className="font-mono font-bold text-blue-600 tabular-nums">{unreadNotifs}</span>}
          </button>

          {(currentUser.app_lock_enabled || currentUser.pin_enabled) && (
            <button
              type="button"
              onClick={() => setAppLocked(true)}
              aria-label="Lock App"
              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Lock className="w-4 h-4" />
            </button>
          )}

          <button
            type="button"
            onClick={() => setActiveNav('settings')}
            aria-label="Account Settings"
            className="flex items-center gap-2 pl-1 pr-2 py-1 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <div className="w-7 h-7 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
              {currentUser.avatar_url && (
                <img src={currentUser.avatar_url} alt={currentUser.display_name} referrerPolicy="no-referrer" className="w-full h-full object-cover" />
              )}
            </div>
            <span className="hidden md:inline text-xs font-semibold truncate max-w-[120px]">{currentUser.display_name}</span>
          </button>
        </div>
      </header>

      {/* Incoming Call Banner */}
      {incomingCall && (
        <div className="px-4 py-2.5 bg-blue-600 text-white flex items-center justify-between gap-4 text-xs shrink-0">
          <div>
            Incoming {incomingCall.callType} call from <strong>{incomingCall.callerName}</strong>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={async () => {
                await apiFetch(`/api/calls/${incomingCall.callId}`, { method: 'PATCH', body: JSON.stringify({ status: 'connected' }) });
                setIncomingCallSignal(null);
                setActiveCall({
                  callId: incomingCall.callId,
                  peerId: incomingCall.callerId,
                  peerName: incomingCall.callerName,
                  callType: incomingCall.callType,
                  status: 'connected',
                  isInitiator: false,
                });
                setIncomingCall(null);
                setActiveNav('calls');
              }}
              className="px-3 py-1 bg-white text-blue-600 font-semibold rounded-md"
            >
              Accept
            </button>
            <button
              type="button"
              onClick={async () => {
                await apiFetch(`/api/calls/${incomingCall.callId}`, { method: 'PATCH', body: JSON.stringify({ status: 'rejected' }) });
                setIncomingCall(null);
              }}
              className="px-3 py-1 bg-blue-800 text-white rounded-md"
            >
              Decline
            </button>
          </div>
        </div>
      )}

      {/* Platform Announcement Banner */}
      {(() => {
        const latest = announcements.find((a) => !dismissedAnnouncementIds.includes(a.id));
        if (!latest) return null;
        return (
          <div className="px-4 py-2 bg-slate-900 dark:bg-slate-800 text-white flex items-center justify-between gap-3 text-xs shrink-0 border-b border-slate-800">
            <div className="flex items-center gap-2 min-w-0">
              <Megaphone className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span className="font-semibold shrink-0">{latest.title}:</span>
              <span className="text-slate-300 truncate">{latest.body}</span>
            </div>
            <button
              type="button"
              onClick={() => setDismissedAnnouncementIds((prev) => [...prev, latest.id])}
              aria-label="Dismiss announcement"
              className="p-1 text-slate-400 hover:text-white shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })()}

      {/* Main Content + Desktop Rail */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <nav
          aria-label="Primary Workspace Navigation"
          className="hidden md:flex w-20 flex-col items-center py-3 gap-1 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-y-auto shrink-0"
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveNav(item.id)}
                className={`w-16 py-2 rounded-xl flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors relative ${
                  active
                    ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400'
                    : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span className="truncate max-w-full px-1">{item.label}</span>
                {item.badge && item.badge > 0 ? (
                  <span className="absolute top-1 right-2 font-mono text-[10px] font-bold text-blue-600 tabular-nums">
                    {item.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        <main id="main-workspace" className="flex-1 flex min-w-0 min-h-0 overflow-hidden pb-16 md:pb-0">
          {activeNav === 'chats' && (
            <ChatsWorkspace
              currentUser={currentUser}
              conversations={conversations}
              contacts={contacts}
              activeConversationId={activeConversationId}
              onSelectConversation={setActiveConversationId}
              onRefreshConversations={refreshData}
              onStartCall={handleStartCall}
              typingMap={typingMap}
              onSendTyping={(cid, active) => wsRef.current?.send(active ? 'typing:start' : 'typing:stop', { conversationId: cid })}
              wsLastEventTs={wsLastEventTs}
              chatWallpaper={settings.chat_wallpaper}
            />
          )}
          {activeNav === 'contacts' && (
            <ContactsView
              currentUser={currentUser}
              contacts={contacts}
              settings={settings}
              onSettingsUpdated={setSettings}
              onRefreshContacts={refreshData}
              onOpenDirectChat={async (peerId) => {
                const res = await apiFetch<{ conversationId: string }>('/api/conversations/direct', {
                  method: 'POST',
                  body: JSON.stringify({ peerUserId: peerId }),
                });
                await refreshData();
                setActiveConversationId(res.conversationId);
                setActiveNav('chats');
              }}
              onStartCall={(peerId, peerName, type) => handleStartCall(peerId, peerName, type)}
            />
          )}
          {activeNav === 'calls' && (
            <CallsWorkspace
              currentUser={currentUser}
              contacts={contacts}
              activeCall={activeCall}
              incomingSignal={incomingCallSignal}
              roomParticipants={roomParticipants}
              activeRoomId={activeRoomId}
              onStartCall={(peerId, peerName, type) => handleStartCall(peerId, peerName, type)}
              onEndCall={handleEndCall}
              onSendSignal={(payload) => wsRef.current?.send('call:signal', payload)}
              onJoinRoom={(roomId) => {
                setActiveRoomId(roomId);
                wsRef.current?.send('call:room-join', { roomId });
              }}
              onLeaveRoom={(roomId) => {
                wsRef.current?.send('call:room-leave', { roomId });
                setActiveRoomId(null);
                setRoomParticipants([]);
              }}
              onToggleHand={(roomId, raised) => wsRef.current?.send('call:hand-raise', { roomId, raised })}
            />
          )}
          {activeNav === 'communities' && (
            <CommunitiesView
              onOpenChannel={async (channelId) => {
                await refreshData();
                setActiveConversationId(channelId);
                setActiveNav('chats');
              }}
            />
          )}
          {activeNav === 'social' && <SocialAndStatusView currentUser={currentUser} />}
          {activeNav === 'productivity' && <ProductivityView />}
          {activeNav === 'ai' && <AiAssistantView />}
          {activeNav === 'settings' && (
            <SettingsView
              currentUser={currentUser}
              settings={settings}
              onUserUpdated={setCurrentUser}
              onSettingsUpdated={setSettings}
              onLogout={handleLogout}
              onLogoutAll={handleLogoutAll}
            />
          )}
          {activeNav === 'admin' && <AdminDashboard currentUser={currentUser} />}
        </main>
      </div>

      {/* Mobile Bottom Tab Bar (Thumb-Zone Ergonomics, <= 15% cap) */}
      <nav
        aria-label="Mobile Navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-16 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 grid grid-cols-5 items-center"
      >
        {[
          { id: 'chats', label: 'Chats', icon: MessageSquare },
          { id: 'contacts', label: 'Contacts', icon: Users },
          { id: 'calls', label: 'Calls', icon: Phone },
          { id: 'communities', label: 'Guilds', icon: Hash },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeNav === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setActiveNav(tab.id as NavDestination);
                setShowMobileMore(false);
              }}
              className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${
                active ? 'text-blue-600 dark:text-blue-400' : 'text-slate-500'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setShowMobileMore((prev) => !prev)}
          aria-expanded={showMobileMore}
          aria-label="More workspace sections"
          className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium ${
            ['social', 'productivity', 'ai', 'settings', 'admin'].includes(activeNav) || showMobileMore
              ? 'text-blue-600 dark:text-blue-400'
              : 'text-slate-500'
          }`}
        >
          <LayoutGrid className="w-5 h-5" />
          <span>More</span>
        </button>
      </nav>

      {/* Mobile "More" Workspace Drawer */}
      {showMobileMore && (
        <div
          role="dialog"
          aria-label="More navigation options"
          className="md:hidden fixed inset-x-0 bottom-16 z-40 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 shadow-2xl p-4"
        >
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">Workspace Modules</span>
            <button
              type="button"
              onClick={() => setShowMobileMore(false)}
              aria-label="Close more menu"
              className="p-1 text-slate-400"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {[
              { id: 'social', label: 'Social', icon: Globe },
              { id: 'productivity', label: 'Tasks', icon: CheckSquare },
              { id: 'ai', label: 'AI', icon: Bot },
              { id: 'settings', label: 'Settings', icon: Settings },
              { id: 'admin', label: 'Registry', icon: ShieldAlert },
            ].map((item) => {
              const Icon = item.icon;
              const active = activeNav === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveNav(item.id as NavDestination);
                    setShowMobileMore(false);
                  }}
                  className={`min-h-[56px] p-2 rounded-xl border flex flex-col items-center justify-center gap-1 text-xs font-medium ${
                    active
                      ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/30 text-blue-600'
                      : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Notification Center Drawer */}
      {showNotifs && (
        <aside
          aria-label="Notification Center"
          className="fixed right-4 top-16 z-50 w-80 sm:w-96 max-h-[75vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl flex flex-col overflow-hidden"
        >
          <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h2 className="font-display font-bold text-sm">Notifications</h2>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={async () => {
                  await apiFetch('/api/notifications/read-all', { method: 'POST' });
                  refreshData();
                }}
                className="text-xs text-blue-600 font-medium"
              >
                Mark all read
              </button>
              <button type="button" onClick={() => setShowNotifs(false)} aria-label="Close notifications">
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
            {notifications.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">All caught up.</div>
            ) : (
              notifications.map((n) => (
                <div
                  key={n.id}
                  className={`p-3.5 text-xs space-y-1 ${!n.is_read ? 'bg-blue-50/50 dark:bg-blue-950/20' : ''}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{n.title}</span>
                    {!n.is_read && (
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/notifications/${n.id}/read`, { method: 'POST' });
                          refreshData();
                        }}
                        className="text-blue-600"
                      >
                        Read
                      </button>
                    )}
                  </div>
                  <p className="text-slate-500">{n.body}</p>
                </div>
              ))
            )}
          </div>
        </aside>
      )}

      {/* Global Search Modal */}
      {showSearch && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 bg-black/50 flex items-start justify-center p-4 pt-20">
          <div className="w-full max-w-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-2xl">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800 flex items-center gap-3">
              <Search className="w-4 h-4 text-slate-400" />
              <input
                autoFocus
                value={globalQuery}
                onChange={async (e) => {
                  const q = e.target.value;
                  setGlobalQuery(q);
                  if (q.trim().length >= 2) {
                    const res = await apiFetch<NonNullable<typeof globalResults>>(`/api/search?q=${encodeURIComponent(q)}`);
                    setGlobalResults(res);
                  } else {
                    setGlobalResults(null);
                  }
                }}
                placeholder="Search across messages, contacts, communities, and tasks..."
                className="flex-1 bg-transparent text-sm focus:outline-none"
              />
              <button type="button" onClick={() => setShowSearch(false)} aria-label="Close global search">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="max-h-96 overflow-y-auto p-4 space-y-4 text-xs">
              {!globalResults ? (
                <div className="text-center text-slate-500 py-8">Type at least 2 characters to search across your workspace.</div>
              ) : (
                <>
                  {globalResults.messages.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="font-semibold text-slate-500">Messages</div>
                      {globalResults.messages.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => {
                            setActiveConversationId(m.conversation_id);
                            setActiveNav('chats');
                            setShowSearch(false);
                          }}
                          className="w-full text-left p-2.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <div className="font-semibold">{m.sender_name}</div>
                          <div className="text-slate-600 dark:text-slate-400 truncate">{m.body}</div>
                        </button>
                      ))}
                    </div>
                  )}
                  {globalResults.contacts.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="font-semibold text-slate-500">Contacts</div>
                      {globalResults.contacts.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            setActiveNav('contacts');
                            setShowSearch(false);
                          }}
                          className="w-full text-left p-2.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <span className="font-semibold">{c.display_name}</span> · <span className="font-mono">{c.phone_e164}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {globalResults.tasks.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="font-semibold text-slate-500">Tasks</div>
                      {globalResults.tasks.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => {
                            setActiveNav('productivity');
                            setShowSearch(false);
                          }}
                          className="w-full text-left p-2.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          {t.title}
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
