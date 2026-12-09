import type { TestProject } from 'vitest/node';
import { runStamp } from '@koala/environments';

declare module 'vitest' {
  export interface ProvidedContext {
    stampAtImport: string;
  }
}

const STAMP = runStamp(process.env);

export default function setup(project: TestProject): void {
  project.provide('stampAtImport', STAMP);
}
