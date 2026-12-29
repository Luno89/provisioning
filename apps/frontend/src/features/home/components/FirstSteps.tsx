import { ButtonLink } from '../../../shared/components/Button'
import { Card } from '../../../shared/components/Card'
import ReadFailed from '../../../shared/components/ReadFailed'
import { Row, Rows } from '../../../shared/components/Rows'
import type { Unread } from '../../../shared/lib/unread'
import { newAppHash } from '../../apps'
import { openRouterConnectUrl } from '../../infrastructure'
import { addMachineHash, machinesHash, type LocalAgentDevice } from '../../machines'
import { formatHash, modelsHash, settingsHash } from '../../platform'

export interface FirstStepsProps {
  machines: readonly LocalAgentDevice[] | undefined
  machinesUnread: Unread | undefined
  modelsThere: boolean
  modelsUnread: Unread | undefined
}

export function FirstSteps({ machines, machinesUnread, modelsThere, modelsUnread }: FirstStepsProps) {
  return (
    <Card>
      <Rows label="First steps">
        {machines === undefined
          ? <li>{machinesUnread && <ReadFailed unread={machinesUnread} className="py-[11px]" />}</li>
          : machines.length > 0
            ? (
              <Row title="Your machine is added" detail={machines.map((machine) => machine.name).join(', ')}>
                <ButtonLink small href={machinesHash()}>See it</ButtonLink>
              </Row>
            )
            : (
              <Row title="Add your machine" detail="One command joins it to your Koala. Your apps and models run on it, and nothing leaves it.">
                <ButtonLink small look="primary" href={addMachineHash()}>Add my machine</ButtonLink>
              </Row>
            )}
        <Row
          title="Give Koala a model to think with"
          detail={(
            modelsUnread
              ? <ReadFailed unread={modelsUnread} />
              : modelsThere
                ? 'You have models Koala can use. Pick the one it and its agents think with; you can change it any time on Models.'
                : 'Run one on your machine (nothing leaves it), connect OpenRouter, or use a subscription you already have, like Claude Code.'
          )}
        >
          <ButtonLink small look="primary" href={modelsHash()}>Choose a model</ButtonLink>
          {!modelsThere && !modelsUnread && <ButtonLink small href={openRouterConnectUrl()}>Connect OpenRouter</ButtonLink>}
          {!modelsThere && !modelsUnread && <ButtonLink small href={settingsHash('connections')}>Paste a key</ButtonLink>}
        </Row>
        <Row title="Say hello, or put an app on your machine" detail="Ask Koala anything, or pick from the catalogue: photos, audiobooks, an ERP, a model server.">
          <ButtonLink small href={formatHash('chat')}>Open chat</ButtonLink>
          <ButtonLink small href={newAppHash()}>Browse apps</ButtonLink>
        </Row>
      </Rows>
    </Card>
  )
}
