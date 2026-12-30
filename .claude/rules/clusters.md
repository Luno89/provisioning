---
paths:
  - "apps/backend/src/infrastructure/**"
  - "apps/backend/src/instances/**"
  - "apps/frontend/src/features/infrastructure/**"
  - "apps/frontend/src/features/instances/**"
  - "apps/backend/src/workflows/**"
  - "apps/backend/src/activities/**"
  - "packages/cdktf-infra/**"
  - "packages/provision/**"
  - "charts/**"
  - "k8s/**"
  - "scripts/cluster.sh"
  - "scripts/ensure-cluster*"
---

## Clusters

- **`ClusterAccess` is the only way to reach, start, stop or check a cluster, and the only caller of kubectl and helm.** Lint
  refuses either anywhere else. The machine agent, a separate program on the person's machine, is not held to it.
- Every cluster that runs apps has monitoring before an app is deployed on it; an app never goes on without its probe.
- An app's name is unique per owner, and its namespace carries its own id.
- Terraform's state on an instance lives in Kubernetes, a Secret per stack, locked; root keeps it in its data folder.
- **Koala's Terraform runs contact nobody but the person's own back end and cluster, Koala's pinned mirror and the hosts of the
  charts a stack installs**: every command, CDKTF's included, runs with `CONTACTS_NOBODY` (`contacts_nobody` in a script), so none
  reports to or asks HashiCorp, Sentry or npm.
- **Terraform waits on nothing it makes**. Koala watches the rollout itself and stops Terraform the moment a workload can never
  recover.
- Koala's own chart is applied by one install step (machine, self-upgrade and dev alike) with helm waiting on nothing; its setup
  steps are ordinary Jobs per revision that wait on what they need, and putting Koala on a machine is a workflow on root that the
  machine's agent carries out.
- A Koala's platform services and monitoring are set up only by the provision procedure: on every new chart revision, when a piece
  is found missing, and when the person asks; root's ready waits for it. Each service is a CDKTF stack applied through that same
  watch, taking over what is already there; their secrets live in Secrets Koala makes, which the stacks read by name.
- A manifest a stack applies names every field Kubernetes would fill in on anything added to an object an earlier release
  applied: the provider plans what it is not told as absent, and an upgrade fails on what Kubernetes filled in.
- An install of Koala is judged only by the setup of the chart revision the machine says it put on: an earlier revision's setup,
  failed or not, is never what anyone sees of the new one.
