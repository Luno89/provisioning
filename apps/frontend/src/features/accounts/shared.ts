import { addPushDevice, getNotifications, getPush, notificationKeys, pushKeys, removePushDevice, sendTestEmail, sendTestPush, setEmailChoice, type EmailChoice, type NotificationView } from '../monitoring'
import { abilitiesOf, pushSupport, subscribeThisDevice, thisDeviceEndpoint, unsubscribeThisDevice } from './lib/this-device'
import { useRef } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { accountKeys, changePassword, endCliSignIn, endOtherSessions, getApiClientsRevoked, getSecurityEvents, listSessions, forgotPassword, getMyRemovalProgress, getPersonRemoval, getProjectInviteLimits, getRemovalPreview, listInvites, listPeople, mintInvite, removeMyAccount, removePerson, resendPasswordReset, resetPassword, saveTwoFactor, sendConfirmCode, setOwnInviteAccounts, setProjectInviteLimits } from './api'
import type { Proof, RemovalStarted, TwoFactorChange, TwoFactorSaved } from './types'
import { getInstanceAddresses, instanceAddressKeys, setNestedAddresses } from '../instances'
import { deploymentKeys } from '../apps'
import { SIGN_INS_CHANGED } from '@koala/engine-core/socket-again'
import { accountPagePlace, accountRemovalPlace, heardChange, useSigningOut, useSocketEvent } from '../platform'

export { confirmMatches, koalaAwayText, koalaProblemText, refusalBlockers, removalText } from './lib/removal-text'
export { apiClientsText } from './lib/api-clients'
export { newPasswordProblem, proofAsked, proofReady, proofSent, sendsCode } from './lib/proof'

export const dangerPanel = 'pt-6 border-t border-slate-700'
export const dangerButton = 'text-xs font-bold px-3 py-2 rounded-xl bg-red-700 hover:bg-red-600 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed'
export const quietButton = 'text-xs font-bold px-3 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 transition-colors cursor-pointer'
export const emailField = 'w-full bg-slate-900/60 border border-slate-700 rounded-xl px-3 py-2 text-sm text-white'

export function useRemovalPreview(enabled: boolean) {
  return useQuery({ queryKey: accountKeys.removal(), queryFn: getRemovalPreview, enabled })
}

export function useRemoveMyAccount(onRemoved: (started: RemovalStarted) => void) {
  const signOut = useSigningOut()
  return useMutation({ mutationFn: ({ confirm, proof }: { confirm: string; proof: Proof }) => signOut(() => removeMyAccount(confirm, proof)), onSuccess: onRemoved })
}

export function useMyRemovalProgress(progress: string) {
  const renewed = useRef(progress)
  return useQuery({
    queryKey: accountKeys.myRemovalProgress(progress),
    queryFn: async () => {
      const answer = await getMyRemovalProgress(renewed.current)
      if ('progress' in answer) renewed.current = answer.progress
      return answer
    },
    refetchInterval: (query) => (query.state.data && 'removed' in query.state.data ? false : 3_000),
    refetchIntervalInBackground: true,
  })
}

export function useForgotPassword() {
  return useMutation({ mutationFn: (email: string) => forgotPassword(email) })
}

export function useResendPasswordReset() {
  return useMutation({ mutationFn: (id: string) => resendPasswordReset(id) })
}

export function useResetPassword() {
  return useMutation({ mutationFn: (body: { id: string; code: string; password: string }) => resetPassword(body) })
}

export function useChangePassword(onChanged: () => void) {
  return useMutation({ mutationFn: (body: { password: string; current?: string; code?: string }) => changePassword(body), onSuccess: onChanged })
}

export function useSendConfirmCode() {
  return useMutation({ mutationFn: sendConfirmCode })
}

export function useSaveTwoFactor(onSaved: (saved: TwoFactorSaved) => void) {
  return useMutation({ mutationFn: ({ change, proof }: { change: TwoFactorChange; proof: Proof }) => saveTwoFactor(change, proof), onSuccess: onSaved })
}

export function useAccountRemovalPlace(enabled: boolean) {
  return useQuery({ queryKey: ['auth', 'account-removal'], queryFn: accountRemovalPlace, enabled, staleTime: Infinity })
}

export function useAccountPagePlace(enabled: boolean) {
  return useQuery({ queryKey: ['auth', 'account-page'], queryFn: accountPagePlace, enabled, staleTime: Infinity })
}

export function useEndCliSignIn() {
  const client = useQueryClient()
  return useMutation({ mutationFn: (id: string) => endCliSignIn(id), onSuccess: () => heardChange(client, { queryKey: accountKeys.security() }) })
}

