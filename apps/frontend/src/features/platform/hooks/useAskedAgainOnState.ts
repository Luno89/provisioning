import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { DEPENDENCY_CHANGED, type DependencyChanged } from '@koala/engine-core/socket-again'
import { askAgainWhen } from '../lib/query-client'
import { heardChange } from '../lib/heard-change'
import { onReconnected, useSocketEvent } from '../stores/socket'

export function useAskedAgainOnState(): void {
  const client = useQueryClient()
  useSocketEvent<DependencyChanged>(DEPENDENCY_CHANGED, (changed) => { void askAgainWhen(client, changed) })
  useEffect(() => onReconnected(() => { void heardChange(client) }), [client])
}
