export const DESKTOP_WIDTH = 1280;
export const PHONE_WIDTH = 390;

let width = DESKTOP_WIDTH;
const listeners = new Set<() => void>();

function matches(query: string): boolean {
  const widest = /^\(max-width:\s*(\d+)px\)$/.exec(query);
  if (widest) return width <= Number(widest[1]);
  if (query === '(display-mode: standalone)') return false;
  throw new Error(`the test page has no answer for the media query ${query}`);
}

export function pageIsWide(pixels: number): void {
  width = pixels;
  for (const listener of [...listeners]) listener();
}

export function installPageWidth(): void {
  window.matchMedia = (query: string) => ({
    get matches() { return matches(query); },
    media: query,
    onchange: null,
    addEventListener: (_event: string, listener: () => void) => { listeners.add(listener); },
    removeEventListener: (_event: string, listener: () => void) => { listeners.delete(listener); },
    addListener: (listener: () => void) => { listeners.add(listener); },
    removeListener: (listener: () => void) => { listeners.delete(listener); },
    dispatchEvent: () => true,
  }) as unknown as MediaQueryList;
}
