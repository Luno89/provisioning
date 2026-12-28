import { useEffect, useState } from 'react'
import type { Cluster } from '../../infrastructure'
import { useShellStore } from '../../platform'
import { PageHeader } from '../../../shared/components/PageHeader'
import ReadFailed from '../../../shared/components/ReadFailed'
import { unreadOf } from '../../../shared/lib/unread'
import { useAppCatalogue } from '../api/deployments'
import { tileOf } from '../lib/catalogue'
import { EMPTY_WIZARD_DATA, type WizardData } from '../lib/wizard-defaults'
import { appTypeFields } from '../lib/wizard-seed'
import type { Deployment } from '../types/deployment'
import AppDeployWizard from './AppDeployWizard/index'

export interface AppNewProps {
  appType: string
  clusters: Cluster[]
  deployments: Deployment[]
  onDeploy: (data: WizardData) => void
  onBack: () => void
  onAppType: (appType: string) => void
}

export function AppNew({ appType, clusters, deployments, onDeploy, onBack, onAppType }: AppNewProps) {
  const catalogueRead = useAppCatalogue()
  const unread = unreadOf({ 'app catalogue': catalogueRead })
  const [prepared] = useState(() => useShellStore.getState().appDeploy)
  const closeAppDeploy = useShellStore((s) => s.closeAppDeploy)
  const [form, setForm] = useState({ mount: 0, at: appType, on: appType })

  useEffect(() => closeAppDeploy, [closeAppDeploy])

  if (form.at !== appType) setForm({ mount: form.on === appType ? form.mount : form.mount + 1, at: appType, on: appType })

  const back = { label: 'Choose an app', onBack }
  const catalogue = catalogueRead.data
  if (catalogue === undefined) {
    return (
      <div className="mx-auto w-full max-w-[1100px]">
        <PageHeader title="Add an app" back={back} />
        {unread ? <ReadFailed unread={unread} /> : <p role="status" className="text-sm text-slate-400">Reading the catalogue…</p>}
      </div>
    )
  }
  if (!tileOf(appType, catalogue)) {
    return (
      <div className="mx-auto w-full max-w-[1100px]">
        <PageHeader title="No such app" about={`Koala has no app called ${appType} to add.`} back={back} />
      </div>
    )
  }
  const preset = prepared?.appType === appType
    ? prepared as Partial<WizardData>
    : appTypeFields(EMPTY_WIZARD_DATA, appType, catalogue.find((entry) => entry.id === appType)?.uiDefaults ?? {}, clusters)
  return (
    <AppDeployWizard
      key={form.mount}
      clusters={clusters}
      deployments={deployments}
      preset={preset}
      onClose={onBack}
      onDeploy={onDeploy}
      onAppType={(chosen) => { setForm((now) => ({ ...now, on: chosen })); onAppType(chosen) }}
    />
  )
}
