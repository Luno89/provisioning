import { describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { usePhoneWidth } from './use-phone-width'
import { DESKTOP_WIDTH, PHONE_WIDTH, pageIsWide } from '../../test/width'

describe('whether the page is as narrow as a phone', () => {
  it('is not on a desktop', () => {
    pageIsWide(DESKTOP_WIDTH)
    expect(renderHook(() => usePhoneWidth()).result.current).toBe(false)
  })

  it('is on a phone', () => {
    pageIsWide(PHONE_WIDTH)
    expect(renderHook(() => usePhoneWidth()).result.current).toBe(true)
  })

  it('turns at 760 pixels', () => {
    pageIsWide(760)
    expect(renderHook(() => usePhoneWidth()).result.current).toBe(true)
    pageIsWide(761)
    expect(renderHook(() => usePhoneWidth()).result.current).toBe(false)
  })

  it('follows the window as it is made narrower and wider', () => {
    pageIsWide(DESKTOP_WIDTH)
    const { result } = renderHook(() => usePhoneWidth())
    act(() => pageIsWide(PHONE_WIDTH))
    expect(result.current).toBe(true)
    act(() => pageIsWide(DESKTOP_WIDTH))
    expect(result.current).toBe(false)
  })
})
