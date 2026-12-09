# Design a payment system (and a digital wallet)
<!-- day: 14 | short: Payments -->

Payments is where "eventually consistent" and "at-least-once" stop being acceptable in their naive form. A feed that's two seconds stale is fine; a customer charged twice is a support ticket, a chargeback and a lost customer. The interviewer wants to see five things: **idempotency end to end**, a **double-entry ledger**, a **state machine** for each payment, safe handling of an unreliable external provider, and **reconciliation**.

**Patterns:** distributed transactions · deduplication/idempotency · surviving failures · consistency.

## The story: the spinning "Pay" button

Maya is buying concert tickets. She taps **Pay**. The spinner spins... and spins. After 30 seconds: "Something went wrong." She taps **Pay** again. It works. Next morning her bank shows **two** charges.

What happened? The first request reached the payment provider and the card *was* charged, but the response got lost on the way back (a timeout). Our system assumed "timeout = failed", let her try again as a brand-new payment, and charged her a second time.

Every design choice in this module exists to make that story impossible: the retry must be recognised as the **same** payment, the timeout must be treated as **unknown**, not failed, and something must check every night that our records match the bank's.

> **In the wild** — Stripe popularised the **`Idempotency-Key`** header: the client sends a unique key with each payment attempt, and Stripe stores the result under that key, so a retry gets the original answer instead of a second charge. Their engineering blog's write-up on idempotency is the standard reference. And double-entry bookkeeping is older than computers: merchants in Renaissance Italy already recorded every movement as equal debits and credits, and ledgers at modern fintechs follow the same rule.

## Phase 1. Understand

### Features
- A checkout charges a customer's card (through a payment service provider, PSP, such as Stripe or Adyen) and credits the merchant.
- Refunds; payouts to merchants on a schedule.
- A wallet: users hold a balance, top up, and transfer to each other.
- Payment history and statements.

### Qualities
- **Never charge twice; never lose a payment; never create or destroy money.**
- Strong consistency for balances; full auditability (every change traceable).
- Available for checkout, but **correctness beats availability**: refuse rather than guess.
- Throughput is modest (thousands a second even for very large systems); correctness and authorisation latency (under 1–2 s) matter more.
- Compliance: PCI DSS (never store raw card numbers; use PSP tokens), audit logs, retention.

### Numbers
- 10M payments a day → ~120 a second on average, ~1,000 at peak (sales events).
- ~3–4 ledger entries per payment (charge, fees, merchant credit) → 40M rows a day → ~15B a year: partition by time and account; archive old partitions.

**Conclusion:** "Throughput is easy; one Postgres primary handles it. The whole interview is about correctness under retries, timeouts and partial failure."

## Phase 2. Shape: entities and API

```text
payments        payment_id | order_id | merchant_id | amount | currency | status | psp_reference | idempotency_key (unique) | version | timestamps
payment_events  payment_id | seq | from_status | to_status | detail | ts                (append-only audit)
accounts        account_id | owner | type (customer_wallet, merchant, fees, psp_clearing) | currency
ledger_entries  entry_id | txn_id | account_id | direction (DEBIT/CREDIT) | amount | currency | created_at   (append-only, immutable)
balances        account_id | balance | version            (derived; updated in the same DB transaction as entries)
outbox          id | topic | payload | created_at | sent_at
```

```http
POST /v1/payments
  Idempotency-Key: 9b1c…
  {order_id, amount: 4999, currency: "EUR", payment_method_token, merchant_id}
  -> 201 {payment_id, status: "PROCESSING" | "SUCCEEDED" | "FAILED"}
GET  /v1/payments/{id}
POST /v1/payments/{id}/refunds  Idempotency-Key  {amount}
POST /v1/wallets/transfers      Idempotency-Key  {from_wallet, to_wallet, amount, currency}
Webhook from PSP: POST /psp/events  (signed)
```

**Amounts are integers in minor units** (cents), never floating point, and always carry the currency. (`0.1 + 0.2` is not `0.3` in floating point; across millions of payments the rounding errors become real money.)

## Phase 3. Design: grow it

**Version 1:** the checkout endpoint calls the PSP and, if it says yes, sets `orders.paid = true`. This is Maya's double charge waiting to happen: no idempotency, no record of *how* money moved, and a timeout leaves us guessing.

**Version 2:** add an **idempotency key**, a **payment record with states**, and a **ledger** that records every movement.

**Version 3:** separate the parts that own each guarantee, and add the **outbox** and **reconciliation**:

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

- **Payment API:** authentication, validation, **idempotency** (key → stored request hash and response).
- **Payment service:** owns the state machine; persists every transition together with the outbox row in one transaction.
- **PSP executor:** calls the provider with *its own* idempotency key; handles timeouts and webhooks.
- **Ledger service:** records money movements as balanced double-entry transactions; the source of truth for balances.
- **Reconciliation:** compares our records with PSP and bank reports and flags mismatches.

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

