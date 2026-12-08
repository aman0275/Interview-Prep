# Design a payment system (and a digital wallet)
<!-- day: 11 | short: Payments -->

Payments is where "eventually consistent" and "at-least-once" stop being acceptable in their naive form. The interviewer wants to see **idempotency end to end**, a **double-entry ledger**, a **state machine** for each payment, safe handling of an unreliable external payment provider, and **reconciliation**. **Patterns:** distributed transactions, dedupe/idempotency, surviving failures, consistency.

## 1. Requirements

**Functional**
- A checkout charges a customer's card (via a payment service provider, PSP, such as Stripe or Adyen) and credits the merchant.
- Refunds; payouts to merchants on a schedule.
- A wallet: users hold a balance, top up, and transfer to each other.
- Payment history and statements.

**Non-functional**
- **Never charge twice; never lose a payment; never create or destroy money.**
- Strong consistency for balances; full auditability (every change traceable).
- High availability for checkout, but correctness beats availability: refuse rather than guess.
- Throughput is modest compared with social apps (thousands of payments per second for very large systems); correctness and latency (< 1–2 s for authorisation) matter more.
- Compliance: PCI DSS (never store raw card numbers; use PSP tokens), audit logs, data retention.

## 2. Estimates
- 10M payments/day → ~120/s average, ~1,000/s peak (sales events).
- Ledger entries: ~3–4 per payment (charge, fees, merchant credit) → 40M rows/day → ~15B/year: partition by time and account; archive old partitions.

## 3. API
```
POST /v1/payments
  Idempotency-Key: 9b1c…
  {order_id, amount: 4999, currency: "EUR", payment_method_token, merchant_id}
  -> 201 {payment_id, status: "PROCESSING" | "SUCCEEDED" | "FAILED"}
GET  /v1/payments/{id}
POST /v1/payments/{id}/refunds  Idempotency-Key  {amount}
POST /v1/wallets/transfers      Idempotency-Key  {from_wallet, to_wallet, amount, currency}
Webhook from PSP: POST /psp/events  (signed)
```
**Amounts are integers in minor units** (cents), never floating point; always carry the currency.

## 4. Data model
```
payments        payment_id | order_id | merchant_id | amount | currency | status | psp_reference | idempotency_key (unique) | version | timestamps
payment_events  payment_id | seq | from_status | to_status | detail | ts                (append-only audit)
accounts        account_id | owner | type (customer_wallet, merchant, fees, psp_clearing) | currency
ledger_entries  entry_id | txn_id | account_id | direction (DEBIT/CREDIT) | amount | currency | created_at   (append-only, immutable)
balances        account_id | balance | version            (derived; updated in the same DB transaction as entries)
outbox          id | topic | payload | created_at | sent_at
```

## 5. High-level design

```flow
title: Payment system architecture
c: Checkout / client [client]
api: Payment API\nidempotency, auth
ps: Payment service\nstate machine
db: Payments DB\n(Postgres) [db]
psp: PSP executor
ext: PSP (Stripe, Adyen) [ext]
led: Ledger service\ndouble-entry
ldb: Ledger DB [db]
ob: Outbox relay [queue]
k: Payment events [queue]
rc: Reconciliation\n(daily + continuous) [worker]
po: Payouts / notifications [worker]
c -> api : POST /payments
api -> ps
ps -> db
ps -> psp
psp -> ext : charge (idempotency key)
ext --> psp : webhook: result
ps -> led : post entries
led -> ldb
db --> ob
ob --> k
k --> po
k --> rc
ext --> rc : reports
```

**Responsibilities**
- **Payment API:** authentication, request validation, **idempotency** (key → stored request hash and response).
- **Payment service:** owns the payment state machine; persists every transition with the outbox in one transaction.
- **PSP executor:** calls the external provider with *its* idempotency key; handles timeouts and webhooks.
- **Ledger service:** records money movements as balanced double-entry transactions; the source of truth for balances.
- **Reconciliation:** compares our records with PSP and bank settlement reports; flags mismatches.

## 6. Request flow

