import type { ModelThinkingProfile } from '../../engine/index.js';
import type { ModelEndpointMetadata } from '../../platform/index.js';
import { asStored } from '../../platform/testing/as-stored.js';
import { collectionIn, copied, MemoryRecords, type Collections } from '../../platform/testing/memory-records.js';
import type { ModelsStore } from '../store.js';
import type { CachedModelToolParser, ImageToolParsers } from '../lib/tool-call-parsers.js';

export class MemoryModelsStore implements ModelsStore {
  private readonly endpoints: MemoryRecords<ModelEndpointMetadata>;
  private readonly thinkingProfiles = new Map<string, ModelThinkingProfile>();
  private readonly imageParsers: Map<string, ImageToolParsers>;
  private readonly modelParserCache: Map<string, CachedModelToolParser>;

  constructor(collections: Collections = new Map()) {
    this.endpoints = new MemoryRecords(collectionIn<ModelEndpointMetadata>(collections, 'modelEndpoints'));
    this.imageParsers = collectionIn<ImageToolParsers>(collections, 'imageToolParsers');
    this.modelParserCache = collectionIn<CachedModelToolParser>(collections, 'modelToolParserCache');
  }

  async ensureIndexes(): Promise<void> {}

  async getModelEndpoints(): Promise<ModelEndpointMetadata[]> {
    return this.endpoints.all();
  }

  async saveModelEndpoint(endpoint: ModelEndpointMetadata): Promise<void> {
    this.endpoints.put(asStored(endpoint));
  }

  async deleteModelEndpoint(id: string): Promise<void> {
    this.endpoints.delete(id);
  }

  async getModelThinkingProfile(modelId: string): Promise<ModelThinkingProfile | null> {
    const profile = this.thinkingProfiles.get(modelId);
    return profile ? copied(profile) : null;
  }

  async saveModelThinkingProfile(profile: ModelThinkingProfile): Promise<void> {
    this.thinkingProfiles.set(profile.modelId, asStored(profile));
  }

  async getImageToolParsers(image: string): Promise<ImageToolParsers | undefined> {
    const found = this.imageParsers.get(image);
    return found ? copied(found) : undefined;
  }

  async listImageToolParsers(): Promise<ImageToolParsers[]> {
    return [...this.imageParsers.values()].sort((a, b) => (a.image < b.image ? -1 : a.image > b.image ? 1 : 0)).map(copied);
  }

  async saveImageToolParsers(record: ImageToolParsers): Promise<void> {
    this.imageParsers.set(record.image, asStored(record));
  }

  async deleteImageToolParsers(image: string): Promise<void> {
    this.imageParsers.delete(image);
  }

  async getCachedModelToolParser(id: string): Promise<CachedModelToolParser | undefined> {
    const found = this.modelParserCache.get(id);
    return found ? copied(found) : undefined;
  }

  async saveCachedModelToolParser(entry: CachedModelToolParser): Promise<void> {
    this.modelParserCache.set(entry.id, asStored(entry));
  }

  async deleteCachedModelToolParser(id: string): Promise<void> {
    this.modelParserCache.delete(id);
  }
}
