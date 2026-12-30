import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { errorMessage } from '../../../api/client'
import { Button, ButtonLink } from '../../../shared/components/Button'
import { Card } from '../../../shared/components/Card'
import { PageHeader } from '../../../shared/components/PageHeader'
import ReadFailed from '../../../shared/components/ReadFailed'
import { Row, Rows } from '../../../shared/components/Rows'
import { unreadOf } from '../../../shared/lib/unread'
import { useCopy, type CopyState } from '../../../shared/lib/use-copy'
import { createMachineJoinCode, listLocalAgentDevices, localAgentKeys, type LocalAgentDevice, type MachineJoinCode } from '../api'
import { MACHINES_POLL_MS } from '../hooks/useMachines'
import { machineHash } from '../lib/machine-address'

const COPY_SAID: Record<CopyState, string> = { idle: 'Copy the command', copied: 'Copied', failed: 'Could not copy' }

interface Made { code: MachineJoinCode; before: readonly string[] | undefined }

export function MachineAdd({ onBack }: { onBack: () => void }) {
  const [made, setMade] = useState<Made>()
  const copy = useCopy()
  const devices = useQuery<LocalAgentDevice[]>({ queryKey: localAgentKeys.list(), queryFn: listLocalAgentDevices, refetchInterval: MACHINES_POLL_MS })
  const unread = unreadOf({ machines: devices })
  const make = useMutation({
    mutationFn: createMachineJoinCode,
    onSuccess: (code) => { setMade({ code, before: devices.data?.map((device) => device.id) }); copy.reset() },
  })
  const before = made?.before
  const added = before ? (devices.data ?? []).filter((device) => !before.includes(device.id)) : []

  return (
    <div className="mx-auto w-full max-w-[760px]">
      <PageHeader
        title="Add a machine"
        about="Run one command on the computer you want to add, as yourself. It needs Node.js 20 or newer. It asks which folder Koala may work in, asks before installing anything, installs the machine agent and starts it, and looks for the coding agents you have."
        back={{ label: 'Machines', onBack }}
      />
      {unread && <ReadFailed unread={unread} className="mb-4" />}
      <Card>
        {!made && (
          <Button look="primary" onClick={() => make.mutate()} disabled={make.isPending || devices.isPending}>{make.isPending ? 'Making the command…' : 'Make the command'}</Button>
        )}
        {make.isError && <p role="alert" className="mt-3 text-xs text-rose-300">{errorMessage(make.error) || 'Could not make the command.'}</p>}
        {made && (
          <>
            <code className="block select-all break-all rounded-md border border-[var(--bark-700)] bg-[var(--bark-900)] p-3 font-mono text-xs leading-relaxed text-emerald-200">{made.code.command}</code>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <Button look="primary" onClick={() => copy.copy(made.code.command)}>{COPY_SAID[copy.state]}</Button>
              <span className="text-xs text-amber-300">It works once, until {new Date(made.code.expiresAt).toLocaleTimeString()}. Don't paste it anywhere public.</span>
            </div>
            <div className="mt-4">
              <Rows label="Adding the machine">
                <Row title="Command made" detail="Good for one machine." />
                {added.length === 0 && <Row title="Waiting for the machine to run it" detail="This page says when a machine that is not among yours joins. One you add again keeps its place under Machines." />}
                {added.map((device) => (
                  <Row key={device.id} title={`${device.name} was added`} detail="It is looking for its GPUs and coding agents.">
                    <ButtonLink small href={machineHash(device.id)} label={`Open ${device.name}`}>Open</ButtonLink>
                  </Row>
                ))}
              </Rows>
            </div>
          </>
        )}
      </Card>
    </div>
  )
}
