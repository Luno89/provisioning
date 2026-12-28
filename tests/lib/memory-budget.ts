import { kube, KUBE_TOOLS } from '@koala/provision';
import { here } from './processes.js';
import { LOKI_VALUES, PROMTAIL_VALUES } from '../../packages/cdktf-infra/lib/logging-values.js';

const helm = kube({ processes: here, streams: here, tools: KUBE_TOOLS });

const CHARTS: Array<{ name: string; repo: string; chart: string; values: Record<string, unknown> }> = [
  {
    name: 'kube-prometheus-stack',
    repo: 'https://prometheus-community.github.io/helm-charts',
    chart: 'kube-prometheus-stack',
    values: { grafana: { enabled: true } },
  },
  {
    name: 'loki',
    repo: 'https://grafana.github.io/helm-charts',
    chart: 'loki',
    values: LOKI_VALUES,
  },
  {
    name: 'promtail',
    repo: 'https://grafana.github.io/helm-charts',
    chart: 'promtail',
    values: PROMTAIL_VALUES,
  },
  {
    name: 'blackbox-exporter',
    repo: 'https://prometheus-community.github.io/helm-charts',
    chart: 'prometheus-blackbox-exporter',
    values: { fullnameOverride: 'blackbox-exporter' },
  },
  {
    name: 'traefik',
    repo: 'https://traefik.github.io/charts',
    chart: 'traefik',
    values: { ingressClass: { enabled: true }, service: { spec: { type: 'NodePort' } } },
  },
];

const TYPICAL_FOOTPRINT_MB: Record<string, number> = {
  'kube-prometheus-stack': 900,
  'blackbox-exporter': 30,
  traefik: 80,
};

function parseMemory(value: string): number {
  const match = value.match(/^(\d+(?:\.\d+)?)(Mi|Gi|M|G|Ki|K)?$/);
  if (!match || !match[1]) return 0;
  const n = parseFloat(match[1]);
  switch (match[2]) {
    case 'Gi': return n * 1024;
    case 'G': return n * 1000;
    case 'Ki': return n / 1024;
    case 'K': return n / 1000;
    case 'Mi':
    case 'M':
    default: return n;
  }
}

function sumRequestedMemoryMB(renderedYaml: string): number {
  let total = 0;
  const requestsBlockRe = /requests:\n((?:[ \t]+\S.*\n?)*)/g;
  let block: RegExpExecArray | null;
  while ((block = requestsBlockRe.exec(renderedYaml)) !== null) {
    const memoryLine = block[1]?.match(/memory:\s*"?(\d+(?:\.\d+)?(?:Mi|Gi|M|G|Ki|K)?)"?/);
    if (memoryLine?.[1]) total += parseMemory(memoryLine[1]);
  }
  return total;
}

export async function calculateRequiredVmMemoryMB(): Promise<number> {
  const K3S_AND_OS_OVERHEAD_MB = 1536;
  const SAFETY_MARGIN = 1.4;

  let chartTotal = 0;
  for (const c of CHARTS) {
    try {
      const rendered = await helm.renderChart([c.name, c.chart, '--repo', c.repo], JSON.stringify(c.values));
      let mb = sumRequestedMemoryMB(rendered);
      let source = 'requested';
      const typical = TYPICAL_FOOTPRINT_MB[c.name];
      if (mb === 0 && typical !== undefined) {
        mb = typical;
        source = 'typical, chart declares no request';
      }
      console.log(`  📐 ${c.name}: ${mb.toFixed(0)}MB (${source})`);
      chartTotal += mb;
    } catch (err: any) {
      console.warn(`  ⚠ Could not template ${c.name} for memory budgeting (${err.message.split('\n')[0]}) — excluded from budget, final number may be an undercount`);
    }
  }

  const total = Math.ceil((chartTotal + K3S_AND_OS_OVERHEAD_MB) * SAFETY_MARGIN);
  console.log(`  📐 Total: ${chartTotal.toFixed(0)}MB charts + ${K3S_AND_OS_OVERHEAD_MB}MB k3s/OS, ×${SAFETY_MARGIN} margin = ${total}MB`);
  return total;
}
