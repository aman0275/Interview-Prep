# Helm and Kustomize

**The problem both tools solve.** One service on Kubernetes isn't one file. It's a Deployment, a Service, an Ingress or HTTPRoute, a ConfigMap, an HPA, a PDB, a ServiceAccount, maybe a NetworkPolicy: a dozen YAML files. And you need them in three environments that differ in a few places: dev has 1 replica and debug logging, production has 6 replicas, an HPA and a real hostname. If you copy the folder three times and edit by hand, the copies drift apart: someone fixes a probe in production and forgets staging, and now staging no longer tests what production runs. Helm and Kustomize both keep **one source of truth** with **small, explicit per-environment differences**. They just do it in opposite ways: Helm with **templates and values**, Kustomize with **plain YAML and patches**.

## Helm

### Understand
A real application on Kubernetes is a dozen YAML files (Deployment, Service, Ingress, ConfigMap, HPA, PDB, ServiceAccount…), and you need slightly different versions per environment. Copy-pasting YAML per environment drifts and breaks. **Helm** is Kubernetes' package manager: it **templates** those manifests, **parameterises** them with values, **packages** them as versioned charts, and **tracks each installation as a release** you can upgrade and roll back.

> **Analogy** — Helm is like `apt` or `brew` for Kubernetes. A **chart** is the package, **values** are the install options, a **release** is one installed copy, and the **repository** is where packages are published. `helm install prometheus …` is the Kubernetes equivalent of `brew install …`, except the options let you shape what gets installed.

### Core concepts
- **Chart:** a package of templates plus default values and metadata.
- **Values:** the parameters (`values.yaml` defaults, overridden by environment files and `--set`).
- **Release:** one installation of a chart in a cluster, with a name and a revision history.
- **Repository:** where charts are published: classic HTTP repos (`index.yaml`) or **OCI registries** (ECR, GHCR, Docker Hub), which are now the norm.

**How they relate.** One chart can be installed many times as different releases: the same `postgres` chart installed as `orders-db` and `billing-db`, each with its own values. Each `helm upgrade` of a release creates a new **revision**; Helm keeps the history so you can see what changed and roll back.

```
Chart "orders" v1.4.0  +  values-prod.yaml  ──render──►  manifests  ──apply──►  release "orders" (revision 12)
                          values-dev.yaml   ──render──►  manifests  ──apply──►  release "orders" in dev (revision 40)
```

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

**Value precedence with an example.** `values.yaml` says `replicaCount: 2`; `values-prod.yaml` says `replicaCount: 6`; the pipeline passes `--set replicaCount=8`. Result: 8. Later sources win, field by field; maps are merged deeply, but lists are replaced as a whole (a common surprise: overriding one item of a list in an environment file replaces the entire list).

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

**Reading the template, line by line.** `{{ include "app.fullname" . }}` calls a named helper from `_helpers.tpl`, so every resource gets consistently generated names and labels. `.Values.replicaCount` reads a value. `default .Chart.AppVersion` falls back to the chart's app version if no image tag is given. `toYaml … | nindent 12` dumps a whole block of values (the resources map) as YAML, indented correctly; indentation mistakes are the most common Helm bug, which is why `helm template` and `helm lint` belong in CI. The checksum annotation solves the "ConfigMap changed but pods didn't restart" problem: a different config produces a different hash, which changes the pod template, which triggers a rolling update.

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

**What happens during `helm upgrade --install --atomic --wait`:**

```
1. Merge values, render templates
2. Compare with the previous revision's manifest and the live objects (three-way merge)
3. Run pre-upgrade hooks (e.g. a migration Job), wait for them
4. Apply changed objects → Deployment starts a rolling update
5. --wait: block until Deployments are rolled out and pods Ready (or --timeout)
6a. Success → record revision N+1 as "deployed"
6b. Failure → --atomic: roll back to revision N automatically, mark N+1 "failed"
```

