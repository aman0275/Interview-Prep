# Terraform and infrastructure as code

## Understand

Clicking through a cloud console doesn't scale: nobody knows what exists, environments drift apart, and recreating anything after a disaster is guesswork. **Infrastructure as code (IaC)** describes infrastructure in version-controlled files, so it's reviewable, repeatable and recoverable. **Terraform** is the most widely used IaC tool: declarative HCL configuration, one workflow across hundreds of providers (AWS, Azure, Kubernetes, Datadog, GitHub…).

**What goes wrong without IaC, concretely.** Someone creates the production VPC, subnets, security groups and database by hand over a few weeks. A year later: nobody remembers why port 8443 is open; staging was "copied" by hand and differs in twenty small ways, so bugs appear only in production; a junior engineer deletes a route table by mistake and nobody knows what it contained; and a region outage means rebuilding everything from memory. With IaC, every resource is in Git with a reviewed history, staging and production come from the same modules, and rebuilding is `terraform apply`.

**Declarative vs imperative.** An imperative script says *how*: "create a VPC, then create 3 subnets, then…". Running it twice creates duplicates, and it can't tell you what changed. Terraform is declarative: you describe *what should exist* ("a VPC with 3 subnets"), and Terraform works out the steps by comparing that with what already exists. Running it twice does nothing the second time. That property (idempotency) is what makes it safe to run in CI on every change.

## How it works

```
 .tf files (desired state) ─┐
                            ├─► terraform plan ─► diff (create / update / replace / destroy)
 state file (what TF manages)┤        │
                            │        ▼
 real infrastructure ◄──────┘  terraform apply ─► providers call cloud APIs ─► state updated
       (refreshed via provider APIs)
```

### Architecture
- **Terraform Core:** parses HCL, builds a **dependency graph (DAG)** of resources, computes the plan, and walks the graph, running independent operations in parallel (10 by default).
- **Providers:** plugins (separate processes, talking to Core over gRPC) that translate resources into API calls: `hashicorp/aws`, `hashicorp/kubernetes`, `hashicorp/helm`. Pinned in `required_providers` and locked in `.terraform.lock.hcl`.
- **State:** a JSON file mapping each resource address (`aws_sqs_queue.jobs`) to the real object's ID and attributes. Terraform needs it to know what it manages, to compute diffs, and to track dependencies and metadata.

**Why state exists at all.** Your code says `resource "aws_sqs_queue" "jobs" { name = "jobs" }`. When you run `plan`, Terraform must answer: does this queue already exist, and is it *the one I created*? The code has no AWS ID in it. State is the mapping: `aws_sqs_queue.jobs → https://sqs…/jobs`. Without it, Terraform couldn't tell "already created" from "needs creating", couldn't detect that you deleted a resource from the code (so it should destroy it), and couldn't tell resources it manages from ones someone else created. State is Terraform's memory.

```json
"resources": [{
  "type": "aws_sqs_queue", "name": "jobs",
  "instances": [{ "attributes": {
      "id": "https://sqs.eu-central-1.amazonaws.com/123456789012/jobs",
      "visibility_timeout_seconds": 300 } }]
}]
```

### The workflow
1. `terraform init`: download providers and modules, configure the backend.
2. `terraform fmt` / `validate`: style and syntax.
3. `terraform plan`: refresh real state, compare with config, show the diff. Save it with `-out=plan.tfplan` so apply runs exactly what was reviewed.
4. `terraform apply plan.tfplan`: execute.
5. `terraform destroy`: remove everything in this configuration (rarely in production; guard it).
6. `terraform import` / `import` blocks: bring existing resources under management.

**Reading a plan: the symbols that matter.**

```
  + create                       aws_sqs_queue.dlq will be created
  ~ update in-place              aws_sqs_queue.jobs: visibility_timeout_seconds 30 → 300
-/+ destroy and then create      aws_db_instance.main must be REPLACED
      ~ storage_encrypted = false -> true # forces replacement
  - destroy                      aws_s3_bucket.old_logs will be destroyed
Plan: 1 to add, 1 to change, 1 to destroy.
```

