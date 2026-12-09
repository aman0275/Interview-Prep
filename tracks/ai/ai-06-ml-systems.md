# ML systems for backend engineers: training, serving, thresholds, forecasting and drift
<!-- day: 5 | short: ML systems -->

Not every AI problem is an LLM problem. Matching, classification, entity resolution, forecasting and anomaly detection are usually better served by small trained models, embeddings and statistics, with an LLM only for the hard tail. Senior backend interviews in AI-heavy companies ask how models get from training to production, how you choose thresholds, how you serve models with low latency, how you know a model has degraded, and how you evaluate without labels. You've built all of these, which makes this module about framing your experience in the right vocabulary.

## The ML lifecycle

```flow
title: From data to a served model and back
d: Data + labels\n(curated, synthetic, weak) [store]
t: Training job\n(GPU, e.g. SageMaker) [worker]
e: Offline evaluation\nper-class metrics
r: Versioned artefacts\n(S3, registry) [store]
s: Serving\n(API, batch) 
m: Monitoring\ndrift, feedback [worker]
d -> t
t -> e
e -> r : passes
r -> s
s -> m
m --> d : new labels
```

| Stage | Senior concerns |
|---|---|
| **Data and labels** | Where labels come from (human curation, synthetic generation, weak signals), label quality, class balance, leakage between train and test |
| **Training** | Reproducibility (code, data and hyperparameter versions), GPU cost, experiment tracking |
| **Evaluation** | Metrics that match the business cost of errors, per-class breakdowns, a held-out set that resembles production |
| **Packaging and registry** | Versioned artefacts with metadata (data version, metrics), immutable, promotable from staging to production |
| **Serving** | Latency, throughput, memory, model loading and reload, batching, autoscaling |
| **Monitoring** | Input drift, prediction distribution, outcome feedback, errors and latency |
| **Retraining** | Triggers (schedule, drift, new labels), validation gates, rollback |

> **From your work** — Your NER pipeline follows this end to end: **synthetic BIO-tagged training data**, fine-tuning HuggingFace token-classification models on **SageMaker GPU** instances (`ml.g4dn.xlarge`), and **versioned publishing to S3**. Your entity-resolution model is a **cross-encoder trained on GLEIF-labelled pairs** with train, check and publish scripts (four classes, now at v6). Analysts curate training mappings in the admin tool, which become new labels: the feedback arrow in the diagram.

## Labels: the real bottleneck
- **Human-curated:** most accurate, slow and expensive. Make curation part of a product workflow (analysts approving matches), so labels accumulate as a side effect of work.
- **Synthetic:** generate examples from templates or with an LLM, then tag them automatically (e.g. BIO tags for NER). Fast and plentiful, but the model may learn the generator's patterns; always evaluate on real data.
- **Weak labels:** noisy signals from user behaviour, such as "marked as normal", "accepted the suggestion", "edited the value". Great for monitoring and for prioritising review; biased (users only act on what they see).
- **Distillation:** use a large LLM to label data, then train a small, fast model on it. A common way to cut LLM cost on high-volume tasks.
- **Avoid leakage:** split by entity or time (not random rows) when near-duplicates or time order exist; otherwise test scores are optimistic.

## Metrics and thresholds

| Metric | Meaning | Use when |
|---|---|---|
| **Precision** | Of the items we accepted, how many were right | False positives are costly (wrong emission factor silently used) |
| **Recall** | Of the items that should match, how many we found | Missing items is costly (fraud, safety) |
| **F1** | Harmonic mean of precision and recall | One number for balanced cases |
| **PR curve / AUC** | Precision vs recall across thresholds | Choosing a threshold |
| **Calibration** | Does a score of 0.9 mean "right 90% of the time"? | Thresholds and confidence displays |
| **Per-class metrics** | Metrics per category | Always; averages hide weak classes |

- A model outputs scores; **the threshold is a product decision** about the cost of each error type. In emissions accounting, a wrong match is worse than no match (no match goes to review; a wrong one corrupts numbers silently), so precision matters most.
- **Thresholds per category:** score distributions differ by category; one global threshold is wrong for most of them.
- **Three-way decisions:** accept above a high threshold, reject below a low one, send the middle band to a fallback (bigger model, LLM, human).
- **Choose thresholds from observed errors:** look at the false positives just above the current threshold on real data.

> **From your work** — This is your strongest ML talking point. At the old **0.85** threshold, impact matching accepted wrong taxonomies ("tumble dry" → "air dry" at 0.89, natural-gas combustion → electricity from natural gas at 0.88, landfill → recycling at 0.91–0.93), so you raised it to **0.95**. Site-specific matching uses **0.95 (bi-encoder) and 0.98 (cross-encoder)**, and below the thresholds a GenAI path takes over. Per category, chosen from measured false matches, with a fallback.

