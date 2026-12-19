import React, { useEffect, useState } from 'react';
import { Mail, Lock, LogIn, UserPlus, Github, Chrome, KeyRound, ShieldAlert, ArrowRight, ShieldCheck, Phone } from 'lucide-react';
import { errorMessage } from '../../../api/client';
import { confirmSecondFactor, providerSignInUrl, register, resendSignUpCode, signIn, verifySignUp, type InteractionPath, type SignInAnswer } from '../../platform';
import { safeHref } from '../../../shared/lib/safe-href';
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

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#0d0f14] p-4 relative overflow-hidden font-sans">
      <div className="absolute top-[-10%] left-[-10%] w-[500px] h-[500px] rounded-full bg-violet-600/10 blur-[120px]" />
      <div className="absolute bottom-[-10%] right-[-10%] w-[500px] h-[500px] rounded-full bg-cyan-500/10 blur-[120px]" />

      <div className="w-full max-w-md bg-[#161a22]/60 backdrop-blur-xl border border-white/5 rounded-3xl p-8 shadow-2xl relative z-10">
        
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-gradient-to-tr from-violet-600 to-cyan-500 mb-4 shadow-lg shadow-violet-600/20">
            <ShieldCheck className="w-6 h-6 text-white" />
          </div>
          <h2 className="text-3xl font-extrabold text-white tracking-tight">NO WRINKLES</h2>
          <p className="text-[#8c94a6] text-sm mt-1">Infrastructure Aggregator and Node Tool for Homelab Environments</p>
        </div>

        {error && (
          <div role="alert" className="mb-6 p-4 rounded-2xl bg-red-500/10 border border-red-500/20 text-red-400 text-sm flex items-start gap-3">
            <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {message && (
          <div className="mb-6 p-4 rounded-2xl bg-green-500/10 border border-green-500/20 text-green-400 text-sm flex items-start gap-3">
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
            <div className="text-center mb-4">
              <h3 className="text-lg font-bold text-white">Confirm your email</h3>
              <p className="text-xs text-[#8c94a6] mt-1">
                We sent a six-digit code to {email}. Enter it to finish signing up.
              </p>
              {devCode && (
                <p className="text-xs text-amber-300 mt-2">This server sends no email, so here is the code: {devCode}</p>
              )}
            </div>

            <div>
              <label htmlFor="sign-up-code" className="block text-xs font-semibold text-[#8c94a6] uppercase tracking-wider mb-2">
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
                  className="block w-full pl-12 pr-4 py-3.5 bg-[#1f2430]/50 border border-white/5 rounded-2xl text-white placeholder-gray-500 focus:outline-none focus:border-violet-500 transition-colors"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading || signUpCode.length !== 6}
              className="w-full flex items-center justify-center gap-2 py-3.5 px-4 bg-gradient-to-r from-violet-600 to-cyan-500 hover:from-violet-500 hover:to-cyan-400 text-white font-bold rounded-2xl transition-all shadow-lg shadow-violet-600/20 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? 'Checking...' : 'Verify'}
              <ArrowRight className="w-4 h-4" />
            </button>

            <div className="flex justify-between text-xs">
              <button
                type="button"
                onClick={handleSignUpResend}
                disabled={loading}
                className="text-[#8c94a6] hover:text-white transition-colors cursor-pointer disabled:opacity-50"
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
                className="text-[#8c94a6] hover:text-white transition-colors cursor-pointer"
              >
                Start again
              </button>
            </div>
          </form>
        ) : twoFactorRequired ? (
          <form onSubmit={handle2FAVerify} className="space-y-6">
            <div className="text-center mb-4">
              <h3 className="text-lg font-bold text-white">Two-Factor Authentication</h3>
              <p className="text-xs text-[#8c94a6] mt-1">
                Enter the 6-digit OTP code sent to your configured Email or Phone.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#8c94a6] uppercase tracking-wider mb-2">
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
                  className="block w-full pl-12 pr-4 py-3.5 bg-[#1f2430]/50 border border-white/5 rounded-2xl text-white placeholder-gray-500 focus:outline-none focus:border-violet-500 transition-colors"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full flex items-center justify-center gap-2 py-3.5 px-4 bg-gradient-to-r from-violet-600 to-cyan-500 hover:from-violet-500 hover:to-cyan-400 text-white font-bold rounded-2xl transition-all shadow-lg shadow-violet-600/20 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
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
              className="w-full text-center text-xs text-[#8c94a6] hover:text-white transition-colors cursor-pointer"
            >
              Cancel and Return to Sign In
            </button>
          </form>
        ) : (
          <>
            <form onSubmit={handleNativeSubmit} className="space-y-6">
              <div>
                <label htmlFor="sign-in-email" className="block text-xs font-semibold text-[#8c94a6] uppercase tracking-wider mb-2">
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
                    className="block w-full pl-12 pr-4 py-3.5 bg-[#1f2430]/50 border border-white/5 rounded-2xl text-white placeholder-gray-500 focus:outline-none focus:border-violet-500 transition-colors"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="sign-in-password" className="block text-xs font-semibold text-[#8c94a6] uppercase tracking-wider mb-2">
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
                    className="block w-full pl-12 pr-4 py-3.5 bg-[#1f2430]/50 border border-white/5 rounded-2xl text-white placeholder-gray-500 focus:outline-none focus:border-violet-500 transition-colors"
                  />
                </div>
                {isRegister ? (
                  <p className="text-xs text-[#8c94a6] mt-2">At least twelve characters, and not one leaked from another site.</p>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setForgotten(true);
                      setError('');
                      setMessage('');
                    }}
                    className="mt-2 text-xs text-[#8c94a6] hover:text-white transition-colors cursor-pointer"
                  >
                    Forgot password?
                  </button>
                )}
              </div>

              {isRegister && (
                <div>
                  <label htmlFor="sign-up-invite" className="block text-xs font-semibold text-[#8c94a6] uppercase tracking-wider mb-2">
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
                      className="block w-full pl-12 pr-4 py-3.5 bg-[#1f2430]/50 border border-white/5 rounded-2xl text-white placeholder-gray-500 focus:outline-none focus:border-violet-500 transition-colors"
                    />
                  </div>
                  <p className="text-xs text-[#8c94a6] mt-2">
                    This platform is invite-only. The first account ever created doesn't need a code.
                  </p>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full flex items-center justify-center gap-2 py-3.5 px-4 bg-gradient-to-r from-violet-600 to-cyan-500 hover:from-violet-500 hover:to-cyan-400 text-white font-bold rounded-2xl transition-all shadow-lg shadow-violet-600/20 cursor-pointer disabled:opacity-50"
              >
                {loading ? 'Please wait...' : isRegister ? 'Create Account' : 'Sign In'}
                {isRegister ? <UserPlus className="w-5 h-5" /> : <LogIn className="w-5 h-5" />}
              </button>
            </form>

            {providersUnreadable && (
              <p className="mt-6 text-center text-xs text-[#8c94a6]">Other ways to sign in could not be loaded. Reload the page to try again.</p>
            )}

            {providers.length > 0 && (
              <>
                <div className="relative my-8 text-center">
                  <div className="absolute inset-0 flex items-center">
                    <div className="w-full border-t border-white/5" />
                  </div>
                  <span className="relative px-4 bg-[#161a22] text-[#8c94a6] text-xs uppercase tracking-wider">
                    Or continue with
                  </span>
                </div>

                <div className={`grid gap-4 ${providers.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
                  {providers.map((provider) => (
                    <button
                      key={provider.id}
                      type="button"
                      onClick={() => handleProviderSignIn(provider.id)}
                      className="flex items-center justify-center gap-2 py-3 px-4 bg-[#1f2430]/40 border border-white/5 rounded-2xl text-white hover:bg-[#1f2430]/80 transition-colors cursor-pointer"
                    >
                      {provider.id === 'github' ? <Github className="w-5 h-5" /> : provider.id === 'google' ? <Chrome className="w-5 h-5 text-red-500" /> : <KeyRound className="w-5 h-5" />}
                      <span className="text-sm font-semibold">{provider.label}</span>
                    </button>
                  ))}
                </div>
              </>
            )}

            <div className="mt-8 text-center">
              <button
                onClick={() => {
                  setIsRegister(!isRegister);
                  setError('');
                  setMessage('');
                }}
                className="text-sm text-[#8c94a6] hover:text-white transition-colors cursor-pointer"
              >
                {isRegister
                  ? 'Already have an account? Sign In'
                  : "Don't have an account yet? Register"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
