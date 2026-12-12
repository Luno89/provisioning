import { parse } from 'yaml';

export const settingsOf = (text: string): unknown => parse(text.trim());
