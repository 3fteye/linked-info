// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseTotpDirectiveLine } from "./totp";
import { TotpContentLine, TotpSecondClockProvider, type TotpContentLabels } from "./totpContent";

const labels: TotpContentLabels = {
  copy: "Copy code",
  copyAgain: "Copy again",
  failed: "Unable to generate code",
  generating: "Generating",
  invalid: "Invalid TOTP secret",
  masked: "Secret hidden",
  remaining: (seconds) => `${seconds}s`,
};

describe("TotpContentLine", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT: boolean;
      }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
    container.remove();
  });

  it("renders and copies only the derived code", async () => {
    const directive = parseTotpDirectiveLine("TOTP: jbsw y3dp ehpk 3pxp");
    expect(directive).not.toBeNull();
    const onCopySecret = vi.fn();

    act(() => {
      root.render(
        <TotpContentLine
          directive={directive!}
          labels={labels}
          onCopySecret={onCopySecret}
        />,
      );
    });
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 50));
    });

    const output = container.querySelector(".totp-content-code");
    expect(output?.textContent).toMatch(/^\d{6}$/u);
    expect(container.textContent).not.toContain("jbsw");

    act(() => {
      container.querySelector<HTMLButtonElement>(".totp-content-copy")?.click();
    });
    expect(onCopySecret).toHaveBeenCalledOnce();
    expect(onCopySecret).toHaveBeenCalledWith(output?.textContent);
  });

  it("reports an invalid explicit directive without rendering its value", () => {
    const directive = parseTotpDirectiveLine("TOTP: malformed-secret");
    expect(directive).not.toBeNull();

    act(() =>
      root.render(<TotpContentLine directive={directive!} labels={labels} />),
    );

    expect(container.querySelector('[data-status="invalid"]')).not.toBeNull();
    expect(container.textContent).toContain(labels.invalid);
    expect(container.textContent).not.toContain("malformed-secret");
  });

  it("does not copy a stale code when the clock advances before the next tick", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(59_900);
    vi.spyOn(globalThis.crypto.subtle, "sign").mockResolvedValue(new ArrayBuffer(20));
    const directive = parseTotpDirectiveLine("TOTP: jbsw y3dp ehpk 3pxp")!;
    const copy = vi.fn();
    await act(async () => {
      root.render(
        <TotpSecondClockProvider>
          <TotpContentLine directive={directive} labels={labels} onCopySecret={copy} />
        </TotpSecondClockProvider>,
      );
    });
    const button = container.querySelector<HTMLButtonElement>(".totp-content-copy")!;
    expect(button.disabled).toBe(false);
    vi.setSystemTime(60_001);
    await act(async () => button.click());
    expect(copy).not.toHaveBeenCalled();
    expect(button.textContent).toBe(labels.copyAgain);
    expect(container.querySelector(".totp-content-remaining")?.textContent).toBe("30s");
    act(() => button.click());
    expect(copy).toHaveBeenCalledOnce();
    expect(button.textContent).toBe(labels.copy);
  });

  it("distinguishes generation failures from invalid input without exposing the cause", async () => {
    vi.spyOn(globalThis.crypto.subtle, "sign").mockRejectedValue(new Error("private failure"));
    const directive = parseTotpDirectiveLine("TOTP: jbsw y3dp ehpk 3pxp")!;
    await act(async () => {
      root.render(<TotpContentLine directive={directive} labels={labels} />);
    });
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(labels.failed);
    expect(container.textContent).not.toContain(labels.invalid);
    expect(container.textContent).not.toContain("private failure");
  });

  it("keeps the previous code and copy button in place while the next period loads", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const directive = parseTotpDirectiveLine(
      "TOTP: otpauth://totp/Synthetic?secret=JBSWY3DPEHPK3PXP&period=1",
    );
    expect(directive).not.toBeNull();
    const onCopySecret = vi.fn();
    let signCallCount = 0;
    vi.spyOn(globalThis.crypto.subtle, "sign").mockImplementation(() => {
      signCallCount += 1;
      return signCallCount === 1
        ? Promise.resolve(new Uint8Array(20).buffer)
        : new Promise<ArrayBuffer>(() => undefined);
    });

    act(() => {
      root.render(
        <TotpContentLine
          directive={directive!}
          labels={labels}
          onCopySecret={onCopySecret}
        />,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const firstCode = container.querySelector(".totp-content-code")?.textContent;
    expect(firstCode).toMatch(/^\d{6}$/u);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_100);
    });

    expect(signCallCount).toBe(2);
    expect(container.querySelector(".totp-content-code")?.textContent).toBe(firstCode);
    expect(container.querySelector(".totp-content-line")?.getAttribute("data-status")).toBe(
      "refreshing",
    );
    expect(
      container.querySelector<HTMLButtonElement>(".totp-content-copy")?.disabled,
    ).toBe(true);
  });
});
