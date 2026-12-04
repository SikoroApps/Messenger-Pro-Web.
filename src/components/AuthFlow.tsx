import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock,
  Fingerprint,
  KeyRound,
  Laptop,
  Lock,
  Phone,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  UserPlus,
} from 'lucide-react';
import { COUNTRY_CODES, countryFlag, validatePhoneNumber } from '../lib/phone';
import { apiFetch, setAccessToken } from '../lib/api';
import { isWebAuthnSupported, createBrowserPasskey, signBrowserPasskeyAssertion } from '../lib/webauthnClient';
import type { UserProfile, UserSettings } from '../lib/types';

interface AuthFlowProps {
  onAuthenticated: (user: UserProfile, settings: UserSettings) => void;
}

type AuthStep = 'welcome' | 'register' | 'verifyOtp' | 'enrollPasskey' | 'login' | 'recovery' | 'approval';

interface OtpChallenge {
  otpId: string;
  phoneE164: string;
  maskedPhone: string;
  expiresAt: string;
  resendAvailableAt: string;
  deliveredVia: string;
}

interface LoginMethods {
  passkey: boolean;
  deviceApproval: boolean;
}

interface ApprovalState {
  approvalId: string;
  pollToken: string;
  purpose: 'login' | 'recovery' | 'activate' | 'password_reset';
  status: string;
  expiresAt: string;
}

function deviceInfo() {
  return {
    deviceName: navigator.userAgent.includes('Mobile') ? 'Mobile Web' : 'Desktop Browser',
    deviceOs: navigator.platform || 'Web',
  };
}

