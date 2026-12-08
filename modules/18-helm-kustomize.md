# Helm and Kustomize

## Helm

### Understand
A real application on Kubernetes is a dozen YAML files (Deployment, Service, Ingress, ConfigMap, HPA, PDB, ServiceAccount…), and you need slightly different versions per environment. Copy-pasting YAML per environment drifts and breaks. **Helm** is Kubernetes' package manager: it **templates** those manifests, **parameterises** them with values, **packages** them as versioned charts, and **tracks each installation as a release** you can upgrade and roll back.

### Core concepts
- **Chart:** a package of templates plus default values and metadata.
- **Values:** the parameters (`values.yaml` defaults, overridden by environment files and `--set`).
- **Release:** one installation of a chart in a cluster, with a name and a revision history.
- **Repository:** where charts are published: classic HTTP repos (`index.yaml`) or **OCI registries** (ECR, GHCR, Docker Hub), which are now the norm.

### Chart structure
```
mychart/
  Chart.yaml          # name, version (chart), appVersion (app), dependencies
  values.yaml         # defaults
  values.schema.json  # optional: validate values
  templates/
    deployment.yaml   # Go templates
    service.yaml
    hpa.yaml
    _helpers.tpl      # named templates (labels, names)
    NOTES.txt
  charts/             # dependency charts (subcharts)
```

### How it works
1. Helm merges values (chart defaults ← `-f values-prod.yaml` ← `--set`; later wins).
2. Renders templates with the **Go template engine** plus **Sprig** functions (`default`, `toYaml`, `include`, `required`, `tpl`).
3. Sends the manifests to the API server.
4. Stores the release (rendered manifest, values, chart, status) as a **Secret in the release's namespace**, one per revision.

**Helm 3 has no server component.** Helm 2's in-cluster **Tiller** (with cluster-admin rights, a security problem) is gone; Helm uses your kubeconfig and RBAC. **Helm 4** (released late 2025) adds server-side apply, a new WebAssembly-based plugin system and other modernisation while keeping charts compatible; the concepts here hold for both.

### A template snippet
```yaml
# templates/deployment.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ include "app.fullname" . }}
  labels: {{- include "app.labels" . | nindent 4 }}
spec:
  replicas: {{ .Values.replicaCount }}
  template:
    metadata:
      annotations:
        checksum/config: {{ include (print $.Template.BasePath "/configmap.yaml") . | sha256sum }}
    spec:
      containers:
        - name: app
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}"
          resources: {{- toYaml .Values.resources | nindent 12 }}
```
The `checksum/config` annotation makes pods roll when the ConfigMap changes.

### Environment-specific configuration
```
values.yaml          # shared defaults
values-dev.yaml      # replicaCount: 1, small resources, debug logging
values-staging.yaml
values-prod.yaml     # replicaCount: 6, HPA on, PDB, anti-affinity, prod hostnames
helm upgrade --install orders ./chart -n orders -f values.yaml -f values-prod.yaml --set image.tag=$GIT_SHA
```
Keep secrets **out** of values files (reference External Secrets or use SOPS via `helm-secrets`).

### Upgrades, rollbacks and versioning
- `helm upgrade --install` is idempotent: install if missing, upgrade if present.
- `--atomic` (roll back automatically if the upgrade fails; renamed `--rollback-on-failure` in Helm 4) and `--wait` (wait for resources to become ready), with `--timeout`.
- `helm rollback orders 7` creates a **new revision** whose content equals revision 7. It does **not** roll back data or database migrations.
- `helm history`, `helm get values`, `helm get manifest` for inspection.
- **Three-way merge:** Helm 3 compares the old manifest, the new manifest and the live state, so manual edits (`kubectl edit`) are handled more predictably than in Helm 2.
- **Versioning:** `version` in `Chart.yaml` is the **chart's** SemVer (bump on any chart change); `appVersion` is the application's version (informational). Pin dependency versions; commit `Chart.lock`.
- **Hooks:** `pre-install`, `pre-upgrade`, `post-upgrade` (for example a migration Job), with weights and deletion policies. Use carefully: a failing hook fails the release.
- **CRDs:** Helm installs CRDs in `crds/` once and **never upgrades or deletes** them. Manage CRD upgrades separately.

### Helm in CI/CD
```
lint (helm lint, kubeconform, values schema) → render (helm template) → policy checks (OPA/Kyverno, kube-linter)
→ diff against cluster (helm diff plugin) → deploy to staging (upgrade --install --atomic --wait)
→ smoke tests (helm test) → promote same chart + image digest to prod
```
In GitOps, CI doesn't run `helm upgrade`: Argo CD renders the chart itself from Git (or an OCI chart reference) and syncs. **Helmfile** declares many releases per environment in one file.

