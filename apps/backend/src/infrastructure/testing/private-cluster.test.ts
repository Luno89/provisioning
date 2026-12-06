import { describe, expect, it } from 'vitest';
import { notEstablished } from './private-cluster.js';

const crd = (name: string, conditions?: { type: string; status: string }[]) => ({ metadata: { name }, ...(conditions ? { status: { conditions } } : {}) });

describe('the CRDs a private cluster still waits on before its tests may use them', () => {
  it('names every CRD the cluster has not yet said is Established, one it has written no conditions for at all included', () => {
    const listed = { items: [
      crd('helmcharts.helm.cattle.io'),
      crd('helmchartconfigs.helm.cattle.io', [{ type: 'NamesAccepted', status: 'True' }, { type: 'Established', status: 'False' }]),
      crd('addons.k3s.cattle.io', [{ type: 'Established', status: 'True' }]),
    ] };
    expect(notEstablished(listed)).toEqual(['helmcharts.helm.cattle.io', 'helmchartconfigs.helm.cattle.io']);
  });

  it('names none once every one is Established', () => {
    expect(notEstablished({ items: [crd('helmcharts.helm.cattle.io', [{ type: 'Established', status: 'True' }])] })).toEqual([]);
  });
});