## Phase 4. Deepen

### Deep dive 1: idempotency at every hop

> **Bad** — **Disable the button after one click.** It helps the user interface, but network retries, app restarts and load-balancer retries still produce duplicates on the server.

> **Good** — **An idempotency key at the API.** The client sends a key per checkout attempt; the server stores `(key, request_hash, status, response)` with a unique constraint and returns the stored response on retry. Maya's second click returns the first payment. But if *our* call to the PSP times out and we retry, the PSP could still charge twice.

> **Great** — **A key at every hop:**
> 1. **Client → API:** the key row is inserted in the same transaction as the payment row. A concurrent duplicate blocks on the unique insert, then reads the winner's result; the same key with a different body is rejected.
> 2. **Service → PSP:** the `payment_id` is the PSP's idempotency key, so retrying after a timeout never charges twice.
> 3. **PSP webhooks → service:** webhooks arrive late, twice or out of order; apply them idempotently using `psp_reference`, allowing only valid state transitions.
> 4. **Ledger:** the transaction ID (payment or transfer ID) is unique; posting the same transaction twice is rejected.

> **Analogy** — A cloakroom ticket. If you hand over your ticket twice, you get the same coat back, not a second coat. The idempotency key is the ticket number, and every desk along the way honours it.

### Deep dive 2: the payment state machine
```text
CREATED → PROCESSING → SUCCEEDED → (PARTIALLY_)REFUNDED
                     ↘ FAILED
                     ↘ UNKNOWN (timeout) → SUCCEEDED | FAILED   (resolved by retry with same key, status query, webhook, or reconciliation)
```
- Transitions are conditional updates (`WHERE status = 'PROCESSING' AND version = ?`); invalid transitions are rejected.
- **UNKNOWN is a first-class state.** A timeout does not mean failure: the charge may have succeeded. Never mark it failed and let the user pay again; resolve it by querying the PSP or retrying with the same key. **This single line fixes Maya's story.**

### Deep dive 3: the double-entry ledger

> **Bad** — **A `balance` column that you update.** It records the current number but not how it got there. Any bug or race silently corrupts it, and you can't prove what happened.

> **Good** — **A transactions table plus the balance column.** Now there's history, but nothing guarantees the history adds up, and edits to old rows erase evidence.

> **Great** — **Double-entry, append-only.** Every movement is a transaction of two or more entries whose **debits equal credits**: money is never created or destroyed, only moved between accounts. Entries are immutable; corrections are new reversing entries. Balances are derived from entries, with a `balances` row updated in the **same database transaction** (with a version check) for fast reads, and always recomputable.

A €49.99 card payment with a €1.50 fee:

| Account | Debit | Credit |
|---|---|---|
| PSP clearing (money owed to us by the PSP) | 49.99 | |
| Merchant payable | | 48.49 |
| Platform fee revenue | | 1.50 |

Invariant checks: every transaction's entries sum to zero; a nightly job verifies that balances equal the sum of their entries.

### Deep dive 4: wallet transfers and consistency
- A transfer between two wallets in the same database is one ACID transaction: debit A, credit B, checking A stays ≥ 0 (`UPDATE balances SET balance = balance - :amt WHERE account_id = :a AND balance >= :amt`; zero rows updated = insufficient funds).
- **Lock ordering** (always lock the lower account ID first) prevents deadlocks between concurrent transfers in opposite directions.
- Wallets sharded across databases need a **saga**: debit A into a holding account, credit B, with a compensating reversal on failure, all keyed by the transfer ID; or keep each user's accounts on one shard and route cross-shard transfers through a clearing account.
- **Hot accounts** (a big merchant receiving thousands of credits a second): split into sub-accounts summed for reporting, or batch credits.

### Deep dive 5: reconciliation
- Our systems, the PSP and the bank can disagree (missed webhooks, partial outages, bugs, fees). **Reconciliation is the safety net.**
- **Daily:** ingest PSP settlement files and bank statements; match each line to our payments and ledger entries by reference and amount; classify mismatches (missing on our side, missing on theirs, amount differs); auto-resolve known patterns; queue the rest for finance operations.
- **Continuously:** a sweeper finds payments stuck in `PROCESSING`/`UNKNOWN` past a threshold and queries the PSP.

### Deep dive 6: security and compliance
- Card data goes from the client straight to the PSP (hosted fields or SDK); we only ever see tokens, which keeps us mostly out of PCI scope.
- Encrypt sensitive data, verify webhook signatures, restrict ledger operations, and log every action with who and why.
- Fraud scoring before authorisation; 3-D Secure where strong customer authentication is required.

