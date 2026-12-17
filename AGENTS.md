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
