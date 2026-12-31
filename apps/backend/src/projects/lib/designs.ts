import type { ConversationMessage } from '../../engine/index.js';
import type { Leaf } from './leaves.js';
import { MAX_TITLE } from './tasks.js';

type MessageAuthor = NonNullable<ConversationMessage['author']>;

export interface DesignPage {
  name: string;
  path: string;
}

export interface DesignVersion {
  number: number;
  by: MessageAuthor;
  at: string;
  pages: DesignPage[];
}

export interface DesignOption {
  id: string;
  name: string;
  versions: DesignVersion[];
}

export interface DesignChoice {
  optionId: string;
  version: number;
}

export interface DesignApproval extends DesignChoice {
  by: string;
  at: string;
}

export interface Design {
  id: string;
  ownerId: string;
  projectId: string;
  conversationId: string;
  leafId?: string | undefined;
  title: string;
  options: DesignOption[];
  approval?: DesignApproval | undefined;
  createdAt: string;
  updatedAt: string;
}

export interface ShownOption {
  name: string;
  pages: { name: string; html: string }[];
}

export interface KeptPage {
  path: string;
  html: string;
}

export interface ChosenDesign {
  design: Design;
  option: DesignOption;
  version: DesignVersion;
}

export type DesignStands = 'waiting' | 'approved' | 'set-aside';

export type DesignRefusal = { status: 400 | 403 | 409; error: string };

export const NO_SUCH_VERSION = 'This design has no such version.';

const MAX_OPTIONS = 6;
const MAX_PAGES = 12;
const MAX_HTML = 500_000;

const said = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
const recordsIn = (value: unknown): Record<string, unknown>[] =>
  (Array.isArray(value) ? value.map((entry) => (typeof entry === 'object' && entry !== null ? entry as Record<string, unknown> : {})) : []);
const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export function parseShown(raw: Readonly<Record<string, unknown>>): { title: string; options: ShownOption[] } | { problem: string } {
  const title = said(raw.title);
  if (!title) return { problem: 'give the design a title' };
  if (title.length > MAX_TITLE) return { problem: `a title has at most ${MAX_TITLE} characters` };
  const asked = recordsIn(raw.options);
  if (asked.length === 0) return { problem: 'give at least one option, with its pages' };
  if (asked.length > MAX_OPTIONS) return { problem: `a design has at most ${MAX_OPTIONS} options` };
  const options: ShownOption[] = [];
  for (const [at, option] of asked.entries()) {
    const name = said(option.name);
    if (!name) return { problem: `option ${at + 1} needs a name` };
    if (options.some((earlier) => sameName(earlier.name, name))) return { problem: `two options are called ${name}` };
    const pages = recordsIn(option.pages).map((page) => ({ name: said(page.name), html: said(page.html) }));
    if (pages.length === 0) return { problem: `${name} needs at least one page` };
    if (pages.length > MAX_PAGES) return { problem: `${name} has more than ${MAX_PAGES} pages` };
    const kept: ShownOption['pages'] = [];
    for (const [index, page] of pages.entries()) {
      if (!page.name || !page.html) return { problem: `page ${index + 1} of ${name} needs a name and its html` };
      if (page.html.length > MAX_HTML) return { problem: `page ${page.name} of ${name} is over ${MAX_HTML} characters` };
      kept.push({ name: page.name, html: page.html });
    }
    options.push({ name, pages: kept });
  }
  return { title, options };
}

export function withShown(design: Design, shown: readonly ShownOption[], { by, at, under }: { by: MessageAuthor; at: string; under: string }): { design: Design; pages: KeptPage[] } {
  const options = [...design.options];
  const pages: KeptPage[] = [];
  for (const { name, pages: given } of shown) {
    const found = options.findIndex((option) => sameName(option.name, name));
    const option = found === -1 ? { id: `o${options.length + 1}`, name, versions: [] } : options[found]!;
    const number = option.versions.length + 1;
    const kept = given.map((page, index) => ({ name: page.name, html: page.html, path: `${design.id}/${under}/${option.id}/${index + 1}.html` }));
    pages.push(...kept.map(({ path, html }) => ({ path, html })));
    const next = { ...option, versions: [...option.versions, { number, by, at, pages: kept.map((page) => ({ name: page.name, path: page.path })) }] };
    if (found === -1) options.push(next);
    else options[found] = next;
  }
  return { design: { ...design, options, updatedAt: at }, pages };
}

