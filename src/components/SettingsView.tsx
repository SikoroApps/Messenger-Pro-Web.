import React, { useEffect, useState } from 'react';
import {
  Accessibility,
  Bell,
  Database,
  Download,
  Fingerprint,
  Globe,
  HardDrive,
  HelpCircle,
  KeyRound,
  Laptop,
  Lock,
  LogOut,
  Palette,
  RefreshCw,
  Shield,
  ShieldCheck,
  Trash2,
  User,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { calculateSecurityScore } from '../lib/crypto';
import { createBrowserPasskey, isWebAuthnSupported } from '../lib/webauthnClient';
import { PatternPad } from './PatternPad';
import type { BackupRecord, DeviceApprovalRequest, PresenceStatus, PrivacyScope, SessionInfo, UserProfile, UserSettings } from '../lib/types';

interface SettingsViewProps {
  currentUser: UserProfile;
  settings: UserSettings;
  onUserUpdated: (user: UserProfile) => void;
  onSettingsUpdated: (settings: UserSettings) => void;
  onLogout: () => void;
  onLogoutAll: () => void;
}

type SettingsTab = 'account' | 'privacy' | 'notifications' | 'security' | 'devices' | 'backup' | 'storage' | 'appearance' | 'language' | 'accessibility' | 'help';

export const SettingsView: React.FC<SettingsViewProps> = ({
  currentUser,
  settings,
  onUserUpdated,
  onSettingsUpdated,
  onLogout,
  onLogoutAll,
}) => {
  const [tab, setTab] = useState<SettingsTab>('account');
  const [displayName, setDisplayName] = useState(currentUser.display_name);
  const [usernameInput, setUsernameInput] = useState(currentUser.username || '');
  const [bio, setBio] = useState(currentUser.bio);
  const [statusText, setStatusText] = useState(currentUser.status_text);
  const [presence, setPresence] = useState<PresenceStatus>(currentUser.presence_status);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [approvals, setApprovals] = useState<DeviceApprovalRequest[]>([]);
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [storage, setStorage] = useState<{ file_count: number; attachments_bytes: number; message_count: number } | null>(null);
  const [totpSecret, setTotpSecret] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [pinInput, setPinInput] = useState('');
  const [appLockMode, setAppLockMode] = useState<'pin' | 'pattern'>((currentUser.app_lock_mode as 'pin' | 'pattern') || 'pin');
  const [appLockSecret, setAppLockSecret] = useState('');
  const [appLockCurrentSecret, setAppLockCurrentSecret] = useState('');
  const [passkeys, setPasskeys] = useState<Array<{ id: string; credential_id: string; device_label: string; created_at: string; last_used_at: string | null }>>([]);
  const [passkeyLabel, setPasskeyLabel] = useState('Device Fingerprint / Passkey');
  const [pushStatus, setPushStatus] = useState<{ subscribed: boolean; count: number }>({ subscribed: false, count: 0 });
  const [browserPushPermission, setBrowserPushPermission] = useState<string>(
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported'
  );
  const [versionInfo, setVersionInfo] = useState<{
    currentVersion: string;
    releaseDate: string;
    channel: string;
    updateAvailable: boolean;
    changelog: Array<{ version: string; date: string; notes: string[] }>;
  } | null>(null);
  const [confirmDeleteAccount, setConfirmDeleteAccount] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadSecurityAndData = async () => {
    const [sesRes, aprvRes, bkpRes, stRes, waRes, pshRes] = await Promise.all([
      apiFetch<{ sessions: SessionInfo[] }>('/api/auth/sessions'),
      apiFetch<{ approvals: DeviceApprovalRequest[] }>('/api/auth/device-approvals'),
      apiFetch<{ backups: BackupRecord[] }>('/api/backups'),
      apiFetch<{ file_count: number; attachments_bytes: number; message_count: number }>('/api/storage/summary'),
      apiFetch<{ credentials: typeof passkeys }>('/api/auth/webauthn/credentials'),
      apiFetch<{ subscribed: boolean; count: number }>('/api/notifications/push-status'),
    ]);
    setSessions(sesRes.sessions);
    setApprovals(aprvRes.approvals);
    setBackups(bkpRes.backups);
    setStorage(stRes);
    setPasskeys(waRes.credentials);
    setPushStatus(pshRes);
  };

  useEffect(() => {
    loadSecurityAndData();
  }, []);

  // A new trusted-device request is pushed over the WebSocket. App.tsx relays
  // it as a DOM event so the Devices tab refreshes without a manual reload.
  useEffect(() => {
    const handler = () => {
      loadSecurityAndData();
    };
    window.addEventListener('mp:device-approval', handler);
    return () => window.removeEventListener('mp:device-approval', handler);
  }, []);

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setFeedback(null);
    try {
      const res = await apiFetch<{ user: UserProfile }>('/api/auth/profile', {
        method: 'POST',
        body: JSON.stringify({
          display_name: displayName,
          username: usernameInput.trim() || undefined,
          bio,
          status_text: statusText,
          presence_status: presence,
        }),
      });
      onUserUpdated(res.user);
      setUsernameInput(res.user.username || '');
      setFeedback('Profile and presence updated.');
    } catch (err) {
      setErrorMsg((err as Error).message);
    }
  };

  const patchSettings = async (patch: Record<string, unknown>) => {
    setErrorMsg(null);
    const res = await apiFetch<{ settings: UserSettings }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    onSettingsUpdated(res.settings);
    setFeedback('Settings saved.');
  };

  const securityEval = calculateSecurityScore({
    totpEnabled: currentUser.totp_enabled,
    appLockEnabled: currentUser.app_lock_enabled || currentUser.pin_enabled || passkeys.length > 0,
    trustedDevicesCount: sessions.length || 1,
    privacyStrictness: settings.privacy.last_seen,
    e2eeVerified: true,
  });

  const navItems: Array<{ id: SettingsTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'account', label: 'Account & Profile', icon: User },
    { id: 'privacy', label: 'Privacy Controls', icon: Shield },
    { id: 'notifications', label: 'Notifications & Push', icon: Bell },
    { id: 'security', label: 'Security & 2FA', icon: Lock },
    { id: 'devices', label: 'Devices & Sessions', icon: Laptop },
    { id: 'backup', label: 'Backup & Restore', icon: Database },
    { id: 'storage', label: 'Data & Storage', icon: HardDrive },
    { id: 'appearance', label: 'Appearance', icon: Palette },
    { id: 'language', label: 'Language & RTL', icon: Globe },
    { id: 'accessibility', label: 'Accessibility', icon: Accessibility },
    { id: 'help', label: 'Help & Support', icon: HelpCircle },
  ];

  return (
    <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden bg-white dark:bg-slate-900">
      <aside className="w-full md:w-64 border-b md:border-b-0 md:border-r border-slate-200 dark:border-slate-800 p-3 overflow-x-auto md:overflow-y-auto shrink-0 flex md:flex-col gap-1">
        {navItems.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setFeedback(null);
                setTab(item.id);
              }}
              className={`min-h-[40px] px-3 py-2 rounded-xl text-xs font-medium flex items-center gap-2.5 whitespace-nowrap shrink-0 transition-colors ${
                tab === item.id
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </aside>

      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-3xl space-y-6">
          {feedback && (
            <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-800 dark:text-emerald-200">
              {feedback}
            </div>
          )}
          {errorMsg && (
            <div role="alert" className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
              {errorMsg}
            </div>
          )}

          {tab === 'account' && (
            <form onSubmit={saveProfile} className="space-y-4">
              <h1 className="font-display text-2xl font-bold">Account & Profile</h1>
              <div className="text-xs font-mono text-slate-500">
                Phone: {currentUser.phone_e164} · Role: {currentUser.role} · ID: {currentUser.id}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="set-name" className="block text-xs font-medium mb-1">Display Name</label>
                  <input
                    id="set-name"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="set-username" className="block text-xs font-medium mb-1">
                    Optional public handle (not used to sign in)
                  </label>
                  <input
                    id="set-username"
                    value={usernameInput}
                    onChange={(e) => setUsernameInput(e.target.value)}
                    placeholder="e.g. elena_vance"
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm"
                  />
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                    Sign-in uses your phone number plus a passkey or trusted device. This handle is only a display/profile convenience.
                  </p>
                </div>
              </div>
              <div>
                <label htmlFor="set-presence" className="block text-xs font-medium mb-1">Presence Status</label>
                <select
                  id="set-presence"
                  value={presence}
                  onChange={(e) => setPresence(e.target.value as PresenceStatus)}
                  className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  <option value="available">Available</option>
                  <option value="busy">Busy</option>
                  <option value="dnd">Do Not Disturb</option>
                  <option value="away">Away</option>
                  <option value="invisible">Invisible</option>
                </select>
              </div>
              <div>
                <label htmlFor="set-status" className="block text-xs font-medium mb-1">Status Message</label>
                <input
                  id="set-status"
                  value={statusText}
                  onChange={(e) => setStatusText(e.target.value)}
                  className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>
              <div>
                <label htmlFor="set-bio" className="block text-xs font-medium mb-1">Bio</label>
                <textarea
                  id="set-bio"
                  rows={3}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>
              <div className="flex flex-wrap gap-3 pt-2">
                <button type="submit" className="min-h-[42px] px-5 bg-blue-600 text-white text-xs font-semibold rounded-xl">
                  Save Profile
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const data = await apiFetch<Record<string, unknown>>('/api/auth/export');
                    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `messenger_pro_account_${currentUser.id}.json`;
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                  className="min-h-[42px] px-4 border border-slate-200 dark:border-slate-700 text-xs font-medium rounded-xl inline-flex items-center gap-2"
                >
                  <Download className="w-4 h-4" /> Export Account Data
                </button>
                <button
                  type="button"
                  onClick={onLogout}
                  className="min-h-[42px] px-4 border border-red-200 dark:border-red-900 text-red-600 text-xs font-medium rounded-xl inline-flex items-center gap-2"
                >
                  <LogOut className="w-4 h-4" /> Log Out
                </button>
              </div>

              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
                <div className="text-xs font-semibold text-red-600">Account Deletion Request</div>
                {!confirmDeleteAccount ? (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteAccount(true)}
                    className="min-h-[38px] px-4 border border-red-200 dark:border-red-900 text-red-600 text-xs font-semibold rounded-xl"
                  >
                    Schedule Account Deletion (30-Day Grace)
                  </button>
                ) : (
                  <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span>Confirm scheduling permanent deletion in 30 days?</span>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteAccount(false)}
                        className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await apiFetch<{ scheduled: boolean; graceDays: number }>('/api/auth/account/delete', {
                            method: 'POST',
                          });
                          setConfirmDeleteAccount(false);
                          setFeedback(`Account deletion scheduled (${res.graceDays}-day restoration window active).`);
                        }}
                        className="px-3 py-1.5 rounded-lg bg-red-600 text-white font-semibold"
                      >
                        Confirm Deletion Request
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </form>
          )}

          {tab === 'privacy' && (
            <div className="space-y-4">
              <h1 className="font-display text-2xl font-bold">Privacy Controls</h1>
              {(['last_seen', 'online_status', 'profile_photo', 'bio', 'group_invites', 'phone_visibility', 'discoverable_by_phone'] as const).map((field) => (
                <div key={field} className="flex items-center justify-between p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                  <div>
                    <span className="text-sm font-medium capitalize">{field.replace(/_/g, ' ')}</span>
                    {field === 'discoverable_by_phone' && (
                      <p className="text-xs text-slate-500">Controls who can find your account by searching your phone number.</p>
                    )}
                  </div>
                  <select
                    aria-label={field}
                    value={settings.privacy[field] || 'everyone'}
                    onChange={(e) => patchSettings({ privacy: { [field]: e.target.value as PrivacyScope } })}
                    className="min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    <option value="everyone">Everyone</option>
                    <option value="contacts">Contacts Only</option>
                    <option value="nobody">Nobody</option>
                  </select>
                </div>
              ))}
              <label className="flex items-center justify-between p-4 rounded-xl border border-slate-200 dark:border-slate-800 cursor-pointer">
                <div>
                  <span className="text-sm font-medium block">Allow Contact Hash Matching</span>
                  <span className="text-xs text-slate-500">Let friends who already have your phone number find you via SHA-256 contact discovery.</span>
                </div>
                <input
                  type="checkbox"
                  checked={settings.privacy.discoverable_by_contacts_match !== false}
                  onChange={(e) => patchSettings({ privacy: { discoverable_by_contacts_match: e.target.checked } })}
                />
              </label>
              <label className="flex items-center justify-between p-4 rounded-xl border border-slate-200 dark:border-slate-800 cursor-pointer">
                <span className="text-sm font-medium">Send Read Receipts</span>
                <input
                  type="checkbox"
                  checked={settings.privacy.read_receipts}
                  onChange={(e) => patchSettings({ privacy: { read_receipts: e.target.checked } })}
                />
              </label>
              <label className="flex items-center justify-between p-4 rounded-xl border border-slate-200 dark:border-slate-800 cursor-pointer">
                <span className="text-sm font-medium">Show Typing Indicators</span>
                <input
                  type="checkbox"
                  checked={settings.privacy.typing_indicators}
                  onChange={(e) => patchSettings({ privacy: { typing_indicators: e.target.checked } })}
                />
              </label>
            </div>
          )}

          {tab === 'notifications' && (
            <div className="space-y-5">
              <h1 className="font-display text-2xl font-bold">Notifications & Web Push</h1>
              <div className="space-y-3">
                {(
                  [
                    { key: 'sound', label: 'Message & Call Sound Alerts' },
                    { key: 'vibration', label: 'Haptic / Vibration Alerts' },
                    { key: 'preview_text', label: 'Show Message Preview in Notifications' },
                    { key: 'quiet_hours', label: 'Quiet Hours (Mute Popups)' },
                  ] as const
                ).map((item) => (
                  <label key={item.key} className="flex items-center justify-between p-4 rounded-xl border border-slate-200 dark:border-slate-800 cursor-pointer">
                    <span className="text-sm font-medium">{item.label}</span>
                    <input
                      type="checkbox"
                      checked={Boolean(settings.notifications[item.key])}
                      onChange={(e) => patchSettings({ notifications: { [item.key]: e.target.checked } })}
                    />
                  </label>
                ))}
              </div>

              <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-semibold text-sm flex items-center gap-2">
                      <Bell className="w-4 h-4 text-blue-600" />
                      Service Worker &amp; Browser Push Alerts
                    </div>
                    <p className="text-slate-500 mt-0.5 font-mono">
                      Browser Permission: {browserPushPermission} · Registered Push Endpoints: {pushStatus.count}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      setErrorMsg(null);
                      try {
                        if (!('Notification' in window)) {
                          setErrorMsg('Browser Notification API is unavailable in this environment.');
                          return;
                        }
                        const perm = await Notification.requestPermission();
                        setBrowserPushPermission(perm);
                        if ('serviceWorker' in navigator) {
                          await navigator.serviceWorker.register('/sw.js');
                        }
                        await apiFetch('/api/notifications/push-subscribe', {
                          method: 'POST',
                          body: JSON.stringify({
                            endpoint: `${window.location.origin}/push-sw/${currentUser.id}`,
                            userAgent: navigator.userAgent,
                          }),
                        });
                        await loadSecurityAndData();
                        setFeedback(`Web Push registration updated (browser permission: ${perm}).`);
                      } catch (err) {
                        setErrorMsg((err as Error).message);
                      }
                    }}
                    className="min-h-[38px] px-4 bg-blue-600 text-white font-semibold rounded-xl"
                  >
                    Enable Browser Push
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await apiFetch<{ dispatched: boolean; notification: { title: string; body: string } }>(
                        '/api/notifications/test-push',
                        { method: 'POST' }
                      );
                      if ('Notification' in window && Notification.permission === 'granted') {
                        new Notification(res.notification.title, { body: res.notification.body });
                      }
                      setFeedback('Test push notification dispatched via WebSocket & stored in Notification Center.');
                    }}
                    className="min-h-[38px] px-4 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-semibold rounded-xl"
                  >
                    Send Test Push
                  </button>
                  {pushStatus.subscribed && (
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch('/api/notifications/push-subscribe', { method: 'DELETE' });
                        await loadSecurityAndData();
                        setFeedback('Push subscription removed.');
                      }}
                      className="min-h-[38px] px-3 border border-red-200 dark:border-red-900 text-red-600 rounded-xl"
                    >
                      Unsubscribe
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === 'security' && (
            <div className="space-y-6">
              <h1 className="font-display text-2xl font-bold">Security & Two-Factor Authentication</h1>
              <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-blue-600" /> Account Security Posture
                  </span>
                  <span className="font-mono text-sm font-bold tabular-nums">
                    {securityEval.score}/100 ({securityEval.tier})
                  </span>
                </div>
                {securityEval.recommendations.length > 0 && (
                  <ul className="text-xs text-slate-600 dark:text-slate-400 list-disc pl-5 space-y-1">
                    {securityEval.recommendations.map((rec) => (
                      <li key={rec}>{rec}</li>
                    ))}
                  </ul>
                )}
              </div>

              {/* TOTP 2FA */}
              <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-semibold text-sm flex items-center gap-2">
                      <KeyRound className="w-4 h-4 text-blue-600" /> Authenticator App (TOTP 2FA)
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Status: {currentUser.totp_enabled ? 'Enabled' : 'Not configured'}
                    </p>
                  </div>
                  {currentUser.totp_enabled ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await apiFetch<{ recoveryCodes: string[] }>('/api/auth/totp/recovery-codes/regenerate', {
                            method: 'POST',
                          });
                          setRecoveryCodes(res.recoveryCodes);
                          setFeedback('New single-use recovery codes generated. Previous codes are invalidated.');
                        }}
                        className="px-3 py-1.5 text-xs border border-slate-200 dark:border-slate-700 rounded-lg font-medium"
                      >
                        Regenerate Recovery Codes
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch('/api/auth/totp/disable', { method: 'POST' });
                          onUserUpdated({ ...currentUser, totp_enabled: false });
                          setFeedback('TOTP 2FA disabled.');
                        }}
                        className="px-3 py-1.5 text-xs text-red-600 border border-red-200 rounded-lg"
                      >
                        Disable 2FA
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await apiFetch<{ secret: string }>('/api/auth/totp/setup', { method: 'POST' });
                        setTotpSecret(res.secret);
                      }}
                      className="px-3 py-1.5 text-xs bg-blue-600 text-white rounded-lg font-semibold"
                    >
                      Setup TOTP
                    </button>
                  )}
                </div>

                {totpSecret && !currentUser.totp_enabled && (
                  <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-3 text-xs">
                    <div>
                      Secret Key: <strong className="font-mono select-all">{totpSecret}</strong>
                    </div>
                    <div className="flex gap-2">
                      <input
                        value={totpCode}
                        onChange={(e) => setTotpCode(e.target.value)}
                        placeholder="Enter 6-digit authenticator code"
                        className="flex-1 min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await apiFetch<{ enabled: boolean; recoveryCodes: string[] }>('/api/auth/totp/verify', {
                            method: 'POST',
                            body: JSON.stringify({ code: totpCode }),
                          });
                          setRecoveryCodes(res.recoveryCodes);
                          onUserUpdated({ ...currentUser, totp_enabled: true });
                          setTotpSecret(null);
                          setFeedback('TOTP 2FA enabled. Save your recovery codes.');
                        }}
                        className="px-4 bg-blue-600 text-white rounded-lg font-semibold"
                      >
                        Verify
                      </button>
                    </div>
                  </div>
                )}

                {recoveryCodes.length > 0 && (
                  <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 text-xs space-y-1">
                    <div className="font-semibold">One-Time Recovery Codes:</div>
                    <div className="font-mono">{recoveryCodes.join('  ·  ')}</div>
                  </div>
                )}
              </div>

              {/* WebAuthn Biometric / Fingerprint Passkey */}
              <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold text-sm flex items-center gap-2">
                      <Fingerprint className="w-4 h-4 text-blue-600" />
                      Biometric / Fingerprint Passkey (WebAuthn FIDO2)
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Use Touch ID, Windows Hello, or Android Fingerprint to unlock App Lock ({passkeys.length} enrolled).
                    </p>
                  </div>
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    value={passkeyLabel}
                    onChange={(e) => setPasskeyLabel(e.target.value)}
                    placeholder="Device label (e.g. Pixel Fingerprint)"
                    className="flex-1 min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      setErrorMsg(null);
                      try {
                        if (!isWebAuthnSupported()) {
                          setErrorMsg('WebAuthn FIDO2 is unavailable in this browser.');
                          return;
                        }
                        const opts = await apiFetch<{
                          challenge: string;
                          challengeToken: string;
                          rp: { id?: string; name: string };
                          rpId?: string;
                          user: { id: string; name: string; displayName: string };
                          excludeCredentials: string[];
                        }>('/api/auth/webauthn/register-options', { method: 'POST' });

                        const created = await createBrowserPasskey({
                          challenge: opts.challenge,
                          rpName: opts.rp.name,
                          rpId: opts.rp.id || opts.rpId,
                          userId: opts.user.id,
                          userName: opts.user.name,
                          displayName: opts.user.displayName,
                          excludeCredentials: opts.excludeCredentials,
                        });
                        await apiFetch('/api/auth/webauthn/register-verify', {
                          method: 'POST',
                          body: JSON.stringify({
                            challengeToken: opts.challengeToken,
                            credentialId: created.credentialId,
                            attestationObjectB64u: created.attestationObjectB64u,
                            clientDataJsonB64u: created.clientDataJsonB64u,
                            deviceLabel: passkeyLabel.trim() || 'Biometric Passkey',
                          }),
                        });
                        await loadSecurityAndData();
                        setFeedback('Biometric / Fingerprint passkey enrolled.');
                      } catch (err) {
                        setErrorMsg((err as Error).message);
                      }
                    }}
                    className="min-h-[40px] px-4 bg-slate-900 dark:bg-blue-600 text-white text-xs font-semibold rounded-xl whitespace-nowrap"
                  >
                    Enroll Fingerprint / Passkey
                  </button>
                </div>
                {passkeys.length > 0 && (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
                    {passkeys.map((pk) => (
                      <div key={pk.id} className="p-3 flex items-center justify-between gap-2 text-xs">
                        <div>
                          <div className="font-semibold">{pk.device_label}</div>
                          <div className="font-mono text-slate-500">
                            Added {new Date(pk.created_at).toLocaleDateString()}
                            {pk.last_used_at ? ` · Last used ${new Date(pk.last_used_at).toLocaleDateString()}` : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch(`/api/auth/webauthn/${pk.id}`, { method: 'DELETE' });
                            await loadSecurityAndData();
                            setFeedback('Biometric passkey removed.');
                          }}
                          className="px-2.5 py-1 border border-red-200 dark:border-red-900 text-red-600 rounded-lg"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* App Lock PIN or Pattern (optional, default OFF) */}
              <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-semibold text-sm">
                    App Lock ({currentUser.app_lock_enabled || currentUser.pin_enabled ? 'Enabled' : 'Off'})
                  </div>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">Optional · default off</span>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  App Lock gates the local interface. It does not replace your passkey or trusted-device sign-in. Choose a 4–6 digit PIN or a
                  4–9 dot pattern; only a salted scrypt hash is stored.
                </p>
                <div className="flex flex-wrap gap-2">
                  <select
                    value={appLockMode}
                    onChange={(e) => setAppLockMode(e.target.value as 'pin' | 'pattern')}
                    className="min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                  >
                    <option value="pin">PIN</option>
                    <option value="pattern">Pattern</option>
                  </select>
                  {currentUser.app_lock_enabled || currentUser.pin_enabled ? (
                    <input
                      type="password"
                      value={appLockCurrentSecret}
                      onChange={(e) => setAppLockCurrentSecret(e.target.value)}
                      placeholder="Current PIN/pattern"
                      className="flex-1 min-w-[160px] min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm"
                    />
                  ) : null}
                </div>
                {appLockMode === 'pin' ? (
                  <input
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    value={pinInput}
                    onChange={(e) => setPinInput(e.target.value.replace(/\D/g, ''))}
                    placeholder="New 4–6 digit PIN"
                    className="w-full min-h-[40px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm"
                  />
                ) : (
                  <PatternPad value={appLockSecret} onChange={setAppLockSecret} label="New pattern (tap 4–9 unique dots)" />
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      setErrorMsg(null);
                      try {
                        const body: Record<string, unknown> = {
                          enabled: true,
                          mode: appLockMode,
                          secret: appLockMode === 'pin' ? pinInput : appLockSecret,
                        };
                        if (currentUser.app_lock_enabled || currentUser.pin_enabled) {
                          body.currentSecret = appLockCurrentSecret;
                        }
                        const res = await apiFetch<{ enabled: boolean; mode: 'pin' | 'pattern' }>('/api/auth/app-lock/set', {
                          method: 'POST',
                          body: JSON.stringify(body),
                        });
                        onUserUpdated({
                          ...currentUser,
                          app_lock_enabled: res.enabled,
                          app_lock_mode: res.mode,
                          pin_enabled: res.enabled,
                        });
                        setPinInput('');
                        setAppLockSecret('');
                        setAppLockCurrentSecret('');
                        setFeedback('App Lock saved.');
                      } catch (err) {
                        setErrorMsg((err as Error).message);
                      }
                    }}
                    className="min-h-[40px] px-4 bg-blue-600 text-white text-xs font-semibold rounded-xl"
                  >
                    {currentUser.app_lock_enabled || currentUser.pin_enabled ? 'Update App Lock' : 'Enable App Lock'}
                  </button>
                  {(currentUser.app_lock_enabled || currentUser.pin_enabled) && (
                    <button
                      type="button"
                      onClick={async () => {
                        setErrorMsg(null);
                        try {
                          await apiFetch('/api/auth/app-lock/set', {
                            method: 'POST',
                            body: JSON.stringify({ enabled: false, currentSecret: appLockCurrentSecret }),
                          });
                          onUserUpdated({ ...currentUser, app_lock_enabled: false, app_lock_mode: null, pin_enabled: false });
                          setAppLockCurrentSecret('');
                          setFeedback('App Lock disabled.');
                        } catch (err) {
                          setErrorMsg((err as Error).message);
                        }
                      }}
                      className="min-h-[40px] px-3 border border-slate-200 dark:border-slate-700 text-xs rounded-xl"
                    >
                      Disable
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === 'devices' && (
            <div className="space-y-5">
              <div className="flex items-center justify-between">
                <h1 className="font-display text-2xl font-bold">Active Devices & Sessions</h1>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={loadSecurityAndData}
                    className="px-3 py-2 text-xs border border-slate-200 dark:border-slate-700 rounded-xl font-medium inline-flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Refresh
                  </button>
                  <button
                    type="button"
                    onClick={onLogoutAll}
                    className="px-3 py-2 text-xs text-red-600 border border-red-200 dark:border-red-900 rounded-xl font-semibold"
                  >
                    Log Out Everywhere
                  </button>
                </div>
              </div>

              {approvals.length > 0 && (
                <div className="p-4 rounded-2xl border border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/20 space-y-3">
                  <div className="text-xs font-bold uppercase tracking-wider text-amber-900 dark:text-amber-200">
                    Pending Trusted Device Approvals ({approvals.length})
                  </div>
                  {approvals.map((a) => (
                    <div key={a.id} className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-900 flex items-center justify-between gap-3 text-xs">
                      <div>
                        <div className="font-semibold">
                          {a.device_name} ({a.device_os}) · <span className="uppercase font-mono text-blue-600">{a.purpose}</span>
                        </div>
                        <div className="text-slate-500 font-mono">
                          IP: {a.ip_addr} · Expires {new Date(a.expires_at).toLocaleTimeString()}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch(`/api/auth/device-approvals/${a.id}/respond`, {
                              method: 'POST',
                              body: JSON.stringify({ decision: 'approved' }),
                            });
                            setFeedback('Device request approved.');
                            await loadSecurityAndData();
                          }}
                          className="px-3 py-1.5 bg-emerald-600 text-white rounded-lg font-semibold"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch(`/api/auth/device-approvals/${a.id}/respond`, {
                              method: 'POST',
                              body: JSON.stringify({ decision: 'rejected' }),
                            });
                            setFeedback('Device request rejected.');
                            await loadSecurityAndData();
                          }}
                          className="px-3 py-1.5 border border-red-200 text-red-600 rounded-lg font-semibold"
                        >
                          Reject
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="border border-slate-200 dark:border-slate-800 rounded-2xl divide-y divide-slate-100 dark:divide-slate-800">
                {sessions.map((s) => (
                  <div key={s.id} className="p-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-semibold">
                        {s.device_name} {s.is_current && '(Current Device)'}
                      </div>
                      <div className="text-xs font-mono text-slate-500">
                        {s.device_os} · {s.ip_addr} · Created {new Date(s.created_at).toLocaleString()}
                      </div>
                    </div>
                    {!s.is_current && (
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/auth/sessions/${s.id}`, { method: 'DELETE' });
                          loadSecurityAndData();
                        }}
                        className="px-3 py-1.5 text-xs text-red-600 border border-red-200 rounded-lg"
                      >
                        Revoke
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'backup' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h1 className="font-display text-2xl font-bold">Encrypted Backup & Restore</h1>
                <button
                  type="button"
                  onClick={async () => {
                    await apiFetch('/api/backups', { method: 'POST', body: JSON.stringify({ label: `Snapshot ${new Date().toLocaleDateString()}` }) });
                    await loadSecurityAndData();
                    setFeedback('Encrypted snapshot created.');
                  }}
                  className="min-h-[40px] px-4 bg-blue-600 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-2"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Create Backup Now
                </button>
              </div>
              <div className="space-y-3">
                {backups.map((b) => (
                  <div key={b.id} className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className="font-semibold text-sm">{b.label}</div>
                      <div className="text-xs font-mono text-slate-500 truncate">
                        SHA-256: {b.encrypted_hash.slice(0, 18)}... · {b.item_count} records · {b.size_bytes} bytes
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/backups/${b.id}/restore`, { method: 'POST' });
                          setFeedback('Backup integrity verified and restored.');
                        }}
                        className="px-3 py-1.5 text-xs bg-slate-900 dark:bg-blue-600 text-white rounded-lg"
                      >
                        Restore
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/backups/${b.id}`, { method: 'DELETE' });
                          loadSecurityAndData();
                        }}
                        aria-label={`Delete backup ${b.label}`}
                        className="p-2 text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'storage' && (
            <div className="space-y-4">
              <h1 className="font-display text-2xl font-bold">Data & Storage Management</h1>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800">
                  <div className="text-xs text-slate-500">Uploaded Attachments</div>
                  <div className="text-2xl font-bold font-mono tabular-nums mt-1">{storage?.file_count ?? 0}</div>
                </div>
                <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800">
                  <div className="text-xs text-slate-500">Storage Footprint</div>
                  <div className="text-2xl font-bold font-mono tabular-nums mt-1">
                    {((storage?.attachments_bytes ?? 0) / 1024).toFixed(1)} KB
                  </div>
                </div>
                <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800">
                  <div className="text-xs text-slate-500">Messages Sent</div>
                  <div className="text-2xl font-bold font-mono tabular-nums mt-1">{storage?.message_count ?? 0}</div>
                </div>
              </div>
              <label className="flex items-center justify-between p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                <span className="text-sm font-medium">Low-Data Mode (reduce media preloading)</span>
                <input
                  type="checkbox"
                  checked={settings.low_data_mode}
                  onChange={(e) => patchSettings({ low_data_mode: e.target.checked })}
                />
              </label>
              <div className="flex items-center justify-between p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                <span className="text-sm font-medium">Automatic Media Download</span>
                <select
                  aria-label="Automatic media download"
                  value={settings.auto_download}
                  onChange={(e) => patchSettings({ auto_download: e.target.value })}
                  className="min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="always">Always (Wi-Fi &amp; Mobile Data)</option>
                  <option value="wifi">Wi-Fi Only</option>
                  <option value="never">Manual Tap Only</option>
                </select>
              </div>
              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium">Clear Local &amp; Cached Data</div>
                  <div className="text-xs text-slate-500">Purges local draft caches, expired notification buffers, and search cache.</div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const res = await apiFetch<{ clearedNotifications?: number; clearedExpiredStatuses?: number }>('/api/storage/clear-cache', { method: 'POST' });
                    try {
                      Object.keys(localStorage)
                        .filter((k) => k.startsWith('mp_draft_'))
                        .forEach((k) => localStorage.removeItem(k));
                    } catch {
                      // ignore storage quota errors
                    }
                    await loadSecurityAndData();
                    setFeedback(`Cleared ${(res.clearedNotifications || 0) + (res.clearedExpiredStatuses || 0)} cached entries.`);
                  }}
                  className="min-h-[38px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold shrink-0"
                >
                  Clear Cache
                </button>
              </div>
            </div>
          )}

          {tab === 'appearance' && (
            <div className="space-y-4">
              <h1 className="font-display text-2xl font-bold">Appearance & Theme</h1>
              <div className="grid grid-cols-3 gap-3">
                {(['light', 'dark', 'system'] as const).map((th) => (
                  <button
                    key={th}
                    type="button"
                    onClick={() => patchSettings({ theme: th })}
                    className={`p-4 rounded-2xl border text-sm font-semibold capitalize ${
                      settings.theme === th ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/30 text-blue-600' : 'border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    {th} Theme
                  </button>
                ))}
              </div>
              <div className="flex items-center justify-between p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                <span className="text-sm font-medium">Accent Color</span>
                <div className="flex items-center gap-2">
                  {['#2563eb', '#059669', '#7c3aed', '#d97706', '#e11d48'].map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      aria-label={`Accent color ${hex}`}
                      onClick={() => patchSettings({ accent_color: hex })}
                      className={`w-7 h-7 rounded-full border-2 ${
                        settings.accent_color === hex ? 'border-slate-900 dark:border-white scale-110' : 'border-transparent'
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              </div>
              <div className="flex items-center justify-between p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                <span className="text-sm font-medium">Chat Wallpaper</span>
                <select
                  aria-label="Chat wallpaper"
                  value={settings.chat_wallpaper || 'default'}
                  onChange={(e) => patchSettings({ chat_wallpaper: e.target.value })}
                  className="min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="default">Clean Neutral</option>
                  <option value="ocean">Ocean Mist</option>
                  <option value="sage">Emerald Sage</option>
                  <option value="warm">Warm Paper</option>
                  <option value="midnight">Deep Midnight</option>
                </select>
              </div>
              <div className="flex items-center justify-between p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                <span className="text-sm font-medium">Font Size</span>
                <select
                  aria-label="Font size"
                  value={settings.font_size}
                  onChange={(e) => patchSettings({ font_size: e.target.value })}
                  className="min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="sm">Small</option>
                  <option value="md">Default</option>
                  <option value="lg">Large</option>
                </select>
              </div>
              <div className="flex items-center justify-between p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                <span className="text-sm font-medium">Display Density</span>
                <select
                  aria-label="Display density"
                  value={settings.density}
                  onChange={(e) => patchSettings({ density: e.target.value })}
                  className="min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="comfortable">Comfortable</option>
                  <option value="compact">Compact</option>
                </select>
              </div>
            </div>
          )}

          {tab === 'language' && (
            <div className="space-y-4">
              <h1 className="font-display text-2xl font-bold">Language & Directionality</h1>
              <div className="flex items-center justify-between p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                <span className="text-sm font-medium">Interface Language</span>
                <select
                  aria-label="Interface language"
                  value={settings.language}
                  onChange={(e) => patchSettings({ language: e.target.value })}
                  className="min-h-[38px] px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                >
                  <option value="en">English (US)</option>
                  <option value="es">Español</option>
                  <option value="fr">Français</option>
                  <option value="de">Deutsch</option>
                  <option value="ar">العربية</option>
                </select>
              </div>
              <label className="flex items-center justify-between p-4 rounded-xl border border-slate-200 dark:border-slate-800 cursor-pointer">
                <span className="text-sm font-medium">Right-to-Left (RTL) Layout</span>
                <input
                  type="checkbox"
                  checked={settings.rtl_enabled}
                  onChange={(e) => patchSettings({ rtl_enabled: e.target.checked })}
                />
              </label>
            </div>
          )}

          {tab === 'accessibility' && (
            <div className="space-y-4">
              <h1 className="font-display text-2xl font-bold">Accessibility</h1>
              <label className="flex items-center justify-between p-4 rounded-xl border border-slate-200 dark:border-slate-800 cursor-pointer">
                <span className="text-sm font-medium">High Contrast Mode</span>
                <input
                  type="checkbox"
                  checked={settings.high_contrast}
                  onChange={(e) => patchSettings({ high_contrast: e.target.checked })}
                />
              </label>
              <label className="flex items-center justify-between p-4 rounded-xl border border-slate-200 dark:border-slate-800 cursor-pointer">
                <span className="text-sm font-medium">Reduced Motion</span>
                <input
                  type="checkbox"
                  checked={settings.reduced_motion}
                  onChange={(e) => patchSettings({ reduced_motion: e.target.checked })}
                />
              </label>
            </div>
          )}

          {tab === 'help' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h1 className="font-display text-2xl font-bold">Help, Support & Release Info</h1>
                <button
                  type="button"
                  onClick={async () => {
                    const info = await apiFetch<NonNullable<typeof versionInfo>>('/api/app/version');
                    setVersionInfo(info);
                    setFeedback(
                      info.updateAvailable
                        ? `Update available on ${info.channel} channel.`
                        : `Messenger Pro v${info.currentVersion} is up to date (${info.channel}).`
                    );
                  }}
                  className="min-h-[38px] px-4 bg-blue-600 text-white text-xs font-semibold rounded-xl inline-flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Check for Updates
                </button>
              </div>
              <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-2 text-sm">
                <div className="font-semibold">Messenger Pro v{versionInfo?.currentVersion || '1.0.0'}</div>
                <p className="text-slate-600 dark:text-slate-400">
                  Internet-only messaging with SMS-verified registration, WebAuthn passkeys, single-use trusted-device approvals, optional PIN/pattern App Lock, privacy-hashed contact discovery, WebSocket synchronization, and 1,000 tracked platform capabilities (MP-0001–MP-1000). SMS is used only when creating a new account; sign-in still requires a passkey or trusted device.
                </p>
                <p className="text-xs font-mono text-slate-500">
                  Support &amp; Security Incident Desk: Inspect live diagnostics and the 1,000-Feature Registry in the Admin &amp; Governance tab.
                </p>
              </div>
              {versionInfo && (
                <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-3 text-xs">
                  <div className="font-semibold text-sm">
                    Version History (Channel: {versionInfo.channel} · Up to Date: {!versionInfo.updateAvailable ? 'Yes' : 'Update Available'})
                  </div>
                  {versionInfo.changelog.map((rel) => (
                    <div key={rel.version} className="space-y-1 border-t border-slate-100 dark:border-slate-800 pt-2">
                      <div className="font-mono font-semibold text-blue-600">v{rel.version} · {rel.date}</div>
                      <ul className="list-disc pl-4 space-y-0.5 text-slate-600 dark:text-slate-400">
                        {rel.notes.map((n) => (
                          <li key={n}>{n}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