## Serving models in a backend
- **Online inference** in a service (FastAPI, a Java service with ONNX Runtime or DJL, or a model server like Triton, TorchServe, SageMaker endpoints) when callers need results synchronously; **batch inference** (jobs, Spark) when they don't.
- **Load once, keep in memory:** load models and indexes at startup; readiness probes stay false until they're loaded; don't load per request.
- **Batch requests:** a batch endpoint (many items per call) is far more efficient than one call per item: fewer network round trips, vectorised inference, fewer DB lookups.
- **Cache reference data:** lookups the model's output needs (factor details, locations) should be preloaded or fetched in bulk, not per item.
- **Memory budgets:** models plus ANN indexes plus data frames per pod; memory decides pod size and scaling cost.
- **Hot reload:** new model or reference data versions loaded without redeploying (an admin endpoint or a watcher), swapping atomically, with lookups during the reload served by the old version.
- **Concurrency:** CPU-bound inference blocks the event loop in async Python; use worker processes or thread pools sized to cores.
- **Scaling:** scale on queue depth or request rate; models with long load times need warm capacity or a startup probe.

> **From your work** — Your matching service is a full serving story:
> - **match latency from 8–13 ms down to 2.3 ms**
> - DB queries in the location resolver from **5,553 to 11**
> - the embedding store cut from **about 955 MB to 270 MB**, with rebuilds that publish new rows only once their indexes exist, so live lookups fall back safely
> - S3 model sync with s5cmd, a `/reloadDatabase` hot reload called by the admin tool, a cross-pod Postgres advisory lock around rebuilds, Prometheus metrics and KEDA autoscaling
>
> Note the location-resolver fix is in this Python service, not the Java backend.

## Monitoring: is the model still good?

| Signal | What it catches | How |
|---|---|---|
| **Input drift** | New kinds of inputs (new categories, languages, units, suppliers) | Compare feature or embedding distributions with training data; track unknown-token or no-match rates |
| **Prediction drift** | Score distribution shifting; acceptance rate changing | Daily distribution of top scores and decisions per category |
| **Outcome feedback** | Real quality | User corrections, review overrides, weak labels |
| **Operational** | Latency, errors, memory, load times | Standard service metrics |

- **Concept drift** (the correct answer for the same input changes) is caught only by outcome feedback.
- **Shadow mode** for new models: run the new version alongside the old, log both outputs, compare before switching. Then canary and roll out, with instant rollback to the previous artefact.

## Forecasting and anomaly detection
Time-series work is common in backend roles (capacity planning, fraud, IoT, metrics, emissions), and it's full of traps that interviewers like.

```flow
title: Monthly anomaly check (no look-ahead)
h: History before month m\n(spikes excluded) [db]
g: Enough history?
f: Forecast for m\n(Prophet service) [worker]
c: Compare actual\nvs bounds
a: Anomaly + reason [client]
i: INSUFFICIENT_HISTORY
h -> g
g -> f : yes
g -> i : no
f -> c
c -> a : outside bounds
```

Principles, each from a real decision:
- **No look-ahead:** forecast month *m* using only history strictly before *m*; otherwise the anomaly helps predict itself.
- **Missing is not zero:** feed missing months as NaN; zeros create fake drops and fake anomalies.
- **Seasonality needs data:** yearly seasonality from monthly data needs about two full cycles; with less, fit trend only. An 11-month series with seasonality forced on produced forecasts far below its own minimum.
- **Robust bounds:** model intervals can collapse or explode on short, noisy series; empirical residual percentiles, weighted towards recent months and computed separately for each side, respect skew.
- **Don't poison history:** a one-off spike left in history widens every later forecast and hides the next anomaly, so skip spikes; but a **sustained** shift (a streak in the same direction) is a real change, so learn it.
- **Explain every flag:** which bound, by how much, against which forecast.
- **Humans in the loop:** analysts' "mark as normal" decisions are preserved by **idempotent recompute** that replays them, and they're weak labels for tuning.
- **Say when you can't judge:** an explicit `INSUFFICIENT_HISTORY` state beats a guess.

