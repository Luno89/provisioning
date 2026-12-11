import { describe, expect, it } from 'vitest';
import { crdsEstablished } from './rolled-out.js';

const crd = (name: string, conditions?: Array<{ type: string; status: string; message?: string }>) => ({ metadata: { name }, ...(conditions ? { status: { conditions } } : {}) });

describe('whether the CRDs a step needs are established', () => {
  const judge = crdsEstablished(['prometheusrules.monitoring.coreos.com', 'servicemonitors.monitoring.coreos.com']);

  it('waits while one is not there yet, or has no conditions yet, naming each', () => {
    expect(judge({ items: [crd('prometheusrules.monitoring.coreos.com')] })).toEqual({ waiting: 'prometheusrules.monitoring.coreos.com is not established yet; servicemonitors.monitoring.coreos.com is not there yet' });
  });

  it('is done once every one says Established', () => {
    const established = [{ type: 'NamesAccepted', status: 'True' }, { type: 'Established', status: 'True' }];
    expect(judge({ items: [crd('prometheusrules.monitoring.coreos.com', established), crd('servicemonitors.monitoring.coreos.com', established), crd('other.example.com')] })).toEqual({ done: true });
  });

  it('can never come when the API server refused its names, and says why', () => {
    expect(judge({ items: [crd('prometheusrules.monitoring.coreos.com', [{ type: 'NamesAccepted', status: 'False', message: 'the plural is already taken' }])] }))
      .toEqual({ hopeless: 'prometheusrules.monitoring.coreos.com cannot be established: the plural is already taken' });
  });
});
