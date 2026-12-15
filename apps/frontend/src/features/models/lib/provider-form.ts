import type { LlmProviderField, LlmProviderFieldKey } from '../../infrastructure'

export type ProviderForm = Partial<Record<LlmProviderFieldKey, string>>

export function shownFields(fields: LlmProviderField[], form: ProviderForm): LlmProviderField[] {
  if (!fields.some((field) => field.kind === 'machine')) return fields
  const onMachine = Boolean(form.machineId)
  return fields.filter((field) => (onMachine ? field.key !== 'baseUrl' : field.kind !== 'port'))
}

export function connectRequest(provider: string, fields: LlmProviderField[], form: ProviderForm): { provider: string } & ProviderForm {
  const sent: ProviderForm = {}
  for (const field of shownFields(fields, form)) {
    const value = form[field.key]?.trim()
    if (value) sent[field.key] = value
  }
  return { provider, ...sent }
}
