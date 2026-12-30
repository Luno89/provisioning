interface Cluster {
  id: string
  name: string
}

const label = 'mb-1 block text-xs font-semibold text-slate-300'
const input = 'w-full rounded-md border border-[var(--bark-600)] bg-[var(--bark-900)] px-3 py-2 text-sm text-slate-100 focus:border-[var(--leaf)] focus:outline-none'
const check = 'flex cursor-pointer items-center gap-2.5 text-sm text-slate-300'

export function ExistingSource({ clusters }: { clusters: Cluster[] }) {
  return (
    <div className="space-y-4" data-testid="existing-source">
      <div>
        <label className={label} htmlFor="new-project-repo">Gitea repository name</label>
        <input id="new-project-repo" name="giteaRepo" required className={`${input} font-mono`} placeholder="e.g. internal-dashboard" />
      </div>
      <label className={check}>
        <input type="checkbox" name="createRepo" defaultChecked />
        <span>Initialize new empty repository on Gitea</span>
      </label>
      <div>
        <label className={label} htmlFor="new-project-cluster">Target cluster</label>
        <select id="new-project-cluster" name="targetClusterId" className={input}>
          <option value="">My own cluster (this machine)</option>
          {clusters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>
      <label className={check}>
        <input type="checkbox" name="autoDeployOnBuild" defaultChecked />
        <span>Auto-deploy image on every successful push</span>
      </label>
    </div>
  )
}