`~` is usually safe. `-/+` on anything holding data (a database, a volume, a bucket) means data loss unless you've planned a migration; the line marked `# forces replacement` tells you why. Reading every `-/+` and `-` in a production plan is the most important habit in Terraform.

### The language building blocks
| Block | Purpose |
|---|---|
| `provider` | Configure a provider (region, credentials, assumed role) |
| `resource` | Something Terraform creates and manages |
| `data` | Read something that exists (AMI ID, VPC, caller identity) |
| `variable` | Inputs (with types, defaults, `validation`, `sensitive`) |
| `locals` | Computed values within a module |
| `output` | Values exported (to the user, or to other configurations) |
| `module` | A reusable group of resources with inputs and outputs |
| `count` / `for_each` | Create multiple instances (prefer `for_each` with maps: stable keys, no index shifting) |
| `lifecycle` | `prevent_destroy`, `create_before_destroy`, `ignore_changes`, `replace_triggered_by` |
| `depends_on` | Explicit dependency when it isn't visible through references |
| `moved`, `import`, `removed` blocks | Refactor addresses, adopt resources, stop managing without destroying, all in code |

**`count` vs `for_each`, shown.** With `count`, instances are identified by position:

```hcl
variable "queues" { default = ["orders", "billing", "emails"] }
resource "aws_sqs_queue" "q" {
  count = length(var.queues)
  name  = var.queues[count.index]        # q[0]=orders, q[1]=billing, q[2]=emails
}
# Remove "billing" → emails moves from q[2] to q[1] → Terraform renames/recreates q[1] and destroys q[2]
```

With `for_each`, instances are identified by key, so removing one doesn't disturb the others:

```hcl
resource "aws_sqs_queue" "q" {
  for_each = toset(["orders", "billing", "emails"])
  name     = each.key                    # q["orders"], q["billing"], q["emails"]
}
# Remove "billing" → only q["billing"] is destroyed
```

**A small module, and how it's used.** A module is a folder of `.tf` files with inputs and outputs, like a function:

```hcl
# modules/sqs-with-dlq/main.tf
variable "name"              { type = string }
variable "max_receive_count" { type = number, default = 5 }
resource "aws_sqs_queue" "dlq" { name = "${var.name}-dlq", message_retention_seconds = 1209600 }
resource "aws_sqs_queue" "main" {
  name = var.name
  redrive_policy = jsonencode({ deadLetterTargetArn = aws_sqs_queue.dlq.arn, maxReceiveCount = var.max_receive_count })
}
output "queue_url" { value = aws_sqs_queue.main.url }

# envs/prod/main.tf
module "jobs_queue" {
  source = "git::https://github.com/acme/infra-modules.git//sqs-with-dlq?ref=v1.3.0"   # pinned version
  name   = "jobs"
}
```

Every queue in the company now gets a DLQ with sensible retention by default, and improving the module improves every caller that upgrades.

### Dependencies
Terraform infers dependencies from **references**: if a subnet uses `aws_vpc.main.id`, the VPC is created first. Use `depends_on` only for hidden dependencies (for example an IAM policy that must exist before a Lambda can run). Destroy runs in reverse order.

## State management and remote backends

Local state breaks for teams: no sharing, no locking, secrets on laptops. Use a **remote backend**:

```hcl
terraform {
  required_version = ">= 1.10"
  backend "s3" {
    bucket       = "acme-tfstate-prod"
    key          = "network/terraform.tfstate"
    region       = "eu-central-1"
    encrypt      = true
    use_lockfile = true      # native S3 locking (Terraform 1.10+); the DynamoDB lock table is now deprecated
  }
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 6.0" }
  }
}
```
- **Locking** prevents two applies corrupting state. Historically a DynamoDB table; since Terraform 1.10, S3 conditional writes provide native lock files.
- **Versioning** on the bucket lets you recover a corrupted state.
- **Encryption and strict IAM:** state contains secrets in plain text (database passwords, keys). Treat the bucket as sensitive.
- **Split state** by blast radius and change frequency: network, data, platform (EKS), apps. Read across with `terraform_remote_state` or, better, data sources or SSM parameters.
- **State commands:** `state list/show`, `state mv` (or `moved` blocks), `state rm` (or `removed` blocks), `force-unlock` (only after confirming no apply is running).
- **Drift:** `plan` reveals changes made outside Terraform; `plan -refresh-only` shows and accepts them into state without changing infrastructure.

