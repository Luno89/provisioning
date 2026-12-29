import React, { useEffect, useState } from 'react';
import { Mail, Lock, LogIn, UserPlus, Github, Chrome, KeyRound, ShieldAlert, ArrowRight, ShieldCheck, Phone } from 'lucide-react';
import { errorMessage } from '../../../api/client';
import { confirmSecondFactor, providerSignInUrl, register, resendSignUpCode, signIn, verifySignUp, type InteractionPath, type SignInAnswer } from '../../platform';
import { safeHref } from '../../../shared/lib/safe-href';
import { Card } from '../../../shared/components/Card';
import { Standalone } from '../../../shared/components/Standalone';
import { standaloneHelp, standaloneIconField, standaloneLabel, standaloneLink, standaloneSubmit } from '../../../shared/components/standalone-look';
import { useSignInProviders } from '../hooks/useSignInProviders';
import ForgotPassword from './ForgotPassword';

interface LoginProps {
  resume: InteractionPath;
  start: string;
  invite?: { code: string; email?: string | undefined } | undefined;
}

const statusOf = (err: unknown): number | undefined => (err as { response?: { status?: number } }).response?.status;

export default function Login({ resume, start, invite }: LoginProps) {
  const [isRegister, setIsRegister] = useState(Boolean(invite));
  const [email, setEmail] = useState(invite?.email ?? '');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState(invite?.code ?? '');

  const [twoFactorRequired, setTwoFactorRequired] = useState(false);
  const [otpCode, setOtpCode] = useState('');

  const [signUpId, setSignUpId] = useState('');
  const [signUpCode, setSignUpCode] = useState('');
  const [devCode, setDevCode] = useState('');
  
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [forgotten, setForgotten] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const authError = params.get('authError');
    const secondFactor = params.get('secondFactor');
    if (authError) {
      setError(authError);
      setIsRegister(true);
      params.delete('authError');
    }
    if (secondFactor) {
      setTwoFactorRequired(true);
      params.delete('secondFactor');
    }
    if (authError || secondFactor) {
      const rest = params.toString();
      window.history.replaceState({}, '', window.location.pathname + (rest ? `?${rest}` : ''));
    }
  }, []);

  const goOn = (answer: SignInAnswer): void => {
    const next = safeHref(answer.next);
    if (next) return window.location.assign(next);
    setError('The sign-in answered without saying where to go on; sign in again');
  };

  const failed = (err: unknown): void => {
    const again = statusOf(err) === 410 ? safeHref(start) : undefined;
    if (again) return window.location.assign(again);
    setError(errorMessage(err));
  };

  const handleNativeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMessage('');
    setLoading(true);

    try {
      if (isRegister) {
        const data = await register({ email, password, inviteCode });
        if (data.verify) {
          setSignUpId(data.verify);
          setDevCode(data.devCode ?? '');
          setSignUpCode('');
          setPassword('');
        } else {
          setMessage('Registration successful! Please sign in.');
          setIsRegister(false);
          setPassword('');
        }
      } else {
        const data = await signIn(resume, { email, password });
        if (data.twoFactorRequired) setTwoFactorRequired(true);
        else goOn(data);
      }
    } catch (err: unknown) {
      if (isRegister) setError(errorMessage(err));
      else failed(err);
    } finally {
      setLoading(false);
    }
  };

  const handleSignUpVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMessage('');
    setLoading(true);
    try {
      goOn(await verifySignUp(resume, { id: signUpId, code: signUpCode }));
    } catch (err: unknown) {
      failed(err);
    } finally {
      setLoading(false);
    }
  };

  const handleSignUpResend = async () => {
    setError('');
    setMessage('');
    setLoading(true);
    try {
      const sent = await resendSignUpCode(signUpId);
      setDevCode(sent.devCode ?? '');
      setSignUpCode('');
      setMessage(`We sent a new code to ${email}.`);
    } catch (err: unknown) {
      setError(errorMessage(err));
      if ((err as { response?: { status?: number } }).response?.status === 410) setSignUpId('');
    } finally {
      setLoading(false);
    }
  };

  const handle2FAVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      goOn(await confirmSecondFactor(resume, otpCode));
    } catch (err) {
      failed(err);
    } finally {
      setLoading(false);
    }
  };

  const { providers, unreadable: providersUnreadable } = useSignInProviders();
  const handleProviderSignIn = (id: string) => {
    window.location.href = providerSignInUrl(resume, id, isRegister && inviteCode ? inviteCode : undefined);
  };

  const title = forgotten ? 'Reset your password' : signUpId ? 'Confirm your email' : twoFactorRequired ? 'Two-Factor Authentication' : isRegister ? 'Make your account' : 'Sign in';

  return (
    <Standalone title={title}>
      <Card>
        {error && (
          <div role="alert" className="mb-5 flex items-start gap-3 rounded-[7px] border border-red-900 bg-red-950/40 p-3 text-sm text-red-300">
            <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {message && (
          <div className="mb-5 flex items-start gap-3 rounded-[7px] border border-emerald-900 bg-emerald-950/40 p-3 text-sm text-emerald-300">
            <ShieldCheck className="w-5 h-5 shrink-0 mt-0.5" />
            <span>{message}</span>
          </div>
        )}

        {forgotten ? (
          <ForgotPassword
            email={email}
            onReset={(said) => {
              setForgotten(false);
              setPassword('');
              setMessage(said);
            }}
            onBack={() => setForgotten(false)}
          />
        ) : signUpId ? (
          <form onSubmit={handleSignUpVerify} className="space-y-6">
            <div>
              <p className="text-sm text-slate-400">
                We sent a six-digit code to {email}. Enter it to finish signing up.
              </p>
              {devCode && (
                <p className="text-xs text-amber-300 mt-2">This server sends no email, so here is the code: {devCode}</p>
              )}
            </div>

            <div>
              <label htmlFor="sign-up-code" className={standaloneLabel}>
                Code from the email
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                  <Mail className="h-5 w-5 text-gray-500" />
                </div>
                <input
                  id="sign-up-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                  placeholder="123456"
                  maxLength={6}
                  value={signUpCode}
                  onChange={(e) => setSignUpCode(e.target.value.replace(/\D/g, ''))}
                  className={standaloneIconField}
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading || signUpCode.length !== 6}
              className={standaloneSubmit}
            >
              {loading ? 'Checking...' : 'Verify'}
              <ArrowRight className="w-4 h-4" />
            </button>

            <div className="flex justify-between text-xs">
              <button
                type="button"
                onClick={handleSignUpResend}
                disabled={loading}
                className={standaloneLink}
              >
                Send a new code
              </button>
              <button
                type="button"
                onClick={() => {
                  setSignUpId('');
                  setError('');
                  setMessage('');
                }}
                className={standaloneLink}
              >
                Start again
              </button>
            </div>
          </form>
        ) : twoFactorRequired ? (
          <form onSubmit={handle2FAVerify} className="space-y-6">
            <p className="text-sm text-slate-400">
              Enter the 6-digit OTP code sent to your configured Email or Phone.
            </p>

            <div>
              <label className={standaloneLabel}>
                One-Time Password Code
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                  <Phone className="h-5 w-5 text-gray-500" />
                </div>
                <input
                  type="text"
                  required
                  placeholder="e.g. 123456"
                  maxLength={6}
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value)}
                  className={standaloneIconField}
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className={standaloneSubmit}
            >
              {loading ? 'Verifying...' : 'Verify & Continue'}
              <ArrowRight className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                setTwoFactorRequired(false);
                setError('');
              }}
              className={`w-full text-center ${standaloneLink}`}
            >
              Cancel and Return to Sign In
            </button>
          </form>
        ) : (
          <>
            <form onSubmit={handleNativeSubmit} className="space-y-6">
              <div>
                <label htmlFor="sign-in-email" className={standaloneLabel}>
                  Email Address
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                    <Mail className="h-5 w-5 text-gray-500" />
                  </div>
                  <input
                    id="sign-in-email"
                    type="email"
                    autoComplete="email"
                    required
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className={standaloneIconField}
                  />
                </div>
              </div>

              <div>
                <label htmlFor="sign-in-password" className={standaloneLabel}>
                  Password
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                    <Lock className="h-5 w-5 text-gray-500" />
                  </div>
                  <input
                    id="sign-in-password"
                    type="password"
                    autoComplete={isRegister ? 'new-password' : 'current-password'}
                    required
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={standaloneIconField}
                  />
                </div>
                {isRegister ? (
                  <p className={standaloneHelp}>At least twelve characters, and not one leaked from another site.</p>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setForgotten(true);
                      setError('');
                      setMessage('');
                    }}
                    className={`mt-2 ${standaloneLink}`}
                  >
                    Forgot password?
                  </button>
                )}
              </div>

              {isRegister && (
                <div>
                  <label htmlFor="sign-up-invite" className={standaloneLabel}>
                    Invite Code
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                      <ShieldCheck className="h-5 w-5 text-gray-500" />
                    </div>
                    <input
                      id="sign-up-invite"
                      type="text"
                      placeholder="From an admin, or the setup code for the first account"
                      value={inviteCode}
                      onChange={(e) => setInviteCode(e.target.value)}
                      className={standaloneIconField}
                    />
                  </div>
                  <p className={standaloneHelp}>
                    Koala is invite-only. The first account ever created doesn't need a code.
                  </p>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className={standaloneSubmit}
              >
                {loading ? 'Please wait...' : isRegister ? 'Create Account' : 'Sign In'}
                {isRegister ? <UserPlus className="w-5 h-5" /> : <LogIn className="w-5 h-5" />}
              </button>
            </form>

            {providersUnreadable && (
              <p className="mt-5 text-center text-xs text-slate-400">Other ways to sign in could not be loaded. Reload the page to try again.</p>
            )}

            {providers.length > 0 && (
              <>
                <p className="my-5 border-t border-[var(--bark-600)] pt-4 text-center text-xs text-slate-400">Or continue with</p>

                <div className={`grid gap-3 ${providers.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
                  {providers.map((provider) => (
                    <button
                      key={provider.id}
                      type="button"
                      onClick={() => handleProviderSignIn(provider.id)}
                      className="flex cursor-pointer items-center justify-center gap-2 rounded-[7px] border border-[var(--bark-600)] px-3 py-2 text-slate-200 transition-colors hover:bg-[var(--bark-700)]"
                    >
                      {provider.id === 'github' ? <Github className="w-5 h-5" /> : provider.id === 'google' ? <Chrome className="w-5 h-5 text-red-500" /> : <KeyRound className="w-5 h-5" />}
                      <span className="text-sm font-semibold">{provider.label}</span>
                    </button>
                  ))}
                </div>
              </>
            )}

            <div className="mt-5 text-center">
              <button
                onClick={() => {
                  setIsRegister(!isRegister);
                  setError('');
                  setMessage('');
                }}
                className={standaloneLink}
              >
                {isRegister
                  ? 'Already have an account? Sign In'
                  : "Don't have an account yet? Register"}
              </button>
            </div>
          </>
        )}
      </Card>
    </Standalone>
  );
}
