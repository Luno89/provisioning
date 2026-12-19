import { api } from '../../../api/client'

export interface VpsPricePart { label: string; planCode: string; amount: number }
export interface VpsMarket { subsidiary: string; currency: string; taxRate?: number }

export interface VpsOffer {
  id: string; provider: string; planId: string; label: string;
  vcpu: number; cpuType: string; cpuVendor?: string; arch: string;
  ramGb: number; diskGb: number; diskType?: string; bandwidthTb?: number;
  gpuCount?: number; gpuVramGb?: number; gpuModel?: string;
  priceMonthly: number; priceParts?: VpsPricePart[]; priceHourly?: number; currency: string; taxIncluded: boolean;
  hourlyBilling: boolean; locations: string[];
  pricePerGbRam: number; pricePerGbVram?: number;
}
export interface VpsSource {
  provider: string; status: 'ok' | 'error';
  offerCount: number; message?: string; cached: boolean;
  skippedNoPrice?: number;
  market?: VpsMarket;
}
export interface CatalogResult { offers: VpsOffer[]; sources: VpsSource[]; fetchedAt: string }

export const vpsKeys = {
  catalog: (query: string) => ['vps-catalog', query] as const,
}

export const getVpsCatalog = (filters: URLSearchParams): Promise<CatalogResult> =>
  api.get<CatalogResult>('/vps-catalog', { params: filters }).then((r) => r.data)

export const refreshVpsCatalog = () =>
  api.post<unknown>('/vps-catalog/refresh', {}).then((r) => r.data)
