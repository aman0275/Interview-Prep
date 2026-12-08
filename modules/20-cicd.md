# CI/CD and deployment strategies

## Understand

**Continuous integration (CI):** every change is merged often and automatically built and tested, so problems are found in minutes, not at release time. **Continuous delivery:** every change that passes the pipeline *can* be released with a button. **Continuous deployment:** it *is* released automatically. The goal is small, frequent, low-risk changes, because most production incidents are caused by changes, and smaller changes are easier to test, review and roll back.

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

> **Say it** — *"Jenkins gives total control and runs anywhere, but you own the controller, plugin upgrades and agent fleet, and Groovy pipelines get complex. GitHub Actions lives with the code, needs almost no maintenance, has great PR integration and OIDC to the cloud, and scales with hosted or self-hosted runners. For a team already on GitHub I'd pick Actions; Jenkins makes sense where there's heavy existing investment or strict on-premises requirements."*

## Deployment strategies

### The options

| Strategy | How | Downtime | Rollback | Cost | Risk exposure |
|---|---|---|---|---|---|
| **Recreate** | Stop old, start new | Yes | Redeploy old | None extra | All users at once |
| **Rolling** | Replace instances a few at a time | No | Roll back (another rolling update) | Small surge | Gradual, but every user may hit new pods early; two versions live together |
| **Blue-green** | Run a full new environment (green) next to the old (blue); switch traffic at once | No | **Instant** switch back | 2× during the switch | All users at the switch, but instant revert |
| **Canary** | Send a small % of traffic (1% → 5% → 25% → 100%) to the new version, watching metrics | No | Shift traffic back | Small | **Smallest blast radius** |
| **Shadow (mirroring)** | Copy live traffic to the new version; discard its responses | No | Nothing to roll back | Extra capacity | None to users (watch side effects!) |
| **Feature flags** | Deploy code dark; enable per user/percentage at runtime | No | Flip the flag | Flag tooling | Very controlled; decouples deploy from release |

### Blue-green in detail
- On Kubernetes: two Deployments (`orders-blue`, `orders-green`) and switch the Service selector, or use **Argo Rollouts** with `blueGreen` (preview service, promotion, auto-rollback). On AWS: two target groups on an ALB with weighted switching, or CodeDeploy for ECS.
- Problems: double capacity during the switch; **shared database** (both versions must work with the same schema); long-lived connections and sessions; warming caches in green.

### Canary in detail
- Needs traffic splitting by percentage: an ingress or Gateway (weighted backends), a service mesh (Istio `VirtualService` weights), ALB weighted target groups, or Argo Rollouts / Flagger to orchestrate it.
- **Automated canary analysis:** compare the canary's error rate, p99 latency and business metrics against the baseline (Prometheus queries in an Argo Rollouts `AnalysisTemplate`); abort and roll back automatically if worse.
- Watch statistical significance: 1% of low traffic may be too few requests to judge.
- Sticky canaries (by user) avoid users flipping between versions.

```
Argo Rollouts canary steps:  setWeight 5 → pause 5m (analysis) → setWeight 25 → pause 10m (analysis)
                             → setWeight 50 → pause → 100        (any failed analysis → abort → stable)
```

### Feature flags
Separate **deploy** (code is in production) from **release** (users see it). Gradual rollout by percentage, user segment or region; kill switches for risky features; A/B tests. Tools: LaunchDarkly, Unleash, OpenFeature-based, AWS AppConfig. Cost: flag debt, so remove flags after full rollout, and test both paths.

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

### Say it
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

## Traps
- Rebuilding images per environment (staging tested something different from what prod runs).
- `latest` tags in production.
- Blue-green without thinking about the shared database.
- Canary without automated metrics comparison.
- Assuming rollback undoes migrations.
- Long-lived AWS keys stored in CI secrets.
