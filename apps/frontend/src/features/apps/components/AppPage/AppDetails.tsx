import { AnsiText } from '../../../../shared/components/AnsiText'
import { Card } from '../../../../shared/components/Card'
import ReadFailed from '../../../../shared/components/ReadFailed'
import { Row, Rows } from '../../../../shared/components/Rows'
import { nothingRead, unreadOf } from '../../../../shared/lib/unread'
import { useHelmStatus } from '../../api/deployments'
import type { Deployment } from '../../types/deployment'

export function AppDetails({ deployment }: { deployment: Deployment }) {
  const read = useHelmStatus(deployment.id, true)
  const unread = unreadOf({ release: read })
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-slate-400">For when something deeper is wrong. Most people never open this.</p>
      <Card title="What it is">
        <Rows label="What it is">
          <Row title="State, as Koala records it" detail={deployment.status} />
          <Row title="App type" detail={deployment.appType || 'odoo'} />
          <Row title="Installed with" detail={deployment.strategy || 'helm'} />
          <Row title="VPN routing" detail={deployment.vpnEnabled ? `Active (${deployment.vpnProtocol})` : 'Disabled'} />
        </Rows>
      </Card>
      <Card title="How it was installed">
        <div className="max-h-[60vh] min-h-[160px] overflow-auto whitespace-pre-wrap rounded-lg bg-slate-950 p-4 font-mono text-[11px] leading-relaxed text-blue-100/90">
          {unread && <ReadFailed unread={unread} />}
          {nothingRead(unread) ? null : <AnsiText text={read.data?.content || 'Fetching Helm...'} />}
        </div>
      </Card>
    </div>
  )
}
