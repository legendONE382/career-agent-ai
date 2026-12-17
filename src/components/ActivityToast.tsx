import { useEffect, useState } from "react";
import { Spinner, StreamBar } from "./ui";

export interface Activity {
  label: string;
  phase: string;
  pct: number;
}

/** Corner progress card for background AI work, so it never feels like nothing is happening. */
export function ActivityToast({ activity }: { activity: Activity | null }) {
  const [shown, setShown] = useState<Activity | null>(activity);

  useEffect(() => {
    if (activity) {
      setShown(activity);
      return;
    }
    const t = setTimeout(() => setShown(null), 500);
    return () => clearTimeout(t);
  }, [activity]);

  if (!shown) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-20 left-4 z-40 sm:bottom-4 w-[min(22rem,calc(100vw-2rem))] animate-fade-up rounded-2xl border border-white/10 bg-ink p-4 text-paper shadow-2xl shadow-black/40"
    >
      <div className="flex items-center gap-3">
        <Spinner className="size-4 text-lime" />
        <p className="flex-1 truncate text-sm font-semibold">{shown.label}</p>
        <span className="font-mono text-sm tabular-nums text-lime">{Math.round(shown.pct)}%</span>
      </div>
      <div className="mt-2.5">
        <StreamBar value={shown.pct} dark height={6} />
      </div>
      <p className="mt-2 truncate text-xs text-paper/60">{shown.phase}</p>
    </div>
  );
}
