export function existingSourcePayload(form: FormData, name: string): Record<string, unknown> {
  return {
    name,
    giteaRepo: String(form.get('giteaRepo') ?? ''),
    createRepo: form.get('createRepo') === 'on',
    ...(form.get('targetClusterId') ? { targetClusterId: String(form.get('targetClusterId')) } : {}),
    autoDeployOnBuild: form.get('autoDeployOnBuild') === 'on',
  }
}
