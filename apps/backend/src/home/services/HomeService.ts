import type { Principal } from '../../platform/index.js';
import type { NamedMessage, WaitingDesign } from '../../projects/index.js';
import { movedFrom, needsYou, type ApprovalWaiting, type AttentionRead, type HomeView, type ReleaseWaiting, type SourceRead, type StoryToReview } from '../lib/needs-you.js';

export interface HomeDeps {
  attention: { overview(viewer: Principal): Promise<AttentionRead> };
  approvals: { waiting(ownerId: string): Promise<readonly ApprovalWaiting[]> };
  reviews: { waiting(ownerId: string): Promise<readonly StoryToReview[]> };
  releases: { waiting(ownerId: string): Promise<readonly ReleaseWaiting[]> };
  designs: { waiting(viewer: Principal): Promise<readonly WaitingDesign[]> };
  named: { waiting(viewer: Principal): Promise<readonly NamedMessage[]> };
  tell(ownerId: string, said: { count: number }): void;
  now(): Date;
}

const readOf = async <T>(read: () => Promise<T>): Promise<SourceRead<T>> => {
  try {
    return { ok: true, value: await read() };
  } catch (err) {
    return { ok: false, why: (err as Error).message };
  }
};

export class HomeService {
  private readonly told = new Map<string, readonly string[]>();

  constructor(private readonly deps: HomeDeps) {}

  async view(viewer: Principal): Promise<HomeView> {
    const [attention, approvals, reviews, releases, designs, named] = await Promise.all([
      readOf(() => this.deps.attention.overview(viewer)),
      readOf(() => this.deps.approvals.waiting(viewer.id)),
      readOf(() => this.deps.reviews.waiting(viewer.id)),
      readOf(() => this.deps.releases.waiting(viewer.id)),
      readOf(() => this.deps.designs.waiting(viewer)),
      readOf(() => this.deps.named.waiting(viewer)),
    ]);
    const { lines, unread } = needsYou({ attention, approvals, reviews, releases, designs, named });
    const ids = lines.map((line) => line.id);
    const moved = movedFrom(this.told.get(viewer.id), ids);
    this.told.set(viewer.id, ids);
    if (moved) this.deps.tell(viewer.id, { count: lines.length });
    return { needsYou: { count: lines.length, lines, unread }, checkedAt: this.deps.now().toISOString() };
  }
}
