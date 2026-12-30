export const PROJECT_OPEN = 'project-open'
export const PROJECT_LEFT = 'project-left'
export const SAY_TYPING = 'say-typing'
export const HERE_CHANGED = 'here-changed'
export const TYPING = 'typing'

/**
 * ── DUPLICATED, KNOWINGLY ──
 * Authority: `TypingIn`, `TypingSaid` and the event names in apps/backend/src/projects/services/ProjectPresence.ts;
 * hooks/useProjectPresence.integration.test.tsx holds them equal.
 */
export interface TypingIn {
  conversationId: string
  personId: string
  email: string
}

export interface TypingSaid {
  projectId: string
  typing: TypingIn[]
}
