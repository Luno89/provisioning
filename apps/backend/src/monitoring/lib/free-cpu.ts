export const FREE_CORES_QUERY = 'sum(rate(node_cpu_seconds_total{mode="idle"}[1h]))';
export const MEASURED_SECONDS_QUERY = 'time() - min_over_time(timestamp(sum(node_cpu_seconds_total{mode="idle"}))[1h:1m])';

export interface FreeCpu {
  freeCores: number;
  measuredSeconds: number;
}

interface Asked {
  query(query: string): Promise<Array<{ value: number }>>;
}

export async function freeCpuOverHour(prometheus: Asked): Promise<FreeCpu> {
  const [free, measured] = await Promise.all([prometheus.query(FREE_CORES_QUERY), prometheus.query(MEASURED_SECONDS_QUERY)]);
  const measuredSeconds = measured[0]?.value;
  if (measuredSeconds === undefined) return { freeCores: 0, measuredSeconds: 0 };
  const freeCores = free[0]?.value;
  if (freeCores === undefined) throw new Error(`Prometheus has ${Math.floor(measuredSeconds / 60)} min of this machine's CPU but no rate of its idle cores over the hour`);
  return { freeCores, measuredSeconds };
}