**Why rollback doesn't undo migrations.** Helm only knows about Kubernetes objects. A migration Job that altered a table did something to the database, not to Kubernetes. Rolling the release back restores the old Deployment, which now runs old code against the new schema. That's why migrations must be backward compatible (expand and contract): the previous app version must still work with the new schema.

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

<details class="q"><summary>Interview: how would you structure Helm charts for 30 microservices?</summary>

Avoid 30 hand-written charts that drift. Build one shared **library chart** (or a common "service" chart) containing the standard Deployment, Service, HPA, PDB, ServiceMonitor and NetworkPolicy templates with platform defaults baked in: probes, resource requests, security context, topology spread. Each service then has a small chart (or just a values file) that depends on it and sets only what differs: image, ports, env, scaling. Version the shared chart with SemVer and publish it to an OCI registry, so services adopt upgrades deliberately. Validate values with a JSON schema and test rendering in CI. This gives consistency across teams while keeping each service's config small.

**Follow-up: the risk?** A change to the shared chart can affect every service at once, so it needs its own tests, a changelog and staged rollout, and services should pin a version rather than float on the latest.

</details>

## Kustomize

### Understand
Kustomize takes a different approach: **no templates**. You keep plain, valid YAML as a **base** and apply **overlays** that patch it per environment. Built into `kubectl` (`kubectl apply -k`).

**Why "no templates" is the point.** A Helm template isn't valid YAML until it's rendered, so you can't read it at a glance or validate it directly, and logic creeps in (`if`, `range`, nested `include`s). Kustomize's base is real Kubernetes YAML you could apply as-is. An overlay says "take the base, and change these specific fields". Anyone who knows Kubernetes can read it, and a diff shows exactly what differs between environments.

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

```yaml
# overlays/prod/resources-patch.yaml  (a strategic merge patch: only the fields to change)
apiVersion: apps/v1
kind: Deployment
metadata: { name: orders }
spec:
  template:
    spec:
      containers:
      - name: orders
        resources:
          requests: { cpu: "1", memory: 2Gi }
          limits:   { memory: 2Gi }
```

**How Kustomize builds the output.** It loads the base resources, adds the overlay's extra resources (HPA, PDB), applies transformations (namespace, name prefixes, common labels, image tags, replica counts), applies patches by matching kind and name, and generates ConfigMaps and Secrets with a content hash in their name. Because the hash changes when the content changes, and Kustomize rewrites every reference to the new name, pods roll automatically: the same problem Helm's checksum annotation solves.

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

<details class="q"><summary>Interview: a vendor's Helm chart doesn't expose a setting you need (say, a toleration). What do you do?</summary>

First check the chart's values carefully and its newer versions; many charts accept generic `extraEnv`, `tolerations` or `podAnnotations`. If not: render the chart with Helm and patch the output with Kustomize (or use Kustomize's `helmCharts` support, or Argo CD's Kustomize-over-Helm), which avoids forking. As a last resort, fork the chart, but then you own keeping it in sync with upstream, so contribute the option upstream too. Avoid hand-editing objects in the cluster: the next upgrade will overwrite it, and GitOps will revert it.

</details>

<details class="q"><summary>Scenario: a Helm upgrade failed halfway and the release is stuck in "pending-upgrade". What do you do?</summary>

Find out why: `helm history` and `helm status`, plus `kubectl describe` on resources that didn't become ready (bad image, failing readiness probe, a failed hook). If the deploy process was killed mid-upgrade, the release can remain locked in `pending-upgrade` and block further upgrades. Recover with `helm rollback <release> <last-good-revision>`, which creates a new revision and clears the pending state. Then fix the cause and redeploy with `--atomic --wait --timeout` so failures auto-revert in future. Check for half-applied hooks (migration Jobs) separately, since Helm won't undo their effects.

</details>

## Traps
- Believing `helm rollback` reverts database migrations.
- Secrets committed in `values.yaml`.
- Overly clever templates nobody can read.
- Forgetting the chart `version` vs `appVersion` distinction.
- Expecting Helm to upgrade CRDs.
- Overriding one item of a list in an environment values file and wiping the rest of the list.
