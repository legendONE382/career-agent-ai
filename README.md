<div align="center">

# CareerAgent.ai

### Tailor your resume. Practice the interview. Walk in prepared.

**A free, browser-based AI career coach that takes you from a job description to a role-specific resume and realistic mock interview—without an account or database.**

[**Try the live app →**](https://careerai-pink.vercel.app/) · [Report a bug](https://github.com/legendONE382/career-agent-ai/issues) · [Request a feature](https://github.com/legendONE382/career-agent-ai/issues)

[![CareerAgent.ai](https://careerai-pink.vercel.app/og.png)](https://careerai-pink.vercel.app/)

[![GitHub stars](https://img.shields.io/github/stars/legendONE382/career-agent-ai?style=social)](https://github.com/legendONE382/career-agent-ai/stargazers)
[![GitHub forks](https://img.shields.io/github/forks/legendONE382/career-agent-ai?style=social)](https://github.com/legendONE382/career-agent-ai/network/members)
[![React 19](https://img.shields.io/badge/React-19-149eca?logo=react&logoColor=white)](https://react.dev/)
[![Gemini](https://img.shields.io/badge/AI-Google%20Gemini-4285F4?logo=googlegemini&logoColor=white)](https://ai.google.dev/)
[![Deploy on Vercel](https://img.shields.io/badge/Deploy-Vercel-black?logo=vercel)](https://vercel.com/new)

</div>

---

## Your next interview, better prepared

Most interview prep tools stop at generic questions. CareerAgent.ai starts with **the job you actually want** and **the experience you actually have**—then helps you practice telling that story.

1. **Bring the job and your resume.** Paste a job description or import a supported public job-posting link. Add your resume as text or PDF.
2. **Make your resume role-specific.** Get an AI-tailored version and compare estimated ATS matches before and after.
3. **Practice questions that fit.** Generate five interview questions from the job and your tailored resume.
4. **Answer on camera.** Record short answers in the browser, then continue while previous responses are analyzed in the background.
5. **Leave with a plan.** Review your scorecard, transcript, filler words, suggested rewrites, and answer replays. Copy a LinkedIn-ready post or create a PNG share card.

> ATS match scores are estimates intended to help compare a resume with a job description—not a guarantee of passing any employer's screening system. Always review AI-generated content for accuracy and never submit claims that you cannot support.

## Why CareerAgent.ai?

- **One connected workflow** — Resume tailoring informs the interview, so you do not start over with generic prompts.
- **More than a transcript** — Gemini evaluates answer structure, pacing, fillers, eye contact, and posture.
- **No waiting between answers** — Continue the interview while earlier responses are being analyzed.
- **Private by design** — No account, database, analytics, or tracking. Saved history stays in the browser.
- **Share only what you choose** — Replay your answers, copy feedback, or export a visual scorecard.
- **Installable PWA** — Use supported browsers like an app and keep cached history available offline.

## Try it now

**[Open the live app](https://careerai-pink.vercel.app/)** — no signup required. The app also offers a sample interview if the AI service is temporarily unavailable.

## What it does

| Workflow | What you get |
| --- | --- |
| Resume tailoring | Job-specific rewrite from your resume and job description |
| PDF / text support | Paste text or upload a PDF resume |
| ATS comparison | Estimated match score before and after tailoring |
| Resume export | Markdown, HTML, PDF download, or print |
| Job interview prep | Five questions derived from the tailored resume and role |
| Voice prompts | Browser-generated speech with `speechSynthesis` |
| Video answers | Browser recording with `MediaRecorder` |
| Multimodal feedback | STAR content, pacing, fillers, eye contact, and posture |
| Scorecard | Tier, badges, transcripts, rewrites, replays, and spoken feedback |
| Sharing | LinkedIn-ready copy and downloadable PNG share card |
| History | Browser-local scorecards and history with no account |

## Run your own instance

### Deploy to Vercel

1. Fork this repository or push it to GitHub.
2. Import the repository in [Vercel](https://vercel.com/new). Vercel detects Vite automatically.
3. Under **Project Settings → Environment Variables**, add:

   | Variable | Value | Required |
   | --- | --- | --- |
   | `GEMINI_API_KEY` | Your [Google AI Studio API key](https://aistudio.google.com/apikey) | Yes |
   | `GEMINI_MODEL` | `gemini-flash-latest` | No; this is the default |

4. Deploy. Redeploy if you add or change environment variables after the first deployment.

The browser communicates with `/api/gemini`, while the Gemini key remains server-side and is not included in the public bundle.

### Local development

```bash
npm install
cp .env.example .env
npm run dev
```

For local browser-only development, add this to `.env`:

```dotenv
VITE_GEMINI_API_KEY=your-local-gemini-api-key
VITE_GEMINI_MODEL=gemini-flash-latest
```

> **Do not use `VITE_GEMINI_API_KEY` in a public deployment.** Vite includes `VITE_*` values in browser code. Deployed instances should use `GEMINI_API_KEY` through the serverless proxy.

To test the real server-side integration locally:

```bash
npx vercel dev
```

Set `GEMINI_API_KEY` and optionally `GEMINI_MODEL` in `.env` for this mode.

Camera and microphone access require HTTPS or `localhost`.

## Privacy & data

- **No account or database.** Resume text, job details, scorecards, and history are saved in browser `localStorage`.
- **AI processing.** Relevant resume/job content and recorded answer responses are sent to Google Gemini for analysis.
- **Memory-only recordings.** Video recordings are held in browser memory and are not saved as files by the app.
- **Third-party terms apply.** Google's free-tier terms may allow submitted content to be used to improve its products. Avoid submitting sensitive information you do not want sent to Google.
- **Clear local data.** The in-app Privacy dialog lets you remove saved browser data.

The server-side proxy keeps the API key private, but it does not prevent prompts or recordings from being processed by Gemini. Review Google's current [Gemini API terms](https://ai.google.dev/gemini-api/terms) before submitting sensitive information.

## Security & limits

- Gemini requests pass through same-origin serverless functions that validate request fields, media types, and payload sizes.
- API functions apply same-origin checks and best-effort per-IP rate limiting. Higher-traffic deployments should add WAF rules or a shared persistent limiter.
- The job importer blocks private/internal network destinations and revalidates redirects.
- Vercel's request limit is approximately 4.5 MB, so answers are recorded at low bitrate and capped at 90 seconds.
- Gemini free-tier quotas apply; `429` and `503` responses are retried with backoff, and failed answers can be retried manually.
- Login-walled and JavaScript-only job pages may not import. In those cases, paste the job description directly.

## Install as a PWA

CareerAgent.ai includes a web app manifest and service worker. Supported browsers offer an install prompt or a browser-menu install option. Chrome, Edge, and Android support native installation; iOS Safari provides guided **Add to Home Screen** instructions.

The app shell and fonts are cached for offline use. API calls are not cached, and saved history remains available on the device where it was stored.

When publishing an app-shell update, increment `VERSION` in `public/sw.js` so browsers refresh old caches.

## Built with

[React 19](https://react.dev/) · [Vite](https://vite.dev/) · [TypeScript](https://www.typescriptlang.org/) · [Google Gemini](https://ai.google.dev/) · [Vercel Functions](https://vercel.com/docs/functions) · [Tailwind CSS](https://tailwindcss.com/) · [Vitest](https://vitest.dev/)

## Project layout

```text
api/                 Vercel serverless functions
  gemini.ts          Gemini API proxy
  health.ts          AI service health check
  job.ts             Public job-posting importer
src/lib/             Gemini client, prompts, scoring, speech, recording, and storage
src/components/      Setup, review, lobby, interview, analysis, and results views
public/              PWA manifest, service worker, icons, and assets
vercel.json          Function configuration and security headers
.env.example         Documented environment variables
```

## Contributing

Ideas, bug reports, and pull requests are welcome—especially improvements for accessibility, privacy, feedback quality, and browser support.

- [Open an issue](https://github.com/legendONE382/career-agent-ai/issues) with reproduction steps or a focused feature proposal.
- Keep API keys and credentials out of source control.
- Test camera and microphone changes over HTTPS or `localhost`.
- Explain the user problem and testing performed in every pull request.

## Support the project

If CareerAgent.ai helps you feel more prepared, **[give the repository a star](https://github.com/legendONE382/career-agent-ai/stargazers)** or share the [live app](https://careerai-pink.vercel.app/) with someone preparing for an interview.

## License

No license is currently specified in this repository. Until the owner adds a license, standard copyright restrictions apply. Ask before reusing or distributing the code.
