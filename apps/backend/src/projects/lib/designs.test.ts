import { describe, expect, it } from 'vitest';
import { approvalRefused, approvedDesign, designsOutline, designStands, parseShown, withdrawalRefused, withShown, type Design } from './designs.js';
import type { Leaf } from './leaves.js';

const story = (status: Leaf['status'], over: Partial<Leaf> = {}): Leaf => ({ id: 'l1', ownerId: 'ann', branchId: 'b1', title: 'Portal colours', status, createdAt: 't', updatedAt: 't', ...over });

const KOALA = { kind: 'agent', slug: 'koala' } as const;
const none: Design = { id: 'd1', ownerId: 'ann', projectId: 'p1', conversationId: 'c1', leafId: 'l1', title: 'Portal', options: [], createdAt: 't1', updatedAt: 't1' };
const page = (html: string, name = 'Sign in') => ({ name, html });
const first = withShown(none, [{ name: 'Green header', pages: [page('<h1>A</h1>'), page('<h1>Orders</h1>', 'Orders')] }, { name: 'White header', pages: [page('<h1>B</h1>')] }], { by: KOALA, at: 't1', under: 's1' }).design;
const approved: Design = { ...first, approval: { optionId: 'o2', version: 1, by: 'bo', at: 't2' } };

describe('what a design is shown with', () => {
  it('is a title and options, each with a name and its pages in order', () => {
    expect(parseShown({ title: ' Portal ', options: [{ name: ' Green header ', pages: [{ name: ' Sign in ', html: '<h1>Hi</h1>' }] }] }))
      .toEqual({ title: 'Portal', options: [{ name: 'Green header', pages: [{ name: 'Sign in', html: '<h1>Hi</h1>' }] }] });
  });

  it('is refused with what is missing or too much', () => {
    const one = { name: 'A', pages: [page('<p>a</p>')] };
    const problem = (raw: Record<string, unknown>) => { const read = parseShown(raw); return 'problem' in read ? read.problem : undefined; };
    expect(problem({ options: [one] })).toBe('give the design a title');
    expect(problem({ title: 'x'.repeat(201), options: [one] })).toBe('a title has at most 200 characters');
    expect(problem({ title: 'Portal' })).toBe('give at least one option, with its pages');
    expect(problem({ title: 'Portal', options: Array.from({ length: 7 }, (_, at) => ({ ...one, name: `o${at}` })) })).toBe('a design has at most 6 options');
    expect(problem({ title: 'Portal', options: [{ pages: one.pages }] })).toBe('option 1 needs a name');
    expect(problem({ title: 'Portal', options: [one, { ...one, name: ' a ' }] })).toBe('two options are called a');
    expect(problem({ title: 'Portal', options: [{ name: 'A', pages: [] }] })).toBe('A needs at least one page');
    expect(problem({ title: 'Portal', options: [{ name: 'A', pages: Array.from({ length: 13 }, () => page('<p>a</p>')) }] })).toBe('A has more than 12 pages');
    expect(problem({ title: 'Portal', options: [{ name: 'A', pages: [{ name: 'Sign in' }] }] })).toBe('page 1 of A needs a name and its html');
    expect(problem({ title: 'Portal', options: [{ name: 'A', pages: [page('x'.repeat(500_001))] }] })).toBe('page Sign in of A is over 500000 characters');
  });
});

describe('showing a design', () => {
  it('keeps each option\'s pages as its first version, saying who made it and when', () => {
    expect(withShown(none, [{ name: 'Green header', pages: [page('<h1>A</h1>'), page('<h1>Orders</h1>', 'Orders')] }], { by: KOALA, at: 't1', under: 's1' })).toEqual({
      design: { ...none, options: [{ id: 'o1', name: 'Green header', versions: [{ number: 1, by: KOALA, at: 't1', pages: [{ name: 'Sign in', path: 'd1/s1/o1/1.html' }, { name: 'Orders', path: 'd1/s1/o1/2.html' }] }] }] },
      pages: [{ path: 'd1/s1/o1/1.html', html: '<h1>A</h1>' }, { path: 'd1/s1/o1/2.html', html: '<h1>Orders</h1>' }],
    });
  });

  it('adds a version to the option of that name, a new option beside it, and keeps every earlier version and what was approved', () => {
    const { design, pages } = withShown(approved, [{ name: 'white HEADER', pages: [page('<h1>B2</h1>')] }, { name: 'Dark', pages: [page('<h1>C</h1>')] }], { by: KOALA, at: 't3', under: 's2' });
    expect(design.options.map((option) => [option.id, option.name, option.versions.map((version) => version.number)])).toEqual([['o1', 'Green header', [1]], ['o2', 'White header', [1, 2]], ['o3', 'Dark', [1]]]);
    expect(design.updatedAt).toBe('t3');
    expect(design.approval).toEqual(approved.approval);
    expect(pages.map((kept) => kept.path)).toEqual(['d1/s2/o2/1.html', 'd1/s2/o3/1.html']);
  });
});

