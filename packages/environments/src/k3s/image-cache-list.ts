export const IMAGE_CACHES = [
  { registry: 'docker.io', upstream: 'https://registry-1.docker.io', port: 5101 },
  { registry: 'ghcr.io', upstream: 'https://ghcr.io', port: 5102 },
  { registry: 'quay.io', upstream: 'https://quay.io', port: 5103 },
  { registry: 'registry.k8s.io', upstream: 'https://registry.k8s.io', port: 5104 },
  { registry: 'gcr.io', upstream: 'https://gcr.io', port: 5105 },
  { registry: 'nvcr.io', upstream: 'https://nvcr.io', port: 5106 },
  { registry: 'docker.gitea.com', upstream: 'https://docker.gitea.com', port: 5107 },
  { registry: 'mirror.gcr.io', upstream: 'https://mirror.gcr.io', port: 5108 },
  { registry: 'mcr.microsoft.com', upstream: 'https://mcr.microsoft.com', port: 5109 },
] as const;