> **From your work** — Your services used Kubernetes YAML with **kustomize** (carbon-ledger added its HPA through kustomize). If asked about Helm, be straightforward: *"We used kustomize overlays for our own services because they were simple and we wanted plain YAML; I'm comfortable with Helm charts, values files and release management, and I'd choose Helm for anything we distribute or that needs heavy parameterisation."*

### Say it
> **30 seconds** — Helm is Kubernetes' package manager. A chart is a set of templated manifests plus default values; you install it with environment-specific values and it becomes a release with revision history, so you can upgrade with one command and roll back to any previous revision. It's great for packaging and parameterising applications, and for installing third-party software like ingress controllers or Prometheus.

> **2 minutes** — A chart has `Chart.yaml` with the chart version and app version, `values.yaml` with defaults, and Go templates. At install, Helm merges values, chart defaults, then environment files, then `--set`, renders the templates, applies them, and stores the release as a Secret in the namespace. Helm 3 removed Tiller, so it just uses your RBAC. In pipelines I use `helm upgrade --install` with `--atomic` and `--wait`, so a failed rollout reverts itself, and I lint, render and diff before applying. Charts are versioned with SemVer and published to an OCI registry. The things to watch are that rollback doesn't undo database migrations, CRDs aren't upgraded by Helm, and templates can get unreadable, so I keep logic light and validate values with a JSON schema.

## Kustomize

### Understand
Kustomize takes a different approach: **no templates**. You keep plain, valid YAML as a **base** and apply **overlays** that patch it per environment. Built into `kubectl` (`kubectl apply -k`).

```
base/
  deployment.yaml  service.yaml  kustomization.yaml
overlays/
  dev/kustomization.yaml       # replicas: 1, namePrefix: dev-
  prod/kustomization.yaml      # replicas: 6, patches: resources, HPA, PDB
```
```yaml
# overlays/prod/kustomization.yaml
resources: [../../base, hpa.yaml, pdb.yaml]
namespace: orders-prod
images:
  - { name: orders, newTag: "3f2a9c1" }
replicas:
  - { name: orders, count: 6 }
patches:
  - path: resources-patch.yaml
configMapGenerator:
  - { name: orders-config, literals: [LOG_LEVEL=info] }   # name gets a content hash → rolling restart on change
```

### Helm vs Kustomize

| | Helm | Kustomize |
|---|---|---|
| Approach | Templates + values | Plain YAML + patches (overlays) |
| Packaging and distribution | Charts, versioned, in repositories | None (directories in Git) |
| Release tracking and rollback | Yes (revisions) | No (Git and your deploy tool do this) |
| Logic | Conditionals, loops, functions | None by design |
| Readability | Templates can get hard to read | Plain YAML, easy diffs |
| Third-party software | The standard (most projects ship charts) | Rare |
| Learning curve | Go templating | Low |
| Best for | Distributing apps, heavy parameterisation, installing vendor software | Your own services with small per-environment differences |

**Combining them:** Kustomize can inflate Helm charts (`helmCharts:`), or you render a vendor chart with Helm and patch it with Kustomize. Argo CD supports both.

### How to decide (say it)
> *"For third-party software or anything we distribute to other teams, Helm, because charts are versioned packages with values and release history. For our own services where environments differ by a few fields, Kustomize keeps plain YAML that anyone can read and diff. In a GitOps setup, release history matters less because Git is the history, which tilts things toward Kustomize for in-house apps."*

<details class="q"><summary>Scenario: a Helm upgrade failed halfway and the release is stuck in "pending-upgrade". What do you do?</summary>

Find out why: `helm history` and `helm status`, plus `kubectl describe` on resources that didn't become ready (bad image, failing readiness probe, a failed hook). If the deploy process was killed mid-upgrade, the release can remain locked in `pending-upgrade` and block further upgrades. Recover with `helm rollback <release> <last-good-revision>`, which creates a new revision and clears the pending state. Then fix the cause and redeploy with `--atomic --wait --timeout` so failures auto-revert in future. Check for half-applied hooks (migration Jobs) separately, since Helm won't undo their effects.

</details>

## Traps
- Believing `helm rollback` reverts database migrations.
- Secrets committed in `values.yaml`.
- Overly clever templates nobody can read.
- Forgetting the chart `version` vs `appVersion` distinction.
- Expecting Helm to upgrade CRDs.