describe('where a design stands', () => {
  it('waits for a yes until one version is approved, and for nobody once its story is over or gone', () => {
    expect(designStands(first, story('pending'))).toBe('waiting');
    expect(designStands(first, story('running'))).toBe('waiting');
    expect(designStands(approved, story('succeeded'))).toBe('approved');
    expect(designStands(first, story('succeeded'))).toBe('set-aside');
    expect(designStands(first, story('cancelled'))).toBe('set-aside');
    expect(designStands(first, undefined)).toBe('set-aside');
    const { leafId: _story, ...loose } = first;
    expect(designStands(loose, undefined)).toBe('waiting');
  });
});

describe('approving a design', () => {
  it('is refused for a story nothing will be built for, and for a version that is not there', () => {
    expect(approvalRefused(first, story('pending'), { optionId: 'o1', version: 1 })).toBeUndefined();
    expect(approvalRefused(first, story('claimed'), { optionId: 'o1', version: 1 })).toBeUndefined();
    expect(approvalRefused(first, story('succeeded'), { optionId: 'o1', version: 1 })).toEqual({ status: 409, error: '“Portal colours” is finished, so nothing would be built to this design. Add a story for it instead.' });
    expect(approvalRefused(first, story('cancelled'), { optionId: 'o1', version: 1 })).toEqual({ status: 409, error: '“Portal colours” was cancelled, so nothing would be built to this design.' });
    expect(approvalRefused(first, undefined, { optionId: 'o1', version: 1 })).toEqual({ status: 409, error: 'The story this design was made for is gone, so nothing would be built to it.' });
    expect(approvalRefused(first, story('pending'), { optionId: 'o1', version: 2 })).toEqual({ status: 400, error: 'This design has no such version.' });
    expect(approvalRefused(first, story('pending'), { optionId: 'o9', version: 1 })).toEqual({ status: 400, error: 'This design has no such version.' });
  });

  it('can be taken back by whoever approved it or the owner, until Koala starts the story', () => {
    expect(withdrawalRefused(approved, story('pending'), 'bo')).toBeUndefined();
    expect(withdrawalRefused(approved, story('pending'), 'ann')).toBeUndefined();
    expect(withdrawalRefused(approved, story('pending'), 'lee')).toEqual({ status: 403, error: 'Only whoever approved it, or the project’s owner, can take the approval back.' });
    expect(withdrawalRefused(approved, story('running'), 'bo')).toEqual({ status: 409, error: 'Koala has started “Portal colours” with this design. Ask for a change in its room instead.' });
    expect(withdrawalRefused(first, story('pending'), 'ann')).toEqual({ status: 409, error: 'No version of this design is approved.' });
  });
});

describe('the design a story is built to', () => {
  it('is the approved version, and none for another story or when nothing is approved', () => {
    expect(approvedDesign([first, { ...approved, id: 'd2' }], 'l1')).toEqual({ design: { ...approved, id: 'd2' }, option: approved.options[1], version: approved.options[1]!.versions[0] });
    expect(approvedDesign([approved], 'l2')).toBeUndefined();
    expect(approvedDesign([first], 'l1')).toBeUndefined();
  });
});

describe('what Koala is told of a project\'s designs', () => {
  it('names each with its id, its story, its options and their versions, and which is approved', () => {
    expect(designsOutline([approved, { ...first, id: 'd2', title: 'Slip', leafId: undefined }], [story('pending')])).toBe([
      'Designs shown here:',
      '- “Portal” (design d1) for the story “Portal colours”: Green header (version 1), White header (version 1). Approved: White header, version 1.',
      '- “Slip” (design d2): Green header (version 1), White header (version 1). Not approved yet.',
    ].join('\n'));
    expect(designsOutline([], [])).toBe('');
  });
});
