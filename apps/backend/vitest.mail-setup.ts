import type { TestProject } from 'vitest/node';
import { startMail } from './src/platform/testing/real-mail.js';

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const mail = await startMail();
  project.provide('mail', mail.places);
  return () => mail.stop();
}
