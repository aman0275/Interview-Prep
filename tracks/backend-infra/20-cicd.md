# CI/CD and deployment strategies

## Understand

**Continuous integration (CI):** every change is merged often and automatically built and tested, so problems are found in minutes, not at release time. **Continuous delivery:** every change that passes the pipeline *can* be released with a button. **Continuous deployment:** it *is* released automatically. The goal is small, frequent, low-risk changes, because most production incidents are caused by changes, and smaller changes are easier to test, review and roll back.

**Why small and frequent is safer, not riskier.** It feels safer to release rarely, after lots of testing. In practice, a release with 200 changes from 15 people is impossible to reason about: when something breaks, you don't know which change caused it, rolling back throws away everyone's work, and the fix itself is a big risky change. A release with one change is easy to review, easy to test, and if it breaks, the cause is obvious and rollback costs nothing. Teams that deploy many times a day have *fewer* and *smaller* incidents. CI/CD is the machinery that makes frequent releases cheap enough to do.

**How the pieces relate to the rest of this programme.** CI produces a tested, scanned, immutable **container image**. CD gets that image into Kubernetes, either by pushing (`helm upgrade` from the pipeline) or through GitOps (the pipeline commits a new image tag and Argo CD syncs it). The **deployment strategy** (rolling, blue-green, canary) decides how traffic moves from the old version to the new one, using readiness probes and graceful shutdown from the Kubernetes modules, and backward-compatible database migrations from the database module.

## What a good pipeline looks like

```
PR opened
  ├─ build + unit tests + lint + static analysis (SAST) + dependency scan
  ├─ build container image, tag with git SHA, scan it (Trivy/ECR), sign it (cosign)
  └─ preview environment / contract tests (optional)
Merge to main
  ├─ push image to registry (immutable tag = SHA, record the digest)
  ├─ deploy to staging → integration + smoke tests
  ├─ (approval gate for prod, if needed)
  └─ progressive deploy to prod (canary) → automated analysis → full rollout or auto-rollback
```

### Principles
- **Build once, deploy many:** the exact same image digest moves from staging to production. Only configuration differs.
- **Immutable artefacts:** never reuse a tag like `latest` or `v1` for different content.
- **Fast feedback:** keep the PR pipeline under ~10 minutes; cache dependencies and Docker layers; run tests in parallel.
- **Shift left on security:** secrets scanning, SAST, dependency and image scanning in CI.
- **No long-lived cloud keys in CI:** use **OIDC federation** (GitHub Actions → AWS IAM role).
- **Everything as code:** pipeline definitions in the repo.

**Why "build once" matters.** If staging and production each run `docker build`, they can get different base-image patches, different dependency versions (a library released between the two builds) or different build flags. What you tested isn't what you shipped. Building once and promoting the same **digest** (`sha256:…`, which identifies the exact bytes) guarantees production runs exactly what passed tests.

**OIDC instead of stored keys, explained.** The old way: create an IAM user, store its access key as a CI secret. That key lives forever, can be leaked from logs or forks, and gives the same access to every job. With OIDC, GitHub issues each workflow run a short-lived signed token saying "I am repo `acme/orders`, branch `main`, environment `prod`". AWS trusts GitHub's OIDC provider and lets that exact repo-and-branch combination assume a specific IAM role for about an hour. No secret is stored anywhere, and a feature branch can't assume the production role.

```yaml
# .github/workflows/deploy.yml (excerpt)
permissions: { id-token: write, contents: read }
jobs:
  deploy:
    environment: prod                         # requires approval, scopes the OIDC claim
    steps:
      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::123456789012:role/gha-deploy-prod
          aws-region: eu-central-1
      - run: helm upgrade --install orders ./chart -f values-prod.yaml --set image.digest=${{ needs.build.outputs.digest }} --atomic --wait
```

> **From your work** — Concrete numbers you can quote: portal CI went from 318 to 170 seconds and EFF CI from 30.8 to 14.9 minutes. Your GitHub Actions workflows deployed to EKS and Elastic Beanstalk, enforced Jira branch-name checks and cleaned up artefacts. At Hashedin you delivered with Jenkins. So you can genuinely compare the two.

