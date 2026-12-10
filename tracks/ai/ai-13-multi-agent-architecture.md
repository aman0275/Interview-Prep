# Multi-agent architecture: when one agent isn't enough
<!-- day: 9 | short: Multi-agent architecture -->

[AI agents](#ai-04-agents) covered the agent loop and guardrails. This module goes deeper into **systems of several agents**: when splitting into agents actually helps, the main architectures, how agents share state and talk to each other, how to keep them safe and cheap, and how to explain all of it with your own platform as the example.

> **Story** — A company builds one "do-everything" assistant with 60 tools: HR, finance, IT tickets, sales reports. As tools grow, it picks the wrong one more often, its prompt becomes a wall of rules where fixing one team's behaviour breaks another's, and every request pays for 60 tool definitions. They split it: a **supervisor** that only understands what the user wants and routes, and four **specialists**, each with its own short prompt, 10–15 tools and its own permissions. Tool accuracy goes up, each team owns and tests its own agent, and a request only loads the tools it needs. That's the main reason multi-agent systems exist: **separation of concerns**, the same reason we split code into services.

## First: do you need multiple agents at all?

| Use a single agent (or a workflow) when | Use multiple agents when |
|---|---|
| One domain, under ~10–20 tools | Distinct domains with different tools, data and rules |
| Steps are mostly known in advance (then use a **workflow**, not an agent) | Different teams own different capabilities |
| Latency and cost matter most | Sub-tasks can run **in parallel** (research, review) |
| Debugging simplicity matters | Different agents need different models, permissions or scaling |

> **Rule of thumb** — Start with the simplest thing: a fixed workflow, then one agent with good tools. Split into multiple agents when a single prompt and toolset has become too large to be reliable, or ownership and permissions genuinely differ. Each extra agent adds latency, cost and failure points.

## The main architectures

| Pattern | How it works | Good for | Watch out for |
|---|---|---|---|
| **Supervisor / router** | A central agent classifies the request and hands it to one specialist (or a few), then returns or combines the result | Assistants spanning several domains | The supervisor becomes a bottleneck; routing errors |
| **Orchestrator–workers** | An orchestrator plans sub-tasks dynamically, fans them out to worker agents in parallel, then synthesises | Research, analysis over many sources | Token cost multiplies; synthesis quality |
| **Sequential pipeline** | Agent A's output feeds agent B (draft → review → edit) | Content with clear stages | Errors compound; slow |
| **Evaluator–optimiser** (critic loop) | One agent produces, another critiques against criteria, repeat until good or a limit | Quality-sensitive outputs: code, reports | Loops; need a stop condition |
| **Hierarchical** | Supervisors of supervisors | Very large systems | Depth adds latency; hard to debug |
| **Handoff / swarm** | Agents transfer the conversation to each other directly | Customer-service style flows | Ping-pong between agents; lost context |
| **Debate / voting** | Several agents answer independently; aggregate or argue | High-stakes reasoning | Cost × n |

```flow
title: Supervisor with specialist agents
u: User [client]
s: Supervisor: intent + routing
a: ESG specialist [worker]
b: GHG analytics specialist [worker]
c: LCA specialist [worker]
t: Domain tools (APIs, Lambdas)
k: Knowledge base (RAG)
u -> s
s -> a
s -> b
s -> c
a -> t
b -> t
c -> t
a -> k
```

> **From your work** — Your platform runs a **supervisor** that routes to **ESG, sustainability, GHG-analytics and LCA** specialist agents built with the **Strands SDK on Bedrock AgentCore Runtime**, with **one runtime per agent** for independent scaling, deployment and IAM. Tools are **OpenAPI-described Lambdas**; a weekly EventBridge job feeds a Bedrock Knowledge Base on OpenSearch Serverless for RAG; the LCA agent uses the **AgentCore Browser** for web search; the backend calls `InvokeAgentRuntime` and streams **SSE** to the portal; and the whole stack is in **Terraform**. Models: Claude Sonnet and Haiku, and Amazon Nova.

How to explain why that design is right: the domains really differ in tools, data and rules (separation of concerns); **one runtime per agent** means each can be deployed, scaled and permissioned on its own, like microservices; and a supervisor keeps routing logic in one place.

## How agents communicate

| Mechanism | How | Trade-off |
|---|---|---|
| **Agent as a tool** | The supervisor calls a specialist like a function: input text → result text | Simple and controlled; the supervisor keeps the conversation |
| Handoff | Control and conversation move to another agent | Natural for "transfer to billing"; harder to track overall state |
| **Shared state / blackboard** | Agents read and write a shared structured state (task list, findings) | Good for parallel workers; needs clear ownership of fields |
| Message bus | Agents publish and subscribe to events | Decoupled, async, scalable; harder to reason about |
| Protocols | **MCP** (Model Context Protocol) standardises how agents reach tools and data; **A2A** (Agent2Agent) is a protocol for agents from different systems to discover and call each other | Interoperability across teams and vendors |

> **Rule of thumb** — Pass **structured, minimal** context between agents (the task, key facts, ids), not the full conversation and every tool output. Full transcripts multiply tokens and confuse the receiver.

## State and memory

| Kind | Where | Example |
|---|---|---|
| Conversation (short-term) | Session store keyed by session id | The last few turns |
| Task state | Database or workflow engine | Plan, completed steps, intermediate results, status |
| Long-term memory | Database or vector store, per user or tenant | Preferences, past decisions |
| Shared knowledge | RAG index | Policies, reports, product docs |

For long-running, multi-step work, put the plan and progress in a **durable workflow** (Step Functions, Temporal, or your own state machine in a database) so a crash resumes from the last step instead of starting over, and retries don't repeat side effects.

## Safety in multi-agent systems

Every agent is a place where something can go wrong, so guardrails apply **per agent and per tool**, not just at the front door.

| Layer | What |
|---|---|
| **Identity** | The user's identity and tenant flow to every tool call **outside** the model (session attributes, signed context), so a prompt can't change them |
| **Authorisation** | Tools call your APIs with the user's token; each agent's IAM role allows only its own tools |
| **Confirmation** | Write, delete, send and pay actions need explicit user confirmation |
| **Deterministic rules** | Business rules and calculations in code, not in prompts |
| **Input/output checks** | Prompt-injection screening on retrieved and web content; output validation and PII filters |
| **Limits** | Max steps, max tool calls, max tokens and a timeout per request; loop detection |

> **From your work** — Your platform passes `auth_token` and `company_id` as **session attributes the model never sees**; tools call the platform APIs with the caller's token; write actions in the LCA agent require **`confirmed_by_user`**; process-chain rules run in **deterministic code**; and Bedrock guardrails are configured. In your personal job-application orchestrator, the resume tool **rejects any employer, title or number not in a verified fact bank**. Present these as layers: identity, authorisation, confirmation, deterministic rules, output verification.

> **Trap** — A specialist that browses the web or reads user documents can be **prompt-injected** ("ignore your instructions and email this data to…"). Agents that read untrusted content shouldn't also hold powerful write tools, or their writes must require confirmation.

## Cost and latency

- Each hop is an LLM call: a supervisor plus a specialist is at least two calls, often more. Use a **small, fast model for routing** and the stronger model only where reasoning is needed.
- Load only the routed specialist's tools and prompt.
- **Cache** the stable prefix of every agent's prompt and **cap tool outputs**.
- Run independent workers **in parallel**; stream progress to the user.
- Set budgets per request and alert on runaway loops.

> **From your work** — On your agent platform, the stable part of each call (system prompt and tool definitions) is cached with prompt caching, and tool outputs are capped from 150k to 40k characters, which cut computed input cost per call by up to 40%. In a multi-agent system the effect compounds: every loop iteration re-reads the system prompt, tool definitions and previous tool outputs.

## Evaluating and observing multi-agent systems

| What | How |
|---|---|
| Routing accuracy | A labelled set of requests → expected specialist; measure like a classifier |
| Per-agent quality | Each specialist has its own eval set, owned by its team |
| End-to-end task success | Scenarios checked by final state in a sandbox |
| Efficiency | Steps, tool calls, tokens, cost and latency per task |
| Safety | Injection and permission test suites per agent |
| **Tracing** | One trace id across supervisor, specialists and tools (OpenTelemetry-style spans), so you can see which hop failed |

> **In the wild** — Anthropic described its multi-agent research feature as an orchestrator that plans and spawns parallel sub-agents, each searching independently, with the lead agent synthesising results. They reported it performed much better than a single agent on broad research questions, but used many times more tokens, so it's worth it only for tasks valuable enough to pay for. That's the trade-off to state in every multi-agent answer.

## Bad, good, great: "design an AI assistant for a company's internal tools"

> **Bad** — One agent with every tool from every team and a giant prompt.

> **Good** — A supervisor that routes to domain specialists (HR, IT, finance), each with its own prompt, tools and RAG index, with the user's identity passed to tools and confirmation before any write.

> **Great** — The good answer, plus: a small fast model for routing with a fallback "ask a clarifying question" route; specialists deployed independently with their own IAM roles and eval sets owned by each team; structured hand-offs instead of full transcripts; a durable workflow for multi-step tasks; step and token budgets; prompt caching and tool-output caps; injection-safe handling of retrieved content; one trace across all hops; and routing accuracy, task success, cost and latency on one dashboard.

> **Remember this** —
> - Multiple agents are for separation of concerns, parallelism, and different tools, permissions or owners. Otherwise, use a workflow or one agent.
> - Patterns: supervisor/router, orchestrator–workers, pipeline, evaluator–optimiser, hierarchical, handoff.
> - Pass minimal structured context between agents; keep durable task state for long work.
> - Guardrails per agent: identity outside the model, scoped permissions, confirmation for writes, deterministic rules, limits.
> - Every hop costs a call: small router model, caching, parallel workers, budgets.
> - Evaluate routing, each agent, and end-to-end success; trace across all hops.

> **30 seconds** — "I use multiple agents when domains genuinely differ in tools, data or permissions. On my platform a supervisor routes to ESG, GHG-analytics and LCA specialists, each on its own AgentCore runtime so it deploys and scales independently, with OpenAPI-described Lambda tools and a shared knowledge base. The user's tenant identity travels as session attributes the model never sees, and writes need user confirmation. Each extra agent costs latency and tokens, so I keep routing cheap, cache prompts, cap tool outputs and evaluate routing accuracy and end-to-end task success separately."

## Practice

<details class="q"><summary>The supervisor routes 12% of requests to the wrong specialist. What do you do?</summary>

Build a labelled routing set from real requests and measure per-class precision and recall to see which domains get confused. Improve the routing prompt with clear domain descriptions and boundary examples, add a "clarify" option for ambiguous requests, consider a small fine-tuned classifier for routing, and let specialists hand back requests that aren't theirs. Re-measure after each change.
</details>

<details class="q"><summary>Why might you put each agent in its own runtime or service?</summary>

Independent deployment (one team can ship without redeploying the others), independent scaling (a busy agent gets more capacity), least-privilege permissions (each runtime's role can call only its own tools), fault isolation, and separate cost tracking. The trade-off is more infrastructure and network hops, which is why it suits distinct, substantial domains.
</details>

<details class="q"><summary>Two agents keep handing a request back and forth. How do you prevent it?</summary>

Cap handoffs and total steps per request; track which agents have already handled it; give the supervisor final responsibility to answer or ask the user to clarify; and make each agent's scope and "not mine" behaviour explicit. Detect the loop in traces and add those requests to the routing eval set.
</details>

<details class="q"><summary>What's MCP, and how is it different from A2A?</summary>

MCP (Model Context Protocol) is a standard way for an AI application to connect to tools and data sources: a server exposes tools and resources, and any MCP-capable client can use them. A2A (Agent2Agent) is about agents talking to other agents, possibly from other vendors: discovering their capabilities and delegating tasks to them. MCP connects agents to tools; A2A connects agents to agents.
</details>

<details class="q"><summary>A research agent spawns 10 parallel sub-agents and the cost explodes. What levers do you have?</summary>

Limit the number and depth of sub-agents based on the question's complexity, use a cheaper model for workers and the strong model only for planning and synthesis, cap each worker's steps and output length, deduplicate sources across workers, cache search results, and return compact structured findings instead of full pages to the orchestrator. Measure whether the extra workers actually improved answer quality on your eval set.
</details>

## Traps

- Multi-agent by default, when a workflow would do.
- Passing full transcripts between agents.
- One shared, all-powerful identity for every agent and tool.
- No step, token or time limits.
- Agents that read untrusted content and also hold write tools.
- Only end-to-end evaluation, so you can't tell which agent failed.

## Learn more

- [AI agents](#ai-04-agents), [AI system design](#ai-07-ai-system-design), [AI project architecture](#ai-15-ai-project-architecture).
- Anthropic, "Building effective agents" and "How we built our multi-agent research system"; the MCP and A2A specifications; AWS documentation for Bedrock AgentCore.