export function useSecurityEvents(enabled: boolean) {
  const client = useQueryClient()
  useSocketEvent(SIGN_INS_CHANGED, () => heardChange(client, { queryKey: accountKeys.security() }))
  return useInfiniteQuery({
    queryKey: accountKeys.security(),
    queryFn: ({ pageParam }) => getSecurityEvents(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.older,
    enabled,
  })
}

export function usePeople() {
  return useQuery({
    queryKey: accountKeys.people(),
    queryFn: listPeople,
    refetchInterval: (query) => (query.state.data?.some((person) => person.removal && person.removal.state.state === 'running') ? 3_000 : false),
  })
}

export function useInvites() {
  return useQuery({ queryKey: accountKeys.invites(), queryFn: listInvites })
}

export function useMintInvite() {
  const client = useQueryClient()
  return useMutation({ mutationFn: mintInvite, onSuccess: () => { void client.invalidateQueries({ queryKey: accountKeys.invites() }) } })
}

export function useProjectInviteLimits() {
  return useQuery({ queryKey: accountKeys.projectInvites(), queryFn: getProjectInviteLimits })
}

export function useSetProjectInviteLimits() {
  const client = useQueryClient()
  return useMutation({ mutationFn: (limits: { accounts?: number; perHour?: number }) => setProjectInviteLimits(limits), onSuccess: () => { void client.invalidateQueries({ queryKey: accountKeys.projectInvites() }) } })
}

export function useSetOwnInviteAccounts() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, accounts }: { id: string; accounts: number | null }) => setOwnInviteAccounts(id, accounts),
    onSuccess: () => { void client.invalidateQueries({ queryKey: accountKeys.projectInvites() }) },
  })
}

export function usePersonRemoval(id: string, enabled: boolean) {
  return useQuery({ queryKey: accountKeys.personRemoval(id), queryFn: () => getPersonRemoval(id), enabled })
}

export function useRemovePerson() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, confirm }: { id: string; confirm: string }) => removePerson(id, confirm),
    onSettled: () => { void client.invalidateQueries({ queryKey: accountKeys.people() }) },
  })
}

export function useInstanceAddresses() {
  return useQuery({
    queryKey: instanceAddressKeys.mine(),
    queryFn: getInstanceAddresses,
    refetchInterval: (query) => (query.state.data?.nested && query.state.data.state === 'issuing' ? 5000 : false),
  })
}

export function useSetNestedAddresses() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (nested: boolean) => setNestedAddresses(nested),
    onSuccess: (view) => {
      client.setQueryData(instanceAddressKeys.mine(), view)
      void client.invalidateQueries({ queryKey: deploymentKeys.all })
    },
  })
}

export function useNotifications() {
  return useQuery({ queryKey: notificationKeys.mine(), queryFn: getNotifications })
}

export function useSetEmailChoice() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (email: EmailChoice) => setEmailChoice(email),
    onSuccess: (view) => { client.setQueryData(notificationKeys.mine(), (old: NotificationView | undefined) => ({ ...old, ...view })) },
  })
}

export function useSendTestEmail() {
  return useMutation({ mutationFn: () => sendTestEmail() })
}

export const thisDeviceSupport = () => pushSupport(abilitiesOf())

export function usePushDevices() {
  return useQuery({ queryKey: pushKeys.mine(), queryFn: getPush })
}

export function useThisDeviceEndpoint() {
  return useQuery({ queryKey: [...pushKeys.mine(), 'this-device'], queryFn: async () => (await thisDeviceEndpoint()) ?? null })
}

export function useNotifyThisDevice() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async (publicKey: string) => addPushDevice(await subscribeThisDevice(publicKey)),
    onSuccess: (view) => {
      client.setQueryData(pushKeys.mine(), view)
      void client.invalidateQueries({ queryKey: [...pushKeys.mine(), 'this-device'] })
    },
  })
}

export function useForgetPushDevice() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, thisDevice }: { id: string; thisDevice: boolean }) => {
      if (thisDevice) await unsubscribeThisDevice()
      return removePushDevice(id)
    },
    onSuccess: (view) => {
      client.setQueryData(pushKeys.mine(), view)
      void client.invalidateQueries({ queryKey: [...pushKeys.mine(), 'this-device'] })
    },
  })
}

export function useSendTestPush() {
  return useMutation({ mutationFn: () => sendTestPush() })
}

export function useSessions() {
  return useQuery({ queryKey: accountKeys.sessions(), queryFn: listSessions })
}

export function useApiClientsRevoked() {
  return useQuery({ queryKey: accountKeys.apiClients(), queryFn: getApiClientsRevoked, gcTime: 0 })
}

export function useEndOtherSessions(onEnded: (result: { revokedApiClients: number }) => void) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: endOtherSessions,
    onSuccess: (result) => {
      void client.invalidateQueries({ queryKey: accountKeys.sessions() })
      onEnded(result)
    },
  })
}