> **From your work** — You built this anomaly-detection system end to end: a Spring Boot detection service, a FastAPI **Prophet** forecasting endpoint, regime-shift streak logic, explainable reasons, idempotent recompute that replays analysts' overrides, a daily cron with consolidated email alerts and the React triage UI. Before release you measured a missing-data heuristic on **1,395 flagged production groups** and shipped the **conservative** version rather than the higher-coverage one. No forecast-accuracy metric (such as MAPE) was recorded, so don't claim one; if asked how you'd evaluate it, say backtesting on held-out months and tracking the mark-as-normal rate per metric as a false-positive signal.

### Why Prophet (and alternatives)
- **Prophet:** trend + seasonality + holidays, handles missing data, explainable components; weaker on very short or highly irregular series without tuning.
- **Z-scores / moving averages:** simple, ignore trend and seasonality.
- **ARIMA / ETS:** classical, need regular filled series and more care.
- **Gradient boosting or deep models:** strong with many related series and features; more to operate.
- **Isolation forest, autoencoders:** multivariate anomaly detection when there's no single series to forecast.

## Say it

> **30 seconds** — For high-volume matching and classification I prefer small trained models, a bi-encoder for recall and a cross-encoder for precision, with thresholds chosen per category from observed false matches and an LLM fallback for the tail. Models are trained reproducibly, evaluated per class, published as versioned artefacts and hot-reloaded in a service that loads everything at startup and batches requests. I monitor input and prediction drift plus feedback from users, and roll out new models in shadow first.

> **2 minutes** — Our emission-factor matcher shows most of the lifecycle. Labels come from analysts curating mappings and from synthetic BIO-tagged data for NER; models are fine-tuned on SageMaker and published to S3 with versions; and an entity-resolution cross-encoder is trained on GLEIF-labelled pairs. At serving time a FastAPI service loads models and indexes at startup, normalises input with NER, retrieves with a bi-encoder, re-ranks with a cross-encoder and accepts only above per-category thresholds; we raised impact matching from 0.85 to 0.95 after measuring wrong-taxonomy matches between them. Below the threshold, an ANN index over LLM embeddings and an LLM take over. Performance work was classic backend: location-resolver queries went from 5,553 to 11, match latency from 8–13 ms to 2.3 ms, and the embedding store shrank from 955 to 270 MB with rebuilds that never exposed half-built indexes. For time series, our anomaly detection forecasts each month from strictly earlier history, treats missing months as missing, gates seasonality on two years of data, excludes one-off spikes but learns sustained shifts, explains every flag, and replays analysts' overrides on recompute. And we shipped the conservative missing-data heuristic after measuring both options on 1,395 production groups.

## Scenarios

<details class="q"><summary>Your matcher's accuracy looks fine offline but users report wrong matches in one category. Why might that be?</summary>

Offline metrics may be averaged across categories (hiding a weak one), the test set may not resemble production inputs for that category (new suppliers, phrasing, units), or the global threshold is too low for that category's score distribution. Break metrics down per category on recent real data, inspect false positives just above the threshold, set a per-category threshold, route the uncertain band to a fallback, and add those cases to the evaluation set.
</details>

<details class="q"><summary>How would you replace an LLM call that runs a million times a day with something cheaper?</summary>

Log LLM inputs and outputs (with review on a sample) as training data, train a small classifier or encoder on them (distillation), and evaluate against held-out LLM-labelled plus human-labelled data. Deploy it in front with a confidence threshold: confident predictions are served by the small model; uncertain ones still go to the LLM. Add caching for repeated inputs. Monitor agreement over time and retrain as inputs drift.
</details>

<details class="q"><summary>How do you evaluate an anomaly detector when you have no labels?</summary>

Backtest: inject synthetic anomalies (spikes, level shifts) into real historical series and measure detection and false-alarm rates. Use weak labels from production: the rate at which analysts mark flags as normal, per metric, signals false positives. Sample flags for expert review. Track alert volume per company so the system stays usable. And be explicit about which of these you actually ran.
</details>

<details class="q"><summary>Your model service takes 3 minutes to start because it loads models and builds indexes. What are the consequences and fixes?</summary>

Slow scale-out, slow deploys, and liveness probes killing pods mid-load. Use a startup probe and readiness false until loaded; keep warm minimum replicas; scale on leading signals (queue depth). Speed up loading: prebuilt index files from S3 instead of rebuilding, smaller indexes (drop unused data, quantise), lazy-load rarely used models. For reloads, build the new version alongside and swap atomically.
</details>

## Traps

- One global threshold.
- Averages hiding weak classes.
- Random splits with near-duplicates or time order (leakage).
- Synthetic-only evaluation.
- Loading models per request.
- Per-item DB lookups in batch inference.
- Forecasting with future data.
- Zeros for missing data.
- Seasonality on short series.
- Claiming accuracy metrics you never measured.
