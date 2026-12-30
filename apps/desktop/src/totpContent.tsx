import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Check, Copy, Timer, X } from "lucide-react";
import type { CopySecret, PrepareNextCopy } from "./secretClipboard";
import {
  generateTotp,
  totpCounter,
  totpRemainingSeconds,
  type TotpConfiguration,
  type TotpDirective,
} from "./totp";

export interface TotpContentLabels {
  label: string;
  copyNext: string;
  cancel: string;
  waiting: string;
  expiring: string;
  copied: string;
  copying: string;
  copyFailed: string;
  cancelled: string;
  changed: string;
  copiedNotice: string;
  waitHint: string;
  copy: string;
  copyAgain: string;
  failed: string;
  generating: string;
  invalid: string;
  masked: string;
  remaining: (seconds: number) => string;
}

interface TotpContentLineProps {
  directive: TotpDirective;
  labels: TotpContentLabels;
  onCopySecret?: CopySecret;
}

interface SecondClock {
  timestampMs: number;
  prepareNextCopy?: PrepareNextCopy;
  refresh: () => void;
}

const TotpSecondClockContext = createContext<SecondClock | null>(null);

function useAlignedSecondClock(enabled: boolean): SecondClock {
  const [timestampMs, setTimestampMs] = useState(() => Date.now());
  const refresh = useCallback(() => setTimestampMs(Date.now()), []);

  useEffect(() => {
    if (!enabled) return;
    let timer: number;
    const schedule = () => {
      const delay = Math.max(50, 1_020 - (Date.now() % 1_000));
      timer = window.setTimeout(() => {
        refresh();
        schedule();
      }, delay);
    };
    schedule();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [enabled, refresh]);

  return useMemo(() => ({ timestampMs, refresh }), [timestampMs, refresh]);
}

export function TotpSecondClockProvider({ children, prepareNextCopy }: {
  children: ReactNode;
  prepareNextCopy?: PrepareNextCopy;
}) {
  const time = useAlignedSecondClock(true);
  const clock = useMemo(() => ({ ...time, prepareNextCopy }), [time, prepareNextCopy]);
  return (
    <TotpSecondClockContext.Provider value={clock}>
      {children}
    </TotpSecondClockContext.Provider>
  );
}

function sameConfiguration(
  left: TotpConfiguration | null,
  right: TotpConfiguration | null,
): boolean {
  if (left === right) {
    return true;
  }
  if (
    left === null ||
    right === null ||
    left.algorithm !== right.algorithm ||
    left.digits !== right.digits ||
    left.period !== right.period ||
    left.secret.length !== right.secret.length
  ) {
    return false;
  }
  return left.secret.every((value, index) => value === right.secret[index]);
}

type CopyState =
  | { kind: "idle" | "again" | "copying" }
  | { kind: "failed" | "changed" | "cancelled"; until: number }
  | { kind: "copied"; counter: number; until: number }
  | { kind: "waiting"; target: number; id: number; ticket?: string };

const freshWindowMs = 2_000;

function useCodeCopy(
  configuration: TotpConfiguration | null,
  counter: number | null,
  currentCode: string | null,
  clock: SecondClock,
  onCopySecret: CopySecret | undefined,
  generationFailed: boolean,
) {
  const [state, setState] = useState<CopyState>({ kind: "idle" });
  const version = useRef(0);
  const nextButton = useRef<HTMLButtonElement>(null);
  const { refresh, prepareNextCopy, timestampMs } = clock;
  const enabled = onCopySecret !== undefined;
  const waiting = state.kind === "waiting";

  useLayoutEffect(() => {
    setState((current) => current.kind === "idle" ? current : { kind: "idle" });
    return () => { version.current += 1; };
  }, [configuration, enabled, prepareNextCopy]);

  const stop = useCallback((kind: "cancelled" | "again" | "failed" | "changed") => {
    version.current += 1;
    setState(kind === "again" ? { kind } : { kind, until: Date.now() + 3_000 });
    if (kind === "again") refresh();
  }, [refresh]);

  // Only the pending row subscribes. The canvas clock drives the countdown
  // and rollover, so no row queues a timer of its own.
  useLayoutEffect(() => {
    if (!waiting) return;
    const cancel = () => stop("cancelled");
    const cancelOutside = (event: Event) => {
      if (!nextButton.current?.contains(event.target as Node)) cancel();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    window.addEventListener("blur", cancel);
    window.addEventListener("pagehide", cancel);
    document.addEventListener("visibilitychange", cancel);
    document.addEventListener("copy", cancel, true);
    document.addEventListener("cut", cancel, true);
    document.addEventListener("pointerdown", cancelOutside, true);
    document.addEventListener("click", cancelOutside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("blur", cancel);
      window.removeEventListener("pagehide", cancel);
      document.removeEventListener("visibilitychange", cancel);
      document.removeEventListener("copy", cancel, true);
      document.removeEventListener("cut", cancel, true);
      document.removeEventListener("pointerdown", cancelOutside, true);
      document.removeEventListener("click", cancelOutside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [waiting, stop]);

  const copyNow = useCallback(async (ticket?: string) => {
    if (!configuration || !onCopySecret || counter === null || currentCode === null) return;
    const { period } = configuration;
    if (counter !== totpCounter(period, Date.now())) {
      stop("again");
      return;
    }
    const id = ++version.current;
    setState({ kind: "copying" });
    try {
      await onCopySecret(currentCode, { counter, period, ticket });
      if (id !== version.current) return;
      const now = Date.now();
      if (counter !== totpCounter(period, now)) {
        stop("again");
        return;
      }
      setState({ kind: "copied", counter, until: now + 2_000 });
    } catch (error) {
      if (id !== version.current) return;
      if (error === "totp_code_changed") {
        stop("again");
      } else {
        stop(error === "totp_copy_superseded" ? "changed" : "failed");
      }
    }
  }, [configuration, counter, currentCode, onCopySecret, stop]);

  async function toggleWait() {
    if (waiting) {
      stop("cancelled");
      return;
    }
    if (!configuration || !prepareNextCopy || counter === null || !currentCode) return;
    if (counter !== totpCounter(configuration.period, Date.now())) {
      stop("again");
      return;
    }
    const target = counter + 1;
    const id = ++version.current;
    setState({ kind: "waiting", id, target });
    try {
      const ticket = await prepareNextCopy(configuration.period, target);
      if (id === version.current) setState({ kind: "waiting", id, target, ticket });
    } catch (error) {
      if (id !== version.current) return;
      if (error === "totp_code_changed") {
        stop("again");
      } else {
        stop("failed");
      }
    }
  }

  useEffect(() => {
    if (state.kind !== "waiting" || state.id !== version.current || !configuration) return;
    const now = Date.now();
    const boundary = state.target * configuration.period * 1_000;
    if (
      generationFailed || document.hidden ||
      now < boundary - configuration.period * 1_000 || now >= boundary + freshWindowMs
    ) {
      stop("cancelled");
    } else if (now >= boundary && counter === state.target && currentCode && state.ticket) {
      void copyNow(state.ticket);
    }
  }, [state, configuration, counter, currentCode, generationFailed, timestampMs, copyNow, stop]);

  const copied = state.kind === "copied" && counter === state.counter && timestampMs < state.until;
  const feedback = "until" in state && timestampMs >= state.until ? "idle" : state.kind;
  return { state: feedback, copied, waiting, nextButton, toggleWait, copyNow };
}

export function TotpContentLine({
  directive,
  labels,
  onCopySecret,
}: TotpContentLineProps) {
  const sharedClock = useContext(TotpSecondClockContext);
  const localClock = useAlignedSecondClock(sharedClock === null);
  const clock = sharedClock ?? localClock;
  const [generated, setGenerated] = useState<{
    code: string;
    configuration: TotpConfiguration;
    counter: number;
  } | null>(null);
  const [failedConfiguration, setFailedConfiguration] =
    useState<TotpConfiguration | null>(null);
  const nextConfiguration = directive.valid ? directive.configuration : null;
  const stableConfigurationRef = useRef<TotpConfiguration | null>(null);
  if (!sameConfiguration(stableConfigurationRef.current, nextConfiguration)) {
    stableConfigurationRef.current = nextConfiguration;
  }
  const configuration = stableConfigurationRef.current;
  const counter =
    configuration === null
      ? null
      : totpCounter(configuration.period, clock.timestampMs);
  const code =
    generated?.configuration === configuration ? generated.code : null;
  const codeIsCurrent = code !== null && generated?.counter === counter;
  const generationFailed = failedConfiguration === configuration;

  useEffect(() => {
    if (configuration === null || counter === null) {
      return;
    }
    let active = true;
    setFailedConfiguration(null);
    void generateTotp(
      configuration,
      counter * configuration.period * 1_000,
    )
      .then((nextCode) => {
        if (active) {
          setGenerated({ code: nextCode, configuration, counter });
        }
      })
      .catch(() => {
        if (active) {
          setFailedConfiguration(configuration);
        }
      });
    return () => {
      active = false;
    };
  }, [configuration, counter]);

  const remaining = configuration ? totpRemainingSeconds(configuration.period, clock.timestampMs) : 0;
  const { state, waiting, copied, nextButton, toggleWait, copyNow } = useCodeCopy(
    configuration, counter, codeIsCurrent ? code : null, clock, onCopySecret, generationFailed,
  );

  if (configuration === null || generationFailed) {
    return (
      <span className="totp-content-line" data-status={configuration ? "failed" : "invalid"} role="alert">
        <span className="totp-content-label">{labels.label}</span>
        <span className="totp-content-error">{configuration ? labels.failed : labels.invalid}</span>
      </span>
    );
  }

  const urgent = remaining <= 5;
  const copying = state === "copying";
  const status = waiting ? labels.waiting
    : state === "failed" ? labels.copyFailed
    : state === "changed" ? labels.changed
    : state === "cancelled" ? labels.cancelled
    : !codeIsCurrent ? labels.generating
    : urgent ? labels.expiring : labels.label;
  const split = configuration.digits / 2;

  return (
    <span
      className="totp-content-line"
      data-status={code === null ? "loading" : codeIsCurrent ? "ready" : "refreshing"}
      data-urgent={urgent}
      data-waiting={waiting}
      data-feedback={state}
    >
      <span className="totp-content-label" role="status" title={status}>{status}</span>
      <output aria-label={labels.label} aria-live="off" aria-busy={!codeIsCurrent}
        aria-hidden={!codeIsCurrent} className="totp-content-code">
        {code && <><span>{code.slice(0, split)}</span><span>{code.slice(split)}</span></>}
      </output>
      <span className="totp-content-timer">
        <svg viewBox="0 0 44 44" aria-hidden="true">
          <circle cx="22" cy="22" r="19" />
          <circle cx="22" cy="22" r="19" pathLength="1" strokeDasharray="1"
            strokeDashoffset={1 - remaining / configuration.period} />
        </svg>
        <span className="totp-content-remaining">{labels.remaining(remaining)}</span>
      </span>
      {onCopySecret && (
        <span className="nodrag nowheel totp-actions"
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}>
          <button type="button" className="totp-content-copy" disabled={!codeIsCurrent || copying}
            data-copied={copied} onClick={() => void copyNow()}>
            {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
            {copying ? labels.copying : copied ? labels.copied : state === "again" ? labels.copyAgain : labels.copy}
          </button>
          {clock.prepareNextCopy && (
            <button type="button" ref={nextButton} className="totp-copy-next"
              disabled={!waiting && (!codeIsCurrent || copying)}
              aria-pressed={waiting} title={waiting ? labels.cancel : labels.waitHint}
              onClick={() => void toggleWait()}>
              {waiting ? <X size={13} aria-hidden="true" /> : <Timer size={13} aria-hidden="true" />}
              {waiting ? labels.cancel : labels.copyNext}
            </button>
          )}
        </span>
      )}
    </span>
  );
}

export function maskedTotpLine(labels: TotpContentLabels): string {
  return `TOTP: ${labels.masked}`;
}
