import type { TestProject } from 'vitest/node';
import { startMail } from './src/platform/testing/real-mail.js';
import { namedSetup } from '@koala/environments/testing';

export default namedSetup('mail, shared by the layer', async (project: TestProject): Promise<() => Promise<void>> => {
  const mail = await startMail();
  project.provide('mail', mail.places);
  return () => mail.stop();
});