## Jenkins vs GitHub Actions (and GitLab CI)

| | Jenkins | GitHub Actions | GitLab CI |
|---|---|---|---|
| Hosting | Self-hosted controller + agents | SaaS with hosted runners, or self-hosted runners | SaaS or self-hosted |
| Pipeline definition | `Jenkinsfile` (Groovy, declarative or scripted) | YAML workflows in `.github/workflows` | `.gitlab-ci.yml` |
| Extensibility | ~1,800 plugins (power and upgrade pain) | Marketplace actions (pin by SHA) | Built-in features, templates |
| Maintenance | You patch and scale the controller, plugins, agents | Minimal | Minimal (SaaS) |
| Integration | Any SCM | Native GitHub events, PRs, environments, OIDC | Native GitLab |
| Cost | Infrastructure + people | Per-minute for hosted runners (free tier) | Per-minute / tiers |
| Best for | Complex on-premises or legacy enterprise pipelines, total control | Teams on GitHub wanting low maintenance | Teams on GitLab |

**Why "pin actions by SHA".** A workflow step `uses: some-org/some-action@v2` runs whatever code that tag points to *today*. If the action's repository is compromised and `v2` is moved to malicious code, your pipeline runs it with your secrets and cloud role. Pinning to a full commit SHA means the code can't change under you; tools like Dependabot can still propose upgrades.

> **Say it** — *"Jenkins gives total control and runs anywhere, but you own the controller, plugin upgrades and agent fleet, and Groovy pipelines get complex. GitHub Actions lives with the code, needs almost no maintenance, has great PR integration and OIDC to the cloud, and scales with hosted or self-hosted runners. For a team already on GitHub I'd pick Actions; Jenkins makes sense where there's heavy existing investment or strict on-premises requirements."*

## Deployment strategies

**What every strategy is trying to control.** When a new version goes out, two questions matter: **how many users are exposed** if it's broken (the blast radius), and **how fast you can undo it** (rollback time). Each strategy trades cost and complexity against those two.

### The options

| Strategy | How | Downtime | Rollback | Cost | Risk exposure |
|---|---|---|---|---|---|
| **Recreate** | Stop old, start new | Yes | Redeploy old | None extra | All users at once |
| **Rolling** | Replace instances a few at a time | No | Roll back (another rolling update) | Small surge | Gradual, but every user may hit new pods early; two versions live together |
| **Blue-green** | Run a full new environment (green) next to the old (blue); switch traffic at once | No | **Instant** switch back | 2× during the switch | All users at the switch, but instant revert |
| **Canary** | Send a small % of traffic (1% → 5% → 25% → 100%) to the new version, watching metrics | No | Shift traffic back | Small | **Smallest blast radius** |
| **Shadow (mirroring)** | Copy live traffic to the new version; discard its responses | No | Nothing to roll back | Extra capacity | None to users (watch side effects!) |
| **Feature flags** | Deploy code dark; enable per user/percentage at runtime | No | Flip the flag | Flag tooling | Very controlled; decouples deploy from release |

```
Rolling:     [v1 v1 v1 v1] → [v2 v1 v1 v1] → [v2 v2 v1 v1] → [v2 v2 v2 v2]      (pods replaced gradually)
Blue-green:  traffic → BLUE (v1)   GREEN (v2) warmed up  →  flip  →  traffic → GREEN (v2), BLUE kept for rollback
Canary:      95% → v1, 5% → v2 → compare metrics → 25% → 50% → 100%  (or back to 0% on bad metrics)
```

### Blue-green in detail
- On Kubernetes: two Deployments (`orders-blue`, `orders-green`) and switch the Service selector, or use **Argo Rollouts** with `blueGreen` (preview service, promotion, auto-rollback). On AWS: two target groups on an ALB with weighted switching, or CodeDeploy for ECS.
- Problems: double capacity during the switch; **shared database** (both versions must work with the same schema); long-lived connections and sessions; warming caches in green.

**Why the shared database is the hard part.** Blue and green are separate app environments but almost always share one database (copying production data live is impractical). So the schema at switch time must work for *both* versions: if green's migration renames a column, blue breaks the moment it runs, and "instant rollback to blue" no longer works. Blue-green only gives instant rollback if migrations are backward compatible.

