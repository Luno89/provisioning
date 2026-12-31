import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, Globe, KeyRound, Loader2, Lock, Plus, RotateCw, ShieldCheck, Trash2, X } from 'lucide-react'
import { errorMessage } from '../../../../api/client'
import { useCopy, type CopyState } from '../../../../shared/lib/use-copy'
import { unreadOf } from '../../../../shared/lib/unread'
import ReadFailed from '../../../../shared/components/ReadFailed'
import {
  createAppOAuthClient,
  deploymentKeys,
  revokeAppOAuthClient,
  setPublicAccess,
  setSignInUpAgain,
  useAppOAuthClients,
  type CreatedAppOAuthClient,
  type PublicAccess,
} from '../../api/deployments'
import type { Deployment } from '../../types/deployment'

const COPY_TITLE: Record<CopyState, string> = { idle: 'Copy', copied: 'Copied', failed: 'Could not copy' }

function CopyMark({ state }: { state: CopyState }) {
  if (state === 'copied') return <Check size={12} className="text-emerald-400" />
  if (state === 'failed') return <X size={12} className="text-rose-400" />
  return <Copy size={12} />
}

interface AppAccessPanelProps {
  deployment: Deployment
}

export function AppAccessPanel({ deployment }: AppAccessPanelProps) {
  const queryClient = useQueryClient()
  const [clientName, setClientName] = useState('')
  const [createdClient, setCreatedClient] = useState<CreatedAppOAuthClient | null>(null)
  const idCopy = useCopy()
  const secretCopy = useCopy()
  const [problem, setProblem] = useState<string | null>(null)

  const access: PublicAccess = deployment.publicAccess === 'public' ? 'public' : 'private'
  const isExposed = Boolean(deployment.isExposedPublicly || deployment.isExposedLocally)
  const oauthQuery = useAppOAuthClients(deployment.id, isExposed)

  const updateAccess = useMutation({
    mutationFn: (next: PublicAccess) => setPublicAccess(deployment.id, next),
    onSuccess: () => {
      setProblem(null)
      void queryClient.invalidateQueries({ queryKey: deploymentKeys.list() })
    },
    onError: (err: unknown) => {
      setProblem(`Could not change who reaches this app: ${errorMessage(err)}`)
    },
  })

  const createClient = useMutation({
    mutationFn: (name: string) => createAppOAuthClient(deployment.id, name),
    onSuccess: (created) => {
      setProblem(null)
      setClientName('')
      setCreatedClient(created)
      void queryClient.invalidateQueries({ queryKey: deploymentKeys.oauthClients(deployment.id) })
    },
    onError: (err: unknown) => {
      setProblem(`Could not create the OAuth client: ${errorMessage(err)}`)
    },
  })

  const revokeClient = useMutation({
    mutationFn: (clientId: string) => revokeAppOAuthClient(deployment.id, clientId),
    onSuccess: (_res, clientId) => {
      setProblem(null)
      if (createdClient?.clientId === clientId) setCreatedClient(null)
      void queryClient.invalidateQueries({ queryKey: deploymentKeys.oauthClients(deployment.id) })
    },
    onError: (err: unknown) => {
      setProblem(`Could not revoke the OAuth client: ${errorMessage(err)}`)
    },
  })

  const signInAgain = useMutation({
    mutationFn: () => setSignInUpAgain(deployment.id),
    onSuccess: () => {
      setProblem(null)
      void queryClient.invalidateQueries({ queryKey: deploymentKeys.list() })
    },
    onError: (err: unknown) => {
      setProblem(`Could not set sign-in up again: ${errorMessage(err)}`)
    },
  })

  if (!isExposed) return null

  const sso = oauthQuery.data?.sso
  const clients = oauthQuery.data?.clients ?? []
  const supported = oauthQuery.data?.supported === true
  const automatic = sso?.automatic === true
  const oauthUnread = unreadOf({ 'sign-in and API clients': oauthQuery })

  return (
    <div className="pt-4 border-t border-slate-800/80 flex flex-col gap-5">
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <div className="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-1">
              Access Control
            </div>
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-200">
              {access === 'private' ? (
                <>
                  <Lock size={15} className="text-emerald-400" />
                  <span>Private — Koala sign-in required</span>
                </>
              ) : (
                <>
                  <Globe size={15} className="text-amber-400" />
                  <span>Public — anyone on the internet</span>
                </>
              )}
            </div>
          </div>

          <div className="inline-flex rounded-xl bg-slate-950 border border-slate-800 p-1">
            <button
              type="button"
              disabled={updateAccess.isPending || access === 'private'}
              onClick={() => updateAccess.mutate('private')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:cursor-default ${
                access === 'private'
                  ? 'bg-emerald-600/20 text-emerald-300 border border-emerald-500/30'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Lock size={12} /> Private
            </button>
            <button
              type="button"
              disabled={updateAccess.isPending || access === 'public'}
              onClick={() => updateAccess.mutate('public')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:cursor-default ${
                access === 'public'
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Globe size={12} /> Public
            </button>
          </div>
        </div>

        {access === 'public' ? (
          <p className="text-xs text-amber-300/90 bg-amber-500/10 border border-amber-500/20 rounded-xl px-3.5 py-2.5 leading-relaxed">
            Anyone on the internet can reach this URL without signing in to Koala. Koala strips identity headers and disables single sign-on while public.
          </p>
        ) : sso ? (
          <div className="flex items-start gap-2.5 text-xs text-slate-300 bg-slate-950/70 border border-slate-800 rounded-xl px-3.5 py-2.5 leading-relaxed">
            <ShieldCheck size={15} className="text-blue-400 shrink-0 mt-0.5" />
            <div>
              <div className="font-semibold text-slate-200">{sso.label}</div>
              <div className="text-slate-400">{sso.description}</div>
              {deployment.signInStatus === 'running' && (
                <div className="text-blue-300 mt-1 flex items-center gap-1.5">
                  <Loader2 size={12} className="animate-spin" />
                  <span>Koala is setting sign-in up in this app.</span>
                </div>
              )}
              {deployment.signInStatus === 'applied' && (
                <div className="text-emerald-400 mt-1">Sign-in is set up.</div>
              )}
              {deployment.accountsUndone && (
                <div className="text-amber-300 mt-1">People's accounts in this app are not up to date: {deployment.accountsUndone}</div>
              )}
              {deployment.signInStatus === 'failed' && (
                <div className="mt-1 flex flex-col items-start gap-2">
                  {deployment.signInReason !== deployment.accountsUndone && (
                    <div className="text-red-400">Sign-in setup failed: {deployment.signInReason}</div>
                  )}
                  {automatic && (
                    <button
                      type="button"
                      disabled={signInAgain.isPending}
                      onClick={() => signInAgain.mutate()}
                      className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-bold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                    >
                      {signInAgain.isPending ? <Loader2 size={12} className="animate-spin" /> : <RotateCw size={12} />}
                      Set it up again
                    </button>
                  )}
                </div>
              )}
              {deployment.signInStatus === 'waiting' && (
                <div className="text-amber-300 mt-1">Sign-in waits: {deployment.signInReason}</div>
              )}
            </div>
          </div>
        ) : oauthUnread ? <ReadFailed unread={oauthUnread} /> : null}

        {problem && (
          <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-xl px-3 py-2">
            {problem}
          </p>
        )}
      </div>

      {access === 'private' && supported && (
        <div className="pt-4 border-t border-slate-800/80 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[10px] font-black text-slate-500 uppercase tracking-widest">
              <KeyRound size={12} className="text-blue-400" />
              <span className="normal-case tracking-normal">API access for scripts</span>
            </div>
            {oauthQuery.data?.resource && (
              <span className="text-[10px] font-mono text-slate-500 truncate max-w-xs" title={oauthQuery.data.resource}>
                aud: {oauthQuery.data.resource}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            An OAuth client gives scripts, webhooks and other API callers short-lived Bearer tokens scoped to this app. They do not sign people in.
          </p>

          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              const trimmed = clientName.trim()
              if (!trimmed || createClient.isPending) return
              createClient.mutate(trimmed)
            }}
          >
            <input
              type="text"
              placeholder="Client name (e.g. CI webhook, Zapier)"
              value={clientName}
              onChange={(e) => setClientName(e.target.value)}
              maxLength={80}
              className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-blue-500/50"
            />
            <button
              type="submit"
              disabled={!clientName.trim() || createClient.isPending}
              className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {createClient.isPending ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
              Create Client
            </button>
          </form>

          {createdClient && (
            <div className="p-4 rounded-xl bg-emerald-950/30 border border-emerald-500/30 flex flex-col gap-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-bold text-emerald-300">Save this client secret now — it will not be shown again</span>
                <button
                  type="button"
                  onClick={() => setCreatedClient(null)}
                  className="text-[11px] text-slate-400 hover:text-white cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
              <div className="grid grid-cols-1 gap-1.5 font-mono text-[11px]">
                <div className="flex items-center justify-between gap-2 bg-slate-950/80 px-2.5 py-1.5 rounded-lg">
                  <span className="text-slate-400">client_id: <span className="text-slate-100">{createdClient.clientId}</span></span>
                  <button type="button" onClick={() => idCopy.copy(createdClient.clientId)} className="text-slate-400 hover:text-white cursor-pointer" aria-label="Copy client ID" title={COPY_TITLE[idCopy.state]}>
                    <CopyMark state={idCopy.state} />
                  </button>
                </div>
                <div className="flex items-center justify-between gap-2 bg-slate-950/80 px-2.5 py-1.5 rounded-lg">
                  <span className="text-slate-400 break-all">client_secret: <span className="text-emerald-300">{createdClient.clientSecret}</span></span>
                  <button type="button" onClick={() => secretCopy.copy(createdClient.clientSecret)} className="text-slate-400 hover:text-white cursor-pointer" aria-label="Copy client secret" title={COPY_TITLE[secretCopy.state]}>
                    <CopyMark state={secretCopy.state} />
                  </button>
                </div>
                <div className="bg-slate-950/80 px-2.5 py-1.5 rounded-lg text-slate-400 break-all">
                  token_endpoint: <span className="text-slate-200">{createdClient.tokenEndpoint}</span>
                </div>
                <div className="bg-slate-950/80 px-2.5 py-1.5 rounded-lg text-slate-400 break-all">
                  resource: <span className="text-slate-200">{createdClient.resource}</span>
                </div>
              </div>
              <pre className="bg-slate-950 px-3 py-2 rounded-lg text-[10px] text-blue-200 overflow-x-auto font-mono">{`curl -s -X POST "${createdClient.tokenEndpoint}" \\
  -u "${createdClient.clientId}:${createdClient.clientSecret}" \\
  -d "grant_type=client_credentials&scope=koala:app&resource=${createdClient.resource}"`}</pre>
            </div>
          )}

          {clients.length > 0 && (
            <div className="flex flex-col gap-1.5">
              {clients.map((client) => (
                <div key={client.clientId} className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-slate-950/70 border border-slate-800 text-xs">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-200 truncate">{client.name}</div>
                    <div className="text-[11px] font-mono text-slate-500 truncate">{client.clientId}</div>
                  </div>
                  <button
                    type="button"
                    disabled={revokeClient.isPending && revokeClient.variables === client.clientId}
                    onClick={() => revokeClient.mutate(client.clientId)}
                    className="px-2.5 py-1.5 rounded-lg text-red-400 hover:text-red-300 hover:bg-red-500/10 border border-red-500/20 text-[11px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 size={12} /> Revoke
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
