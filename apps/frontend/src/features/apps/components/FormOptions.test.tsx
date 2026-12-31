import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { DtypeOptions, HfTokenField, SearchEngineOptions, TabbyTagNotes, TabbyTagOptions } from './FormOptions'

const optionsOf = () => screen.getAllByRole('option').map((option) => [option.getAttribute('value'), option.textContent])

describe('what an app\'s form and its settings both offer', () => {
  it('offers vLLM\'s data types, the model\'s own first', () => {
    render(<select><DtypeOptions /></select>)
    expect(optionsOf()).toEqual([['', 'Auto (model default)'], ['half', 'half / float16'], ['bfloat16', 'bfloat16'], ['float32', 'float32']])
  })

  it('offers Open WebUI\'s search engines, the one that needs no key first', () => {
    render(<select><SearchEngineOptions /></select>)
    expect(optionsOf()).toEqual([['duckduckgo', 'DuckDuckGo — no API key needed'], ['tavily', 'Tavily'], ['brave', 'Brave Search'], ['serper', 'Serper'], ['bing', 'Bing']])
  })

  it('offers TabbyAPI\'s images, marking the ones the machine keeps, and keeps a chosen one that is not listed', () => {
    const options = [{ tag: 'v1', label: 'v1 (stable)', cached: true }, { tag: 'v2', label: 'v2', cached: false }]
    const { rerender } = render(<select><TabbyTagOptions options={options} chosen="v1" loading={false} /></select>)
    expect(optionsOf()).toEqual([['v1', 'v1 (stable) ✓ cached locally'], ['v2', 'v2']])
    rerender(<select><TabbyTagOptions options={options} chosen="mine" loading={false} /></select>)
    expect(optionsOf()[0]).toEqual(['mine', 'mine'])
    rerender(<select><TabbyTagOptions options={options} chosen="mine" loading /></select>)
    expect(optionsOf()[0]).toEqual(['mine', 'Checking available images...'])
  })

  it('says the images are being fetched, and when the list or the machine\'s own could not be read', () => {
    const retry = vi.fn()
    const { rerender } = render(<TabbyTagNotes loading stale={undefined} cachedUnread={undefined} />)
    expect(screen.getByText('Fetching available tags from ghcr.io...')).toBeInTheDocument()
    rerender(<TabbyTagNotes loading={false} stale={{ what: 'TabbyAPI images', error: new Error('502'), retry, since: new Date() }} cachedUnread={{ what: 'images on the machine', error: new Error('offline'), retry }} />)
    expect(screen.queryByText('Fetching available tags from ghcr.io...')).toBeNull()
    expect(screen.getAllByRole('alert')).toHaveLength(2)
  })

  it('takes a new Hugging Face token, saying a blank one keeps the token it has', () => {
    const onChange = vi.fn()
    render(<HfTokenField value="" onChange={onChange} />)
    expect(screen.getByText('HuggingFace Token')).toBeInTheDocument()
    const input = screen.getByPlaceholderText('Leave blank to keep current token')
    expect(input).toHaveAttribute('type', 'password')
    fireEvent.change(input, { target: { value: 'hf_new' } })
    expect(onChange).toHaveBeenCalledWith('hf_new')
  })
})
