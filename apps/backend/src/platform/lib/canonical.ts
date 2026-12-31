import { createHash } from 'node:crypto';
import { canonicalJson } from '@koala/engine-core/canonical';

export const contentNameOf = (contents: unknown): string => createHash('sha256').update(canonicalJson(contents)).digest('hex');
