export function existingSourcePayload(form: FormData, name: string): Record<string, unknown> {
  const deviceId = String(form.get('executionTargetDeviceId') ?? '')
  return {
    name,
    executionApproval: form.get('requireApproval') === 'on' ? 'plan' : 'auto',
    ...(deviceId
      ? { executionTargetDeviceId: deviceId, ...(form.get('executionTargetPath') ? { executionTargetPath: String(form.get('executionTargetPath')) } : {}) }
      : {
          giteaRepo: String(form.get('giteaRepo') ?? ''),
          createRepo: form.get('createRepo') === 'on',
          ...(form.get('targetClusterId') ? { targetClusterId: String(form.get('targetClusterId')) } : {}),
          autoDeployOnBuild: form.get('autoDeployOnBuild') === 'on',
        }),
  }
}
