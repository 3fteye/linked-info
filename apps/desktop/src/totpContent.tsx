import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  generateTotp,
  totpCounter,
  totpRemainingSeconds,
  type TotpConfiguration,
  type TotpDirective,
} from "./totp";

export interface TotpContentLabels {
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
  onCopySecret?: (value: string) => void;
}

interface SecondClock {
  timestampMs: number;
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

export function TotpSecondClockProvider({ children }: { children: ReactNode }) {
  const clock = useAlignedSecondClock(true);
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

export function TotpContentLine({
  directive,
  labels,
  onCopySecret,
}: TotpContentLineProps) {
  const sharedClock = useContext(TotpSecondClockContext);
  const localClock = useAlignedSecondClock(sharedClock === null);
  const { timestampMs, refresh } = sharedClock ?? localClock;
  const [copyAgain, setCopyAgain] = useState(false);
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
      : totpCounter(configuration.period, timestampMs);
  const code =
    generated?.configuration === configuration ? generated.code : null;
  const codeIsCurrent = code !== null && generated?.counter === counter;
  const generationFailed = failedConfiguration === configuration;

  useEffect(() => {
    setCopyAgain(false);
  }, [configuration]);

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

  const remainingSeconds = useMemo(
    () =>
      configuration === null
        ? null
        : totpRemainingSeconds(configuration.period, timestampMs),
    [configuration, timestampMs],
  );

  if (configuration === null || generationFailed) {
    return (
      <span
        className="totp-content-line"
        data-status={configuration === null ? "invalid" : "failed"}
        role="alert"
      >
        <span className="totp-content-label">TOTP</span>
        <span className="totp-content-error">
          {configuration === null ? labels.invalid : labels.failed}
        </span>
      </span>
    );
  }

  return (
    <span
      className="totp-content-line"
      data-status={code === null ? "loading" : codeIsCurrent ? "ready" : "refreshing"}
    >
      <span className="totp-content-label">TOTP</span>
      <output aria-label="TOTP" className="totp-content-code">
        {code ?? labels.generating}
      </output>
      {remainingSeconds !== null && (
        <span className="totp-content-remaining">
          {labels.remaining(remainingSeconds)}
        </span>
      )}
      {onCopySecret !== undefined && (
        <button
          className="nodrag nowheel totp-content-copy"
          disabled={!codeIsCurrent}
          onClick={(event) => {
            event.stopPropagation();
            if (code === null || !codeIsCurrent) return;
            // A suspended WebView can receive a click before its next timer.
            if (counter !== totpCounter(configuration.period, Date.now())) {
              setCopyAgain(true);
              refresh();
              return;
            }
            setCopyAgain(false);
            onCopySecret(code);
          }}
          onPointerDown={(event) => event.stopPropagation()}
          type="button"
        >
          {copyAgain ? labels.copyAgain : labels.copy}
        </button>
      )}
    </span>
  );
}

export function maskedTotpLine(labels: TotpContentLabels): string {
  return `TOTP: ${labels.masked}`;
}
