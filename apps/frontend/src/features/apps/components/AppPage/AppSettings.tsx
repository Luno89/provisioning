import type { Cluster } from '../../../infrastructure'
import { useShellStore } from '../../../platform'
import { Button } from '../../../../shared/components/Button'
import { Card } from '../../../../shared/components/Card'
import { Row, Rows } from '../../../../shared/components/Rows'
import { NO_WEB_UI_APP_TYPES } from '../../lib/app-ui'
import type { Deployment } from '../../types/deployment'
import { AppAccessPanel } from './AppAccessPanel'
import { AppAddress, AppConfig } from './AppConfig'

export function AppSettings({ deployment, deployments, clusters, onSaved }: { deployment: Deployment; deployments: Deployment[]; clusters: Cluster[]; onSaved: () => void }) {
  const setConfirmDestroy = useShellStore((state) => state.setConfirmDestroy)
  const settingUp = deployment.status === 'deploying'
  const exposed = Boolean(deployment.isExposedPublicly || deployment.isExposedLocally)
  return (
    <div className="flex flex-col gap-4">
      <Card><AppConfig deployment={deployment} deployments={deployments} clusters={clusters} onSaved={onSaved} /></Card>
      {!NO_WEB_UI_APP_TYPES.has(deployment.appType || '') && <Card title="Address"><AppAddress deployment={deployment} /></Card>}
      {exposed && <Card title="Who can open it, and access for scripts"><AppAccessPanel deployment={deployment} /></Card>}
      <Card title={settingUp ? 'Stop setting it up' : 'Remove the app'}>
        <Rows label={settingUp ? 'Stop setting it up' : 'Remove the app'}>
          <Row
            title={settingUp ? `Stop setting ${deployment.name} up` : `Remove ${deployment.name}`}
            detail={settingUp ? 'Stops the set-up and takes away what it made so far. Koala asks first.' : 'Takes the app off its machine. Koala asks first.'}
          >
            <Button look="danger" small onClick={() => setConfirmDestroy({ type: 'app', id: deployment.id, name: deployment.name, isAbort: settingUp })}>
              {settingUp ? 'Stop setting it up…' : 'Remove…'}
            </Button>
          </Row>
        </Rows>
      </Card>
    </div>
  )
}