**Why locking matters, as a story.** Alice and Bob both run `apply` at the same moment. Both read state version 41. Alice adds a subnet and writes version 42. Bob, still working from 41, adds a security group and writes his own version 42, which doesn't contain Alice's subnet. Now the subnet exists in AWS but not in state: Terraform has forgotten it, and the next plan may try to create it again (and fail) or never manage it. A lock means Bob's apply waits (or fails fast) until Alice's finishes.

**Why split state.** One state file for the whole company means every `plan` refreshes thousands of resources (slow), every apply can in principle touch everything (a mistake in an app change could modify the VPC), and only one person can apply at a time. Split by how often things change and how bad a mistake would be: the network changes rarely and is critical; app infrastructure changes daily.

**Refactoring without destroying: `moved` blocks.** Renaming `aws_sqs_queue.jobs` to `aws_sqs_queue.ingest_jobs` in code would normally plan a destroy and a create. A `moved` block tells Terraform it's the same object under a new address:

```hcl
moved {
  from = aws_sqs_queue.jobs
  to   = aws_sqs_queue.ingest_jobs
}
```

## Managing multiple environments

| Approach | How | Pros | Cons |
|---|---|---|---|
| **Directory per environment** (recommended) | `envs/dev`, `envs/prod` each call shared modules with different variables and their own backend | Clear isolation, separate state and credentials, different module versions per env | Some repetition |
| **Workspaces** | Same config, `terraform workspace select prod` switches state | Little duplication | Same code and backend for all; easy to apply to the wrong one; can't vary structure much |
| **Terragrunt** | Wrapper that keeps backend and inputs DRY across many stacks | Scales to many stacks and accounts | Another tool |
| **Separate AWS accounts per environment** | Combined with any of the above; provider `assume_role` per env | Strongest isolation (blast radius, IAM, billing) | Account setup (AWS Organizations, Control Tower) |

```
infra/
  modules/            # versioned, reusable: vpc, eks, rds, sqs-with-dlq
  envs/
    preprod/  main.tf  backend.tf  terraform.tfvars
    prod/     main.tf  backend.tf  terraform.tfvars
```

**How a change flows through environments.** A module change is released as a new version (`v1.4.0`). Preprod's `main.tf` is bumped to `v1.4.0` in a PR; CI posts the plan; it's reviewed, merged and applied. After it has run in preprod for a while, the same bump is made in prod's `main.tf`, with its own plan and approval. Because each environment pins its own module version, prod only changes when someone deliberately promotes it.

> **From your work** — nexus was entirely Terraform across **separate preprod and prod AWS accounts** in eu-central-1; carbon-ledger's Terraform covered EKS, ECR, SQS and IRSA, and Karpenter's IAM was in Terraform too. That is precisely the "multi-account, multi-environment" story interviewers want. Prepare a 60-second walk-through of how a change moved from preprod to prod.

## Terraform with AWS and Kubernetes

- **EKS** clusters are usually built with the community `terraform-aws-modules/eks` module: cluster, managed node groups (or a small system node group for Karpenter), add-ons (VPC CNI, CoreDNS, kube-proxy, EBS CSI), access entries, and IRSA or **EKS Pod Identity** roles.
- **The chicken-and-egg problem:** the `kubernetes` and `helm` providers need the cluster's endpoint and credentials, which don't exist until the cluster is created. Configuring them from the cluster's outputs in the same apply works but is fragile (plans fail when the cluster is being replaced). Best practice: **separate stacks**: (1) network, (2) cluster, (3) cluster add-ons and platform (Karpenter, controllers), and let **Argo CD** deploy apps.
- **IRSA / Pod Identity:** Terraform creates an IAM role with a trust policy for a specific Kubernetes service account, so pods get scoped AWS permissions without node-wide credentials.
- Terraform for **infrastructure**, Helm or GitOps for **applications**. Don't manage frequently changing app deployments from Terraform.

