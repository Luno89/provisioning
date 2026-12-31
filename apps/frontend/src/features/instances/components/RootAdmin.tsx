import { useEffect } from 'react'
import { LogOut } from 'lucide-react'
import { People } from '../../accounts'
import { Invites } from '../../accounts'
import { ProjectInvites } from '../../accounts'
import { Notifications } from '../../accounts'
import { DependenciesSection } from './DependenciesSection'
import { MailSection } from './MailSection'
import { RootMonitoring } from './RootMonitoring'
import { UnsentSecurityMail } from './UnsentSecurityMail'
import { Button } from '../../../shared/components/Button'
import { Card } from '../../../shared/components/Card'
import { Standalone } from '../../../shared/components/Standalone'

export default function RootAdmin({ section, onLogout }: { section?: 'dependencies' | 'mail' | 'monitoring' | undefined; onLogout: () => void }) {
  useEffect(() => {
    if (section) document.getElementById(section)?.scrollIntoView()
  }, [section])

  return (
    <Standalone
      width="wide"
      title="Koala admin"
      about="Who has an account on this Koala home server, what it depends on, its mail and its health."
      action={<Button onClick={onLogout}><LogOut size={12} /> Sign out</Button>}
    >
      <nav className="flex flex-wrap items-center gap-4 border-b border-[var(--bark-600)] pb-2 text-sm text-slate-400" aria-label="Sections">
        <a href="#/admin" className="hover:text-slate-200">People</a>
        <a href="#/dependencies" className="hover:text-slate-200">Dependencies</a>
        <a href="#/mail" className="hover:text-slate-200">Mail</a>
        <a href="#/monitoring" className="hover:text-slate-200">Health</a>
      </nav>
      <Card>
        <div className="space-y-6">
        <RootMonitoring />
        <People />
        <Invites />
        <ProjectInvites />
        <DependenciesSection />
        <MailSection />
        <UnsentSecurityMail />
        <Notifications reach="Root's own alerts (its processes, its services, its disk and memory, its backups) reach every operator." />
        </div>
      </Card>
    </Standalone>
  )
}
