import type { Component } from 'grapesjs'

function shownStyle(picked: Component, style: string): string {
  const element = picked.getEl()
  return element?.ownerDocument.defaultView?.getComputedStyle(element).getPropertyValue(style) ?? ''
}

export function colourOf(picked: Component, style: string): string | undefined {
  const [red, green, blue, alpha] = (shownStyle(picked, style).match(/[\d.]+/g) ?? []).map(Number)
  if (red === undefined || green === undefined || blue === undefined || alpha === 0) return undefined
  return `#${[red, green, blue].map((part) => Math.round(part).toString(16).padStart(2, '0')).join('')}`
}

export function pixelsOf(picked: Component, style: string): number | undefined {
  const pixels = Number.parseFloat(shownStyle(picked, style))
  return Number.isNaN(pixels) ? undefined : Math.round(pixels)
}

export function movedBy(picked: Component, step: 1 | -1): void {
  picked.parent()!.append(picked, { at: picked.index() + (step === 1 ? 2 : -1) })
}
