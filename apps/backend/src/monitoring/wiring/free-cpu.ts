import { freeCpuOverHour, type FreeCpu } from '../lib/free-cpu.js';
import { prometheusAt } from '../services/MonitoringService.js';

export interface PrometheusPlace {
  serviceUrl(clusterId: string, service: 'prometheus'): Promise<string>;
}

export const freeCpuThrough = (place: PrometheusPlace, fetchImpl: typeof fetch = fetch) =>
  async (clusterId: string): Promise<FreeCpu> => freeCpuOverHour(prometheusAt(await place.serviceUrl(clusterId, 'prometheus'), fetchImpl));