```
Stack 1: network      → VPC, subnets, NAT, endpoints               (changes rarely)
Stack 2: cluster      → EKS control plane, system node group, IRSA  (reads stack 1 outputs)
Stack 3: platform     → Karpenter, AWS LB Controller, ExternalDNS,  (reads stack 2 outputs)
                        External Secrets, Argo CD
Apps                  → Argo CD syncs Helm/Kustomize from Git      (changes many times a day)
```

## Best practices for production

- **Modules:** small and focused, versioned (git tags or a registry), with typed and validated variables and documented outputs. Don't wrap a single resource in a module.
- **Pin versions:** Terraform, providers (`~>`), and modules. Commit the lock file.
- **CI/CD for Terraform:** on PR: `fmt -check`, `validate`, `tflint`, security scanning (Checkov, Trivy), `plan` posted as a PR comment (Atlantis, Terraform Cloud/HCP, Spacelift, or GitHub Actions). On merge: `apply` the saved plan. **OIDC** from CI to AWS (no long-lived keys). Manual approval for prod.
- **Protect important resources:** `prevent_destroy`, deletion protection on databases, separate state for stateful resources.
- **Tags everywhere** (`default_tags` in the AWS provider) for cost allocation.
- **No secrets in code:** generate them in Secrets Manager, or reference them; mark variables `sensitive` (they still end up in state).
- **Review plans carefully:** look for `-/+` (**replace**), which on a database means data loss. Know which attribute changes force replacement.
- **Policy as code:** OPA/Conftest or Sentinel to block public S3 buckets, unencrypted volumes, oversized instances.
- **Drift detection:** a scheduled `plan` that alerts on differences.

## Compare: Terraform vs CloudFormation (and CDK, Pulumi, OpenTofu)

| | Terraform | CloudFormation | AWS CDK | Pulumi |
|---|---|---|---|---|
| Language | HCL (declarative) | JSON/YAML | TypeScript, Python, Java… compiles to CloudFormation | General-purpose languages |
| Clouds | Any (multi-provider) | AWS only | AWS (CDK for Terraform exists) | Any |
| State | You manage (S3 backend) or HCP | Managed by AWS (stacks) | Managed by CloudFormation | Pulumi Cloud or self-managed |
| Rollback on failure | No automatic rollback; fix forward | Automatic stack rollback | Same as CloudFormation | No automatic rollback |
| New AWS features | Usually fast through the provider | Sometimes lags (now usually same day for many services) | Same as CloudFormation | Fast (uses Terraform or native providers) |
| Drift detection | `plan` | Drift detection feature | Same as CloudFormation | `refresh` |
| Ecosystem | Huge module registry; non-AWS providers (Datadog, GitHub, Cloudflare) | AWS-native, StackSets for multi-account | Constructs library | Growing |
| Licence | BSL since 2023 (OpenTofu is the open-source fork) | AWS service | Open source | Open source core |

### How to decide
- **Multi-cloud or many SaaS providers**, or the organisation already uses Terraform → Terraform (or OpenTofu).
- **AWS-only, want AWS to manage state and roll back failures**, tight integration with AWS services like Service Catalog and StackSets → CloudFormation.
- **Developers prefer real programming languages** and want higher-level abstractions → CDK (AWS) or Pulumi (any cloud).

> **30 seconds** — Terraform is declarative infrastructure as code that works across clouds and SaaS providers. You describe the desired resources in HCL, `plan` shows a diff against what exists using the state file, and `apply` makes the changes, ordering them by a dependency graph. In a team, state lives in a remote backend like S3 with locking and encryption, environments are separate directories calling shared versioned modules, and every change goes through a reviewed plan in CI.

> **2 minutes (Terraform vs CloudFormation)** — Both are declarative. CloudFormation is AWS-only, AWS manages the state for you, and failed deployments roll back automatically, which is genuinely nice. Terraform works across AWS, Kubernetes, Cloudflare, GitHub, Datadog and so on with one workflow and a huge module ecosystem, and its plan output is very readable, but you own the state file, which holds secrets and needs locking, and a failed apply leaves you partially applied to fix forward. I'd pick CloudFormation or CDK for an AWS-only shop that values managed state and rollback, and Terraform when infrastructure spans providers or the team already knows it.

