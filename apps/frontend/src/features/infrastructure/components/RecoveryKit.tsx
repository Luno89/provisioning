import { useState } from 'react'
import { Download, HardDrive, RotateCw } from 'lucide-react'
import { errorMessage } from '../../../api/client'
import { getMe, useShellStore } from '../../platform'
import { ProofField, proofReady, proofSent, type Proof } from '../../accounts'
import type { ServerOrder } from '../api/server-orders'
import { useAskBackupsAgain, useDownloadRecoveryKit } from '../hooks/useServerOrders'

const BACKUPS_TONE: Record<NonNullable<ServerOrder['backups']>['state'], string> = {
  making: 'text-blue-300',
  waiting: 'text-amber-300',
  on: 'text-emerald-300',
  refused: 'text-rose-300',
}

export function ServerOrderBackups({ order }: { order: ServerOrder }) {
  const again = useAskBackupsAgain(order.id)
  if (!order.backups) return null
  return (
    <div className="space-y-1">
      <p className={`flex items-start gap-1.5 text-[12px] ${BACKUPS_TONE[order.backups.state]}`} data-testid="server-order-backups">
        <HardDrive size={13} className="mt-0.5 shrink-0" /> {order.backups.said}
      </p>
      {order.backups.state === 'waiting' && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={again.isPending}
            onClick={() => again.mutate()}
            className="inline-flex items-center gap-1 rounded-md border border-amber-700/60 px-2.5 py-1 text-[11px] text-amber-200 hover:bg-amber-950/40 disabled:opacity-50"
          >
            <RotateCw size={11} /> Try the backups again
          </button>
          {again.isError && <span role="alert" className="text-[11px] text-rose-300">{errorMessage(again.error)}</span>}
        </div>
      )}
    </div>
  )
}

export function RecoveryKit({ order }: { order: ServerOrder }) {
  const confirmWith = useShellStore((s) => s.user?.confirmWith)
  const confirmedUntil = useShellStore((s) => s.user?.confirmedUntil)
  const setUser = useShellStore((s) => s.setUser)
  const [proof, setProof] = useState<Proof>({})
  const askedAgain = () => { void getMe().then((me) => { if (me) setUser(me) }) }
  const download = useDownloadRecoveryKit(order.id)
  if (order.recoveryKit === 'none') return null
  if (order.recoveryKit === 'refused') {
    return <p className="text-[12px] text-rose-300" data-testid="recovery-kit">No recovery kit: {order.recoveryKitSaid}</p>
  }
  const downloaded = order.recoveryKit === 'downloaded'
  return (
    <div className={`space-y-2 rounded-md border p-3 ${downloaded ? 'border-[var(--bark-700)]' : 'border-amber-700/60 bg-amber-950/20'}`} data-testid="recovery-kit">
      <div className={`text-[12px] font-semibold ${downloaded ? 'text-slate-200' : 'text-amber-200'}`}>
        {downloaded ? `Recovery kit downloaded at ${order.recoveryKitDownloadedAt ?? ''}` : 'Recovery kit not downloaded'}
      </div>
      <p className="text-[11px] text-slate-400">
        The kit holds root's keys and its backup password. Without it, a lost server's backups cannot be read and its sealed data cannot be opened.
        Keep it somewhere apart from the server; restore.sh takes it with --kit. It was made at {order.recoveryKitMadeAt ?? ''}.
      </p>
      <ProofField confirmWith={confirmWith} value={proof} onChange={setProof} />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={!proofReady(confirmWith, proof, confirmedUntil !== undefined) || download.isPending}
          onClick={() => download.mutate(proofSent(confirmWith, proof), { onSuccess: () => setProof({}), ...(confirmWith === 'root-sign-in' ? { onSettled: askedAgain } : {}) })}
          className="inline-flex items-center gap-1 rounded-md bg-amber-600 px-3 py-1 text-[12px] font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
        >
          <Download size={11} /> Download the recovery kit
        </button>
        {download.isError && <span role="alert" className="text-[11px] text-rose-300">{errorMessage(download.error)}</span>}
      </div>
    </div>
  )
}
