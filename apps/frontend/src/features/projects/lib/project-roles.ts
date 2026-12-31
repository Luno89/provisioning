import { GRANTABLE_PROJECT_ACTIONS, type GrantableAction, type ProjectRole, type ProjectShare } from '../api/people'

export const ACTION_SAID: Readonly<Record<GrantableAction, string>> = {
  message: 'Write in it',
  ask: 'Ask Koala in it',
  propose: 'Propose changes to it',
  work: 'Work on its board and plans',
  'see-builds': 'See its builds and what is live',
  'approve-designs': 'Approve designs',
  build: 'Build it',
  promote: 'Put its builds live',
  'see-secrets': 'See its secrets',
  'see-env': 'See its environment',
}

export function newRole(roles: readonly ProjectRole[]): ProjectRole {
  let n = roles.length + 1
  while (roles.some((role) => role.id === `role-${n}`)) n += 1
  return { id: `role-${n}`, name: '', actions: [] }
}

export const toggled = (role: ProjectRole, action: GrantableAction): ProjectRole => {
  const held = role.actions.includes(action)
  return { ...role, actions: GRANTABLE_PROJECT_ACTIONS.filter((each) => (each === action ? !held : role.actions.includes(each))) }
}

export const madeDefault = (roles: readonly ProjectRole[], id: string): ProjectRole[] =>
  roles.map(({ default: _was, ...role }) => (role.id === id ? { ...role, default: true as const } : role))

export const ownTouches = (share: ProjectShare): string | undefined => {
  const said = [
    ...(share.plus?.length ? [`also: ${share.plus.map((action) => ACTION_SAID[action]).join(', ')}`] : []),
    ...(share.minus?.length ? [`not: ${share.minus.map((action) => ACTION_SAID[action]).join(', ')}`] : []),
  ]
  return said.length ? said.join(' · ') : undefined
}

export const roleHeld =(roles: readonly ProjectRole[], share: ProjectShare): ProjectRole | undefined =>
  (share.as === undefined ? roles.find((role) => role.default) : roles.find((role) => role.id === share.as))
