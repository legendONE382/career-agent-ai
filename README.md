# CareerAgent.ai

**A private, AI-powered career coach—from resume tailoring to interview practice.**

CareerAgent.ai helps you prepare for a specific role with a tailored resume, role-focused mock interviews, and actionable feedback on recorded answers. It runs in the browser, requires no account, and stores your history locally on your device.

## Features

- **Smart resume tailoring** — Import a job description or supported job-posting URL, provide your resume as text or a PDF, and generate a stronger, job-specific resume.
- **ATS comparison** — View estimated match scores before and after tailoring.
- **Targeted interview questions** — Generate five questions based on your tailored resume and the selected role.
- **Browser voice prompts** — Read questions aloud with `speechSynthesis`.
- **On-camera practice** — Record answers with `MediaRecorder`, with lightweight recordings kept in memory.
- **Multimodal AI feedback** — Gemini analyzes STAR structure, pacing, filler words, eye contact, and posture.
- **Background analysis** — Continue the interview while previous answers are processed.
- **Professional scorecards** — Review overall scores, tiers, badges, transcripts, highlighted fillers, suggested rewrites, answer replays, and spoken feedback.
- **Built-in sharing** — Copy a LinkedIn-ready post or download a PNG share card.
- **Private local history** — Save scorecards and reopen them through `localStorage`.
- **Installable PWA** — Use CareerAgent.ai as an app on supported desktop and mobile browsers.

## Tech overview

- Vite and modern browser APIs
- Google Gemini for text and multimodal analysis
- Vercel serverless functions as an API proxy
- `MediaRecorder` for interview recording
- `speechSynthesis` for spoken questions and feedback
- Service worker caching for the app shell and offline history
- Browser `localStorage` with no accounts or database

## Privacy

CareerAgent.ai is designed to keep routine user data on the user's device:

- Resume text, job details, scorecards, and history are stored in browser `localStorage`.
- Recordings remain in memory and are not saved as media files by the app.
- Interview recordings are sent to Google Gemini for analysis.
- Google's free-tier terms may allow submitted content to be used to improve its products. Avoid submitting sensitive information if that is not acceptable.
- The Privacy dialog lets users clear locally stored app data.

## Deploy to Vercel

### 1. Create a Gemini API key

Get a free API key from [Google AI Studio](https://aistudio.google.com/apikey).

### 2. Import the project

Push this repository to GitHub, then in Vercel:

1. Select **Add New → Project**.
2. Import the GitHub repository.
3. Leave the Vite framework detection unchanged unless your project settings require otherwise.

### 3. Configure environment variables

Under **Settings → Environment Variables**, add:

| Variable | Value | Required |
| --- | --- | --- |
| `GEMINI_API_KEY` | Your Google AI Studio API key | Yes |
| `GEMINI_MODEL` | `gemini-flash-latest` | No |

`gemini-flash-latest` is the default model alias. Redeploy after adding or changing environment variables.

### 4. Deploy

Start the deployment. The browser communicates with `/api/gemini`, while `GEMINI_API_KEY` remains server-side and is not exposed in the client bundle.

The header displays **AI online** when the server is configured and **Reconnecting** or an error state when it is not reachable. If the indicator stays in a reconnecting state, verify `GEMINI_API_KEY` and inspect the Vercel Function Logs.

## Run locally

### Prerequisites

- Node.js
- npm
- A Google AI Studio API key

### Standard Vite setup

```bash
npm install
cp .env.example .env
npm run dev
```

To test only the browser-side development flow, add:

```env
VITE_GEMINI_API_KEY=your_local_api_key
```

> `VITE_*` variables are bundled into browser code and are publicly visible. Use browser-side keys only for local development, never in a public deployment.

### Test the serverless proxy

```bash
npx vercel dev
```

Add the server-side key to `.env`:

```env
GEMINI_API_KEY=your_api_key
GEMINI_MODEL=gemini-flash-latest
```

Camera and microphone access require HTTPS or `localhost`.

## Custom domain

In Vercel, open **Settings → Domains**, add the domain, and follow the supplied DNS instructions. A typical setup uses:

- An `A` record for the root domain
- A `CNAME` record for `www`

Vercel provisions HTTPS automatically.

## Install the PWA

CareerAgent.ai includes a web app manifest and service worker with application icons. Supported browsers may display an install prompt after the visitor has used the app.

- Chrome, Edge, and Android can show the native install prompt.
- iOS Safari provides guided **Add to Home Screen** instructions.
- Install dismissal is remembered for 30 days.
- The app shell and fonts are cached.
- API responses are not cached.
- Saved scorecards and history remain available offline on the device where they were stored.

To publish an update, increment `VERSION` in `public/sw.js` so old caches are refreshed and removed.

## Security and limits

- Gemini requests pass through a same-origin serverless proxy.
- Payload fields, media types, and upload sizes are validated before forwarding.
- API functions use best-effort per-IP rate limiting.
- The job importer rejects private and internal network addresses and re-validates redirects.
- Response sizes are capped to reduce serverless abuse and SSRF risk.
- Vercel and browser security headers restrict third-party content, framing, and device permissions.
- Vercel's request limit is approximately 4.5 MB.
- Recorded answers are limited to 90 seconds and encoded at a low bitrate.
- Gemini free-tier accounts may encounter per-minute or daily quotas.
- Temporary `429` and `503` responses are retried with backoff; failed answers can be retried manually.

For high-traffic deployments, use Vercel WAF rules or a shared, persistent rate limiter rather than relying only on per-instance serverless limits.

## Job-link support

The `/api/job` importer supports public pages that expose job data in HTML or JSON-LD. LinkedIn, login-walled pages, and JavaScript-only experiences may not be readable. Paste the job description directly whenever automatic import fails.

## Project structure

```text
api/                 Vercel serverless functions
  gemini.ts          Secure Gemini API proxy
  health.ts          Server-key health check
  job.ts             SSRF-hardened job URL importer
src/lib/             Gemini client, prompts, scoring, speech, recording, and storage
src/components/      Setup, review, lobby, interview, analysis, and results views
public/              PWA manifest, service worker, icons, and public assets
vercel.json          Function configuration and security headers
.env.example         Documented environment variables
```

## Contributing

Contributions are welcome.

Before opening a pull request:

1. Explain the user problem or improvement.
2. Keep API keys and credentials out of source control.
3. Test the affected flow locally.
4. Test camera and microphone behavior over HTTPS or `localhost`.
5. Include clear reproduction steps for bug fixes.

## License

No license is specified in this repository yet. Until a license is added, standard copyright restrictions apply. Consult the repository owner before copying or distributing the project.
