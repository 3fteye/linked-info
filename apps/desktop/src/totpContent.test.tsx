// @vitest-environment happy-dom
import { resources } from "./locales";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseTotpDirectiveLine } from "./totp";
import { TotpContentLine, TotpSecondClockProvider, type TotpContentLabels } from "./totpContent";

const labels: TotpContentLabels = {
  ...resources["en-US"].translation.totp,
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

  async function timedRow(time = 59_900, digits = 6) {
    vi.useFakeTimers();
    vi.setSystemTime(time);
    vi.spyOn(globalThis.crypto.subtle, "importKey").mockResolvedValue({} as CryptoKey);
    let calls = 0;
    const sign = vi.spyOn(globalThis.crypto.subtle, "sign").mockImplementation(async () => {
      const digest = new Uint8Array(20);
      digest[3] = ++calls;
      return digest.buffer;
    });
    const copy = vi.fn();
    const prepare = vi.fn(async (_period: number, _counter: number) => "synthetic-ticket");
    const render = async (secret = "JBSWY3DPEHPK3PXP") => {
      const directive = parseTotpDirectiveLine(
        "TOTP: otpauth://totp/Synthetic?secret=" + secret + "&digits=" + digits,
      )!;
      await act(async () => {
        root.render(
          <TotpSecondClockProvider prepareNextCopy={prepare}>
            <TotpContentLine directive={directive} labels={labels} onCopySecret={copy} />
          </TotpSecondClockProvider>,
        );
      });
    };
    await render();
    return {
      copy, prepare, sign, render,
      now: container.querySelector<HTMLButtonElement>(".totp-content-copy")!,
      next: container.querySelector<HTMLButtonElement>(".totp-copy-next")!,
      line: container.querySelector<HTMLElement>(".totp-content-line")!,
    };
  }

  it("groups eight digits visually, warns at five seconds and copies raw digits with the valid period", async () => {
    const { now, line, copy } = await timedRow(54_900, 8);
    const code = line.querySelector(".totp-content-code")!;
    expect(Array.from(code.children, (part) => part.textContent)).toEqual(["0000", "0001"]);
    expect(line.dataset.urgent).toBe("false");
    await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    expect(line.dataset.urgent).toBe("true");
    expect(line.textContent).toContain(labels.expiring);
    expect(line.querySelector(".totp-content-remaining")?.textContent).toBe("5s");
    await act(async () => now.click());
    expect(copy).toHaveBeenCalledWith("00000001", { period: 30, counter: 1, ticket: undefined });
    expect(now.textContent).toBe(labels.copied);
    await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
    expect(now.textContent).toBe(labels.copy);
  });

  it("copies the newly active code once, without generating a future code in advance", async () => {
    const { next, copy, prepare, sign, line } = await timedRow();
    await act(async () => next.click());
    expect(next.textContent).toBe(labels.cancel);
    expect(prepare).toHaveBeenCalledWith(30, 2);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(copy).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    expect(copy).toHaveBeenCalledWith("000002", { period: 30, counter: 2, ticket: "synthetic-ticket" });
    expect(line.querySelector(".totp-content-code")?.textContent).toBe("000002");
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(copy).toHaveBeenCalledTimes(1);
  });

  it.each(["button", "escape", "blur", "copy", "other action", "configuration", "unmount"])(
    "cancels a pending copy on %s",
    async (reason) => {
      const { next, copy, render } = await timedRow();
      await act(async () => next.click());
      if (reason === "configuration") {
        await render("GEZDGNBVGY3TQOJQ");
      } else {
        act(() => {
          if (reason === "button") next.click();
          if (reason === "escape") document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
          if (reason === "blur") window.dispatchEvent(new Event("blur"));
          if (reason === "copy") document.dispatchEvent(new Event("copy"));
          if (reason === "other action") document.body.click();
          if (reason === "unmount") root.render(null);
        });
      }
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(copy).not.toHaveBeenCalled();
    },
  );

  it("makes a current copy supersede a pending one and waits for write confirmation", async () => {
    const { next, now, copy } = await timedRow(58_000);
    let finish!: () => void;
    copy.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    await act(async () => next.click());
    act(() => now.click());
    expect(now.disabled).toBe(true);
    expect(now.textContent).toBe(labels.copying);
    expect(copy).toHaveBeenCalledWith("000001", { period: 30, counter: 1, ticket: undefined });
    await act(async () => { finish(); });
    expect(now.textContent).toBe(labels.copied);
    await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
    expect(copy).toHaveBeenCalledTimes(1);
    expect(now.textContent).toBe(labels.copy);
  });

  it("asks for another click if the native clipboard rejects an expired code", async () => {
    const { now, copy } = await timedRow();
    copy.mockRejectedValueOnce("totp_code_changed");
    await act(async () => now.click());
    expect(now.textContent).toBe(labels.copyAgain);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(copy).toHaveBeenCalledTimes(1);
  });

  it("does not paste a late code after sleep or a delayed authorization", async () => {
    const { next, copy, prepare } = await timedRow();
    let finish!: (ticket: string) => void;
    prepare.mockImplementationOnce(() => new Promise<string>((resolve) => { finish = resolve; }));
    act(() => next.click());
    vi.setSystemTime(90_500);
    await act(async () => {
      finish("late-ticket");
      window.dispatchEvent(new Event("focus"));
    });
    expect(copy).not.toHaveBeenCalled();
  });

  it("shows a clipboard conflict and never retries a superseded request", async () => {
    const { next, copy, line } = await timedRow();
    copy.mockRejectedValueOnce("totp_copy_superseded");
    await act(async () => next.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(150); });
    expect(line.textContent).toContain(labels.changed);
    expect(line.textContent).not.toContain(labels.copied);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(copy).toHaveBeenCalledTimes(1);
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

    await act(async () => {
      container.querySelector<HTMLButtonElement>(".totp-content-copy")?.click();
    });
    expect(onCopySecret).toHaveBeenCalledOnce();
    expect(onCopySecret).toHaveBeenCalledWith(output?.textContent, expect.objectContaining({ period: 30 }));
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
    await act(async () => button.click());
    expect(copy).toHaveBeenCalledOnce();
    expect(button.textContent).toBe(labels.copied);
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