export const AuthFlow: React.FC<AuthFlowProps> = ({ onAuthenticated }) => {
  const [step, setStep] = useState<AuthStep>('welcome');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Phone identity (shared by registration, sign-in and recovery).
  const [countryIso, setCountryIso] = useState('US');
  const activeCountry = COUNTRY_CODES.find((c) => c.iso === countryIso) ?? COUNTRY_CODES[0];
  const dialCode = activeCountry.dial;
  const [nationalNumber, setNationalNumber] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [activePhoneE164, setActivePhoneE164] = useState('');

  // SMS-first registration. A passkey is enrolled after the account exists.
  const [otpChallenge, setOtpChallenge] = useState<OtpChallenge | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [pendingAuth, setPendingAuth] = useState<{
    accessToken: string;
    user: UserProfile;
    settings: UserSettings;
  } | null>(null);

  // Existing-account sign-in.
  const [loginMethods, setLoginMethods] = useState<LoginMethods | null>(null);
  const [loginLimitation, setLoginLimitation] = useState<string | null>(null);
  const [passkeyLoginOptions, setPasskeyLoginOptions] = useState<{
    challengeToken: string;
    challenge: string;
    rpId?: string;
    allowCredentials: string[];
  } | null>(null);

  // Recovery.
  const [recoveryLimitation, setRecoveryLimitation] = useState<string | null>(null);
  const [recoveryMethods, setRecoveryMethods] = useState<{ passkey: boolean; trustedDevice: boolean } | null>(null);

  // Trusted-device approval polling.
  const [approval, setApproval] = useState<ApprovalState | null>(null);
  const [approvalConsuming, setApprovalConsuming] = useState(false);

  const passkeySupported = isWebAuthnSupported();
  const [, setCooldownTick] = useState(0);

  // Re-render the resend button when its 60-second cooldown elapses.
  useEffect(() => {
    if (step !== 'verifyOtp') return;
    const timer = setInterval(() => setCooldownTick((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [step]);

  const resetErrors = () => {
    setError(null);
    setNotice(null);
  };

  const finishAuthentication = (res: { accessToken: string; user: UserProfile; settings: UserSettings }) => {
    setAccessToken(res.accessToken);
    onAuthenticated(res.user, res.settings);
  };

  const validateIdentity = (): string | null => {
    const phoneCheck = validatePhoneNumber(dialCode, nationalNumber);
    if (!phoneCheck.valid) {
      setError(phoneCheck.error || 'Enter a valid international phone number.');
      return null;
    }
    setActivePhoneE164(phoneCheck.e164);
    return phoneCheck.e164;
  };

  const requestOtp = async (e?: React.FormEvent) => {
    e?.preventDefault();
    resetErrors();
    const phoneE164 = validateIdentity();
    if (!phoneE164) return null;

    setLoading(true);
    try {
      const res = await apiFetch<{
        otpId: string;
        phoneE164: string;
        maskedPhone: string;
        expiresAt: string;
        resendAvailableAt: string;
        deliveredVia: string;
      }>('/api/auth/otp/request', {
        method: 'POST',
        body: JSON.stringify({ dialCode, nationalNumber, displayName: displayName.trim() }),
      });
      setOtpChallenge({
        otpId: res.otpId,
        phoneE164: res.phoneE164,
        maskedPhone: res.maskedPhone,
        expiresAt: res.expiresAt,
        resendAvailableAt: res.resendAvailableAt,
        deliveredVia: res.deliveredVia,
      });
      setOtpCode('');
      setActivePhoneE164(phoneE164);
      setStep('verifyOtp');
      setNotice(`We sent a six-digit code to ${res.maskedPhone} via ${res.deliveredVia}. It expires in five minutes.`);
      return res;
    } catch (err) {
      setError((err as Error).message);
      return null;
    } finally {
      setLoading(false);
    }
  };

  const verifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    resetErrors();
    if (!otpChallenge) {
      setError('Request a new SMS code before continuing.');
      return;
    }
    const normalizedCode = otpCode.replace(/[\s-]/g, '');
    if (!/^\d{6}$/.test(normalizedCode)) {
      setError('Enter the six-digit code from your SMS.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch<{
        accessToken: string;
        user: UserProfile;
        settings: UserSettings;
        phoneVerified: boolean;
        passkeyEnrollmentRequired: boolean;
      }>('/api/auth/otp/verify', {
        method: 'POST',
        body: JSON.stringify({ otpId: otpChallenge.otpId, phoneE164: otpChallenge.phoneE164, code: normalizedCode, ...deviceInfo() }),
      });
      setOtpChallenge(null);
      setOtpCode('');
      setAccessToken(res.accessToken);
      if (res.passkeyEnrollmentRequired && passkeySupported) {
        setPendingAuth(res);
        setNotice('Phone number verified. Add a passkey now so this device can sign in next time.');
        setStep('enrollPasskey');
      } else {
        if (res.passkeyEnrollmentRequired) {
          setNotice(
            'Account created. This browser cannot enroll a passkey; use a passkey-capable browser in Settings → Security later.'
          );
        }
        finishAuthentication(res);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const enrollPasskey = async () => {
    if (!pendingAuth) {
      setError('Finish SMS verification before enrolling a passkey.');
      return;
    }
    resetErrors();
    setLoading(true);
    try {
      const options = await apiFetch<{
        challenge: string;
        challengeToken: string;
        rp: { id?: string; name: string };
        rpId?: string;
        user: { id: string; name: string; displayName: string };
        excludeCredentials: string[];
      }>('/api/auth/webauthn/register-options', { method: 'POST' });

      const created = await createBrowserPasskey({
        challenge: options.challenge,
        rpName: options.rp.name,
        rpId: options.rp.id || options.rpId,
        userId: options.user.id,
        userName: options.user.name,
        displayName: options.user.displayName || pendingAuth.user.display_name,
        excludeCredentials: options.excludeCredentials,
      });

      await apiFetch('/api/auth/webauthn/register-verify', {
        method: 'POST',
        body: JSON.stringify({
          challengeToken: options.challengeToken,
          credentialId: created.credentialId,
          attestationObjectB64u: created.attestationObjectB64u,
          clientDataJsonB64u: created.clientDataJsonB64u,
          deviceLabel: `${navigator.platform || 'Device'} passkey`,
        }),
      });

      const auth = pendingAuth;
      setPendingAuth(null);
      finishAuthentication(auth);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const skipPasskeyEnrollment = () => {
    if (!pendingAuth) return;
    const auth = pendingAuth;
    setPendingAuth(null);
    finishAuthentication(auth);
  };

  const beginLogin = async (purpose: 'login' | 'recovery' = 'login') => {
    resetErrors();
    const phoneE164 = validateIdentity();
    if (!phoneE164) return null;
    setLoading(true);
    try {
      const res = await apiFetch<{
        found: boolean;
        methods: LoginMethods;
        challenge?: string;
        challengeToken?: string;
        rpId?: string;
        allowCredentials?: string[];
        limitationNotice?: string;
        error?: string;
      }>('/api/auth/login/options', {
        method: 'POST',
        body: JSON.stringify({ dialCode, nationalNumber }),
      });
      if (!res.found) {
        setLoginMethods(null);
        setPasskeyLoginOptions(null);
        setError(res.error || 'No account was found for that phone number.');
        return null;
      }
      setLoginMethods(res.methods);
      setLoginLimitation(res.limitationNotice || null);
      const options =
        res.challenge && res.challengeToken
          ? {
              challenge: res.challenge,
              challengeToken: res.challengeToken,
              rpId: res.rpId,
              allowCredentials: res.allowCredentials || [],
            }
          : null;
      setPasskeyLoginOptions(options);
      if (purpose === 'recovery') {
        setRecoveryMethods({ passkey: res.methods.passkey, trustedDevice: res.methods.deviceApproval });
      }
      return options;
    } catch (err) {
      setError((err as Error).message);
      return null;
    } finally {
      setLoading(false);
    }
  };

  const handlePasskeyLogin = async (
    overrideOptions?: { challenge: string; challengeToken: string; rpId?: string; allowCredentials: string[] } | null
  ) => {
    let options = overrideOptions ?? passkeyLoginOptions;
    if (!options) {
      options = await beginLogin(step === 'recovery' ? 'recovery' : 'login');
    }
    if (!options) {
      setError('No passkey is available for this account on this browser.');
      return;
    }
    resetErrors();
    setLoading(true);
    try {
      const assertion = await signBrowserPasskeyAssertion({
        challenge: options.challenge,
        rpId: options.rpId,
        allowCredentials: options.allowCredentials,
      });
      const res = await apiFetch<{ accessToken: string; user: UserProfile; settings: UserSettings }>('/api/auth/login/passkey', {
        method: 'POST',
        body: JSON.stringify({
          challengeToken: options.challengeToken,
          ...assertion,
          ...deviceInfo(),
        }),
      });
      finishAuthentication(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const requestDeviceApproval = async (purpose: 'login' | 'recovery' = 'login') => {
    resetErrors();
    const phoneE164 = activePhoneE164 || validateIdentity();
    if (!phoneE164) return;
    setLoading(true);
    try {
      const res = await apiFetch<{ approvalId: string; pollToken: string; expiresAt: string; purpose: ApprovalState['purpose'] }>(
        '/api/auth/device-approvals/request',
        {
          method: 'POST',
          body: JSON.stringify({
            identifier: phoneE164,
            purpose,
            ...deviceInfo(),
          }),
        }
      );
      setApproval({
        approvalId: res.approvalId,
        pollToken: res.pollToken,
        purpose: res.purpose,
        status: 'pending',
        expiresAt: res.expiresAt,
      });
      setApprovalConsuming(false);
      setStep('approval');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const consumeApproval = async (approvalId: string, pollToken: string) => {
    if (approvalConsuming) return;
    setApprovalConsuming(true);
    resetErrors();
    try {
      const res = await apiFetch<{ accessToken: string; user: UserProfile; settings: UserSettings }>(
        `/api/auth/device-approvals/${encodeURIComponent(approvalId)}/consume`,
        {
          method: 'POST',
          body: JSON.stringify({ pollToken, ...deviceInfo() }),
        }
      );
      finishAuthentication(res);
    } catch (err) {
      setError((err as Error).message);
      setApprovalConsuming(false);
    }
  };

  useEffect(() => {
    if (!approval || approval.status !== 'pending') return;
    const timer = window.setInterval(async () => {
      try {
        const res = await apiFetch<{ status: string }>(
          `/api/auth/device-approvals/${encodeURIComponent(approval.approvalId)}/status?pollToken=${encodeURIComponent(approval.pollToken)}`
        );
        if (res.status !== 'pending') {
          setApproval((prev) => (prev ? { ...prev, status: res.status } : null));
          if (res.status === 'approved') {
            await consumeApproval(approval.approvalId, approval.pollToken);
          } else if (res.status === 'rejected') {
            setError('The trusted device rejected this sign-in request.');
          } else if (res.status === 'expired') {
            setError('This sign-in request expired. Start again.');
          }
        }
      } catch {
        // Transient poll failures are ignored; the next tick retries.
      }
    }, 2000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [approval?.approvalId, approval?.pollToken, approval?.status, approvalConsuming]);

  const handleRecoveryLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    resetErrors();
    const phoneE164 = validateIdentity();
    if (!phoneE164) return;
    setLoading(true);
    try {
      const res = await apiFetch<{
        accountFound: boolean;
        methods: { passkey: boolean; trustedDevice: boolean };
        limitation: string;
      }>('/api/auth/recovery/options', {
        method: 'POST',
        body: JSON.stringify({ dialCode, nationalNumber }),
      });
      setRecoveryMethods(res.methods);
      setRecoveryLimitation(res.limitation);
      if (!res.accountFound) {
        setError('No account was found for that phone number.');
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const PhoneFields = (
    <>
      <div>
        <label htmlFor="auth-country" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
          Country / Region
        </label>
        <select
          id="auth-country"
          value={countryIso}
          onChange={(e) => setCountryIso(e.target.value)}
          className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
          aria-label="Country or region"
        >
          {COUNTRY_CODES.map((c) => (
            <option key={c.iso} value={c.iso}>
              {countryFlag(c.iso)} {c.name} ({c.dial})
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="auth-phone" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
          Phone Number
        </label>
        <div className="flex gap-2">
          <div className="min-h-[42px] px-3 flex items-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 font-mono text-sm tabular-nums">
            {activeCountry.dial}
          </div>
          <input
            id="auth-phone"
            type="tel"
            autoComplete="tel-national"
            value={nationalNumber}
            onChange={(e) => setNationalNumber(e.target.value)}
            placeholder="Phone number"
            className="flex-1 min-w-0 min-h-[42px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono tabular-nums"
            required
          />
        </div>
        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
          Used for SMS-verified registration, sign-in lookup, and privacy-hashed contact discovery. All supported countries and territories are available, including Eswatini (+268).
        </p>
      </div>
    </>
  );

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="h-16 px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-4 sticky top-0 z-20">
        <button
          type="button"
          onClick={() => {
            resetErrors();
            setStep('welcome');
          }}
          className="flex items-center gap-2.5 text-left"
        >
          <div className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center font-display font-bold text-xs">MP</div>
          <span className="font-display text-lg font-bold tracking-tight whitespace-nowrap shrink-0">Messenger Pro</span>
        </button>

        <div className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-400">
          <span className="whitespace-nowrap shrink-0">SMS-Verified Registration</span>
          <span className="whitespace-nowrap shrink-0">Passkeys + Trusted Devices</span>
          <span className="whitespace-nowrap shrink-0">Privacy-Hashed Contacts</span>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              resetErrors();
              setStep('login');
            }}
            className="px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              resetErrors();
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
                  Register with your international phone number and a one-time SMS code, then enroll a device passkey for faster sign-in.
                  A provider-accepted code marks the number <span className="font-semibold">verified by SMS</span>; sign-in still requires a
                  passkey or an approved trusted device.
                </p>

                <div className="mt-6 grid grid-cols-1 sm:grid-cols-3 gap-4 border-t border-slate-100 dark:border-slate-800 pt-6">
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">SMS Code</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">Six digits, five-minute expiry</div>
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Trusted Device</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">Single-use WebSocket approval</div>
                  </div>
                  <div>
                    <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Hashed Contacts</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">SHA-256 discovery opt-in</div>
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
                      resetErrors();
                      setStep('register');
                    }}
                    className="min-h-[48px] px-5 py-3 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-xl flex items-center justify-center gap-2 transition-colors text-sm"
                  >
                    <UserPlus className="w-4 h-4" />
                    <span>Create with SMS Code</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      resetErrors();
                      setStep('login');
                    }}
                    className="min-h-[48px] px-5 py-3 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold rounded-xl flex items-center justify-center gap-2 transition-colors text-sm"
                  >
                    <Lock className="w-4 h-4" />
                    <span>Sign In with Phone</span>
                  </button>
                </div>

                <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-[11px] text-amber-800 dark:text-amber-200 flex gap-2">
                  <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    A code is sent only when a real SMS provider is configured; no test code or hardcoded shortcut exists. SMS verifies new
                    accounts, but sign-in and recovery still require a passkey or an already signed-in trusted device.
                  </span>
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
                  SMS-verified registration, passkey-protected access
                </h2>
                <p className="text-sm text-slate-300 mt-1">
                  Provider-backed SMS codes for new accounts, WebAuthn device credentials, trusted-device approvals, and optional App Lock.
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
                resetErrors();
                setStep('welcome');
              }}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-white mb-5"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back
            </button>
            <div className="flex items-center gap-3 mb-2">
              <Phone className="w-5 h-5 text-blue-600" />
              <h1 className="font-display text-2xl font-bold">Create with SMS Code</h1>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mb-5">
              Confirm your international number with a real six-digit SMS code. Then enroll a passkey for fast, phishing-resistant sign-in.
            </p>

            {error && (
              <div role="alert" className="mb-4 p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                {error}
              </div>
            )}
            <form onSubmit={requestOtp} className="space-y-4">
              {PhoneFields}
              <div>
                <label htmlFor="reg-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Display Name
                </label>
                <input
                  id="reg-name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  maxLength={64}
                  placeholder="How contacts will see you"
                  className="w-full min-h-[42px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>

              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px] text-slate-600 dark:text-slate-400 flex gap-2">
                <ShieldCheck className="w-4 h-4 shrink-0 text-blue-600 mt-0.5" />
                <span>
                  The code is generated and hashed server-side and expires in five minutes. No code is shown in the browser or API response.
                  App Lock (PIN or pattern) is optional and off by default.
                </span>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[48px] bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold rounded-xl flex items-center justify-center gap-2 text-sm"
              >
                {loading ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Phone className="w-4 h-4" />}
                <span>{loading ? 'Sending code…' : 'Send SMS Code'}</span>
              </button>
            </form>
          </div>
        )}

        {step === 'verifyOtp' && otpChallenge && (
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8">
            <button
              type="button"
              onClick={() => {
                resetErrors();
                setOtpChallenge(null);
                setOtpCode('');
                setStep('register');
              }}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-white mb-5"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back
            </button>
            <div className="flex items-center gap-3 mb-2">
              <ShieldCheck className="w-5 h-5 text-blue-600" />
              <h1 className="font-display text-2xl font-bold">Verify SMS Code</h1>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mb-5">
              Enter the six-digit code sent to <span className="font-mono font-semibold">{otpChallenge.maskedPhone}</span>. It expires at{' '}
              {new Date(otpChallenge.expiresAt).toLocaleTimeString()}.
            </p>

            {notice && (
              <div className="mb-4 p-3 rounded-lg bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900 text-xs text-blue-700 dark:text-blue-300">
                {notice}
              </div>
            )}
            {error && (
              <div role="alert" className="mb-4 p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                {error}
              </div>
            )}

            <form onSubmit={verifyOtp} className="space-y-4">
              <div>
                <label htmlFor="otp-code" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Six-digit code
                </label>
                <input
                  id="otp-code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="000000"
                  className="w-full min-h-[48px] px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-center text-lg font-mono tracking-[0.4em] tabular-nums"
                  required
                />
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[48px] bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold rounded-xl flex items-center justify-center gap-2 text-sm"
              >
                {loading ? <RefreshCw className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                <span>{loading ? 'Verifying…' : 'Verify & Create Account'}</span>
              </button>
            </form>

            <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800 text-center space-y-2">
              <button
                type="button"
                onClick={() => void requestOtp()}
                disabled={loading || Date.parse(otpChallenge.resendAvailableAt) > Date.now()}
                className="text-xs text-blue-600 hover:underline font-medium disabled:opacity-50 disabled:no-underline"
              >
                {(() => {
                  const waitMs = Date.parse(otpChallenge.resendAvailableAt) - Date.now();
                  return waitMs > 0 ? `Resend in ${Math.ceil(waitMs / 1000)}s` : 'Resend code';
                })()}
              </button>
              <div>
                <button
                  type="button"
                  onClick={() => {
                    resetErrors();
                    setOtpChallenge(null);
                    setOtpCode('');
                    setStep('register');
                  }}
                  className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white hover:underline font-medium"
                >
                  Use a different number
                </button>
              </div>
              {!passkeySupported && (
                <p className="mt-2 text-[11px] text-amber-700 dark:text-amber-300">
                  Passkeys are unavailable here; you can still create the account and enroll a passkey later from a supported browser.
                </p>
              )}
            </div>
          </div>
        )}

        {step === 'enrollPasskey' && pendingAuth && (
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8">
            <div className="flex items-center gap-3 mb-2">
              <Fingerprint className="w-5 h-5 text-blue-600" />
              <h1 className="font-display text-2xl font-bold">Add a Passkey</h1>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mb-5">
              Your phone number is verified. Add a device passkey now so you can sign in with Touch ID, Windows Hello, Android
              fingerprint/PIN, or a security key. You can enroll more passkeys later in Settings → Security.
            </p>

            {notice && (
              <div className="mb-4 p-3 rounded-lg bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900 text-xs text-blue-700 dark:text-blue-300">
                {notice}
              </div>
            )}
            {error && (
              <div role="alert" className="mb-4 p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                {error}
              </div>
            )}

            <div className="space-y-3">
              <button
                type="button"
                onClick={() => void enrollPasskey()}
                disabled={loading}
                className="w-full min-h-[48px] bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold rounded-xl flex items-center justify-center gap-2 text-sm"
              >
                {loading ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Fingerprint className="w-4 h-4" />}
                <span>{loading ? 'Creating passkey…' : 'Enroll Passkey on This Device'}</span>
              </button>
              <button
                type="button"
                onClick={skipPasskeyEnrollment}
                disabled={loading}
                className="w-full min-h-[44px] border border-slate-200 dark:border-slate-700 text-xs font-semibold rounded-xl disabled:opacity-50"
              >
                Skip for now — enroll later in Settings → Security
              </button>
            </div>

            <p className="mt-4 text-[11px] text-amber-700 dark:text-amber-300">
              Without a passkey, future sign-in depends on this device's active session or approval from an already trusted device.
            </p>
          </div>
        )}

        {step === 'login' && (
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8">
            <button
              type="button"
              onClick={() => {
                resetErrors();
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
              Enter your phone number, then use your passkey or approve on an already trusted device.
            </p>

            {error && (
              <div role="alert" className="mb-4 p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                {error}
              </div>
            )}

            <div className="space-y-4">
              {PhoneFields}
              <button
                type="button"
                onClick={() => beginLogin('login')}
                disabled={loading}
                className="w-full min-h-[46px] bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-semibold rounded-xl flex items-center justify-center gap-2"
              >
                {loading ? <RefreshCw className="w-4 h-4 animate-spin" /> : <ArrowRight className="w-4 h-4" />}
                <span>{loading ? 'Checking account…' : 'Continue'}</span>
              </button>
            </div>

            {loginMethods && (
              <div className="mt-5 space-y-3">
                <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wide">Available methods</div>
                {loginMethods.passkey && (
                  <button
                    type="button"
                    onClick={() => handlePasskeyLogin()}
                    disabled={loading}
                    className="w-full min-h-[46px] border border-blue-200 dark:border-blue-900 bg-blue-50 dark:bg-blue-950/30 hover:bg-blue-100 dark:hover:bg-blue-950/50 disabled:opacity-50 text-blue-700 dark:text-blue-300 text-sm font-semibold rounded-xl flex items-center justify-center gap-2"
                  >
                    <Fingerprint className="w-4 h-4" />
                    <span>Use device passkey</span>
                  </button>
                )}
                {loginMethods.deviceApproval && (
                  <button
                    type="button"
                    onClick={() => requestDeviceApproval('login')}
                    disabled={loading}
                    className="w-full min-h-[46px] border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 text-sm font-semibold rounded-xl flex items-center justify-center gap-2"
                  >
                    <Smartphone className="w-4 h-4" />
                    <span>Approve on a trusted device</span>
                  </button>
                )}
                {!loginMethods.passkey && !loginMethods.deviceApproval && (
                  <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-[11px] text-amber-800 dark:text-amber-200 flex gap-2">
                    <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>
                      This account has no registered passkey and no trusted device is signed in. SMS codes are only used to create accounts;
                      recovery is limited to a passkey or trusted device you already control.
                    </span>
                  </div>
                )}
                {loginLimitation && <p className="text-[11px] text-slate-500 dark:text-slate-400">{loginLimitation}</p>}
              </div>
            )}

            <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800 space-y-2 text-center">
              <button
                type="button"
                onClick={() => {
                  resetErrors();
                  setRecoveryMethods(null);
                  setRecoveryLimitation(null);
                  setStep('recovery');
                }}
                className="text-xs text-blue-600 hover:underline font-medium"
              >
                Recover access with a passkey or trusted device
              </button>
              <div>
                <button
                  type="button"
                  onClick={() => {
                    resetErrors();
                    setStep('register');
                  }}
                  className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white"
                >
                  New here? Create an account with an SMS code
                </button>
              </div>
            </div>
          </div>
        )}

        {step === 'recovery' && (
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8">
            <button
              type="button"
              onClick={() => {
                resetErrors();
                setStep('login');
              }}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-white mb-5"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> Back to sign in
            </button>
            <div className="flex items-center gap-3 mb-2">
              <KeyRound className="w-5 h-5 text-blue-600" />
              <h1 className="font-display text-2xl font-bold">Recover Access</h1>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mb-5">
              Recovery uses only a previously registered passkey or an already signed-in trusted device. SMS is used to create new accounts,
              not to bypass sign-in controls.
            </p>

            {error && (
              <div role="alert" className="mb-4 p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                {error}
              </div>
            )}

            <form onSubmit={handleRecoveryLookup} className="space-y-4">
              {PhoneFields}
              <button
                type="submit"
                disabled={loading}
                className="w-full min-h-[46px] bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-semibold rounded-xl flex items-center justify-center gap-2"
              >
                {loading ? <RefreshCw className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                <span>{loading ? 'Checking recovery options…' : 'Check recovery options'}</span>
              </button>
            </form>

            {recoveryLimitation && (
              <div className="mt-4 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-[11px] text-amber-800 dark:text-amber-200 flex gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{recoveryLimitation}</span>
              </div>
            )}

            {recoveryMethods && (
              <div className="mt-4 space-y-2">
                {recoveryMethods.passkey && (
                  <button
                    type="button"
                    onClick={async () => {
                      const options = await beginLogin('recovery');
                      if (options) await handlePasskeyLogin(options);
                    }}
                    disabled={loading}
                    className="w-full min-h-[44px] border border-blue-200 dark:border-blue-900 bg-blue-50 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300 text-sm font-semibold rounded-xl flex items-center justify-center gap-2"
                  >
                    <Fingerprint className="w-4 h-4" /> Use registered passkey
                  </button>
                )}
                {recoveryMethods.trustedDevice && (
                  <button
                    type="button"
                    onClick={() => requestDeviceApproval('recovery')}
                    disabled={loading}
                    className="w-full min-h-[44px] border border-slate-200 dark:border-slate-700 text-sm font-semibold rounded-xl flex items-center justify-center gap-2"
                  >
                    <Laptop className="w-4 h-4" /> Approve on signed-in device
                  </button>
                )}
                {!recoveryMethods.passkey && !recoveryMethods.trustedDevice && (
                  <p className="text-[11px] text-red-600 dark:text-red-400 text-center">
                    No passkey or trusted device is available for this account. SMS registration does not replace those sign-in controls, so
                    access cannot be recovered without one.
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {step === 'approval' && approval && (
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 text-center">
            <div className="w-14 h-14 rounded-2xl bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-300 flex items-center justify-center mx-auto mb-4">
              {approval.status === 'approved' ? <CheckCircle2 className="w-7 h-7" /> : <Clock className="w-7 h-7" />}
            </div>
            <h1 className="font-display text-2xl font-bold">
              {approval.status === 'approved' ? 'Approved' : 'Waiting for a trusted device'}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-2 leading-relaxed">
              Open Messenger Pro on an already signed-in trusted device. Review the request under Settings → Devices and approve or reject
              it. This request is single-use and expires after five minutes.
            </p>

            {error && (
              <div role="alert" className="mt-4 p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                {error}
              </div>
            )}

            <div className="mt-4 p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-left text-[11px] text-slate-600 dark:text-slate-400 space-y-1">
              <div>
                <span className="font-semibold">Request:</span> <span className="font-mono">{approval.approvalId}</span>
              </div>
              <div>
                <span className="font-semibold">Expires:</span> {new Date(approval.expiresAt).toLocaleTimeString()}
              </div>
              <div>
                <span className="font-semibold">Status:</span> {approval.status}
              </div>
            </div>

            <div className="mt-5 space-y-2">
              <button
                type="button"
                onClick={() => consumeApproval(approval.approvalId, approval.pollToken)}
                disabled={approvalConsuming || approval.status !== 'approved'}
                className="w-full min-h-[44px] bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-semibold rounded-xl flex items-center justify-center gap-2"
              >
                {approvalConsuming ? <RefreshCw className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
                <span>{approvalConsuming ? 'Completing sign-in…' : approval.status === 'approved' ? 'Finish sign-in' : 'Waiting for approval…'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setApproval(null);
                  setStep('login');
                }}
                className="w-full min-h-[40px] border border-slate-200 dark:border-slate-700 text-xs font-semibold rounded-xl"
              >
                Cancel request
              </button>
            </div>
          </div>
        )}
      </main>

      <footer className="px-4 py-4 text-center text-[11px] text-slate-500 dark:text-slate-400">
        Optional App Lock is off by default. New accounts are verified by SMS; sign-in still requires a passkey or an approved trusted
        device, never a password, carrier lookup, or SMS fallback.
      </footer>
    </div>
  );
};