export function parseChanged(raw: unknown, { number, pages }: DesignVersion): ReadonlyMap<string, string> | { problem: string } {
  const changed = new Map<string, string>();
  for (const { page: at, html } of recordsIn(raw)) {
    const page = pages[Number(at) - 1];
    if (!page) return { problem: `Version ${number} has no page ${String(at)}.` };
    if (typeof html !== 'string' || !html.trim()) return { problem: `Page ${String(at)} came without its html.` };
    if (html.length > MAX_HTML) return { problem: `${page.name} is over ${MAX_HTML} characters.` };
    changed.set(page.path, html);
  }
  return changed;
}

const isOver = (story: Leaf): boolean => story.status === 'succeeded' || story.status === 'cancelled';

export function designStands(design: Pick<Design, 'approval' | 'leafId'>, story: Leaf | undefined): DesignStands {
  if (design.approval) return 'approved';
  return design.leafId && (!story || isOver(story)) ? 'set-aside' : 'waiting';
}

export function versionOf(design: Design, choice: DesignChoice): ChosenDesign | undefined {
  const option = design.options.find((held) => held.id === choice.optionId);
  const version = option?.versions.find((held) => held.number === choice.version);
  return option && version ? { design, option, version } : undefined;
}

export function approvalRefused(design: Design, story: Leaf | undefined, choice: DesignChoice): DesignRefusal | undefined {
  if (!versionOf(design, choice)) return { status: 400, error: NO_SUCH_VERSION };
  if (!design.leafId) return undefined;
  if (!story) return { status: 409, error: 'The story this design was made for is gone, so nothing would be built to it.' };
  if (story.status === 'succeeded') return { status: 409, error: `“${story.title}” is finished, so nothing would be built to this design. Add a story for it instead.` };
  if (story.status === 'cancelled') return { status: 409, error: `“${story.title}” was cancelled, so nothing would be built to this design.` };
  return undefined;
}

export function withdrawalRefused(design: Design, story: Leaf | undefined, who: string): DesignRefusal | undefined {
  if (!design.approval) return { status: 409, error: 'No version of this design is approved.' };
  if (design.approval.by !== who && design.ownerId !== who) return { status: 403, error: 'Only whoever approved it, or the project’s owner, can take the approval back.' };
  if (story && story.status !== 'pending') return { status: 409, error: `Koala has started “${story.title}” with this design. Ask for a change in its room instead.` };
  return undefined;
}

export function approvedDesign(designs: readonly Design[], leafId: string): ChosenDesign | undefined {
  const design = designs.find((held) => held.leafId === leafId && held.approval);
  return design?.approval && versionOf(design, design.approval);
}

function outlined(design: Design, stories: readonly Leaf[]): string {
  const story = stories.find((held) => held.id === design.leafId);
  const options = design.options.map((option) => `${option.name} (${option.versions.map((version) => `version ${version.number}`).join(', ')})`).join(', ');
  const chosen = design.approval && versionOf(design, design.approval);
  const stands = chosen ? `Approved: ${chosen.option.name}, version ${chosen.version.number}.` : 'Not approved yet.';
  return `- “${design.title}” (design ${design.id})${story ? ` for the story “${story.title}”` : ''}: ${options}. ${stands}`;
}

export const designsOutline = (designs: readonly Design[], stories: readonly Leaf[]): string =>
  (designs.length ? ['Designs shown here:', ...designs.map((design) => outlined(design, stories))].join('\n') : '');
