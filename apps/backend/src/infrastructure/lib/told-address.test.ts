import { describe, expect, it } from 'vitest';
import { nextcloudTrusts, wordpressMoved } from './told-address.js';

const native = (appType: string) => ({ appType, strategy: 'native' as const, namespace: 'cloud-1a2b3c' });

describe('telling a running app the address it answers at now', () => {
  it('has Nextcloud trust each address besides those it trusts already, run as its web server\'s user', () => {
    const args = nextcloudTrusts(native('nextcloud'), ['cloud.localhost', 'cloud-bo.koala.dev'])!;
    expect(args.slice(0, 8)).toEqual(['exec', '-n', 'cloud-1a2b3c', 'deployment/nextcloud', '-c', 'nextcloud', '--', 'sh']);
    expect(args.slice(-3)).toEqual(['trust', 'cloud.localhost', 'cloud-bo.koala.dev']);
    expect(args.at(-4)).toContain('runuser -u www-data -- php /var/www/html/occ');
  });

  it('moves a WordPress whose own address is the one apps had before to the address it answers at, given both', () => {
    const args = wordpressMoved(native('wordpress'), 'https://cloud-bo.koala.dev')!;
    expect(args.slice(0, 9)).toEqual(['exec', '-n', 'cloud-1a2b3c', 'deployment/wordpress', '-c', 'wordpress', '--', 'php', '-r']);
    expect(args.slice(-2)).toEqual(['cloud-1a2b3c.apps.local', 'https://cloud-bo.koala.dev']);
  });

  it('says nothing to an app that keeps no address of its own, or to one run by a chart that takes it from each request', () => {
    expect(nextcloudTrusts(native('jellyfin'), ['cloud.localhost'])).toBeUndefined();
    expect(wordpressMoved(native('nextcloud'), 'https://x')).toBeUndefined();
    expect(wordpressMoved({ ...native('wordpress'), strategy: 'helm' }, 'https://x')).toBeUndefined();
    expect(nextcloudTrusts({ ...native('nextcloud'), strategy: 'helm' }, ['cloud.localhost'])).toBeUndefined();
  });
});
