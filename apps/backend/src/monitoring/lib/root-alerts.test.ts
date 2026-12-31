import { describe, expect, it } from 'vitest';
import { parser } from '@prometheus-io/lezer-promql';
import { INSTANCE_ALERTS, INSTANCE_RULE_IDS, instanceAlertsManifest, ROOT_ALERTS, ROOT_PROCESSES, ROOT_RULE_IDS, ROOT_SECURITY_EVENT, ROOT_SERVICES, rootAlertsManifest } from './root-alerts.js';
import { RULE_LABEL } from './monitoring-alerts.js';

const parses = (query: string): boolean => {
  let broken = false;
  parser.parse(query).iterate({ enter: (node) => { if (node.type.isError) broken = true; } });
  return !broken;
};

describe('the alerts root sets on its own cluster', () => {
  it('watches each of root\'s Koala processes, each service beside them, the disk, memory, failing work and the last backup', () => {
    const ids = ROOT_ALERTS.map((alert) => alert.id);
    for (const process of ROOT_PROCESSES) expect(ids).toContain(`root-${process.service}-down`);
    for (const service of ROOT_SERVICES) expect(ids).toContain(`root-${service}-down`);
    expect(ids).toEqual(expect.arrayContaining(['root-disk', 'root-memory', 'root-workflow-failures', 'root-backup-stale', 'root-backup-none']));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ROOT_RULE_IDS.size).toBe(ids.length);
  });

  it('asks only of root\'s own processes, by their role, so nothing else on the cluster counts as root', () => {
    for (const alert of ROOT_ALERTS.filter((entry) => entry.expr.includes('koala_'))) {
      if (alert.id.startsWith('root-backup') || alert.expr.includes('koala_root_watch_')) continue;
      expect(alert.expr).toContain('koala_role="root"');
    }
  });

  it('says when a part of root\'s watch has gone silent, since when, and when it is not there at all or its mail does not go', () => {
    const alert = (id: string) => ROOT_ALERTS.find((entry) => entry.id === id);
    expect(alert('root-watch-journal-silent')).toMatchObject({
      alert: 'Root_watch_silent',
      expr: 'koala_root_watch_last_seen_seconds{part="journal"} < time() - 900',
      summary: 'Root\'s watch has not reported since {{ $value | humanizeTimestamp }}: nobody is told who signs in to root or uses sudo there',
    });
    expect(alert('root-watch-check-silent')).toMatchObject({ expr: 'koala_root_watch_last_seen_seconds{part="check"} < time() - 900', summary: expect.stringMatching(/^Root's watch has not reported since .*nobody is told what changes on root$/) as unknown });
    expect(alert('root-watch-none')).toMatchObject({ alert: 'Root_watch_silent', expr: 'absent(koala_root_watch_last_seen_seconds)', forMinutes: 15 });
    expect(alert('root-watch-mail')).toMatchObject({ expr: 'koala_root_watch_mail_waiting_seconds > 900' });
  });

  it('shows for an hour that something happened on root, one alert for each kind the watch tells of', () => {
    const events = ROOT_ALERTS.filter((entry) => entry.alert === ROOT_SECURITY_EVENT);
    expect(events.map((entry) => entry.expr)).toEqual(['ssh', 'ssh-refused', 'sudo', 'change'].map((kind) => `koala_root_watch_event_seconds{kind="${kind}"} > time() - 3600`));
    expect(events.map((entry) => entry.summary)).toEqual([
      'Someone signed in to root over SSH at {{ $value | humanizeTimestamp }}; the mail root sent says who and from where',
      'Someone kept trying to sign in to root over SSH and was refused, at {{ $value | humanizeTimestamp }}; the mail root sent says from where',
      'Sudo was used on root at {{ $value | humanizeTimestamp }}; the mail root sent says by whom and for what',
      'Something changed on root at {{ $value | humanizeTimestamp }}; the mail root sent says what',
    ]);
  });

  it('writes every expression as PromQL Prometheus parses', () => {
    for (const alert of ROOT_ALERTS) expect(parses(alert.expr), alert.expr).toBe(true);
  });

  it('puts them in one PrometheusRule in monitoring, each labelled with its id, which the operator stack picks up', () => {
    const manifest = rootAlertsManifest() as { kind: string; metadata: { namespace: string; labels: Record<string, string> }; spec: { groups: Array<{ rules: Array<{ alert: string; expr: string; labels: Record<string, string>; annotations: { summary: string } }> }> } };
    expect(manifest.kind).toBe('PrometheusRule');
    expect(manifest.metadata.namespace).toBe('monitoring');
    expect(manifest.metadata.labels.release).toBe('kube-prometheus-stack');
    const rules = manifest.spec.groups[0]!.rules;
    expect(rules.map((rule) => rule.labels[RULE_LABEL])).toEqual(ROOT_ALERTS.map((alert) => alert.id));
    expect(rules.every((rule) => rule.annotations.summary.length > 0)).toBe(true);
  });
});

describe('the alerts an instance sets on its own cluster', () => {
  it('watches each of its workers by its role, and not its backend, which is what tells anyone about an alert', () => {
    expect(INSTANCE_ALERTS.map((alert) => alert.id)).toEqual(['instance-koala-worker-engine-down', 'instance-koala-worker-cluster-down', 'instance-koala-worker-host-down']);
    for (const alert of INSTANCE_ALERTS) {
      expect(alert.expr).toContain('koala_role="instance"');
      expect(parses(alert.expr), alert.expr).toBe(true);
    }
    expect(INSTANCE_ALERTS.find((alert) => alert.id === 'instance-koala-worker-cluster-down')).toMatchObject({ forMinutes: 5, summary: 'The cluster worker, which deploys your apps, has not reported for 5 minutes' });
    expect([...INSTANCE_RULE_IDS].filter((id) => ROOT_RULE_IDS.has(id))).toEqual([]);
  });

  it('is one PrometheusRule in the monitoring namespace, each rule labelled with its id', () => {
    const manifest = instanceAlertsManifest() as { metadata: { name: string; namespace: string }; spec: { groups: { rules: { labels: Record<string, string> }[] }[] } };
    expect(manifest.metadata).toMatchObject({ name: 'koala-instance-alerts', namespace: 'monitoring' });
    expect(manifest.spec.groups[0]!.rules.map((rule) => rule.labels[RULE_LABEL])).toEqual(INSTANCE_ALERTS.map((alert) => alert.id));
  });
});
