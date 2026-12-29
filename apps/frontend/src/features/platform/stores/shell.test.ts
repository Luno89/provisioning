import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useShellStore, startHistorySync, KNOWN_VIEWS } from './shell'

const setHash = (hash: string) => {
  window.history.replaceState(null, '', hash || '#/')
}

const reset = () => {
  useShellStore.setState({
    view: 'chat',
    notifications: [],
    confirmDestroy: null,
  })
}

beforeEach(() => { setHash('#/'); reset() })
afterEach(() => { vi.restoreAllMocks() })

describe('changing the view', () => {
  it('writes the hash, without anything having to remember to', () => {
    useShellStore.getState().setView('machines')
    expect(useShellStore.getState().view).toBe('machines')
    expect(window.location.hash).toContain('machines')
  })

  it('does nothing when the view is already current', () => {
    useShellStore.getState().setView('machines')
    const before = window.history.length
    useShellStore.getState().setView('machines')
    expect(window.history.length).toBe(before)
  })

  it('leaves the path alone when the hash already names that view', () => {
    setHash('#/projects/tree-1/branch-2')
    useShellStore.setState({ view: 'chat' })
    useShellStore.getState().setView('projects')
    expect(window.location.hash).toBe('#/projects/tree-1/branch-2')
  })

  it('goes to a path within a view, even from that view', () => {
    setHash('#/agents')
    useShellStore.setState({ view: 'agents' })
    useShellStore.getState().setView('agents', ['tools'])
    expect(window.location.hash).toBe('#/agents/tools')
  })

  it('accepts every view the shell knows about', () => {
    for (const view of KNOWN_VIEWS) {
      useShellStore.getState().setView(view)
      expect(useShellStore.getState().view, view).toBe(view)
    }
  })
})

describe('the initial view', () => {
  it('falls back to a known view rather than trusting the URL', () => {
    expect(KNOWN_VIEWS).toContain(useShellStore.getState().view)
  })
})

describe('back and forward', () => {
  it('follows the URL without pushing a new entry for a move the user already made', () => {
    const stop = startHistorySync()
    try {
      useShellStore.getState().setView('machines')
      setHash('#/activity')
      window.dispatchEvent(new PopStateEvent('popstate'))
      expect(useShellStore.getState().view).toBe('activity')
    } finally {
      stop()
    }
  })

  it('is on Home at an address that names no view Koala has, Infrastructure\'s among them', () => {
    const stop = startHistorySync()
    try {
      for (const gone of ['#/infrastructure', '#/temporal', '#/nonsense']) {
        useShellStore.getState().setView('machines')
        setHash(gone)
        window.dispatchEvent(new PopStateEvent('popstate'))
        expect(useShellStore.getState().view, gone).toBe('home')
      }
    } finally {
      stop()
    }
  })

  it('stops listening when told to', () => {
    const stop = startHistorySync()
    stop()
    setHash('#/machines')
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(useShellStore.getState().view).not.toBe('machines')
  })
})

describe('notifications', () => {
  it('gives each one a distinct key, even when two arrive in the same millisecond', () => {
    const { pushNotification } = useShellStore.getState()
    pushNotification({ message: 'first' })
    pushNotification({ message: 'second' })
    const { notifications } = useShellStore.getState()
    expect(notifications).toHaveLength(2)
    expect(notifications[0]!.nid).not.toBe(notifications[1]!.nid)
  })

  it('dismisses only the one asked for', () => {
    const { pushNotification } = useShellStore.getState()
    pushNotification({ message: 'keep' })
    pushNotification({ message: 'drop' })
    const target = useShellStore.getState().notifications[1]!
    useShellStore.getState().dismissNotification(target.nid)
    expect(useShellStore.getState().notifications.map((n) => n.message)).toEqual(['keep'])
  })
})

describe('the destroy confirmation', () => {
  it('closes when that resource is destroyed elsewhere', () => {
    useShellStore.getState().setConfirmDestroy({ type: 'app', id: 'c1', name: 'one' })
    useShellStore.getState().clearDestroyFor('c1')
    expect(useShellStore.getState().confirmDestroy).toBeNull()
  })

  it('leaves a confirmation for a different resource alone', () => {
    useShellStore.getState().setConfirmDestroy({ type: 'app', id: 'c1', name: 'one' })
    useShellStore.getState().clearDestroyFor('c2')
    expect(useShellStore.getState().confirmDestroy?.id).toBe('c1')
  })
})

describe('who is signed in when the page opens', () => {
  it('starts signed out and loading, whatever port or mode the page is on', async () => {
    vi.resetModules()
    vi.stubEnv('MODE', 'test')
    try {
      const fresh = await import('./shell')
      expect(fresh.useShellStore.getState().user).toBeNull()
      expect(fresh.useShellStore.getState().authLoading).toBe(true)
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('the phone\'s More list', () => {
  beforeEach(() => { useShellStore.getState().closeMore() })

  it('starts closed', async () => {
    vi.resetModules()
    const fresh = await import('./shell')
    expect(fresh.useShellStore.getState().moreOpen).toBe(false)
  })

  it('opens when More is pressed and closes when it is pressed again', () => {
    useShellStore.getState().toggleMore()
    expect(useShellStore.getState().moreOpen).toBe(true)
    useShellStore.getState().toggleMore()
    expect(useShellStore.getState().moreOpen).toBe(false)
  })

  it('closes when told to, and stays closed when it already was', () => {
    useShellStore.getState().toggleMore()
    useShellStore.getState().closeMore()
    expect(useShellStore.getState().moreOpen).toBe(false)
    useShellStore.getState().closeMore()
    expect(useShellStore.getState().moreOpen).toBe(false)
  })
})
