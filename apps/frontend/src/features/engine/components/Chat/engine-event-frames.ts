import type { EngineEvent } from '../../api/engine'
import type { UnifiedFrame } from '../../lib/chat-unified-reducer.js'

export type EngineFrameOutcome =
  | { kind: 'frame'; frame: UnifiedFrame }
  | { kind: 'ended'; outcome: string; reason?: string }
  | { kind: 'idle' }

export function engineEventToFrame(event: EngineEvent): EngineFrameOutcome {
  switch (event.type) {
    case 'content':
      return { kind: 'frame', frame: { type: 'content', delta: event.delta } }
    case 'thinking':
      return { kind: 'frame', frame: { type: 'thinking', delta: event.delta } }
    case 'tool.called':
      return {
        kind: 'frame',
        frame: { type: 'toolAnnounce', payload: { id: event.callId, name: event.name, args: event.args } },
      }
    case 'tool.result':
      return {
        kind: 'frame',
        frame: { type: 'toolResult', payload: { id: event.callId, ok: event.ok, digest: event.digest, ...(event.artifacts?.length ? { artifacts: event.artifacts } : {}), ...(event.child ? { child: event.child } : {}) } },
      }
    case 'usage':
      return { kind: 'frame', frame: { type: 'usage', payload: event.usage } }
    case 'interrupted':
      return { kind: 'ended', outcome: 'interrupted', ...(event.reason !== undefined ? { reason: event.reason } : {}) }
    case 'run.finished':
      return { kind: 'ended', outcome: event.outcome, ...(event.reason !== undefined ? { reason: event.reason } : {}) }
    default:
      return { kind: 'idle' }
  }
}
export function childEventToFrame(event: EngineEvent, path: readonly string[]): EngineFrameOutcome {
  const mapped = engineEventToFrame(event)
  if (mapped.kind === 'idle') return mapped
  if (mapped.kind === 'ended') {
    return { kind: 'frame', frame: { type: 'childFinished', payload: { path: [...path], outcome: mapped.outcome, ...(mapped.reason !== undefined ? { reason: mapped.reason } : {}) } } }
  }
  return { kind: 'frame', frame: { type: 'childFrame', payload: { path: [...path], frame: mapped.frame } } }
}
