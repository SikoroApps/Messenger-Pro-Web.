import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Laptop,
  Lock,
  Phone,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  UserPlus,
} from 'lucide-react';
import { COUNTRY_CODES, validatePasswordStrength, validatePhoneNumber, validateUsername } from '../lib/phone';
import { apiFetch, setAccessToken } from '../lib/api';
import type { UserProfile, UserSettings } from '../lib/types';

interface AuthFlowProps {
  onAuthenticated: (user: UserProfile, settings: UserSettings) => void;
}

type AuthStep = 'welcome' | 'register' | 'activate' | 'login' | 'recover';

export const AuthFlow: React.FC<AuthFlowProps> = ({ onAuthenticated }) => {
  const [step, setStep] = useState<AuthStep>('welcome');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Registration state
  const [dialCode, setDialCode] = useState('+1');
  const [nationalNumber, setNationalNumber] = useState('');
  const [username, setUsername] = useState('');
  const [usernameStatus, setUsernameStatus] = useState<{ checking: boolean; available?: boolean; error?: string }>({ checking: false });
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Activation (pending_verification) state
  const [activationToken, setActivationToken] = useState('');
  const [pendingPhoneE164, setPendingPhoneE164] = useState('');
  const [pendingUsername, setPendingUsername] = useState('');
  const [totpSecret, setTotpSecret] = useState('');
  const [otpauthUrl, setOtpauthUrl] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [codesSaved, setCodesSaved] = useState(false);
  const [verificationNotice, setVerificationNotice] = useState('');
  const [activateMethod, setActivateMethod] = useState<'totp' | 'trusted_device'>('totp');
  const [totpCode, setTotpCode] = useState('');
  const [retryStatusMsg, setRetryStatusMsg] = useState<string | null>(null);

  // Login state
  const [loginIdentifier, setLoginIdentifier] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginRequires2FA, setLoginRequires2FA] = useState(false);
  const [loginTotpCode, setLoginTotpCode] = useState('');

  // Password recovery state
  const [recoverIdentifier, setRecoverIdentifier] = useState('');
  const [recoverMethods, setRecoverMethods] = useState<{
    recoveryCodeAvailable: boolean;
    totpAvailable: boolean;
    trustedDeviceAvailable: boolean;
  } | null>(null);
  const [recoverMethod, setRecoverMethod] = useState<'recovery_code' | 'totp' | 'trusted_device'>('recovery_code');
  const [recoverVerificationValue, setRecoverVerificationValue] = useState('');
  const [recoverNewPassword, setRecoverNewPassword] = useState('');
  const [recoverConfirmPassword, setRecoverConfirmPassword] = useState('');

  // Trusted device approval polling state (shared by activate / login / recover)
  const [approvalState, setApprovalState] = useState<{
    approvalId: string;
    pollToken: string;
    purpose: 'activate' | 'login' | 'password_reset';
    status: string;
  } | null>(null);

  const pwStrength = validatePasswordStrength(password);
  const recoverPwStrength = validatePasswordStrength(recoverNewPassword);
  const activeCountry = COUNTRY_CODES.find((c) => c.dial === dialCode) ?? COUNTRY_CODES[0];

  // Poll trusted device approval status when requested
  useEffect(() => {
    if (!approvalState || approvalState.status !== 'pending') return;
    const timer = window.setInterval(async () => {
      try {
        const res = await apiFetch<{ status: string }>(
          `/api/auth/device-approvals/${encodeURIComponent(approvalState.approvalId)}/status?pollToken=${encodeURIComponent(approvalState.pollToken)}`
        );
        if (res.status !== 'pending') {
          setApprovalState((prev) => (prev ? { ...prev, status: res.status } : null));
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [approvalState]);

  const handleUsernameChange = async (val: string) => {
    setUsername(val);
    if (!val.trim()) {
      setUsernameStatus({ checking: false });
      return;
    }
    const localCheck = validateUsername(val);
    if (!localCheck.valid) {
      setUsernameStatus({ checking: false, available: false, error: localCheck.error });
      return;
    }
    setUsernameStatus({ checking: true });
    try {
      const res = await apiFetch<{ available: boolean; error?: string }>(
        `/api/auth/username-available?username=${encodeURIComponent(localCheck.normalized)}`
      );
      setUsernameStatus({ checking: false, available: res.available, error: res.error });
    } catch {
      setUsernameStatus({ checking: false });
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const phoneCheck = validatePhoneNumber(dialCode, nationalNumber);
    if (!phoneCheck.valid) {
      setError(phoneCheck.error || 'Enter a valid international phone number.');
      return;
    }
    const userCheck = validateUsername(username);
    if (!userCheck.valid) {
      setError(userCheck.error || 'Choose a valid @username.');
      return;
    }
    if (!pwStrength.valid) {
      setError(pwStrength.error || 'Choose a stronger password.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const res = await apiFetch<{
        userId: string;
        phoneE164: string;
        username: string;
        activationToken: string;
        totpSecret: string;
        otpauthUrl: string;
        recoveryCodes: string[];
        verificationNotice: string;
      }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({
          dialCode,
          nationalNumber,
          username: userCheck.normalized,
          displayName: displayName.trim() || userCheck.normalized,
          password,
        }),
      });
      setActivationToken(res.activationToken);
      setPendingPhoneE164(res.phoneE164);
      setPendingUsername(res.username);
      setTotpSecret(res.totpSecret);
      setOtpauthUrl(res.otpauthUrl);
      setRecoveryCodes(res.recoveryCodes || []);
      setCodesSaved(res.recoveryCodes.length === 0);
      setVerificationNotice(res.verificationNotice);
      setTotpCode('');
      setApprovalState(null);
      setActivateMethod('totp');
      setStep('activate');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleActivate = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await apiFetch<{
        accessToken: string;
        user: UserProfile;
        settings: UserSettings;
      }>('/api/auth/activate', {
        method: 'POST',
        body: JSON.stringify({
          activationToken,
          method: activateMethod,
          totpCode: activateMethod === 'totp' ? totpCode.trim() : undefined,
          approvalId: activateMethod === 'trusted_device' ? approvalState?.approvalId : undefined,
          pollToken: activateMethod === 'trusted_device' ? approvalState?.pollToken : undefined,
          deviceName: navigator.userAgent.includes('Mobile') ? 'Mobile Web' : 'Desktop Browser',
          deviceOs: navigator.platform || 'Web',
        }),
      });
      setAccessToken(res.accessToken);
      onAuthenticated(res.user, res.settings);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleRetryVerification = async () => {
    setError(null);
    setRetryStatusMsg(null);
    setLoading(true);
    try {
      const res = await apiFetch<{
        delivered: boolean;
        channel: string;
        activationToken?: string;
        totpSecret?: string;
        otpauthUrl?: string;
        message: string;
      }>('/api/auth/verification/retry', {
        method: 'POST',
        body: JSON.stringify({ activationToken, purpose: 'activate' }),
      });
      if (res.activationToken) setActivationToken(res.activationToken);
      if (res.totpSecret) setTotpSecret(res.totpSecret);
      if (res.otpauthUrl) setOtpauthUrl(res.otpauthUrl);
      setRetryStatusMsg(`${res.message} (Channel: ${res.channel})`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const submitLogin = async (overrideId?: string, overridePw?: string, useApproval?: boolean) => {
    setError(null);
    setNotice(null);
    const idVal = overrideId ?? loginIdentifier;
    const pwVal = overridePw ?? loginPassword;
    if (!idVal.trim() || !pwVal) {
      setError('Enter your phone number or @username and password.');
      return;
    }

    setLoading(true);
    try {
      const res = await apiFetch<{
        requiresActivation?: boolean;
        activationToken?: string;
        phoneE164?: string;
        username?: string;
        totpSecret?: string;
        otpauthUrl?: string;
        verificationNotice?: string;
        requiresSecondFactor?: boolean;
        accessToken?: string;
        user?: UserProfile;
        settings?: UserSettings;
      }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          identifier: idVal.trim(),
          password: pwVal,
          totpCode: loginRequires2FA && !useApproval ? loginTotpCode.trim() : undefined,
          approvalId: useApproval ? approvalState?.approvalId : undefined,
          pollToken: useApproval ? approvalState?.pollToken : undefined,
          deviceName: navigator.userAgent.includes('Mobile') ? 'Mobile Web' : 'Desktop Browser',
          deviceOs: navigator.platform || 'Web',
        }),
      });

      if (res.requiresActivation && res.activationToken) {
        setActivationToken(res.activationToken);
        setPendingPhoneE164(res.phoneE164 || idVal);
        setPendingUsername(res.username || '');
        setTotpSecret(res.totpSecret || '');
        setOtpauthUrl(res.otpauthUrl || '');
        setRecoveryCodes([]);
        setCodesSaved(true);
        setVerificationNotice(res.verificationNotice || '');
        setStep('activate');
        setLoading(false);
        return;
      }

      if (res.requiresSecondFactor) {
        setLoginRequires2FA(true);
        setLoading(false);
        return;
      }

      if (res.accessToken && res.user && res.settings) {
        setAccessToken(res.accessToken);
        onAuthenticated(res.user, res.settings);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const requestDeviceApproval = async (purpose: 'activate' | 'login' | 'password_reset') => {
    setError(null);
    setLoading(true);
    try {
      const res = await apiFetch<{ approvalId: string; pollToken: string; purpose: 'activate' | 'login' | 'password_reset' }>(
        '/api/auth/device-approvals/request',
        {
          method: 'POST',
          body: JSON.stringify({
            purpose,
            activationToken: purpose === 'activate' ? activationToken : undefined,
            identifier: purpose === 'login' ? loginIdentifier.trim() : purpose === 'password_reset' ? recoverIdentifier.trim() : undefined,
            deviceName: navigator.userAgent.includes('Mobile') ? 'Mobile Web' : 'Desktop Browser',
            deviceOs: navigator.platform || 'Web',
          }),
        }
      );
      setApprovalState({ approvalId: res.approvalId, pollToken: res.pollToken, purpose: res.purpose, status: 'pending' });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleLookupRecovery = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await apiFetch<{
        methods: { recoveryCodeAvailable: boolean; totpAvailable: boolean; trustedDeviceAvailable: boolean };
      }>('/api/auth/password-reset/request', {
        method: 'POST',
        body: JSON.stringify({ identifier: recoverIdentifier.trim() }),
      });
      setRecoverMethods(res.methods);
      if (res.methods.recoveryCodeAvailable) setRecoverMethod('recovery_code');
      else if (res.methods.totpAvailable) setRecoverMethod('totp');
      else if (res.methods.trustedDeviceAvailable) setRecoverMethod('trusted_device');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!recoverPwStrength.valid) {
      setError(recoverPwStrength.error || 'Choose a stronger password.');
      return;
    }
    if (recoverNewPassword !== recoverConfirmPassword) {
      setError('New passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>('/api/auth/password-reset/confirm', {
        method: 'POST',
        body: JSON.stringify({
          identifier: recoverIdentifier.trim(),
          method: recoverMethod,
          verificationValue: recoverVerificationValue.trim(),
          newPassword: recoverNewPassword,
          approvalId: recoverMethod === 'trusted_device' ? approvalState?.approvalId : undefined,
          pollToken: recoverMethod === 'trusted_device' ? approvalState?.pollToken : undefined,
        }),
      });
      setNotice(res.message);
      setLoginIdentifier(recoverIdentifier.trim());
      setLoginPassword('');
      setLoginRequires2FA(false);
      setApprovalState(null);
      setStep('login');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard blocked in non-HTTPS contexts; user can still select text
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="flex items-center justify-between gap-6 px-6 py-4 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <button
          type="button"
          onClick={() => {
            setError(null);
            setNotice(null);
            setStep('welcome');
          }}
          className="flex items-center gap-2.5 whitespace-nowrap shrink-0"
        >
          <div className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center font-display font-bold text-sm">
            MP
          </div>
          <span className="font-display text-lg font-bold tracking-tight whitespace-nowrap shrink-0">Messenger Pro</span>
        </button>

        <div className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-400">
          <span className="whitespace-nowrap shrink-0">Internet-Only · Zero SMS Fees</span>
          <span className="whitespace-nowrap shrink-0">Scrypt + TOTP 2FA</span>
          <span className="whitespace-nowrap shrink-0">Privacy-Hashed Contacts</span>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              setError(null);
              setStep('login');
            }}
            className="px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setStep('register');
            }}
            className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors whitespace-nowrap"
          >
            Create Account
          </button>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-8">
        {step === 'welcome' && (
          <div className="w-full max-w-6xl grid grid-cols-1 lg:grid-cols-2 gap-8 items-stretch">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 sm:p-10 flex flex-col justify-between">
              <div>
                <p className="text-xs font-medium text-blue-600 dark:text-blue-400 mb-3">
                  Global Internet-Only Messaging · Security First
                </p>
                <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white leading-tight [text-wrap:balance]">
                  Private messaging, calling, and communities over Wi‑Fi and mobile data.
                </h1>
                <p className="mt-4 text-slate-600 dark:text-slate-400 text-base leading-relaxed">
                  Register with your international phone number, a unique @username, and a salted scrypt password. Accounts start in pending verification and activate strictly over the internet using open-standard TOTP device binding or trusted-device approval—with zero carrier SMS fees.
                </p>

                <div className="mt-6 grid grid-cols-1 sm:grid-cols-3 gap-4 border-t border-slate-100 dark:border-slate-800 pt-6">
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Pending Activation</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">RFC-6238 TOTP & recovery codes</div>
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Hashed Contacts</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">SHA-256 discovery opt-in</div>
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Realtime Sync</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">WebSocket chats, voice, video</div>
                  </div>
                </div>
              </div>

              <div className="mt-8 space-y-4">
                {error && (
                  <div role="alert" className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                    {error}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setStep('register');
                    }}
                    className="min-h-[48px] px-5 py-3 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-xl flex items-center justify-center gap-2 transition-colors text-sm"
                  >
                    <UserPlus className="w-4 h-4" />
                    <span>Create Account</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setStep('login');
                    }}
                    className="min-h-[48px] px-5 py-3 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold rounded-xl flex items-center justify-center gap-2 transition-colors text-sm"
                  >
                    <Lock className="w-4 h-4" />
                    <span>Sign In with Password</span>
                  </button>
                </div>

                <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
                  <p className="text-xs text-slate-500 dark:text-slate-400 mb-2">
                    Test two-account real-time messaging immediately (seeded scrypt demo accounts):
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => submitLogin('+14155550101', 'MessengerPro#2026')}
                      className="px-3 py-2 text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap"
                    >
                      Elena Vance (@elena_vance)
                    </button>
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => submitLogin('+14155550102', 'MessengerPro#2026')}
                      className="px-3 py-2 text-xs font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-lg transition-colors whitespace-nowrap"
                    >
                      Marcus Chen (@marcus_chen)
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div className="relative rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 min-h-[340px] bg-slate-900">
              <img
                src="/src/assets/images/community_banner_design_1795976812375.jpg"
                alt="Messenger Pro architectural workspace"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/35 to-transparent flex flex-col justify-end p-8">
                <p className="text-xs font-mono text-blue-300 tabular-nums">Safety Number · 48291 90314 77102 33910 81204 55198</p>
                <h2 className="font-display text-xl font-semibold text-white mt-2">
                  Zero-SMS-Cost Internet Verification & Privacy Controls
                </h2>
                <p className="text-sm text-slate-300 mt-1">
                  Salted scrypt passwords, RFC-6238 authenticator binding, trusted-device approvals, and privacy-hashed address book matching.
                </p>
              </div>
            </div>
          </div>
        )}

        {step === 'register' && (
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8">
            <button
              type="button"
              onClick={() => {
                setError(null);
                setStep('welcome');
              }}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-white mb-5"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back
            </button>
            <div className="flex items-center gap-3 mb-2">
              <UserPlus className="w-5 h-5 text-blue-600" />
              <h1 className="font-display text-2xl font-bold">Create Account</h1>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mb-5">
              Accounts are created in <span className="font-mono font-semibold text-amber-600">pending_verification</span> until internet-based security activation completes.
            </p>

            {error && (
              <div role="alert" className="mb-4 p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                {error}
              </div>
            )}

            <form onSubmit={handleRegister} className="space-y-4">
              <div>
                <label htmlFor="reg-country" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Country / Region
                </label>
                <select
                  id="reg-country"
                  value={dialCode}
                  onChange={(e) => setDialCode(e.target.value)}
                  className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  {COUNTRY_CODES.map((c) => (
                    <option key={`${c.iso}-${c.dial}`} value={c.dial}>
                      {c.name} ({c.dial})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="reg-phone" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  International Phone Number
                </label>
                <div className="flex gap-2">
                  <div className="min-h-[42px] px-3 flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono text-sm tabular-nums">
                    {dialCode}
                  </div>
                  <input
                    id="reg-phone"
                    type="tel"
                    inputMode="numeric"
                    value={nationalNumber}
                    onChange={(e) => setNationalNumber(e.target.value)}
                    placeholder={activeCountry.formatHint}
                    className="flex-1 min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="reg-username" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Unique Username
                  </label>
                  <input
                    id="reg-username"
                    type="text"
                    value={username}
                    onChange={(e) => handleUsernameChange(e.target.value)}
                    placeholder="alex_rivera"
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm"
                    required
                  />
                  {usernameStatus.checking && <p className="text-[11px] text-slate-400 mt-1">Checking availability...</p>}
                  {!usernameStatus.checking && usernameStatus.available === true && (
                    <p className="text-[11px] text-emerald-600 mt-1 flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3" /> Available
                    </p>
                  )}
                  {!usernameStatus.checking && usernameStatus.available === false && (
                    <p className="text-[11px] text-red-600 mt-1">{usernameStatus.error || 'Already taken'}</p>
                  )}
                </div>

                <div>
                  <label htmlFor="reg-display" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Display Name
                  </label>
                  <input
                    id="reg-display"
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="Alex Rivera"
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                    required
                  />
                </div>
              </div>

              <div>
                <label htmlFor="reg-password" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Password (10+ chars, mixed case/digits/symbols)
                </label>
                <div className="relative">
                  <input
                    id="reg-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Create a strong password"
                    className="w-full min-h-[42px] pl-3 pr-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((s) => !s)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {password && (
                  <div className="mt-1.5 space-y-1">
                    <div className="flex gap-1">
                      {[1, 2, 3, 4].map((lvl) => (
                        <div
                          key={lvl}
                          className={`h-1 flex-1 rounded-full ${
                            pwStrength.score >= lvl
                              ? pwStrength.valid
                                ? 'bg-emerald-500'
                                : 'bg-amber-500'
                              : 'bg-slate-200 dark:bg-slate-800'
                          }`}
                        />
                      ))}
                    </div>
                    {!pwStrength.valid && <p className="text-[11px] text-amber-600">{pwStrength.error}</p>}
                  </div>
                )}
              </div>

              <div>
                <label htmlFor="reg-confirm" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Confirm Password
                </label>
                <input
                  id="reg-confirm"
                  type={showPassword ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  required
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[46px] bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold rounded-xl text-sm transition-colors"
              >
                {loading ? 'Creating Pending Account...' : 'Create Pending Account'}
              </button>
            </form>
          </div>
        )}

        {step === 'activate' && (
          <div className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 space-y-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="w-5 h-5 text-blue-600" />
                <h1 className="font-display text-2xl font-bold">Activate Account</h1>
              </div>
              <span className="px-2.5 py-1 rounded-md bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 font-mono text-[11px] font-semibold">
                pending_verification
              </span>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-400">
              Account <span className="font-mono font-semibold text-slate-900 dark:text-white">{pendingPhoneE164}</span> (@{pendingUsername}) is locked until internet-only device verification completes.
            </p>

            {/* Honest technical limitation notice & internet verification delivery status */}
            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5 text-blue-600" />
                  Internet-Only Verification Scope
                </div>
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleRetryVerification}
                  className="text-blue-600 hover:underline font-semibold inline-flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3" />
                  Retry Verification
                </button>
              </div>
              <p>{verificationNotice}</p>
              {retryStatusMsg && (
                <p className="text-emerald-700 dark:text-emerald-300 font-medium">{retryStatusMsg}</p>
              )}
            </div>

            {error && (
              <div role="alert" className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                {error}
              </div>
            )}

            <div className="flex gap-2 p-1 rounded-xl bg-slate-100 dark:bg-slate-800 text-xs font-medium">
              <button
                type="button"
                onClick={() => setActivateMethod('totp')}
                className={`flex-1 py-2 rounded-lg transition-colors ${
                  activateMethod === 'totp' ? 'bg-white dark:bg-slate-900 shadow-sm text-slate-900 dark:text-white' : 'text-slate-500'
                }`}
              >
                Authenticator App (TOTP)
              </button>
              <button
                type="button"
                onClick={() => setActivateMethod('trusted_device')}
                className={`flex-1 py-2 rounded-lg transition-colors ${
                  activateMethod === 'trusted_device' ? 'bg-white dark:bg-slate-900 shadow-sm text-slate-900 dark:text-white' : 'text-slate-500'
                }`}
              >
                Trusted Device Approval
              </button>
            </div>

            {activateMethod === 'totp' ? (
              <form onSubmit={handleActivate} className="space-y-4">
                <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-2 text-xs">
                  <div className="font-semibold text-slate-900 dark:text-white">1. Add Secret to Your Authenticator App</div>
                  <p className="text-slate-500">
                    Scan or enter this Base32 key into Google Authenticator, Authy, 1Password, or Bitwarden:
                  </p>
                  <div className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                    <code className="font-mono font-bold text-sm select-all break-all">{totpSecret}</code>
                    <button
                      type="button"
                      onClick={() => copyText(totpSecret)}
                      className="px-2.5 py-1 rounded bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-xs inline-flex items-center gap-1 shrink-0"
                    >
                      <Copy className="w-3 h-3" /> Copy
                    </button>
                  </div>
                  {otpauthUrl && (
                    <div className="text-[11px] font-mono text-slate-400 truncate" title={otpauthUrl}>
                      URI: {otpauthUrl}
                    </div>
                  )}
                </div>

                {recoveryCodes.length > 0 && (
                  <div className="p-4 rounded-xl border border-amber-200 dark:border-amber-900 bg-amber-50 dark:bg-amber-950/30 space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-amber-900 dark:text-amber-200">2. Save Single-Use Recovery Codes</span>
                      <button
                        type="button"
                        onClick={() => copyText(recoveryCodes.join('\n'))}
                        className="px-2 py-0.5 rounded bg-amber-600 text-white text-[11px] font-medium"
                      >
                        Copy All
                      </button>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5 font-mono font-semibold text-amber-950 dark:text-amber-100">
                      {recoveryCodes.map((c) => (
                        <div key={c} className="px-2 py-1 rounded bg-white/80 dark:bg-slate-900/70 text-center">
                          {c}
                        </div>
                      ))}
                    </div>
                    <label className="flex items-center gap-2 pt-1 cursor-pointer text-amber-900 dark:text-amber-200">
                      <input type="checkbox" checked={codesSaved} onChange={(e) => setCodesSaved(e.target.checked)} />
                      <span>I saved these recovery codes for internet-only password recovery.</span>
                    </label>
                  </div>
                )}

                <div>
                  <label htmlFor="activate-totp" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    3. Enter 6-Digit Authenticator Code
                  </label>
                  <input
                    id="activate-totp"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                    className="w-full min-h-[48px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-xl tracking-[0.35em] text-center tabular-nums"
                    required
                  />
                </div>

                <button
                  type="submit"
                  disabled={loading || totpCode.length !== 6 || (recoveryCodes.length > 0 && !codesSaved)}
                  className="w-full min-h-[46px] bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold rounded-xl text-sm transition-colors"
                >
                  {loading ? 'Activating Account...' : 'Verify & Activate Account'}
                </button>
              </form>
            ) : (
              <div className="space-y-4 text-xs">
                <p className="text-slate-600 dark:text-slate-400">
                  If you already have an active signed-in Messenger Pro device for this account, send a real-time approval prompt over WebSockets.
                </p>
                {!approvalState || approvalState.purpose !== 'activate' ? (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => requestDeviceApproval('activate')}
                    className="w-full min-h-[44px] bg-slate-900 dark:bg-blue-600 text-white font-semibold rounded-xl flex items-center justify-center gap-2"
                  >
                    <Laptop className="w-4 h-4" />
                    <span>Request Trusted Device Approval</span>
                  </button>
                ) : (
                  <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">Approval Request Status</span>
                      <span className="font-mono uppercase font-bold text-blue-600">{approvalState.status}</span>
                    </div>
                    {approvalState.status === 'approved' && (
                      <button
                        type="button"
                        onClick={() => handleActivate()}
                        className="w-full min-h-[44px] bg-emerald-600 text-white font-semibold rounded-xl"
                      >
                        Complete Activation
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {step === 'login' && (
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8">
            <button
              type="button"
              onClick={() => {
                setError(null);
                setLoginRequires2FA(false);
                setStep('welcome');
              }}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-white mb-5"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back
            </button>
            <div className="flex items-center gap-3 mb-2">
              <Phone className="w-5 h-5 text-blue-600" />
              <h1 className="font-display text-2xl font-bold">Sign In</h1>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mb-5">
              Sign in with your E.164 phone number or @username and password.
            </p>

            {notice && (
              <div className="mb-4 p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-800 dark:text-emerald-200">
                {notice}
              </div>
            )}
            {error && (
              <div role="alert" className="mb-4 p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                {error}
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitLogin();
              }}
              className="space-y-4"
            >
              <div>
                <label htmlFor="login-identifier" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Phone Number or @username
                </label>
                <input
                  id="login-identifier"
                  type="text"
                  value={loginIdentifier}
                  onChange={(e) => setLoginIdentifier(e.target.value)}
                  placeholder="+14155550101 or @elena_vance"
                  className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm"
                  required
                />
              </div>

              <div>
                <label htmlFor="login-password" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Password
                </label>
                <div className="relative">
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    value={loginPassword}
                    onChange={(e) => setLoginPassword(e.target.value)}
                    placeholder="Enter your password"
                    className="w-full min-h-[42px] pl-3 pr-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((s) => !s)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {loginRequires2FA && (
                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-3">
                  <div>
                    <label htmlFor="login-totp" className="flex items-center gap-1.5 text-xs font-medium mb-1">
                      <KeyRound className="w-3.5 h-3.5 text-blue-600" />
                      Authenticator 6-Digit Code
                    </label>
                    <input
                      id="login-totp"
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={loginTotpCode}
                      onChange={(e) => setLoginTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="000000"
                      className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-sm text-center tracking-widest"
                    />
                  </div>
                  <div className="flex items-center justify-between text-xs pt-1">
                    <button
                      type="button"
                      onClick={() => requestDeviceApproval('login')}
                      className="text-blue-600 hover:underline font-medium"
                    >
                      Approve from Signed-In Device Instead
                    </button>
                    {approvalState?.purpose === 'login' && (
                      <span className="font-mono uppercase text-blue-600">{approvalState.status}</span>
                    )}
                  </div>
                  {approvalState?.purpose === 'login' && approvalState.status === 'approved' && (
                    <button
                      type="button"
                      onClick={() => submitLogin(undefined, undefined, true)}
                      className="w-full min-h-[40px] bg-emerald-600 text-white font-semibold rounded-xl text-xs"
                    >
                      Continue with Approved Device
                    </button>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setRecoverIdentifier(loginIdentifier);
                    setRecoverMethods(null);
                    setApprovalState(null);
                    setStep('recover');
                  }}
                  className="text-blue-600 hover:underline font-medium"
                >
                  Forgot password?
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setStep('register');
                  }}
                  className="text-slate-500 hover:text-slate-900 dark:hover:text-white"
                >
                  Need an account?
                </button>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[46px] bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold rounded-xl text-sm transition-colors"
              >
                {loading ? 'Signing In...' : loginRequires2FA ? 'Verify & Sign In' : 'Sign In'}
              </button>
            </form>
          </div>
        )}

        {step === 'recover' && (
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 space-y-4">
            <button
              type="button"
              onClick={() => {
                setError(null);
                setStep('login');
              }}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-white"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back to Sign In
            </button>
            <div className="flex items-center gap-2.5">
              <RefreshCw className="w-5 h-5 text-blue-600" />
              <h1 className="font-display text-2xl font-bold">Password Recovery</h1>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Reset your password strictly over the internet using a single-use recovery code, your authenticator app, or an active trusted device.
            </p>

            {error && (
              <div role="alert" className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                {error}
              </div>
            )}

            {!recoverMethods ? (
              <form onSubmit={handleLookupRecovery} className="space-y-4">
                <div>
                  <label htmlFor="rec-id" className="block text-xs font-medium mb-1">
                    Phone Number or @username
                  </label>
                  <input
                    id="rec-id"
                    value={recoverIdentifier}
                    onChange={(e) => setRecoverIdentifier(e.target.value)}
                    placeholder="+14155550101 or @username"
                    className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm"
                    required
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="w-full min-h-[44px] bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-xl text-sm"
                >
                  {loading ? 'Checking Options...' : 'Check Recovery Options'}
                </button>
              </form>
            ) : (
              <form onSubmit={handleConfirmReset} className="space-y-4">
                <div className="flex flex-wrap gap-1.5 text-xs">
                  {recoverMethods.recoveryCodeAvailable && (
                    <button
                      type="button"
                      onClick={() => setRecoverMethod('recovery_code')}
                      className={`px-3 py-1.5 rounded-lg border ${
                        recoverMethod === 'recovery_code' ? 'border-blue-600 bg-blue-50 dark:bg-blue-950 text-blue-600 font-semibold' : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      Recovery Code
                    </button>
                  )}
                  {recoverMethods.totpAvailable && (
                    <button
                      type="button"
                      onClick={() => setRecoverMethod('totp')}
                      className={`px-3 py-1.5 rounded-lg border ${
                        recoverMethod === 'totp' ? 'border-blue-600 bg-blue-50 dark:bg-blue-950 text-blue-600 font-semibold' : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      Authenticator TOTP
                    </button>
                  )}
                  {recoverMethods.trustedDeviceAvailable && (
                    <button
                      type="button"
                      onClick={() => setRecoverMethod('trusted_device')}
                      className={`px-3 py-1.5 rounded-lg border ${
                        recoverMethod === 'trusted_device' ? 'border-blue-600 bg-blue-50 dark:bg-blue-950 text-blue-600 font-semibold' : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      Trusted Device
                    </button>
                  )}
                </div>

                {!recoverMethods.recoveryCodeAvailable && !recoverMethods.totpAvailable && !recoverMethods.trustedDeviceAvailable ? (
                  <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>No recovery codes, TOTP device, or active trusted sessions are configured for this account.</span>
                  </div>
                ) : (
                  <>
                    {recoverMethod === 'trusted_device' ? (
                      <div className="space-y-2 text-xs">
                        <button
                          type="button"
                          onClick={() => requestDeviceApproval('password_reset')}
                          className="w-full min-h-[40px] bg-slate-900 dark:bg-blue-600 text-white rounded-xl font-semibold"
                        >
                          Send Approval Request to Active Device
                        </button>
                        {approvalState?.purpose === 'password_reset' && (
                          <p className="font-mono">Status: {approvalState.status.toUpperCase()}</p>
                        )}
                      </div>
                    ) : (
                      <div>
                        <label htmlFor="rec-val" className="block text-xs font-medium mb-1">
                          {recoverMethod === 'recovery_code' ? 'One-Time Recovery Code (e.g. A1B2-C3D4)' : '6-Digit Authenticator Code'}
                        </label>
                        <input
                          id="rec-val"
                          value={recoverVerificationValue}
                          onChange={(e) => setRecoverVerificationValue(e.target.value)}
                          placeholder={recoverMethod === 'recovery_code' ? 'XXXX-XXXX' : '000000'}
                          className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm"
                          required
                        />
                      </div>
                    )}

                    <div>
                      <label htmlFor="rec-pw" className="block text-xs font-medium mb-1">
                        New Password
                      </label>
                      <input
                        id="rec-pw"
                        type="password"
                        value={recoverNewPassword}
                        onChange={(e) => setRecoverNewPassword(e.target.value)}
                        placeholder="10+ chars with mixed classes"
                        className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                        required
                      />
                      {recoverNewPassword && !recoverPwStrength.valid && (
                        <p className="text-[11px] text-amber-600 mt-1">{recoverPwStrength.error}</p>
                      )}
                    </div>

                    <div>
                      <label htmlFor="rec-pw2" className="block text-xs font-medium mb-1">
                        Confirm New Password
                      </label>
                      <input
                        id="rec-pw2"
                        type="password"
                        value={recoverConfirmPassword}
                        onChange={(e) => setRecoverConfirmPassword(e.target.value)}
                        placeholder="Repeat new password"
                        className="w-full min-h-[42px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                        required
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={loading || (recoverMethod === 'trusted_device' && approvalState?.status !== 'approved')}
                      className="w-full min-h-[44px] bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold rounded-xl text-sm"
                    >
                      {loading ? 'Updating Password...' : 'Reset Password & Revoke Sessions'}
                    </button>
                  </>
                )}
              </form>
            )}
          </div>
        )}
      </main>
    </div>
  );
};
