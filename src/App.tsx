import { useCallback, useEffect, useRef, useState } from "react";
import type { AnswerRecord, Question, SessionRecord, Stage, TailorResult } from "./types";
import {
  analyzeAnswer,
  detectBackend,
  errorMessage,
  generateQuestions,
  setDemoMode,
  summarizeSession,
  tailorResume,
  type BackendInfo,
} from "./lib/gemini";
import { stopStream } from "./lib/media";
import { aggregate, buildLocalSummary } from "./lib/scoring";
import { speechSupported, stopSpeaking, warmUpVoices } from "./lib/speech";
import { clearSessions, deleteSession, loadDraft, loadSessions, saveDraft, saveSession } from "./lib/storage";
import { uid } from "./lib/utils";
import { useInstall } from "./lib/useInstall";
import { ActivityToast, type Activity } from "./components/ActivityToast";
import { InstallBanner } from "./components/InstallBanner";
import { PrivacyDialog } from "./components/PrivacyDialog";
import { Header } from "./components/Header";
import { SetupView } from "./components/SetupView";
import { ReviewView } from "./components/ReviewView";
import { TailoringOverlay } from "./components/TailoringOverlay";
import { LobbyView } from "./components/LobbyView";
import { InterviewRoom } from "./components/InterviewRoom";
import { AnalyzingView } from "./components/AnalyzingView";
import { ResultsView } from "./components/ResultsView";
import { ErrorBoundary } from "./components/ErrorBoundary";

const MAX_CACHED_QUESTIONS = 6;
const questionKey = (jobText: string, resumeText: string) => `${jobText}||${resumeText}`;

/** Human-readable stage for the tailoring overlay, derived from what has streamed in. */
function tailorPhase(p: { pct: number; resumeMarkdown: string }): string {
  if (p.resumeMarkdown.length > 400) return p.pct > 88 ? "Scoring the ATS match…" : "Rewriting your experience…";
  if (p.pct < 12) return "Reading the job description…";
  if (p.pct < 30) return "Matching keywords against your resume…";
  return "Planning the rewrite…";
}

