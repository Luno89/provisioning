import type { DeploymentSpecTemplateSpec, DeploymentSpecTemplateSpecContainer } from "../.gen/providers/kubernetes/deployment/index.js";

export const modelServerPod = (container: DeploymentSpecTemplateSpecContainer, cacheHostPath: string, shmSize: string): DeploymentSpecTemplateSpec => ({
  container: [container],
  volume: [
    { name: "model-cache", hostPath: { path: cacheHostPath, type: "DirectoryOrCreate" } },
    { name: "shm", emptyDir: { medium: "Memory", sizeLimit: shmSize } },
  ],
});
