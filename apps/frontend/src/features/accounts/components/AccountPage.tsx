import { useShellStore } from '../../platform'
import { ChangePassword } from './ChangePassword'
import { OtherSessions } from './OtherSessions'
import { Security } from './Security'
import { SignedInSessions } from './SignedInSessions'
import { TwoFactorSettings } from './TwoFactorSettings'

export function AccountPage() {
  const email = useShellStore((s) => s.user?.email)
  return (
    <div className="flex min-h-screen justify-center bg-[var(--bark-900)] p-6 text-slate-100">
      <div className="w-full max-w-xl space-y-6 self-start rounded-2xl border border-[var(--bark-700)] bg-[var(--bark-800)] p-8" data-testid="account-page">
        <div className="space-y-1">
          <h1 className="text-xl font-bold">Your Koala account</h1>
          <p className="text-sm text-slate-400">{email}</p>
        </div>
        <ChangePassword />
        <TwoFactorSettings />
        <SignedInSessions />
        <OtherSessions />
        <Security />
        <div className="flex items-center gap-4 border-t border-slate-700 pt-6">
          <a href="#/" className="text-xs font-semibold text-sky-300 hover:text-sky-200">Back to Koala</a>
          <a href="#/remove-account" className="text-xs text-slate-500 hover:text-slate-300">Delete my account</a>
        </div>
      </div>
    </div>
  )
}
