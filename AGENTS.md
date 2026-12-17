# AGENTS.md

Free AI career coach: Vite + React + Tailwind frontend, Vercel serverless API, Gemini proxy. No accounts, no database.

## Commands

- `npm run dev` — dev server (port 12000 in this workspace)
- `npm test` — vitest (unit tests in `src/lib/*.test.ts`, `src/components/*.test.tsx`, `api/*.test.ts`)
- `npx tsc --noEmit` — typecheck (tests are typechecked too)
- `npm run build` — single-file production bundle in `dist/`

## Layout

- `src/App.tsx` — stage machine (`setup → review → lobby → interview → analyzing → results`), question prefetch, analysis runs, summary finalize.
- `src/components/*View.tsx` — one component per stage; `ui.tsx` holds the design primitives (`StreamBar`, `ProgressNumber`, `MeterBar`, `Spinner`).
- `src/lib/gemini.ts` — browser client: backend detection (`/api/health?quick=1`), SSE streaming, JSON parse + normalise, progress estimators.
- `src/lib/prompts.ts` — prompts and response schemas. Schema property order matters: streamed fields (`resumeMarkdown`, `transcript`, `category`) must come first so the UI can render them while the model is still writing.
- `src/lib/partialJson.ts` — pulls partial strings/counts out of half-written JSON during streaming.
- `api/gemini.ts` — proxy that holds `GEMINI_API_KEY`, validates payloads, streams SSE (`{text}` deltas, `{done}`, `{error, code}`), and falls back across models.
- `api/resume.ts` — DOCX/PDF extraction (`mammoth` stays server-side so it never enters the browser bundle).

## Performance invariants

- Never block a stage transition on an AI call: start the next call early (questions are prefetched while the user reviews the resume) or render partial output as it streams.
- Every long AI call must report progress through an `onProgress` callback; the estimator blends received characters with elapsed time so bars keep moving during model "thinking".
- Demo mode (`src/lib/demo.ts`) mirrors the same progress callbacks so sample sessions feel identical to live ones.
- Keep answer recordings small: `src/lib/media.ts` caps video/audio bitrates so a 90 s answer stays under Vercel's 4.5 MB request limit once base64-encoded.

## Gemini API gotchas (learned the hard way)

- **Never send `thinkingConfig`.** Gemini answers an unsupported field with a bare
  `400 INVALID_ARGUMENT — "Request contains an invalid argument."` that never names
  the field, and `thinkingBudget: 0` / `thinkingLevel` are rejected by Gemini 3
  models even though older models accept them. `gemini-flash-latest` can point at
  either family, so per-model guesses in a shared payload cannot be safe.
- **Optional fields are dropped on 400, never guessed from the message.** Both the
  client (`src/lib/gemini.ts`) and the proxy (`api/gemini.ts`) strip
  `thinkingConfig` → `mediaResolution` → `responseSchema` one at a time and retry.
  Do not add keyword matching on the error message; there is nothing to match.
- **Keep `DEFAULT_FALLBACK_MODELS` real.** Invented versions (e.g. `gemini-3.8-flash`)
  404 on every attempt and burn the request budget; the proxy also discovers the
  live list from `GET /v1beta/models`.
- **A stream is not committed until the first token.** `streamModel` withholds the
  SSE headers until real text arrives and gives up after `STREAM_FIRST_BYTE_MS`
  (12 s), so a model that connects and stalls is replaced instead of hanging the
  request. Keepalive comments and `thought` parts must not reset that timer.
- `gemini-flash-latest` latency on a real key varies from ~2 s to >45 s. Never
  reintroduce a long first-attempt timeout: it turns a slow model into a failure.

## Verifying against a fake Gemini

`api/*.ts` exports plain Node handlers, so they can be exercised without Vercel:

1. Build: `npm run build`.
2. Bundle the handlers (esbuild, CJS) and serve `dist/` plus `/api/*` with a tiny
   Node shim; point `GEMINI_API_BASE` at a mock that speaks
   `:generateContent` / `:streamGenerateContent?alt=sse` and returns the same
   generic 400 for unsupported `generationConfig` fields.
3. `GEMINI_API_BASE` (read by `api/gemini.ts` and `api/health.ts`) is what points
   the handlers at the mock — or at a regional/proxied endpoint when self-hosting.

The mock does not need a real key: `/api/health` reports `operational` as soon as
the model list endpoint answers, so the UI exercises the live path, not demo mode.
