import { describe, expect, it } from 'vitest';
import { runStamp } from '@koala/environments';
import { sharedK3sFolder } from './real-k3s.js';

describe('the shared k3s of a test layer', () => {
  it('has a folder of each layer\'s own, named with the run\'s stamp, so two layers of one run never share its kubeconfig or the label its container is found by', () => {
    const container = sharedK3sFolder('container');
    const integration = sharedK3sFolder('integration');
    expect(container).not.toBe(integration);
    expect(container).toMatch(new RegExp(`/k3s-${runStamp(process.env)}-container$`));
  });
});
