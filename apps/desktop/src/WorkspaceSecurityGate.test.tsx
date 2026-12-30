// @vitest-environment happy-dom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WorkspaceSecurityGate from "./WorkspaceSecurityGate";
import "./i18n";
import type {
  WorkspaceSecurity,
  WorkspaceSecurityStatus,
} from "./workspaceSecurity";

const unlocked: WorkspaceSecurityStatus = {
  encrypted: true,
  locked: false,
  systemUnlockAvailable: false,
  systemUnlockEnabled: false,
  idleTimeoutMinutes: 15,
};

const locked: WorkspaceSecurityStatus = { ...unlocked, locked: true };

function security(listenerRef: { current: ((reason: string) => void) | null }) {
  return {
    available: true,
    inspect: vi.fn(async () => unlocked),
    unlock: vi.fn(async () => unlocked),
    unlockWithSystem: vi.fn(async () => unlocked),
    subscribeLocked: vi.fn(async (listener: (reason: string) => void) => {
      listenerRef.current = listener;
      return () => {
        listenerRef.current = null;
      };
    }),
    recordActivity: vi.fn(async () => undefined),
  } as unknown as WorkspaceSecurity;
}

describe("WorkspaceSecurityGate", () => {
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
    container.remove();
    vi.restoreAllMocks();
  });

  it("unmounts unlocked content immediately after a Rust lock event", async () => {
    const listenerRef = { current: null as ((reason: string) => void) | null };
    const workspaceSecurity = security(listenerRef);
    await act(async () => {
      root.render(
        <WorkspaceSecurityGate security={workspaceSecurity}>
          {() => <div data-testid="secret-content">secret</div>}
        </WorkspaceSecurityGate>,
      );
    });
    expect(container.querySelector('[data-testid="secret-content"]')).not.toBeNull();

    act(() => listenerRef.current?.("windows_session_locked"));

    expect(container.querySelector('[data-testid="secret-content"]')).toBeNull();
    expect(container.querySelector(".security-gate")).not.toBeNull();
  });

  it("keeps snapshot saving behind a locked processing screen instead of reporting an unlock error", async () => {
    const listenerRef = { current: null as ((reason: string) => void) | null };
    const workspaceSecurity = security(listenerRef);
    vi.mocked(workspaceSecurity.inspect)
      .mockResolvedValueOnce({ ...unlocked, systemUnlockAvailable: true, systemUnlockEnabled: true })
      .mockRejectedValueOnce("workspace_vault_lock_save_pending")
      .mockResolvedValue(locked);
    await act(async () => {
      root.render(
        <WorkspaceSecurityGate security={workspaceSecurity}>
          {() => <div data-testid="secret-content">synthetic private text</div>}
        </WorkspaceSecurityGate>,
      );
    });

    await act(async () => { listenerRef.current?.("workspace_lock_save_started"); });

    expect(container.querySelector('[data-testid="secret-content"]')).toBeNull();
    expect(container.querySelector('[data-testid="workspace-security-lock-save-pending"]')).not.toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toContain("Saving the latest edits");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector("#workspace-unlock-password")).toBeNull();
    expect(container.querySelector(".security-system-unlock button")).toBeNull();
    expect(workspaceSecurity.unlock).not.toHaveBeenCalled();
    expect(workspaceSecurity.unlockWithSystem).not.toHaveBeenCalled();

    await act(async () => { listenerRef.current?.("workspace_lock_save_completed"); });

    expect(container.querySelector('[data-testid="workspace-security-lock-save-pending"]')).toBeNull();
    expect(container.querySelector('[data-testid="secret-content"]')).toBeNull();
    expect(container.querySelector("#workspace-unlock-password")).not.toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toContain("latest edits were saved");
  });

  it("recognizes an in-progress lock save on initial inspection before any status has loaded", async () => {
    const listenerRef = { current: null as ((reason: string) => void) | null };
    const workspaceSecurity = security(listenerRef);
    vi.mocked(workspaceSecurity.inspect)
      .mockRejectedValueOnce("workspace_vault_lock_save_pending")
      .mockResolvedValue(locked);
    await act(async () => {
      root.render(
        <WorkspaceSecurityGate security={workspaceSecurity}>
          {() => <div data-testid="secret-content" />}
        </WorkspaceSecurityGate>,
      );
    });
    expect(container.querySelector('[data-testid="workspace-security-lock-save-pending"]')).not.toBeNull();
    expect(container.textContent).not.toContain("workspace_vault_lock_save_pending");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await act(async () => { listenerRef.current?.("workspace_lock_save_completed"); });
    expect(container.querySelector("#workspace-unlock-password")).not.toBeNull();
    expect(container.querySelector('[data-testid="secret-content"]')).toBeNull();
  });

  it.each(["completed", "failed"] as const)(
    "keeps a lock-save %s terminal message locked despite stale unlocked probes and callbacks",
    async (terminal) => {
      const listenerRef = { current: null as ((reason: string) => void) | null };
      const workspaceSecurity = security(listenerRef);
      let resolveStarted!: (status: WorkspaceSecurityStatus) => void;
      const startedInspection = new Promise<WorkspaceSecurityStatus>((resolve) => { resolveStarted = resolve; });
      vi.mocked(workspaceSecurity.inspect)
        .mockResolvedValueOnce(unlocked)
        .mockReturnValueOnce(startedInspection)
        .mockResolvedValue(unlocked);
      let staleUpdate: ((status: WorkspaceSecurityStatus) => void) | null = null;
      await act(async () => {
        root.render(
          <WorkspaceSecurityGate security={workspaceSecurity}>
            {(_status, update) => {
              staleUpdate = update;
              return <div data-testid="secret-content">synthetic private text</div>;
            }}
          </WorkspaceSecurityGate>,
        );
      });
      act(() => { listenerRef.current?.("workspace_lock_save_started"); });
      await act(async () => { listenerRef.current?.(`workspace_lock_save_${terminal}`); });
      expect(container.querySelector('[data-testid="secret-content"]')).toBeNull();
      expect(container.querySelector("#workspace-unlock-password")).not.toBeNull();
      const message = terminal === "completed" ? '[role="status"]' : '[role="alert"]';
      expect(container.querySelector(message)?.textContent).toContain(
        terminal === "completed" ? "latest edits were saved" : "latest edits could not be saved",
      );
      await act(async () => { resolveStarted(unlocked); });
      act(() => {
        const update = staleUpdate as ((status: WorkspaceSecurityStatus) => void) | null;
        update?.(unlocked);
      });
      expect(container.querySelector('[data-testid="secret-content"]')).toBeNull();
      expect(container.querySelector(message)?.textContent).toContain(
        terminal === "completed" ? "latest edits were saved" : "latest edits could not be saved",
      );
      expect(workspaceSecurity.unlock).not.toHaveBeenCalled();
    },
  );

  it.each(["initial-inspection", "terminal-event"] as const)(
    "requires native recovery after a lock-save durability error from %s",
    async (source) => {
      const listenerRef = { current: null as ((reason: string) => void) | null };
      const workspaceSecurity = security(listenerRef);
      if (source === "initial-inspection") {
        vi.mocked(workspaceSecurity.inspect).mockRejectedValue("workspace_vault_lock_save_recovery_required");
      }
      await act(async () => {
        root.render(
          <WorkspaceSecurityGate security={workspaceSecurity}>
            {() => <div data-testid="secret-content" />}
          </WorkspaceSecurityGate>,
        );
      });
      if (source === "terminal-event") {
        vi.mocked(workspaceSecurity.inspect).mockRejectedValue("workspace_vault_lock_save_recovery_required");
        await act(async () => { listenerRef.current?.("workspace_lock_save_recovery_required"); });
      }
      expect(container.querySelector('[data-testid="workspace-security-recovery-required"]')).not.toBeNull();
      expect(container.textContent).toContain("latest save needs recovery confirmation");
      expect(container.querySelector("#workspace-unlock-password")).toBeNull();
      expect(container.querySelector('[data-testid="secret-content"]')).toBeNull();
      expect(workspaceSecurity.unlock).not.toHaveBeenCalled();
    },
  );

  it("keeps the recovery-required boundary above the unmounted App", async () => {
    const listenerRef = { current: null as ((reason: string) => void) | null };
    const workspaceSecurity = security(listenerRef);
    await act(async () => {
      root.render(
        <WorkspaceSecurityGate security={workspaceSecurity}>
          {() => <div data-testid="secret-content">secret</div>}
        </WorkspaceSecurityGate>,
      );
    });

    await act(async () => {
      listenerRef.current?.("workspace_password_change_recovery_required");
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="secret-content"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="workspace-security-recovery-required"]'),
    ).not.toBeNull();
    expect(container.querySelector("#workspace-unlock-password")).toBeNull();
  });

  it("recreates an unencrypted owner after session revocation without a password prompt", async () => {
    const listenerRef = { current: null as ((reason: string) => void) | null };
    const workspaceSecurity = security(listenerRef);
    vi.mocked(workspaceSecurity.inspect).mockResolvedValue({ ...unlocked, encrypted: false });
    const mounted = vi.fn();
    const unmounted = vi.fn();
    function Owner() {
      useEffect(() => { mounted(); return () => { unmounted(); }; }, []);
      return <div data-testid="plaintext-owner" />;
    }
    await act(async () => {
      root.render(<WorkspaceSecurityGate security={workspaceSecurity}>{() => <Owner />}</WorkspaceSecurityGate>);
    });
    await act(async () => { listenerRef.current?.("windows_session_locked"); });
    expect(mounted).toHaveBeenCalledTimes(2);
    expect(unmounted).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="plaintext-owner"]')).not.toBeNull();
    expect(container.querySelector("#workspace-unlock-password")).toBeNull();
  });

  it("keeps capsule durability recovery closed even in plaintext mode", async () => {
    const listenerRef = { current: null as ((reason: string) => void) | null };
    const workspaceSecurity = security(listenerRef);
    vi.mocked(workspaceSecurity.inspect).mockResolvedValue({ ...unlocked, encrypted: false });
    await act(async () => {
      root.render(<WorkspaceSecurityGate security={workspaceSecurity}>{() => <div data-testid="plaintext-owner" />}</WorkspaceSecurityGate>);
    });
    await act(async () => { listenerRef.current?.("capsule_recovery_required"); });
    expect(container.querySelector('[data-testid="plaintext-owner"]')).toBeNull();
    expect(container.querySelector('[data-testid="workspace-security-recovery-required"]')).not.toBeNull();
  });

  it("uses a native process restart instead of reloading the quarantined WebView", async () => {
    const listenerRef = { current: null as ((reason: string) => void) | null };
    const workspaceSecurity = security(listenerRef);
    const restart = vi.fn(async () => undefined);
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    await act(async () => {
      root.render(
        <WorkspaceSecurityGate
          lifecycle={{ restart, registerCloseFlush: async () => () => {} }}
          security={workspaceSecurity}
        >
          {() => <div data-testid="secret-content" />}
        </WorkspaceSecurityGate>,
      );
    });
    await act(async () => { listenerRef.current?.("capsule_recovery_required"); });
    const button = container.querySelector<HTMLButtonElement>(
      '[data-testid="workspace-security-recovery-required"] button',
    );
    if (button === null) throw new Error("missing recovery restart button");

    await act(async () => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(restart).toHaveBeenCalledOnce();
    expect(reload).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="secret-content"]')).toBeNull();
  });

  it("keeps recovery closed and shows a retryable message when native restart fails", async () => {
    const listenerRef = { current: null as ((reason: string) => void) | null };
    const workspaceSecurity = security(listenerRef);
    let rejectRestart: (reason: Error) => void = () => {};
    const restart = vi.fn(() => new Promise<void>((_resolve, reject) => {
      rejectRestart = reject;
    }));
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    await act(async () => {
      root.render(
        <WorkspaceSecurityGate
          lifecycle={{ restart, registerCloseFlush: async () => () => {} }}
          security={workspaceSecurity}
        >
          {() => <div data-testid="secret-content" />}
        </WorkspaceSecurityGate>,
      );
    });
    await act(async () => { listenerRef.current?.("workspace_owner_recovery_required"); });
    const button = container.querySelector<HTMLButtonElement>(
      '[data-testid="workspace-security-recovery-required"] button',
    );
    if (button === null) throw new Error("missing recovery restart button");
    act(() => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(restart).toHaveBeenCalledOnce();
    expect(button.disabled).toBe(true);

    await act(async () => { rejectRestart(new Error("synthetic restart failure")); });

    expect(button.disabled).toBe(false);
    expect(container.querySelector('[role="alert"]')?.textContent)
      .toContain("could not restart automatically");
    expect(container.querySelector('[data-testid="secret-content"]')).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it("retains reload as the browser fallback when no native restart exists", async () => {
    const listenerRef = { current: null as ((reason: string) => void) | null };
    const workspaceSecurity = security(listenerRef);
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
    await act(async () => {
      root.render(
        <WorkspaceSecurityGate security={workspaceSecurity}>
          {() => <div data-testid="secret-content" />}
        </WorkspaceSecurityGate>,
      );
    });
    await act(async () => { listenerRef.current?.("capsule_recovery_required"); });
    const button = container.querySelector<HTMLButtonElement>(
      '[data-testid="workspace-security-recovery-required"] button',
    );
    if (button === null) throw new Error("missing recovery restart button");
    await act(async () => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(reload).toHaveBeenCalledOnce();
  });

  it("tells the user that a committed password change requires the new password", async () => {
    const listenerRef = { current: null as ((reason: string) => void) | null };
    const workspaceSecurity = security(listenerRef);
    vi.mocked(workspaceSecurity.inspect)
      .mockResolvedValueOnce(unlocked)
      .mockResolvedValue({ ...unlocked, locked: true });
    await act(async () => {
      root.render(
        <WorkspaceSecurityGate security={workspaceSecurity}>
          {() => <div data-testid="secret-content">secret</div>}
        </WorkspaceSecurityGate>,
      );
    });

    await act(async () => {
      listenerRef.current?.("workspace_password_changed_locked");
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="secret-content"]')).toBeNull();
    expect(container.querySelector("#workspace-unlock-password")).not.toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "new master password",
    );
  });

  it("does not let a stale command result reopen the App after a lock event", async () => {
    const listenerRef = { current: null as ((reason: string) => void) | null };
    const workspaceSecurity = security(listenerRef);
    vi.mocked(workspaceSecurity.inspect)
      .mockResolvedValueOnce(unlocked)
      .mockResolvedValue({ ...unlocked, locked: true });
    let updateFromWorkspace: ((status: WorkspaceSecurityStatus) => void) | null = null;
    await act(async () => {
      root.render(
        <WorkspaceSecurityGate security={workspaceSecurity}>
          {(_status, updateStatus) => {
            updateFromWorkspace = updateStatus;
            return <div data-testid="secret-content">secret</div>;
          }}
        </WorkspaceSecurityGate>,
      );
    });

    await act(async () => {
      listenerRef.current?.("idle_timeout");
      await Promise.resolve();
    });
    act(() => {
      const update = updateFromWorkspace as
        | ((status: WorkspaceSecurityStatus) => void)
        | null;
      update?.(unlocked);
    });

    expect(container.querySelector('[data-testid="secret-content"]')).toBeNull();
    expect(container.querySelector("#workspace-unlock-password")).not.toBeNull();
  });

  it("keeps content unmounted while a rotation start becomes a terminal failure", async () => {
    const listenerRef = { current: null as ((reason: string) => void) | null };
    const workspaceSecurity = security(listenerRef);
    let resolveStartedInspection!: (status: WorkspaceSecurityStatus) => void;
    const startedInspection = new Promise<WorkspaceSecurityStatus>((resolve) => {
      resolveStartedInspection = resolve;
    });
    vi.mocked(workspaceSecurity.inspect)
      .mockResolvedValueOnce(unlocked)
      .mockReturnValueOnce(startedInspection)
      .mockResolvedValue({ ...unlocked, locked: true });
    await act(async () => {
      root.render(
        <WorkspaceSecurityGate security={workspaceSecurity}>
          {() => <div data-testid="secret-content">secret</div>}
        </WorkspaceSecurityGate>,
      );
    });

    act(() => {
      listenerRef.current?.("workspace_data_key_rotation_started");
    });
    expect(container.querySelector('[data-testid="secret-content"]')).toBeNull();

    await act(async () => {
      listenerRef.current?.("workspace_data_key_rotation_failed");
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="secret-content"]')).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "plaintext access was revoked",
    );

    await act(async () => {
      resolveStartedInspection(unlocked);
      await startedInspection;
    });
    expect(container.querySelector('[data-testid="secret-content"]')).toBeNull();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "plaintext access was revoked",
    );
  });

  it("uses an app PIN without Hello and still accepts the primary unlock paths", async () => {
    const listener = { current: null as ((reason: string) => void) | null };
    const api = security(listener);
    vi.mocked(api.inspect).mockResolvedValue({ ...locked, systemUnlockEnabled: true, systemUnlockAvailable: true });
    vi.mocked(api.unlockWithSystem).mockRejectedValue("system_unlock_verification_unavailable");
    const pin = {
      inspect: vi.fn(async () => "enabled" as const),
      unlock: vi.fn(async (_value: string) => unlocked).mockRejectedValueOnce("workspace_pin_incorrect"),
      configure: vi.fn(),
    };
    await act(async () => {
      root.render(
        <WorkspaceSecurityGate security={{ ...api, pin }}>
          {() => <div data-testid="unlocked-by-pin" />}
        </WorkspaceSecurityGate>,
      );
    });
    const input = container.querySelector<HTMLInputElement>("#workspace-unlock-pin")!;
    const submit = () => act(async () => {
      input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await act(async () => { container.querySelector<HTMLButtonElement>(".security-system-unlock button")!.click(); });
    expect(container.textContent).toContain("Windows Hello is unavailable");
    input.value = "000001";
    await submit();
    expect(input.value).toBe("");
    expect(container.textContent).toContain("Incorrect PIN");
    expect(container.querySelector("#workspace-unlock-password")).not.toBeNull();
    input.value = "001234";
    await submit();
    expect(pin.unlock).toHaveBeenLastCalledWith("001234");
    expect(api.unlockWithSystem).toHaveBeenCalledTimes(1);
    expect(api.unlock).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="unlocked-by-pin"]')).not.toBeNull();
  });

  it("keeps the master password accessible after PIN lockout and clears PIN on session loss", async () => {
    const listener = { current: null as ((reason: string) => void) | null };
    const api = security(listener);
    vi.mocked(api.inspect).mockResolvedValue(locked);
    const pin = {
      inspect: vi.fn(async () => "enabled" as const),
      unlock: vi.fn().mockRejectedValue("workspace_pin_blocked"),
      configure: vi.fn(),
    };
    await act(async () => {
      root.render(<WorkspaceSecurityGate security={{ ...api, pin }}>{() => null}</WorkspaceSecurityGate>);
    });
    container.querySelector<HTMLInputElement>("#workspace-unlock-pin")!.value = "000011";
    await act(async () => { listener.current?.("windows_session_lock"); });
    const input = container.querySelector<HTMLInputElement>("#workspace-unlock-pin")!;
    expect(input.value).toBe("");
    input.value = "000022";
    await act(async () => {
      input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(container.querySelector("#workspace-unlock-pin")).toBeNull();
    expect(container.textContent).toContain("PIN unlock is paused");
    expect(container.querySelector("#workspace-unlock-password")).not.toBeNull();
  });

  it("discards an unlock result superseded by a newer lock event", async () => {
    const listenerRef = { current: null as ((reason: string) => void) | null };
    const workspaceSecurity = security(listenerRef);
    let resolveUnlock!: (status: WorkspaceSecurityStatus) => void;
    const pendingUnlock = new Promise<WorkspaceSecurityStatus>((resolve) => {
      resolveUnlock = resolve;
    });
    vi.mocked(workspaceSecurity.inspect).mockResolvedValue(locked);
    vi.mocked(workspaceSecurity.unlock).mockReturnValueOnce(pendingUnlock);
    await act(async () => {
      root.render(
        <WorkspaceSecurityGate security={workspaceSecurity}>
          {() => <div data-testid="secret-content">secret</div>}
        </WorkspaceSecurityGate>,
      );
    });

    const input = container.querySelector<HTMLInputElement>(
      "#workspace-unlock-password",
    )!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      setter?.call(input, "correct horse battery staple");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      container
        .querySelector<HTMLFormElement>(".security-unlock-form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(workspaceSecurity.unlock).toHaveBeenCalledWith(
      "correct horse battery staple",
    );

    await act(async () => {
      listenerRef.current?.("windows_session_locked");
      await Promise.resolve();
    });
    await act(async () => {
      resolveUnlock(unlocked);
      await pendingUnlock;
    });

    expect(container.querySelector('[data-testid="secret-content"]')).toBeNull();
    expect(container.querySelector("#workspace-unlock-password")).not.toBeNull();
  });
});