<details class="q"><summary>Interview: what is Terraform state, why is it needed, and how do you protect it?</summary>

State is Terraform's record of which real resources it manages and their attributes: a map from resource addresses in code to real IDs in the cloud. It's needed to compute diffs (what exists vs what's declared), to know what to destroy when code is removed, and to handle dependencies and metadata efficiently without querying everything by name. Because it contains every attribute, including secrets like generated database passwords, and because losing or corrupting it means Terraform loses track of infrastructure, I store it in a remote backend (S3) with encryption, versioning (to recover a bad version), locking (to stop concurrent applies), tight IAM, and separate state files per stack and environment. Only CI applies; people get read-only access.

**Follow-up: what happens if you delete the state file?** Terraform thinks nothing exists, so the next plan proposes to create everything, which fails on names that already exist or creates duplicates. Recovery is restoring a previous version from the versioned bucket, or re-importing every resource.

</details>

<details class="q"><summary>Interview: Terraform apply failed halfway. What state are you in?</summary>

Partially applied. Terraform doesn't roll back: resources created before the failure exist and are recorded in state; the failing resource may or may not exist (sometimes it's created but marked "tainted", so the next apply replaces it); later resources weren't attempted. I read the error, fix the cause (a permission, a quota, a bad value), and run plan again: it shows only what's still needed, because state reflects what succeeded. That's "fix forward". It's why plans should be small and focused, and why CloudFormation's automatic rollback is a real advantage in some teams.

</details>

## Scenarios

<details class="q"><summary>Someone changed a security group in the console. What happens on the next plan, and what should you do?</summary>

`plan` refreshes state from AWS, sees the live rule differs from the config, and proposes to revert it to match the code. First decide which is right: if the manual change was an emergency fix that should stay, add it to the code and apply (the plan then shows no changes). If it was wrong, apply to revert. Then prevent repeats: restrict console write access in production, and run scheduled drift-detection plans that alert.

</details>

<details class="q"><summary>Two engineers ran apply at the same time and state is corrupted. How do you recover, and prevent it?</summary>

Stop all applies. With a versioned S3 bucket, restore the last good state version, then run `plan` to see what reality looks like relative to it; import or `state rm` anything created or destroyed in the conflicting runs until `plan` is clean. Prevent it with state locking (S3 native lockfile or DynamoDB), and by only applying from CI (one pipeline per stack, serialised), never from laptops.

</details>

<details class="q"><summary>You need to bring an existing, hand-built RDS instance under Terraform without downtime.</summary>

Write the `aws_db_instance` resource to match the real settings, add an `import` block with the instance ID (Terraform 1.5+; `terraform plan -generate-config-out` can draft the HCL), and run `plan`. Iterate on the config until the plan shows **no changes**, especially no replacement (`-/+`) caused by an attribute that forces a new resource. Add `prevent_destroy` and deletion protection. Apply (which only records it in state). Put it in its own state so app changes can't touch it.

</details>

<details class="q"><summary>A plan shows an RDS database will be replaced. What do you do?</summary>

Stop and read why: the plan marks which attribute "forces replacement" (for example a changed identifier, engine, storage encryption, subnet group, or an availability zone). Usually the fix is in code: revert the attribute, use `ignore_changes` for attributes managed elsewhere, or use a `moved` block if it's an address refactor rather than a real change. If replacement is genuinely required (enabling encryption on an unencrypted DB), plan a migration: snapshot, restore to a new instance, cut over, and remove the old one, not a blind apply. `prevent_destroy` exists to catch this.

</details>

## Traps
- Committing state or `.tfvars` with secrets to Git.
- Using `count` with lists (removing one element shifts indexes and recreates resources); prefer `for_each`.
- One giant state file for everything (slow plans, huge blast radius).
- Applying from laptops.
- Not reading replacements in plans.
- Managing Kubernetes app releases through Terraform.
- Renaming resources in code without a `moved` block (Terraform destroys and recreates them).