export default function App() {
  const [draft] = useState(() => loadDraft());

  const [stage, setStage] = useState<Stage>("setup");
  const [job, setJob] = useState(draft.job);
  const [resume, setResume] = useState(draft.resume);
  const [tailor, setTailor] = useState<TailorResult | null>(null);
  const [resumeMd, setResumeMd] = useState("");
  const [questions, setQuestions] = useState<Question[]>([]);
  const [answers, setAnswers] = useState<AnswerRecord[]>([]);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [voiceOn, setVoiceOn] = useState(true);
  const [backend, setBackend] = useState<BackendInfo | null>(null);
  const [demo, setDemo] = useState(false);
  const [sessions, setSessions] = useState<SessionRecord[]>(() => loadSessions());
  const [record, setRecord] = useState<SessionRecord | null>(null);
  const [fresh, setFresh] = useState(false);
  const [tailoring, setTailoring] = useState(false);
  const [tailorProgress, setTailorProgress] = useState<{ pct: number; phase: string } | null>(null);
  const [liveResume, setLiveResume] = useState("");
  const [starting, setStarting] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [summaryPending, setSummaryPending] = useState(false);
  const [summaryPct, setSummaryPct] = useState(0);
  const [qState, setQState] = useState<{ key: string; pct: number; count: number; ready: boolean } | null>(null);
  const [showQToast, setShowQToast] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [installArmed, setInstallArmed] = useState(false);
  const install = useInstall();

  const finalizingRef = useRef(false);
  const sessionId = useRef(uid());
  // Bumped whenever a run is discarded, so late-arriving analyses can't leak into a new run.
  const runRef = useRef(0);
  const invalidateRuns = () => {
    runRef.current += 1;
  };

  // Prefetched interview questions, keyed by job + resume so edits invalidate them.
  const questionCache = useRef(new Map<string, Question[]>());
  const questionRun = useRef<{ key: string; promise: Promise<Question[]> } | null>(null);
  const tailorCache = useRef<{ key: string; result: TailorResult } | null>(null);

  /* ───────── boot ───────── */
  useEffect(() => {
    warmUpVoices();
    let alive = true;
    void detectBackend().then((b) => alive && setBackend(b));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const t = setTimeout(() => saveDraft({ job, resume }), 500);
    return () => clearTimeout(t);
  }, [job, resume]);

  /* Connectivity: keep the status honest and reconnect automatically. */
  useEffect(() => {
    const up = () => {
      setOnline(true);
      void detectBackend(true).then(setBackend);
    };
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);

  /* While the AI service is unreachable, quietly retry in the background. */
  useEffect(() => {
    if (backend && backend.kind !== "none") return;
    const retry = () => {
      if (navigator.onLine) void detectBackend(true).then(setBackend);
    };
    const id = setInterval(retry, 45_000);
    window.addEventListener("focus", retry);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", retry);
    };
  }, [backend]);

  /* Arm the install nudge after the visitor has settled in (never mid-interview). */
  useEffect(() => {
    if (stage !== "setup") setInstallArmed(true);
    const t = setTimeout(() => setInstallArmed(true), 15_000);
    return () => clearTimeout(t);
  }, [stage]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [stage]);

  // Release the camera whenever we leave the lobby / interview.
  useEffect(() => {
    if (stage !== "lobby" && stage !== "interview" && stream) {
      stopStream(stream);
      setStream(null);
    }
  }, [stage, stream]);

  useEffect(() => {
    if (stage === "interview" || stage === "analyzing") {
      const warn = (e: BeforeUnloadEvent) => {
        e.preventDefault();
        e.returnValue = "";
      };
      window.addEventListener("beforeunload", warn);
      return () => window.removeEventListener("beforeunload", warn);
    }
  }, [stage]);

  useEffect(
    () => () => {
      stopSpeaking();
    },
    [],
  );

  /* ───────── backend / demo ───────── */
  const recheck = useCallback(() => {
    setBackend(null);
    void detectBackend(true).then(setBackend);
  }, []);

  function enableDemo() {
    setDemoMode(true);
    setDemo(true);
    setError(null);
  }

  function exitDemo() {
    setDemoMode(false);
    setDemo(false);
    resetFlow();
  }

  /* ───────── question prefetch ───────── */
  const ensureQuestions = useCallback((key: string, jobText: string, resumeText: string, title: string) => {
    const cached = questionCache.current.get(key);
    if (cached) {
      setQState({ key, pct: 100, count: cached.length, ready: true });
      return Promise.resolve(cached);
    }
    if (questionRun.current?.key === key) return questionRun.current.promise;

    setQState({ key, pct: 2, count: 0, ready: false });
    const promise = generateQuestions(jobText, resumeText, title, (p) => {
      if (questionRun.current?.key !== key) return;
      setQState({ key, pct: p.pct, count: p.count, ready: false });
    })
      .then((qs) => {
        const cache = questionCache.current;
        cache.set(key, qs);
        while (cache.size > MAX_CACHED_QUESTIONS) {
          const oldest = cache.keys().next().value;
          if (oldest === undefined) break;
          cache.delete(oldest);
        }
        setQState({ key, pct: 100, count: qs.length, ready: true });
        return qs;
      })
      .finally(() => {
        if (questionRun.current?.key === key) questionRun.current = null;
      });

    questionRun.current = { key, promise };
    return promise;
  }, []);

  /* Write the questions while the visitor reviews the tailored resume. */
  useEffect(() => {
    if (stage !== "review" || !tailor) return;
    const resumeText = resumeMd.trim();
    if (resumeText.length < 100) return;
    const key = questionKey(job.trim(), resumeMd);
    const cached = questionCache.current.get(key);
    if (cached) {
      setQState({ key, pct: 100, count: cached.length, ready: true });
      return;
    }
    if (questionRun.current?.key === key) return;
    const t = setTimeout(() => {
      void ensureQuestions(key, job.trim(), resumeMd, tailor.jobTitle).catch(() => setQState(null));
    }, 600);
    return () => clearTimeout(t);
  }, [stage, job, resumeMd, tailor, ensureQuestions]);

  const qActive = stage === "review" && !!qState && !qState.ready;
  useEffect(() => {
    if (!qActive) {
      setShowQToast(false);
      return;
    }
    const t = setTimeout(() => setShowQToast(true), 1200);
    return () => clearTimeout(t);
  }, [qActive]);

  /* ───────── flow ───────── */
  function resetFlow() {
    stopSpeaking();
    invalidateRuns();
    setTailor(null);
    setResumeMd("");
    setQuestions([]);
    setAnswers([]);
    setRecord(null);
    setFresh(false);
    setError(null);
    setFinalizing(false);
    setSummaryPending(false);
    setSummaryPct(0);
    setQState(null);
    finalizingRef.current = false;
    setStage("setup");
  }

  async function handleTailor() {
    setError(null);
    const key = `${job.trim()}||${resume.trim()}`;
    const cached = tailorCache.current;
    if (cached && cached.key === key) {
      setTailor(cached.result);
      setResumeMd(cached.result.resumeMarkdown);
      setStage("review");
      return;
    }

    setTailoring(true);
    setTailorProgress({ pct: 3, phase: "Reading the job and your resume…" });
    setLiveResume("");
    let lastPush = 0;
    try {
      const result = await tailorResume(job.trim(), resume.trim(), (p) => {
        const t = Date.now();
        if (t - lastPush < 120) return;
        lastPush = t;
        setLiveResume(p.resumeMarkdown);
        setTailorProgress({ pct: p.pct, phase: tailorPhase(p) });
      });
      tailorCache.current = { key, result };
      setTailor(result);
      setResumeMd(result.resumeMarkdown);
      setStage("review");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setTailoring(false);
      setTailorProgress(null);
      setLiveResume("");
    }
  }

  async function handleStartInterview() {
    if (!tailor) return;
    setError(null);
    const key = questionKey(job.trim(), resumeMd);
    const cached = questionCache.current.get(key);
    if (cached) {
      setQuestions(cached);
      setStage("lobby");
      return;
    }
    setStarting(true);
    try {
      const qs = await ensureQuestions(key, job.trim(), resumeMd, tailor.jobTitle);
      setQuestions(qs);
      setStage("lobby");
    } catch (e) {
      setQState(null);
      setError(errorMessage(e));
    } finally {
      setStarting(false);
    }
  }

  function beginInterview() {
    if (!stream) return;
    invalidateRuns();
    sessionId.current = uid();
    setAnswers([]);
    setSummaryPending(false);
    setSummaryPct(0);
    finalizingRef.current = false;
    setFinalizing(false);
    setStage("interview");
  }

  const runAnalysis = useCallback(
    async (index: number, blob: Blob, mime: string, durationSec: number) => {
      const run = runRef.current;
      const patch = (p: Partial<AnswerRecord>) => {
        if (run !== runRef.current) return; // run was discarded (quit / retake / new interview)
        setAnswers((prev) => prev.map((a, i) => (i === index && a ? { ...a, ...p } : a)));
      };
      let lastPush = 0;
      try {
        const analysis = await analyzeAnswer(
          {
            question: questions[index],
            index,
            job,
            resume: resumeMd,
            jobTitle: tailor?.jobTitle ?? "",
            blob,
            mime,
            durationSec,
          },
          (p) => {
            const t = Date.now();
            if (t - lastPush < 160) return;
            lastPush = t;
            patch({ progress: p.pct, liveTranscript: p.transcript });
          },
        );
        patch({ status: "done", analysis, progress: 100, liveTranscript: undefined, error: undefined });
      } catch (e) {
        patch({ status: "error", error: errorMessage(e), progress: 0, liveTranscript: undefined });
      }
    },
    [questions, job, resumeMd, tailor],
  );

  function handleAnswer(index: number, data: { blob: Blob; mime: string; durationSec: number }) {
    setAnswers((prev) => {
      const next = [...prev];
      next[index] = { questionId: questions[index].id, ...data, status: "analyzing", progress: 2, liveTranscript: "" };
      return next;
    });
    void runAnalysis(index, data.blob, data.mime, data.durationSec);
  }

  function retryAnalysis(index: number) {
    const a = answers[index];
    if (!a) return;
    setAnswers((prev) =>
      prev.map((x, i) => (i === index && x ? { ...x, status: "analyzing", progress: 2, liveTranscript: "", error: undefined } : x)),
    );
    void runAnalysis(index, a.blob, a.mime, a.durationSec);
  }

  const finalize = useCallback(() => {
    if (finalizingRef.current || !tailor) return;
    finalizingRef.current = true;
    setFinalizing(true);

    const items = questions.map((_, i) => {
      const a = answers[i];
      return a && a.status === "done" && a.analysis ? { analysis: a.analysis, durationSec: a.durationSec } : null;
    });
    const analyses = items.map((x) => x?.analysis ?? null);
    const agg = aggregate(items);
    const rec: SessionRecord = {
      id: sessionId.current,
      createdAt: Date.now(),
      jobTitle: tailor.jobTitle,
      company: tailor.company,
      overall: agg.overall,
      content: agg.content,
      delivery: agg.delivery,
      body: agg.body,
      fillerTotal: agg.fillerTotal,
      avgWpm: agg.avgWpm,
      atsBefore: tailor.atsBefore,
      atsAfter: tailor.atsAfter,
      summary: buildLocalSummary(analyses),
      questions,
      answers: items,
      resumeMarkdown: resumeMd,
      demo,
    };

    // Show the scorecard immediately — the AI headline lands a few seconds later.
    setSessions(saveSession(rec));
    setRecord(rec);
    setFresh(true);
    setFinalizing(false);
    finalizingRef.current = false;
    setStage("results");

    if (demo) return;

    const run = runRef.current;
    setSummaryPending(true);
    setSummaryPct(0);
    void summarizeSession(tailor.jobTitle, questions, analyses, (pct) => {
      if (run === runRef.current) setSummaryPct(pct);
    })
      .then((summary) => {
        if (run !== runRef.current) return;
        const updated: SessionRecord = { ...rec, summary };
        setRecord((prev) => (prev && prev.id === rec.id ? updated : prev));
        setSessions(saveSession(updated));
      })
      .finally(() => {
        if (run !== runRef.current) return;
        setSummaryPending(false);
        setSummaryPct(100);
      });
  }, [tailor, questions, answers, resumeMd, demo]);

  // When every answer has been analysed successfully, build the scorecard automatically.
  useEffect(() => {
    if (stage !== "analyzing" || finalizingRef.current || !questions.length) return;
    for (let i = 0; i < questions.length; i++) {
      const a = answers[i];
      if (!a || a.status !== "done") return;
    }
    finalize();
  }, [stage, answers, questions, finalize]);

  function retake() {
    stopSpeaking();
    invalidateRuns();
    setAnswers([]);
    setRecord(null);
    setFresh(false);
    setFinalizing(false);
    setSummaryPending(false);
    setSummaryPct(0);
    finalizingRef.current = false;
    setStage("lobby");
  }

  function goHome() {
    if ((stage === "interview" || stage === "analyzing") && !window.confirm("Leave this interview? Your recordings will be lost.")) return;
    if (stage === "results") return resetFlow();
    if (stage === "interview" || stage === "analyzing") {
      invalidateRuns();
      setAnswers([]);
      finalizingRef.current = false;
      setFinalizing(false);
    }
    setStage("setup");
  }

  function openSession(s: SessionRecord) {
    setRecord(s);
    setFresh(false);
    setSummaryPending(false);
    setSummaryPct(0);
    setStage("results");
  }

  const videos = record && fresh ? record.questions.map((_, i) => answers[i]?.blob ?? null) : [];

  const installVisible =
    installArmed &&
    !tailoring &&
    !install.installed &&
    !install.dismissed &&
    (install.canInstall || install.isIOS) &&
    ["setup", "review", "results"].includes(stage);

  function handleInstallClick() {
    if (install.canInstall) void install.promptInstall();
    else setInstallArmed(true); // iOS / fallback: reveal the banner with guided steps
  }

  function clearAllLocalData() {
    setSessions(clearSessions());
    saveDraft({ job: "", resume: "" });
    setJob("");
    setResume("");
  }

  const currentQKey = questionKey(job.trim(), resumeMd);
  const qStateForCurrent = qState && qState.key === currentQKey ? qState : null;
  const activity: Activity | null =
    showQToast && qState && !qState.ready
      ? {
          label: "Writing your interview questions",
          phase: qState.count > 0 ? `${qState.count} of 5 ready — start whenever you like` : "Reading your resume and the job…",
          pct: qState.pct,
        }
      : null;

  return (
    <ErrorBoundary>
      <div className="min-h-screen">
        <Header
          stage={stage}
          backend={backend}
          demo={demo}
          online={online}
          canInstall={install.canInstall}
          onInstall={handleInstallClick}
          onHome={goHome}
          onExitDemo={exitDemo}
        />
        {!online && (
          <div className="border-b border-amber/30 bg-amber/15 px-4 py-2 text-center text-[13px] font-medium text-[#7a5200]">
            You're offline — saved scorecards still work. AI features resume when you reconnect.
          </div>
        )}
        <main>
          {stage === "setup" && (
            <SetupView
              job={job}
              resume={resume}
              onJob={setJob}
              onResume={setResume}
              onSubmit={() => void handleTailor()}
              loading={tailoring}
              progress={tailorProgress}
              error={error}
              onDismissError={() => setError(null)}
              backend={backend}
              demo={demo}
              onEnableDemo={enableDemo}
              onRecheck={recheck}
              sessions={sessions}
              onOpenSession={openSession}
              onDeleteSession={(id) => setSessions(deleteSession(id))}
              onClearSessions={() => {
                if (window.confirm("Delete all saved interview history on this device?")) setSessions(clearSessions());
              }}
              online={online}
              onPrivacy={() => setPrivacyOpen(true)}
              canInstall={install.canInstall || (install.isIOS && !install.installed)}
              onInstall={handleInstallClick}
            />
          )}

          {stage === "review" && tailor && (
            <ReviewView
              tailor={tailor}
              resumeMd={resumeMd}
              onResumeChange={setResumeMd}
              onStart={() => void handleStartInterview()}
              onBack={() => {
                setError(null);
                setStage("setup");
              }}
              starting={starting}
              error={error}
              onDismissError={() => setError(null)}
              questionsState={qStateForCurrent}
            />
          )}

          {stage === "lobby" && (
            <LobbyView
              stream={stream}
              onStream={setStream}
              questions={questions}
              voiceOn={voiceOn && speechSupported}
              onVoice={setVoiceOn}
              onStart={beginInterview}
              onBack={() => setStage("review")}
              demo={demo}
            />
          )}

          {stage === "interview" && stream && (
            <InterviewRoom
              questions={questions}
              stream={stream}
              voiceOn={voiceOn}
              onVoice={setVoiceOn}
              answers={answers}
              onAnswer={handleAnswer}
              onComplete={() => setStage("analyzing")}
              onQuit={() => {
                invalidateRuns();
                setAnswers([]);
                setStage("review");
              }}
            />
          )}

          {stage === "analyzing" && (
            <AnalyzingView
              questions={questions}
              answers={answers}
              finalizing={finalizing}
              onRetry={retryAnalysis}
              onContinue={finalize}
              onStartOver={retake}
            />
          )}

          {stage === "results" && record && (
            <ResultsView
              record={record}
              videos={videos}
              canRetake={fresh}
              onRetake={retake}
              onNew={resetFlow}
              summaryPending={summaryPending}
              summaryPct={summaryPct}
            />
          )}
        </main>
        <ActivityToast activity={activity} />
        <TailoringOverlay
          open={tailoring}
          pct={tailorProgress?.pct ?? 0}
          phase={tailorProgress?.phase ?? "Reading the job and your resume…"}
          markdown={liveResume}
        />
        <InstallBanner install={install} visible={installVisible} />
        <PrivacyDialog open={privacyOpen} onClose={() => setPrivacyOpen(false)} onClearData={clearAllLocalData} />
      </div>
    </ErrorBoundary>
  );
}
