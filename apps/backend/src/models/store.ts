import { type AreaStore, fromDoc } from '../platform/lib/collection.js';
import type { Collection, Db } from 'mongodb';
import type { ModelEndpointMetadata } from '../platform/index.js';
import type { ModelThinkingProfile } from '../engine/index.js';
import type { CachedModelToolParser, ImageToolParsers } from './lib/tool-call-parsers.js';

export interface ModelsStore extends AreaStore {
  getModelEndpoints(): Promise<ModelEndpointMetadata[]>;
  saveModelEndpoint(endpoint: ModelEndpointMetadata): Promise<void>;
  deleteModelEndpoint(id: string): Promise<void>;
  getModelThinkingProfile?(modelId: string): Promise<ModelThinkingProfile | null>;
  saveModelThinkingProfile?(profile: ModelThinkingProfile): Promise<void>;
  getImageToolParsers(image: string): Promise<ImageToolParsers | undefined>;
  listImageToolParsers(): Promise<ImageToolParsers[]>;
  saveImageToolParsers(record: ImageToolParsers): Promise<void>;
  deleteImageToolParsers(image: string): Promise<void>;
  getCachedModelToolParser(id: string): Promise<CachedModelToolParser | undefined>;
  saveCachedModelToolParser(entry: CachedModelToolParser): Promise<void>;
  deleteCachedModelToolParser(id: string): Promise<void>;
}

type StoredImageParsers = Omit<ImageToolParsers, 'image'> & { _id: string };
type StoredCachedModelParser = Omit<CachedModelToolParser, 'id'> & { _id: string };

export class MongoModelsStore implements ModelsStore {
  constructor(private readonly db: () => Db) {}

  private get modelEndpoints(): Collection<{ _id: string }> {
    return this.db().collection<{ _id: string }>('modelEndpoints');
  }

  private get thinkingProfiles(): Collection {
    return this.db().collection('model_thinking_profiles');
  }

  private get imageToolParsers(): Collection<StoredImageParsers> {
    return this.db().collection<StoredImageParsers>('imageToolParsers');
  }

  private get modelToolParserCache(): Collection<StoredCachedModelParser> {
    return this.db().collection<StoredCachedModelParser>('modelToolParserCache');
  }

  async ensureIndexes(): Promise<void> {
    await this.modelToolParserCache.createIndex({ ownerId: 1 });
    await this.modelToolParserCache.createIndex({ model: 1, image: 1 });
  }

  async getModelEndpoints(): Promise<ModelEndpointMetadata[]> {
    return (await this.modelEndpoints.find({}).toArray()).map((doc) => fromDoc<ModelEndpointMetadata>(doc));
  }

  async saveModelEndpoint(endpoint: ModelEndpointMetadata): Promise<void> {
    const { id, ...rest } = endpoint;
    await this.modelEndpoints.replaceOne({ _id: id }, rest, { upsert: true });
  }

  async deleteModelEndpoint(id: string): Promise<void> {
    await this.modelEndpoints.deleteOne({ _id: id });
  }

  async getModelThinkingProfile(modelId: string): Promise<ModelThinkingProfile | null> {
    const doc = await this.thinkingProfiles.findOne({ modelId });
    if (!doc) return null;
    const { _id, ...rest } = doc;
    return rest as unknown as ModelThinkingProfile;
  }

  async saveModelThinkingProfile(profile: ModelThinkingProfile): Promise<void> {
    const { _id: _ignored, ...doc } = profile as ModelThinkingProfile & { _id?: unknown };
    await this.thinkingProfiles.replaceOne({ modelId: profile.modelId }, doc, { upsert: true });
  }

  async getImageToolParsers(image: string): Promise<ImageToolParsers | undefined> {
    const doc = await this.imageToolParsers.findOne({ _id: image });
    if (!doc) return undefined;
    const { _id, appType, parsers, source, discoveredAt } = doc;
    return { image: _id, appType, parsers: [...parsers], source, discoveredAt };
  }

  async listImageToolParsers(): Promise<ImageToolParsers[]> {
    const docs = await this.imageToolParsers.find({}).sort({ _id: 1 }).toArray();
    return docs.map(({ _id, appType, parsers, source, discoveredAt }) => ({ image: _id, appType, parsers: [...parsers], source, discoveredAt }));
  }

  async saveImageToolParsers(record: ImageToolParsers): Promise<void> {
    const { image, appType, parsers, source, discoveredAt } = record;
    await this.imageToolParsers.replaceOne({ _id: image }, { appType, parsers: [...parsers], source, discoveredAt }, { upsert: true });
  }

  async deleteImageToolParsers(image: string): Promise<void> {
    await this.imageToolParsers.deleteOne({ _id: image });
  }

  async getCachedModelToolParser(id: string): Promise<CachedModelToolParser | undefined> {
    const doc = await this.modelToolParserCache.findOne({ _id: id });
    if (!doc) return undefined;
    const { _id, ...rest } = doc;
    return structuredClone({ id: _id, ...rest });
  }

  async saveCachedModelToolParser(entry: CachedModelToolParser): Promise<void> {
    const { id, ...rest } = entry;
    await this.modelToolParserCache.replaceOne({ _id: id }, structuredClone(rest), { upsert: true });
  }

  async deleteCachedModelToolParser(id: string): Promise<void> {
    await this.modelToolParserCache.deleteOne({ _id: id });
  }
}
