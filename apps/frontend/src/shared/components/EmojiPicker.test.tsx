import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import EmojiPicker from './EmojiPicker'
import { EMOJI } from '../lib/emoji'

describe('the emoji picker', () => {
  it('offers its emoji under named groups, each a button named by its emoji, and none twice', () => {
    render(<EmojiPicker label="Pick an emoji" onPick={vi.fn()} />)
    const picker = within(screen.getByRole('group', { name: 'Pick an emoji' }))
    expect(EMOJI.map((group) => group.name)).toEqual(['Reactions', 'Faces', 'Work', 'Things'])
    for (const group of EMOJI) expect(picker.getByText(group.name)).toBeInTheDocument()
    const all = EMOJI.flatMap((group) => group.emoji)
    expect(new Set(all).size).toBe(all.length)
    expect(picker.getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual(all)
  })

  it('hands the emoji that was picked to whoever opened it', () => {
    const onPick = vi.fn()
    render(<EmojiPicker label="Pick an emoji" onPick={onPick} />)
    fireEvent.click(screen.getByRole('button', { name: '🎉' }))
    expect(onPick).toHaveBeenCalledWith('🎉')
  })
})
