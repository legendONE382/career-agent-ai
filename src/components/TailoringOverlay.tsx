import { markdownToHtml } from "../lib/markdown";
import { ProgressNumber, Spinner, StreamBar } from "./ui";

interface Props {
  open: boolean;
  pct: number;
  phase: string;
  markdown: string;
}

const SKELETON = [92, 74, 86, 63, 81, 70, 88, 55];

/** Full-screen progress while the resume is being rewritten, with the text appearing live. */
export function TailoringOverlay({ open, pct, phase, markdown }: Props) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-ink/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Tailoring your resume"
    >
      <div className="w-full max-w-2xl animate-fade-up overflow-hidden rounded-3xl border border-white/10 bg-ink text-paper shadow-2xl">
        <div className="flex items-start gap-4 p-6">
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-lime/15 text-lime">
            <Spinner className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-lime">AI tailoring</p>
            <h2 className="mt-1 font-display text-2xl font-bold">Rewriting your resume</h2>
            <p className="mt-1 text-sm text-paper/60" aria-live="polite">
              {phase}
            </p>
          </div>
          <ProgressNumber value={pct} dark />
        </div>

        <div className="px-6">
          <StreamBar value={pct} dark height={8} />
        </div>

        <div className="mt-5 max-h-[45vh] overflow-y-auto border-t border-white/10 bg-paper px-6 py-5">
          {markdown ? (
            <article className="resume-doc" dangerouslySetInnerHTML={{ __html: markdownToHtml(markdown) }} />
          ) : (
            <div className="space-y-3" aria-hidden="true">
              {SKELETON.map((w, i) => (
                <div key={i} className="h-3 animate-pulse rounded bg-ink/10" style={{ width: `${w}%` }} />
              ))}
            </div>
          )}
        </div>

        <p className="border-t border-white/10 px-6 py-3 text-xs text-paper/45">
          Your resume appears here as the AI writes it — nothing is stored on our servers.
        </p>
      </div>
    </div>
  );
}
