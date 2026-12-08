export interface NodePort {
  service: string;
  port: number;
}

interface ServiceList {
  items?: { metadata?: { namespace?: string; name?: string }; spec?: { type?: string; ports?: { nodePort?: number; protocol?: string }[] } }[];
}

export function nodePortsOf(services: unknown): NodePort[] {
  const found: NodePort[] = [];
  for (const item of (services as ServiceList)?.items ?? []) {
    if (item.spec?.type !== 'NodePort' && item.spec?.type !== 'LoadBalancer') continue;
    for (const port of item.spec.ports ?? []) {
      if (port.nodePort && (port.protocol ?? 'TCP') === 'TCP') found.push({ service: `${item.metadata?.namespace}/${item.metadata?.name}`, port: port.nodePort });
    }
  }
  return found.sort((a, b) => a.port - b.port);
}
