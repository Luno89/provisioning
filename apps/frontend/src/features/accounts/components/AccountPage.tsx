import { Card } from '../../../shared/components/Card'
import { Standalone } from '../../../shared/components/Standalone'
import { useShellStore } from '../../platform'
import { ChangePassword } from './ChangePassword'
import { OtherSessions } from './OtherSessions'
import { Security } from './Security'
import { SignedInSessions } from './SignedInSessions'
import { TwoFactorSettings } from './TwoFactorSettings'

export function AccountPage() {
  const email = useShellStore((s) => s.user?.email)
  return (
    <Standalone
      testId="account-page"
      width="medium"
      title="Your Koala account"
      about={email}
      foot={(
        <>
          <a href="#/" className="underline underline-offset-2 hover:text-slate-200">Back to Koala</a>
          <a href="#/remove-account" className="text-slate-500 hover:text-slate-300">Delete my account</a>
        </>
      )}
    >
      <Card>
        <div className="space-y-6">
          <ChangePassword />
          <TwoFactorSettings />
          <SignedInSessions />
          <OtherSessions />
          <Security />
        </div>
      </Card>
    </Standalone>
  )
}