### Canary in detail
- Needs traffic splitting by percentage: an ingress or Gateway (weighted backends), a service mesh (Istio `VirtualService` weights), ALB weighted target groups, or Argo Rollouts / Flagger to orchestrate it.
- **Automated canary analysis:** compare the canary's error rate, p99 latency and business metrics against the baseline (Prometheus queries in an Argo Rollouts `AnalysisTemplate`); abort and roll back automatically if worse.
- Watch statistical significance: 1% of low traffic may be too few requests to judge.
- Sticky canaries (by user) avoid users flipping between versions.

```
Argo Rollouts canary steps:  setWeight 5 → pause 5m (analysis) → setWeight 25 → pause 10m (analysis)
                             → setWeight 50 → pause → 100        (any failed analysis → abort → stable)
```

```yaml
# AnalysisTemplate: fail the canary if its 5xx rate exceeds 1%
apiVersion: argoproj.io/v1alpha1
kind: AnalysisTemplate
metadata: { name: error-rate }
spec:
  metrics:
  - name: error-rate
    interval: 1m
    failureLimit: 2
    successCondition: result[0] < 0.01
    provider:
      prometheus:
        address: http://prometheus.monitoring:9090
        query: |
          sum(rate(http_requests_total{app="orders",version="canary",status=~"5.."}[2m]))
          / sum(rate(http_requests_total{app="orders",version="canary"}[2m]))
```

**Why automate the analysis.** A human watching dashboards during a canary gets distracted, misreads noise, or isn't there at 6 p.m. Automated analysis checks the same metrics every minute, compares against thresholds or against the stable version, and rolls back in seconds without anyone deciding to. That turns canaries from a ceremony into a safety net.

### Feature flags
Separate **deploy** (code is in production) from **release** (users see it). Gradual rollout by percentage, user segment or region; kill switches for risky features; A/B tests. Tools: LaunchDarkly, Unleash, OpenFeature-based, AWS AppConfig. Cost: flag debt, so remove flags after full rollout, and test both paths.

**Canary vs feature flag.** A canary tests a *new version of the service* on a slice of traffic (infrastructure-level risk: memory leaks, performance, crashes). A feature flag tests a *new behaviour* on a slice of users, inside a version that's already fully deployed (product-level risk: does the new checkout flow confuse people?). Mature teams use both: canary every deploy, flag every risky feature.

<details class="q"><summary>Interview: canary or blue-green — how do you choose?</summary>

Canary when I want the smallest blast radius and can split traffic by percentage with good metrics: most user-facing services with steady traffic. It exposes problems to a few percent of users and rolls back automatically, and it costs little extra capacity. Blue-green when I need an all-or-nothing switch and an instant rollback, and can afford double capacity: for example, a release where mixing versions is risky (a protocol change between two components), or low-traffic services where 5% of traffic is too few requests to judge a canary. In both, database changes must be backward compatible, or the rollback isn't real.

**Follow-up: low-traffic internal service?** Canary analysis has too little data; I'd use blue-green or rolling with strong smoke tests and synthetic checks against the new version before switching.

</details>

## Zero-downtime deployments: the whole checklist

1. **Application:** handle SIGTERM gracefully; stop accepting new requests; finish in-flight work; close connections.
2. **Kubernetes:** readiness probes, `preStop` sleep, adequate `terminationGracePeriodSeconds`, `maxUnavailable: 0`, PDBs, enough replicas.
3. **Load balancer:** deregistration delay matching your longest request.
4. **Backwards compatibility:** for a while, two versions run together, so APIs, message formats and database schema must work with both (N and N−1).
5. **Database migrations: expand and contract**
   - *Expand:* add new columns/tables (nullable, no locks on big tables), deploy code that writes both old and new.
   - *Migrate:* backfill in batches.
   - *Switch:* read from the new structure.
   - *Contract:* in a later release, stop writing the old and drop it.
   - Never rename or drop a column in the same release that stops using it.
6. **Messages and events:** consumers tolerant of unknown fields; schema registry compatibility rules.
7. **Observability during rollout:** dashboards and alerts for the new version specifically; automatic rollback.

