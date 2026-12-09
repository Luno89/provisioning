import { createServer } from 'node:net';
import { inSetupStep } from '@koala/environments/testing';

export default function setup(): Promise<void> {
  inSetupStep('waiting for something that never comes');
  return new Promise(() => { createServer().listen(0, '127.0.0.1'); });
}