## Wrap-up: failures, scaling and monitoring
- **PSP down:** circuit breaker; fail over to a secondary PSP for new payments; never queue silently: tell the user to retry.
- **Our database down mid-payment:** the idempotency record and state machine make the retry safe; the PSP key prevents a second charge.
- **Scaling:** partition payments and ledger by merchant or account; read replicas for history and statements; the hot path stays on the primary.
- **Monitor:** authorisation success rate per PSP and card type, payments stuck in non-terminal states, reconciliation mismatches, ledger invariant violations (must be zero), p99 authorisation latency.

> **From your work** — At Hashedin you traced Amazon supplier overpayments to incorrect item mapping for excess items rejected at receiving, corrected the mapping and built an eInvoice API for rejected excess items, which stopped overpayments of about $350 per order. That's a reconciliation-style story: money flows were wrong because two systems disagreed about what was received versus invoiced. Use it to show you think about correctness of money end to end.

> **Remember this** — Idempotency key at every hop. Timeout = UNKNOWN, never FAILED. Append-only double-entry: debits = credits, corrections are reversals. Balance checks as conditional updates. Integers in minor units. Reconcile every day; sweep stuck payments continuously.

## Say it

> **30 seconds** — Every request carries an idempotency key stored with a unique constraint alongside the payment. A payment service runs a state machine and calls the PSP with its own idempotency key, treating timeouts as UNKNOWN rather than failed. Money movements are recorded in an append-only double-entry ledger where debits equal credits, balances update in the same transaction, events go out via an outbox, and daily reconciliation against PSP and bank reports catches anything that slipped.

> **2 minutes** — Correctness drives everything. The API stores each idempotency key with the request hash and response in the same transaction as the payment, so retries return the original result. The payment service moves each payment through CREATED, PROCESSING, SUCCEEDED or FAILED with versioned conditional updates, and calls the PSP using the payment ID as the PSP's idempotency key. A timeout puts the payment into UNKNOWN, which we resolve by retrying with the same key or querying the PSP, never by asking the user to pay again. Webhooks are verified and applied idempotently. Successful payments post balanced entries to the ledger: debit PSP clearing, credit merchant payable and fee revenue. Entries are immutable; corrections are reversals. Wallet transfers are a single ACID transaction with a balance check and consistent lock ordering, or a saga with compensations across shards. Amounts are integers in minor units. A sweeper resolves stuck payments, and daily reconciliation matches our ledger with settlement files. Card data never touches us; we use PSP tokens.

## Practice

<details class="q"><summary>The PSP call times out. The user clicks "Pay" again. Walk through what happens.</summary>

The first attempt left the payment in `UNKNOWN`. The second click reuses the same idempotency key (the client generated it per checkout attempt, not per click), so the API returns the existing payment, still `UNKNOWN`/processing, and the UI shows "confirming your payment". In the background, the service retries the PSP with the same PSP idempotency key or queries its status; the PSP returns the original result; the payment moves to `SUCCEEDED` or `FAILED`; the client polls or is notified. No double charge at any layer.
</details>

<details class="q"><summary>Why double-entry instead of just a balance column?</summary>

A balance column records the current number but not how it got there; any bug or race silently corrupts it and you can't prove what happened. Double-entry records every movement as balanced, immutable entries, so money can't appear or vanish (debits always equal credits), every balance can be recomputed and audited, and corrections are visible reversals. Auditors and reconciliation depend on it.
</details>

<details class="q"><summary>How do you prevent a user spending the same wallet balance twice with two concurrent requests?</summary>

Make the debit an atomic conditional update: `UPDATE balances SET balance = balance - :amt, version = version + 1 WHERE account_id = :id AND balance >= :amt` in the same transaction as the ledger entries; if zero rows are updated, reject for insufficient funds. Both requests can't succeed because the row lock serialises them and the condition is re-evaluated. Idempotency keys handle retries of the same request.
</details>

<details class="q"><summary>Write the ledger entries for a €20 refund of that €49.99 payment, where the platform keeps its fee.</summary>

A new transaction (never an edit to the original): debit merchant payable €20 (the merchant owes the money back), credit PSP clearing €20 (we'll pay it out to the card through the PSP). Debits equal credits, the original entries stay untouched, and the merchant's balance falls by €20. If the platform refunded its fee proportionally, there would be an extra pair of entries debiting fee revenue. The refund has its own idempotency key and its own PSP call.
</details>

<details class="q"><summary>Why use an outbox instead of publishing the "payment succeeded" event straight to Kafka?</summary>

Writing to the database and publishing to Kafka are two separate systems; if the service crashes between them, either the payment is recorded but nobody is told (no receipt, no payout), or the event goes out for a payment that was never committed. With an outbox, the payment state change and the event row commit in **one** database transaction, and a relay publishes outbox rows afterwards (at-least-once, so consumers dedupe by payment ID). The event exists if and only if the payment changed.
</details>

## Traps

- Floating-point money.
- Treating a timeout as a failure and letting the user retry with a new key.
- Updating ledger rows instead of appending reversing entries.
- No reconciliation ("our database is always right").
- Storing card numbers.
