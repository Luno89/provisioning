import { render, screen } from '@testing-library/react'
import { ReactFlowProvider, type Node, type NodeProps } from '@xyflow/react'
import { describe, expect, it } from 'vitest'
import { builtInCatalogue, type Procedure } from '@koala/agent-engine/procedure'
import { toCanvas, type StepNodeData } from '../../lib/procedure-canvas'
import StepNode from './StepNode'

const procedure: Procedure = {
  schema: 2, id: 'ends', version: '1', name: 'Ends', describe: 'Ends', budget: {}, start: 'done', wires: [], flow: [], groups: [],
  nodes: [{ id: 'done', kind: 'finish', settings: {}, position: { x: 0, y: 0 } }],
}

const lineOf = (withheld: boolean) => {
  const [node] = toCanvas(procedure, [], [], { catalogue: builtInCatalogue(), withheld }, {}).nodes
  render(<ReactFlowProvider><StepNode {...({ id: node!.id, data: node!.data, selected: false } as unknown as NodeProps<Node<StepNodeData, 'step'>>)} /></ReactFlowProvider>)
  return screen.getByText('done').parentElement!.textContent
}

describe('a step on the canvas', () => {
  it('says in a line what its settings make it do', () => {
    expect(lineOf(false)).toBe('done · finishes ok')
  })

  it('says nothing of settings that were kept from the reader, rather than what having none would mean', () => {
    expect(lineOf(true)).toBe('done')
  })
})
