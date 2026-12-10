# Speech-to-text (STT) and voice AI systems
<!-- day: 9 | short: Speech-to-text -->

Voice is a growing part of AI products: meeting notes, call-centre analytics, voice assistants, dictation, voice agents that answer phones. Interviewers ask how speech recognition works, how to measure it, and how to build a **real-time voice pipeline** that feels natural. This module covers all three, starting from what a microphone actually produces.

> **Story** — A clinic wants doctors' consultations turned into notes automatically. The first prototype sends each recording to a speech model after the visit. It works, but drug names come out wrong ("metformin" → "met for men"), the model invents a sentence during a long silence, and nobody can tell which words the doctor said versus the patient. Fixing those three problems (**domain vocabulary**, **voice activity detection**, and **speaker diarization**) is most of what turns a speech-to-text demo into a product.

## How speech becomes text

```flow
title: Speech-to-text pipeline
m: Microphone / call audio [client]
p: Pre-process: 16 kHz mono, normalise, denoise
v: Voice activity detection (VAD): speech vs silence
f: Features: log-Mel spectrogram
a: Acoustic model (ASR) → tokens/words
x: Post-process: punctuation, casing, numbers (ITN)
d: Diarization: who spoke when
o: Transcript with timestamps [worker]
m -> p
p -> v
v -> f
f -> a
a -> x
x -> d
d -> o
```

1. **Audio in**: a stream of numbers (samples), typically resampled to **16 kHz mono** for speech models.
2. **Voice activity detection (VAD)** finds where speech is, so silence and noise aren't transcribed (and the model can't "hallucinate" words into silence).
3. **Features**: the audio is turned into a **spectrogram**, a picture of which frequencies are loud over time, on the **Mel scale** that matches human hearing.
4. **The ASR model** turns those features into text tokens.
5. **Post-processing** adds punctuation and capitals, converts "twenty five dollars" to "$25" (**inverse text normalisation**, ITN), and applies custom vocabulary.
6. **Diarization** labels speakers ("Speaker 1", "Speaker 2") and **timestamps** align words with time.

> **Analogy** — A spectrogram is like sheet music for speech: time runs left to right, pitch bottom to top, and loudness is how dark the note is. The model "reads" this sheet music and writes down the words.

## The model families

| Family | How it works | Examples | Strength |
|---|---|---|---|
| **Encoder-decoder transformer** | Encoder reads the spectrogram; decoder writes text token by token, like an LLM | **OpenAI Whisper** | Very robust and multilingual; punctuation built in; naturally works on ~30-second windows |
| **CTC models** | Predict a character or token (or "blank") for each audio frame, then collapse repeats | wav2vec 2.0, many Conformer models | Fast, simple, good for streaming |
| **Transducer (RNN-T)** | Predicts text as audio streams in, with a small language model inside | Most on-device and streaming production ASR | Low-latency streaming |
| **Speech-native LLMs** | Audio goes straight into a multimodal LLM | Realtime / audio models from major providers | Understanding and responding to speech directly, not just transcribing |

**Whisper** in a few facts worth knowing: trained by OpenAI on hundreds of thousands of hours of multilingual audio from the web; processes audio in **30-second windows**; handles accents and noise well; can translate to English; and has open weights, so you can self-host it (faster implementations such as `faster-whisper` and `whisper.cpp` exist). Its known weakness: it can **hallucinate** text during silence or music, which is why VAD in front of it matters.

## Measuring accuracy: word error rate

**WER = (substitutions + deletions + insertions) ÷ number of words in the reference.**

Example: reference "send the report to priya today" (6 words); output "send a report to priya" → 1 substitution ("the" → "a") + 1 deletion ("today") = 2 errors ÷ 6 = **33% WER**.

| Metric | Use |
|---|---|
| **WER** | The standard ASR metric; lower is better |
| CER (character error rate) | Languages without spaces (Chinese, Japanese), or spelling-sensitive tasks |
| **Entity / keyword accuracy** | Did names, drug names, product codes and numbers come out right? Often matters more than WER |
| Diarization error rate (DER) | % of time attributed to the wrong speaker |
| **Latency**: time to first partial, final-result delay, real-time factor (processing time ÷ audio length) | Streaming and cost |

> **Trap** — A low overall WER can hide failures on the words that matter. "Metformin 500 mg" transcribed as "met for men 50 mg" is only a few word errors, but it's a dangerous one. Always measure accuracy on **domain entities and numbers** separately, and normalise text (case, punctuation, number formats) before computing WER so you compare like with like.