**Why "N and N−1" compatibility is the core idea.** During any rolling, canary or blue-green deploy, old and new versions run *at the same time*, against the same database and the same queues. Old pods may read rows new pods wrote; new consumers may get messages old producers sent. And if you roll back, the old version must cope with whatever the new one wrote. So every change must be readable and writable by both the current and previous versions. Expand and contract is just that rule applied to schemas.

### Say it
> **30 seconds** — I deploy small changes often through a pipeline that builds one immutable image, tests and scans it, and promotes the same digest through environments. In production I prefer canaries with automated metric analysis and automatic rollback, plus feature flags to separate deploying from releasing. Zero downtime needs graceful shutdown, readiness probes and backward-compatible changes, especially expand-and-contract database migrations.

> **2 minutes** — For zero downtime, I think about three layers. At the infrastructure layer, rolling or canary updates with readiness probes, `maxUnavailable` zero, a preStop delay so the load balancer stops sending traffic before shutdown, graceful SIGTERM handling and a grace period longer than our longest request. At the compatibility layer, because old and new versions run together, APIs and events must be backward compatible and database changes follow expand and contract: add first, backfill, switch, and only drop in a later release. And at the risk layer, I prefer canaries with automated analysis, Argo Rollouts checking error rate and p99 against the stable version and rolling back on its own, plus feature flags so turning a feature on is separate from deploying it. Blue-green is my choice when I need an instant, all-at-once switch and rollback, and can afford double capacity.

## Scenarios

<details class="q"><summary>How would you deploy a new version without downtime when it includes a column rename?</summary>

Never rename in one step. Release 1: add the new column, write to both old and new, backfill the new column in batches (using `lock_timeout`, batched updates, and `CREATE INDEX CONCURRENTLY` if needed). Release 2: read from the new column (still writing both). Release 3: stop writing the old column. Release 4 (later): drop it. Each release is deployed with a rolling or canary update; each step is independently rollback-safe because the previous version still works with the schema.

</details>

<details class="q"><summary>A canary at 5% shows error rate up from 0.1% to 0.4%. Roll back or continue?</summary>

Roll back (or let automated analysis abort). A 4× increase is significant if the sample size is meaningful; check the request count to be sure it isn't noise. Then investigate using the canary's logs and traces, filtered by version label: is it one endpoint, one dependency, one client type? Note that the canary also exposes risks the error rate doesn't show: latency, saturation, and side effects such as duplicate messages, so look at those before the next attempt.

</details>

<details class="q"><summary>Your pipeline takes 45 minutes and developers batch up changes to avoid it. Fix it.</summary>

Measure each stage. Common wins: cache dependencies and Docker layers (BuildKit cache, registry cache); parallelise and shard tests; split the slow end-to-end suite so it runs post-merge or nightly, keeping fast unit and contract tests on PRs; only build and test affected modules in monorepos; bigger or self-hosted runners; avoid rebuilding images per environment (build once). Set a target, under ~10 minutes for PRs, and track it. Long pipelines lead to big batches, which make deployments riskier, so this is a reliability fix, not just developer experience.

</details>

<details class="q"><summary>Interview: how do you secure a CI/CD pipeline?</summary>

Treat it as production infrastructure, because it can change production. Short-lived credentials via OIDC with roles scoped per repository, branch and environment; no long-lived keys. Least privilege for each job; separate build and deploy permissions. Protected branches and required reviews, and environment approvals for production. Pin third-party actions and base images by SHA or digest; scan dependencies, code, images and IaC; scan for committed secrets. Sign images (cosign) and verify signatures at admission in the cluster, so only images built by the pipeline can run. Don't expose secrets to pull requests from forks. Keep audit logs of who deployed what.

</details>

## Traps
- Rebuilding images per environment (staging tested something different from what prod runs).
- `latest` tags in production.
- Blue-green without thinking about the shared database.
- Canary without automated metrics comparison.
- Assuming rollback undoes migrations.
- Long-lived AWS keys stored in CI secrets.
- Third-party actions referenced by a moving tag rather than a commit SHA.