```seq
title: Charging a card safely
participants: Client, Payment API, Payment svc, PSP, Ledger
Client -> Payment API: POST /payments (Idempotency-Key K)
Payment API -> Payment API: K seen? return stored result
Payment API -> Payment svc: create payment CREATED
Payment svc -> PSP: charge(token, amount, key = payment_id)
note Payment svc..PSP: timeout? status UNKNOWN: retry with same key or query
PSP --> Payment svc: succeeded (psp_reference)
Payment svc -> Ledger: post balanced entries (txn = payment_id)
Payment svc -> Payment svc: SUCCEEDED + outbox event (one tx)
Payment svc --> Client: 201 SUCCEEDED
PSP --> Payment svc: webhook (confirms, idempotent)
```

## 7. Deep dives

### Deep dive 1: idempotency at every hop
1. **Client → API:** the client sends an idempotency key per checkout attempt. The API stores `(key, request_hash, status, response)` with a **unique constraint**, inserted in the same transaction as the payment row. A retry returns the stored result; a concurrent duplicate blocks on the unique insert and then reads the winner's result; the same key with a different body is rejected.
2. **Service → PSP:** use the `payment_id` as the PSP idempotency key, so retrying after a timeout never charges twice.
3. **PSP webhooks → service:** webhooks can arrive late, twice, or out of order; process them idempotently using `psp_reference` and only allow valid state transitions.
4. **Ledger:** a transaction ID (the payment or transfer ID) is unique; posting the same transaction twice is rejected.

### Deep dive 2: the payment state machine
```
CREATED → PROCESSING → SUCCEEDED → (PARTIALLY_)REFUNDED
                     ↘ FAILED
                     ↘ UNKNOWN (timeout) → SUCCEEDED | FAILED   (resolved by retry with same key, status query, webhook, or reconciliation)
```
- Transitions are conditional updates (`WHERE status = 'PROCESSING' AND version = ?`); invalid transitions are rejected.
- **UNKNOWN is a first-class state.** A timeout doesn't mean failure: the charge may have succeeded. Never mark it failed and let the user pay again; resolve it by querying the PSP or retrying with the same idempotency key.

### Deep dive 3: the double-entry ledger
- Every money movement is a transaction of **two or more entries whose debits equal credits**. Money is never created or destroyed; it moves between accounts.
- Example: a €49.99 card payment with a €1.50 fee:

| Account | Debit | Credit |
|---|---|---|
| PSP clearing (money owed to us by the PSP) | 49.99 | |
| Merchant payable | | 48.49 |
| Platform fee revenue | | 1.50 |

- Entries are **append-only and immutable**: corrections are new reversing entries, never updates. That gives a complete audit trail.
- Balances are derived from entries; a `balances` row is updated **in the same database transaction** as the entries (with a version check) for fast reads, and can always be recomputed.
- Invariant checks: the sum of all entries per transaction is zero; nightly jobs verify that balances equal the sum of entries.

### Deep dive 4: wallet transfers and consistency
- A transfer between two wallets in the same ledger database is one ACID transaction: debit A, credit B, with a check that A's balance stays ≥ 0 (`UPDATE balances SET balance = balance - :amt WHERE account_id = :a AND balance >= :amt`; zero rows updated = insufficient funds).
- Lock ordering (always lock the lower account ID first) prevents deadlocks for concurrent transfers in opposite directions.
- If wallets are sharded across databases, use a **saga**: debit A into a holding account, credit B, with a compensating reversal on failure, all keyed by the transfer ID; or keep each user's accounts on one shard and route cross-shard transfers through a clearing account.
- **Hot accounts** (a big merchant receiving thousands of credits per second): split into sub-accounts summed for reporting, or batch credits.

### Deep dive 5: reconciliation
- Internal systems, the PSP and the bank can disagree (missed webhooks, partial outages, bugs, fees). **Reconciliation is the safety net.**
- Daily: ingest PSP settlement files and bank statements; match each line to our payments and ledger entries by reference and amount; classify mismatches (missing on our side, missing on theirs, amount differs); auto-resolve known patterns; queue the rest for finance operations.
- Continuously: a sweeper finds payments stuck in `PROCESSING`/`UNKNOWN` past a threshold and queries the PSP.