## Making accuracy better

| Problem | Fix |
|---|---|
| Domain terms wrong | **Custom vocabulary / phrase hints** (managed services), a **prompt** with expected terms (Whisper), or fine-tuning on domain audio |
| Noise, crosstalk | Noise suppression, better microphones, per-speaker channels where possible (separate tracks in calls) |
| Hallucinated text in silence | **VAD** to cut silence; drop segments with very low confidence |
| Accents and languages | Multilingual models, language detection, fine-tuning on representative speakers |
| Numbers and formats | ITN rules; post-processing in code |
| Context-dependent words | An LLM correction pass with domain context (and evaluation to check it doesn't change meaning) |
| Who said what | Diarization (e.g. pyannote, managed diarization), or separate channels |

## Batch vs streaming

| | Batch (files) | Streaming (real time) |
|---|---|---|
| Example | Meeting recordings, call analytics, podcasts | Live captions, voice assistants, voice agents |
| Latency target | Minutes are fine | Partial results in ~100–300 ms |
| Accuracy | Higher: sees all the audio, can use bigger models | Lower: must decide with less future context |
| Architecture | Upload to object storage → queue → GPU workers → transcript store | WebSocket/WebRTC audio stream → streaming ASR → partial and final results |
| Long audio | Split at silences (using VAD) into chunks with small overlap, transcribe in parallel, stitch | Continuous; **endpointing** decides when an utterance ends |

**Partial vs final results**: streaming ASR sends **partial** hypotheses that change as more audio arrives ("I want to book a" → "I want to book a table"), then a **final** result when the speaker pauses. UIs show partials greyed out; downstream logic acts only on finals.

## Voice agents: STT + LLM + TTS

```flow
title: Cascaded voice agent
u: Caller speaks [client]
s: Streaming STT + VAD/turn detection
l: LLM (streaming tokens, tools)
t: Streaming TTS (text-to-speech)
o: Audio back to caller
u -> s
s -> l
l -> t
t -> o
```

| Design | How | Trade-off |
|---|---|---|
| **Cascaded** (STT → LLM → TTS) | Three separate models, each streaming into the next | Most control: inspect the transcript, use any LLM and tools, swap parts; more latency from three hops |
| **Speech-to-speech** (realtime audio models) | One model takes audio in and produces audio out | Lowest latency, keeps tone and emotion; less control, harder to inspect and guard |

What makes a voice agent feel natural:
- **Total voice-to-voice latency** under about a second. Budget: STT final ~200–300 ms after speech ends, LLM first token ~300–500 ms, TTS first audio ~100–200 ms. Stream every stage into the next.
- **Turn detection**: knowing when the user has finished (a pause plus semantic cues), not cutting them off mid-thought.
- **Barge-in**: if the user starts talking while the agent speaks, stop the audio immediately and listen.
- Short, spoken-style responses (no bullet lists or markdown read aloud).
- Fillers or acknowledgements while a slow tool runs ("Let me check that for you").

## Scaling and operating STT

| Concern | Approach |
|---|---|
| Throughput for batch | Queue + autoscaled GPU workers; batch several audio chunks per GPU pass; scale on queue depth |
| Long files | VAD-based chunking, parallel transcription, stitching with timestamps |
| Real-time capacity | Each stream holds a connection and GPU time; plan concurrent streams per GPU; autoscale; regional deployment for latency |
| Cost | Managed APIs per minute vs self-hosted GPUs; smaller or quantised models; skip silence |
| Build or buy | Managed (AWS Transcribe, Google Speech-to-Text, Azure Speech, Deepgram, AssemblyAI) for speed and features like diarization and PII redaction; self-hosted Whisper for data control and cost at high volume |
| Privacy | Consent and recording notices, **PII redaction** (card numbers, names), encryption, retention limits, regional data residency |
| Quality monitoring | WER on a labelled sample per language and channel, entity accuracy, confidence distribution, user corrections |

> **Note** — There's no speech project in your work history, so don't claim one. If asked, say so plainly and design it from patterns you have shipped: "I haven't built STT in production. I'd treat batch transcription like my other long-running document pipelines: upload to object storage, a queue, autoscaled workers scaled on queue depth, a state machine for progress, and an evaluation set; for voice agents I'd focus on streaming every stage and turn detection." Honest, specific and grounded beats a vague claim.

> **In the wild** — OpenAI released Whisper in 2022 with open weights, trained on about 680,000 hours of multilingual audio collected from the web, and showed it was far more robust to accents and noise than models trained on smaller, cleaner datasets. Its open release is why so many products now self-host speech recognition, and why VAD in front of Whisper became standard practice, given its tendency to produce text during silence.

## Bad, good, great: "design call-centre transcription and analytics for 50,000 calls a day"

> **Bad** — "Send each call to Whisper and store the text."

> **Good** — Calls land in object storage; a queue feeds autoscaled GPU workers that run VAD, chunk at silences, transcribe in parallel and diarize (agent vs customer channels); transcripts with timestamps go to a database and a search index; an LLM step extracts summaries and topics.

> **Great** — The good answer, plus: dual-channel recording so diarization is free and accurate; custom vocabulary for product names; PII redaction before storage and before any LLM step; WER and entity accuracy measured weekly on a labelled sample per language; confidence-based routing of poor-quality audio to a stronger model; summaries and sentiment checked against a labelled set; cost per call tracked; retention rules and regional storage for compliance; and a dashboard of queue lag, processing time and failure rates.

> **Remember this** —
> - Pipeline: 16 kHz audio → VAD → spectrogram → ASR model → punctuation/ITN → diarization → transcript with timestamps.
> - Models: Whisper (encoder-decoder, robust, 30-second windows), CTC and transducers (streaming), speech-native LLMs.
> - Measure WER = (S + D + I) ÷ N, plus entity accuracy, DER and latency.
> - Fix accuracy with custom vocabulary, VAD, denoising, per-speaker channels and domain fine-tuning.
> - Batch = queue + GPU workers + chunking; streaming = partials, finals and endpointing.
> - Voice agents: stream STT → LLM → TTS, under ~1 s voice-to-voice, with turn detection and barge-in.

> **30 seconds** — "Speech-to-text turns audio into a spectrogram and a model like Whisper or a streaming transducer turns that into text, with VAD in front to skip silence and post-processing for punctuation, numbers and speaker labels. I measure word error rate, but also accuracy on the domain terms that matter, like product or drug names, and improve them with custom vocabulary. Batch transcription is a queue with autoscaled GPU workers; real-time voice agents stream STT into an LLM and then text-to-speech, keeping the whole loop under about a second with good turn detection and barge-in."

## Practice

<details class="q"><summary>Calculate the WER: reference "please call me back tomorrow morning", output "please call back tomorrow in the morning".</summary>

Reference has 6 words. Alignment: "please call [me deleted] back tomorrow [in inserted] [the inserted] morning": 1 deletion + 2 insertions = 3 errors. WER = 3 ÷ 6 = 50%. A good example of why WER can look harsh for a transcript a human would find fine, and why you also track task-specific accuracy.
</details>

<details class="q"><summary>Your transcription service sometimes outputs sentences nobody said during long pauses. Why, and how do you fix it?</summary>

Encoder-decoder models like Whisper always try to produce text for each window and can hallucinate on silence, music or noise. Put voice activity detection in front so only speech segments are transcribed, drop segments with very low confidence or no-speech probability, and avoid feeding long silent stretches.
</details>

<details class="q"><summary>Cascaded voice agent or a speech-to-speech model?</summary>

Cascaded when you need control: inspecting and logging the transcript, using any LLM with tools and RAG, applying guardrails on text, and swapping components. Speech-to-speech when the lowest latency and natural prosody matter most and the task is conversational with fewer tools. Many teams start cascaded for control and evaluate realtime models as they mature.
</details>

<details class="q"><summary>How would you transcribe a 3-hour recording quickly?</summary>

Run VAD to find speech, split into chunks at silences (say 30–60 seconds, with a little overlap), transcribe chunks in parallel across GPU workers, then stitch them in order using timestamps and resolve the overlaps. Run diarization over the whole recording (or per channel) so speaker labels are consistent across chunks.
</details>

## Traps

- Reporting only WER and ignoring domain terms and numbers.
- No VAD in front of Whisper.
- Acting on partial streaming results instead of finals.
- Cutting the user off with aggressive endpointing.
- Storing raw transcripts with card numbers or health data unredacted.
- Claiming speech experience you don't have.

## Learn more

- [LLMs in production](#ai-05-llm-production) (streaming and latency), [Real-time communication](#sd-05-realtime-communication) (WebSockets and WebRTC), [AI project architecture](#ai-15-ai-project-architecture).
- The Whisper paper, "Robust Speech Recognition via Large-Scale Weak Supervision" (OpenAI, 2022); documentation for AWS Transcribe and the provider realtime/voice APIs; pyannote for diarization.
