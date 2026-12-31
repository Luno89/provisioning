import { api } from '../../../api/client';
import { apiPath } from '@koala/engine-core/url-path';
import type { DocumentAddress, OpenedDocument } from '../types/documents';

export const documentKeys = {
  one: (address: DocumentAddress) => ['document', address.workspace, address.path, address.at ?? 'main'] as const,
};

export async function readDocument(address: DocumentAddress): Promise<OpenedDocument> {
  if (address.story) return (await api.get<OpenedDocument>(apiPath`/leaves/${address.story}/document`, { params: { path: address.path } })).data;
  const params = { path: address.path, ...(address.at ? { at: address.at } : {}) };
  return (await api.get<OpenedDocument>(apiPath`/documents/${address.workspace}`, { params })).data;
}
