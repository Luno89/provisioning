import { DefaultModelPicker } from './DefaultModelPicker'
import { DownloadedOnMachines, OnYourMachines } from './LocalModels'
import { ModelProviders } from './ModelProviders'
import { RunModel } from './RunModel'

export default function ModelsView() {
  return (
    <div className="max-w-4xl space-y-8">
      <p className="max-w-2xl text-sm text-slate-400">
        The models your agents can run on: what is running on your own machines, and any provider you connect below.
      </p>

      <section className="rounded-md border border-[var(--bark-700)] bg-[var(--bark-900)]/40 p-4">
        <DefaultModelPicker />
      </section>

      <RunModel />

      <OnYourMachines />

      <DownloadedOnMachines />

      <ModelProviders />
    </div>
  )
}