### Deep dive 6: security and compliance
- Card data goes from the client directly to the PSP (hosted fields or SDK); we only see tokens, keeping us mostly out of PCI scope.
- Encrypt sensitive data, sign webhooks (verify signatures), restrict access to ledger operations, log every action with who and why.
- Fraud checks (risk scoring) before authorisation; 3-D Secure for strong customer authentication where required.

## 8. Failures and scaling
- **PSP down:** circuit breaker; fail over to a secondary PSP for new payments; queue nothing silently: tell the user to retry.
- **Our DB down mid-payment:** the idempotency record and state machine make the retry safe; the PSP idempotency key prevents a second charge.
- **Scaling:** partition payments and ledger by merchant or account; read replicas for history and statements; the hot path stays on the primary for correctness.
- **Monitoring:** authorisation success rate per PSP and card type, payments stuck in non-terminal states, reconciliation mismatch counts, ledger invariant violations (must be zero), p99 authorisation latency.

> **From your work** — At Hashedin you traced Amazon supplier overpayments to incorrect item mapping for excess items rejected at receiving, corrected the mapping and built an eInvoice API for rejected excess items, which stopped overpayments of about $350 per order. That's a reconciliation-style story: money flows were wrong because two systems disagreed about what was received versus invoiced. Use it to show you think about correctness of money end to end.

## Say it

> **30 seconds** — Every request carries an idempotency key stored with a unique constraint alongside the payment. A payment service runs a state machine and calls the PSP with its own idempotency key, treating timeouts as UNKNOWN rather than failed. Money movements are recorded in an append-only double-entry ledger where debits equal credits, balances update in the same transaction, events go out via an outbox, and daily reconciliation against PSP and bank reports catches anything that slipped.

> **2 minutes** — Correctness drives everything. The API stores each idempotency key with the request hash and response in the same transaction as the payment, so retries return the original result. The payment service moves each payment through CREATED, PROCESSING, SUCCEEDED or FAILED with versioned conditional updates, and calls the PSP using the payment ID as the PSP's idempotency key. A timeout puts the payment into UNKNOWN, which we resolve by retrying with the same key or querying the PSP, never by asking the user to pay again. Webhooks are verified and applied idempotently. Successful payments post balanced entries to the ledger: debit PSP clearing, credit merchant payable and fee revenue. Entries are immutable; corrections are reversals. Wallet transfers are a single ACID transaction with a balance check and consistent lock ordering, or a saga with compensations across shards. Amounts are integers in minor units. A sweeper resolves stuck payments, and daily reconciliation matches our ledger with settlement files. Card data never touches us; we use PSP tokens.

## Follow-up questions

<details class="q"><summary>The PSP call times out. The user clicks "Pay" again. Walk through what happens.</summary>

The first attempt left the payment in `UNKNOWN`. The second click reuses the same idempotency key (the client generated it per checkout attempt, not per click), so the API returns the existing payment, still `UNKNOWN`/processing, and the UI shows "confirming your payment". In the background, the service retries the PSP with the same PSP idempotency key or queries status; the PSP returns the original result; the payment moves to `SUCCEEDED` or `FAILED`; the client polls or is notified. No double charge at any layer.
</details>

<details class="q"><summary>Why double-entry instead of just a balance column?</summary>

A balance column records the current number but not how it got there; any bug or race silently corrupts it and you can't prove what happened. Double-entry records every movement as balanced, immutable entries, so money can't appear or vanish (debits always equal credits), every balance can be recomputed and audited, and corrections are visible reversals. Auditors and reconciliation depend on it.
</details>

<details class="q"><summary>How do you prevent a user spending the same wallet balance twice with two concurrent requests?</summary>

Make the debit an atomic conditional update in the database: `UPDATE balances SET balance = balance - :amt, version = version + 1 WHERE account_id = :id AND balance >= :amt` in the same transaction as the ledger entries; if zero rows are updated, reject for insufficient funds. Both requests can't succeed because the row lock serialises them and the condition is re-evaluated. Idempotency keys handle retries of the same request.
</details>

## Traps

- Floating-point money.
- Treating a timeout as a failure and letting the user retry with a new key.
- Updating ledger rows instead of appending reversing entries.
- No reconciliation ("our database is always right").
- Storing card numbers.
