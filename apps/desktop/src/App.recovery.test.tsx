// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceSnapshot } from "./workspaceData";
import type { WorkspacePersistence } from "./workspaceStore";
import type { CapsuleHost, CapsuleCommitResult } from "./capsuleHost";
import type { TimelineNoteInput } from "./timelineWorkspace";
import type { WorkspaceLifecycle } from "./workspaceLifecycle";
import { createTauriWorkspaceLifecycle, type CloseRequestEvent } from "./workspaceLifecycle";
import { unavailableCapsuleHost } from "./capsuleHost";
import * as recoveryOperation from "./workspaceRecoveryOperation";
import * as replacementOperation from "./workspaceReplacementOperation";

const canvasHarness = vi.hoisted(() => ({
  place: null as null | ((point: { x: number; y: number }) => void),
  canPaste: false,
  capture: null as null | ((ids: string[], mode: "copy" | "cut") => void),
  editName: null as null | ((name: string) => void),
  editContent: null as null | ((content: string) => void),
  removeNodes: null as null | ((nodeIds: string[]) => void),
  undo: null as null | (() => void),
  redo: null as null | (() => void),
  canUndo: false,
  canRedo: false,
}));

const workspaceFileHarness = vi.hoisted(() => ({
  imported: null as null | { name: string; text: string },
}));

vi.mock("./GraphCanvas", () => ({
  default: (props: {
    nodes: Array<{ id: string; name: string | null }>;
    pointSelection: { onSelect: (point: { x: number; y: number }) => void } | null;
    canPasteNodes: boolean;
    onCaptureNodes: (ids: string[], mode: "copy" | "cut") => void;
    onDeleteNodes: (nodeIds: string[]) => void;
    onNodeNameChange: (nodeId: string, name: string) => void;
    onNodeContentChange: (nodeId: string, content: string) => void;
    onUndo: () => void;
    onRedo: () => void;
    canUndo: boolean;
    canRedo: boolean;
  }) => {
    const first = props.nodes[0];
    canvasHarness.editName = (name: string) => {
      if (first !== undefined) {
        props.onNodeNameChange(first.id, name);
      }
    };
    canvasHarness.editContent = (content: string) => {
      if (first !== undefined) {
        props.onNodeContentChange(first.id, content);
      }
    };
    canvasHarness.place = props.pointSelection?.onSelect ?? null;
    canvasHarness.canPaste = props.canPasteNodes;
    canvasHarness.capture = props.onCaptureNodes;
    canvasHarness.removeNodes = props.onDeleteNodes;
    canvasHarness.undo = props.onUndo;
    canvasHarness.redo = props.onRedo;
    canvasHarness.canUndo = props.canUndo;
    canvasHarness.canRedo = props.canRedo;
    return <div data-testid="mock-canvas">{first?.name ?? "empty"}</div>;
  },
}));

vi.mock("./WorkspaceRestorePreview", () => ({
  default: (props: { onConfirm: () => void; onCancel: () => void }) => (
    <>
      <button data-testid="workspace-restore-confirm" onClick={props.onConfirm} type="button">
        confirm
      </button>
      <button data-testid="workspace-restore-cancel" onClick={props.onCancel} type="button">
        cancel
      </button>
    </>
  ),
}));

vi.mock("./documentImportBridge", () => ({
  importTextDocument: vi.fn(),
  importDocumentDraft: vi.fn(),
}));

vi.mock("./workspaceFileBridge", () => ({
  exportWorkspaceFile: async () => true,
  importWorkspaceFile: async () => workspaceFileHarness.imported,
}));

import { importDocumentDraft, importTextDocument } from "./documentImportBridge";
import App from "./App";
import i18n from "./i18n";
import { parseStoredWorkspaceText, serializeStoredWorkspace } from "./workspaceStore";
import { createTauriWorkspacePersistence } from "./workspaceTauriPersistence";
import { unavailableEmbeddingGateway, unavailableLocalEmbeddingRuntime } from "./embeddingBridge";
import { unavailableEmbeddingVectorCache } from "./embeddingCache";
import { localEmbeddingSettingsStore } from "./embeddingSettings";
import {
  unavailableDocumentImportLlmGateway,
  unavailableLlmGateway,
  unavailableLocalLlmRuntime,
} from "./llmBridge";
import { localLlmSettingsStore } from "./llmSettings";
import {
  unavailableOffsiteBackupService,
  type AutomaticBackupOutcome,
  type OffsiteBackupSnapshot,
  type OffsiteBackupService,
  type OffsiteBackupTarget,
} from "./offsiteBackup";
import { unavailableSecretClipboard } from "./secretClipboard";
import { memoryOnlySmartReferenceResultCache } from "./smartReferenceCache";
import { unavailableWorkspaceBackupHistory } from "./workspaceBackupHistory";
import {
  unavailableWorkspaceSecurity,
  type WorkspaceSecurity,
  type WorkspaceSecurityStatus,
} from "./workspaceSecurity";

const currentNodeId = "11111111-1111-4111-8111-111111111111";
const recoveryNodeId = "22222222-2222-4222-8222-222222222222";

function workspace(nodeId: string, name: string): WorkspaceSnapshot {
  return {
    nodes: [{ id: nodeId, name, content: null }],
    references: [],
    view: {
      activeCanvasId: "00000000-0000-4000-8000-000000000001",
      canvases: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          name: "Main",
          layout: [{ nodeId, x: 0, y: 0 }],
          viewport: null,
        },
      ],
      contentProcessorByNodeId: {},
      extensionMetadata: {},
    },
  };
}

function workspaceExport(snapshot: WorkspaceSnapshot): string {
  return JSON.stringify({
    format: "linked-info-workspace",
    version: 4,
    exportedAt: "2026-08-19T00:00:00.000Z",
    workspace: snapshot,
  });
}

async function find(testId: string): Promise<HTMLElement> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const element = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    if (element !== null) {
      return element;
    }
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });
  }
  throw new Error(`missing test element: ${testId}`);
}

async function click(testId: string): Promise<void> {
  const element = await find(testId);
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await Promise.resolve();
  });
}

async function setInputValue(
  input: HTMLInputElement,
  value: string,
): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) {
      return;
    }
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });
  }
  throw new Error("condition did not become true");
}

async function findButton(label: RegExp): Promise<HTMLButtonElement> {
  let match: HTMLButtonElement | undefined;
  await waitUntil(() => {
    match = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => label.test(button.textContent ?? ""),
    );
    return match !== undefined;
  });
  if (match === undefined) {
    throw new Error(`missing button: ${label.source}`);
  }
  return match;
}

async function clickButton(label: RegExp): Promise<HTMLButtonElement> {
  const button = await findButton(label);
  await act(async () => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await Promise.resolve();
  });
  return button;
}

function encryptedStatus(): WorkspaceSecurityStatus {
  return {
    encrypted: true,
    locked: false,
    systemUnlockAvailable: false,
    systemUnlockEnabled: false,
    idleTimeoutMinutes: 15,
  };
}

function encryptedSecurity(status: WorkspaceSecurityStatus): WorkspaceSecurity {
  return {
    ...unavailableWorkspaceSecurity,
    available: true,
    async inspect() {
      return status;
    },
    async authorizeSensitiveOperation() {
      return "one-time-authorization";
    },
  };
}

function memoryPersistence(initial: WorkspaceSnapshot): WorkspacePersistence {
  let primary = initial;
  return {
    async load() {
      return { status: "ready", workspace: primary };
    },
    async loadRecovery() {
      return { status: "missing" };
    },
    async preserveForRecovery() {},
    runExclusiveTransaction(transaction) {
      return transaction();
    },
    async save(next) {
      primary = next;
    },
    async swapWithRecovery() {
      throw new Error("swap is not used in this test");
    },
  };
}

function capsuleRuntime(initial: WorkspaceSnapshot) {
  const disk = { workspace: initial };
  let pending: TimelineNoteInput | null = null;
  let listener: (() => void) | null = null;
  const persistence: WorkspacePersistence = {
    ...memoryPersistence(initial),
    load: vi.fn(async () => ({ status: "ready" as const, workspace: disk.workspace })),
    save: vi.fn(async (next: WorkspaceSnapshot) => { disk.workspace = next; }),
  };
  function install(contents: string) {
    const parsed = parseStoredWorkspaceText(contents);
    if (parsed.status !== "ready") {
      throw new Error("invalid synthetic capsule commit");
    }
    disk.workspace = parsed.workspace;
  }
  const host: CapsuleHost = {
    available: true,
    setReady: vi.fn(async () => undefined),
    take: vi.fn(async () => {
      const request = pending;
      pending = null;
      return request;
    }),
    commit: vi.fn(async (_nodeId: string, contents: string) => {
      install(contents);
      return { status: "committed" as const };
    }),
    reject: vi.fn(async () => undefined),
    subscribePending: vi.fn(async (next: () => void) => {
      listener = next;
      return () => { listener = null; };
    }),
    open: vi.fn(async () => undefined),
  };
  return {
    disk,
    host,
    install,
    persistence,
    enqueue(request: TimelineNoteInput) {
      if (listener === null) {
        throw new Error("synthetic capsule owner is not listening");
      }
      pending = request;
      listener();
      listener();
    },
  };
}

function capsuleNote(): TimelineNoteInput {
  return {
    nodeId: "33333333-3333-4333-8333-333333333333",
    name: "Synthetic capsule note",
    content: "Synthetic note body\nsecond line",
    capturedAtMs: Date.parse("2026-09-03T08:00:00Z"),
    utcOffsetMinutes: 480,
  };
}

function offsiteTarget(id: string, name: string): OffsiteBackupTarget {
  return {
    id,
    name,
    endpoint: "https://example.r2.cloudflarestorage.com",
    s3Provider: "cloudflareR2",
    region: "auto",
    bucket: "linked-info-backup",
    prefix: "linked-info/v1",
    createdAtMs: 1,
    lastUploadAtMs: null,
    lastVerifiedAtMs: null,
    lastRestoreTestAtMs: null,
    maximumUploadBytes: null,
    automaticEnabled: true,
    automaticIntervalHours: 24,
    automaticPending: false,
    lastAutomaticAttemptAtMs: null,
    lastAutomaticError: null,
    retentionEnabled: false,
    retentionMaxSnapshots: 30,
    retentionMaxAgeDays: 90,
    lastRetentionCleanupAtMs: null,
    lastRetentionError: null,
  };
}

function offsiteSnapshot(id: string, createdAtMs: number): OffsiteBackupSnapshot {
  return {
    id,
    createdAtMs,
    sizeBytes: 128,
    sha256: "a".repeat(64),
  };
}

async function openDataSecuritySettings(): Promise<void> {
  await click("settings-navigation");
  await click("settings-tab-dataSecurity");
}

async function submitCurrentPassword(): Promise<void> {
  const password = document.querySelector<HTMLInputElement>(
    "#workspace-security-current-password",
  );
  expect(password).not.toBeNull();
  if (password === null) {
    throw new Error("missing current-password input");
  }
  await setInputValue(password, "correct horse battery staple");
  await act(async () => {
    password.form?.dispatchEvent(
      new SubmitEvent("submit", { bubbles: true, cancelable: true }),
    );
    await Promise.resolve();
  });
}

describe("App recovery transaction boundary", () => {
  let container: HTMLDivElement;
  let root: Root;
  let captureBeforeTeardown: (() => void) | undefined;

  async function renderApp(options: {
    persistence: WorkspacePersistence;
    security: WorkspaceSecurity;
    updateStatus: (status: WorkspaceSecurityStatus) => void;
    offsiteBackup?: OffsiteBackupService;
    status?: WorkspaceSecurityStatus;
    capsuleHost?: CapsuleHost;
    lifecycle?: WorkspaceLifecycle;
  }): Promise<void> {
    await act(async () => {
      root.render(
        <App
          capsuleHost={options.capsuleHost}
          documentImportLlmGateway={unavailableDocumentImportLlmGateway}
          embeddingGateway={unavailableEmbeddingGateway}
          embeddingVectorCache={unavailableEmbeddingVectorCache}
          embeddingSettingsStore={localEmbeddingSettingsStore}
          llmGateway={unavailableLlmGateway}
          llmSettingsStore={localLlmSettingsStore}
          localEmbeddingRuntime={unavailableLocalEmbeddingRuntime}
          localLlmRuntime={unavailableLocalLlmRuntime}
          lifecycle={options.lifecycle ?? { async registerCloseFlush() { return () => {}; } }}
          offsiteBackup={
            options.offsiteBackup ?? unavailableOffsiteBackupService
          }
          persistence={options.persistence}
          secretClipboard={unavailableSecretClipboard}
          smartReferenceResultCache={memoryOnlySmartReferenceResultCache}
          updateWorkspaceSecurityStatus={options.updateStatus}
          workspaceBackupHistory={unavailableWorkspaceBackupHistory}
          workspaceSecurity={options.security}
          workspaceSecurityStatus={
            options.status ?? {
              encrypted: false,
              locked: false,
              systemUnlockAvailable: false,
              systemUnlockEnabled: false,
              idleTimeoutMinutes: null,
            }
          }
        />,
      );
      await Promise.resolve();
    });
  }

  async function beginEncryptedBootstrapRestore(expectPreview = true): Promise<void> {
    await click("settings-navigation");
    await click("settings-tab-dataSecurity");
    await click("import-workspace");
    const input = document.querySelector<HTMLInputElement>(
      "#encrypted-import-password",
    );
    expect(input).not.toBeNull();
    await act(async () => {
      if (input !== null) {
        const setter = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )?.set;
        setter?.call(input, "correct horse battery");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      await Promise.resolve();
    });
    await act(async () => {
      input?.form?.dispatchEvent(
        new SubmitEvent("submit", { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
    });
    if (expectPreview) await find("workspace-restore-confirm");
  }

  beforeEach(() => {
    captureBeforeTeardown = undefined;
    (
      globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT: boolean;
      }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    canvasHarness.place = null;
    canvasHarness.canPaste = false;
    canvasHarness.capture = null;
    canvasHarness.editName = null;
    canvasHarness.editContent = null;
    canvasHarness.removeNodes = null;
    canvasHarness.undo = null;
    canvasHarness.redo = null;
    canvasHarness.canUndo = false;
    canvasHarness.canRedo = false;
    workspaceFileHarness.imported = null;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    try {
      captureBeforeTeardown?.();
    } finally {
      captureBeforeTeardown = undefined;
      await act(async () => root.unmount());
      container.remove();
      vi.restoreAllMocks();
    }
  });

  it("ignores a late file selection after closing and reopening document import", async () => {
    const file = deferred<{ name: string; text: string }>();
    vi.mocked(importTextDocument).mockReturnValueOnce(file.promise);
    await renderApp({
      persistence: memoryPersistence(workspace(currentNodeId, "Current")),
      security: unavailableWorkspaceSecurity,
      updateStatus: () => {},
    });
    await click("document-import-open");
    const choose = container.querySelector<HTMLButtonElement>(".document-import-file-actions button")!;
    await act(async () => choose.click());
    const close = container.querySelector<HTMLButtonElement>(".document-import-heading button")!;
    await act(async () => close.click());
    await click("document-import-open");
    await act(async () => { file.resolve({ name: "old.txt", text: "Previous session" }); });
    expect(container.querySelector<HTMLInputElement>(".document-import-input input")?.value).toBe("");
    expect(container.querySelector<HTMLTextAreaElement>(".document-import-input textarea")?.value).toBe("");
  });

  async function previewSyntheticDocument() {
    vi.mocked(importDocumentDraft).mockResolvedValueOnce({
      name: "draft.json",
      text: JSON.stringify({
        schemaVersion: 1,
        kind: "linked-info-document-import-draft",
        sourceName: "input.txt",
        sourceText: "Example source",
        responses: [{ nodes: [{ name: "Imported", content: "Body", referenceNames: [] }] }],
      }),
    });
    await click("document-import-open");
    const load = container.querySelector<HTMLButtonElement>(".document-import-file-actions button:last-child")!;
    await act(async () => load.click());
    await waitUntil(() => container.querySelector(".document-import-draft") !== null);
    await click("document-import-choose-placement");
    await act(async () => { canvasHarness.place?.({ x: 300, y: 200 }); });
    const preview = container.querySelector<HTMLButtonElement>(".document-import-actions .primary-button")!;
    await act(async () => preview.click());
    await find("workspace-restore-confirm");
  }

  it("retains the draft on a failed import save and publishes a retry as one undo step", async () => {
    const initial = workspace(currentNodeId, "Current");
    const persistence = memoryPersistence(initial);
    const save = persistence.save;
    let fail = true;
    persistence.save = async (next) => {
      if (fail && next.nodes.length > 1) throw new Error("storage unavailable");
      await save(next);
    };
    await renderApp({ persistence, security: unavailableWorkspaceSecurity, updateStatus: () => {} });
    await previewSyntheticDocument();
    await click("workspace-restore-confirm");
    expect(container.querySelector(".document-import-error")).not.toBeNull();
    expect(container.querySelector(".document-import-draft")).not.toBeNull();
    expect(canvasHarness.canUndo).toBe(false);
    expect(await persistence.load()).toEqual({ status: "ready", workspace: initial });
    fail = false;
    await act(async () => {
      container.querySelector<HTMLButtonElement>(".document-import-actions .primary-button")!.click();
    });
    await click("workspace-restore-confirm");
    await find("mock-canvas");
    expect(canvasHarness.canUndo).toBe(true);
    const saved = await persistence.load();
    expect(saved.status === "ready" && saved.workspace.nodes.length).toBe(3);
    await act(async () => { canvasHarness.undo?.(); });
    expect(canvasHarness.canUndo).toBe(false);
    expect(await persistence.load()).toMatchObject({ workspace: { nodes: initial.nodes, references: [] } });
  });

  it.each(["changed", "unreadable"] as const)(
    "blocks stale edits and close writes after a post-write import failure with a %s primary",
    async (outcome) => {
      let primary = serializeStoredWorkspace(workspace(currentNodeId, "Current"));
      let imported = false;
      const write = vi.fn(async (_slot: string, contents: string) => {
        primary = contents;
        const stored = parseStoredWorkspaceText(contents);
        imported = stored.status === "ready" && stored.workspace.nodes.length > 1;
      });
      const persistence = createTauriWorkspacePersistence({
        async read(slot) {
          if (slot === "recovery") return null;
          if (imported && outcome === "unreadable") throw new Error("synthetic read failed");
          return primary;
        },
        async swap() { throw new Error("unexpected swap"); },
        write,
      }, {
        load: () => ({ status: "missing" }),
        remove() {
          if (imported) throw new Error("synthetic post-write cleanup failed");
        },
      });
      let closeFlush!: () => Promise<void>;
      await renderApp({
        persistence,
        lifecycle: { async registerCloseFlush(flush) { closeFlush = flush; return () => {}; } },
        security: unavailableWorkspaceSecurity,
        updateStatus: vi.fn(),
      });
      await previewSyntheticDocument();
      const staleEdit = canvasHarness.editName;
      await click("workspace-restore-confirm");
      await waitUntil(() => container.querySelector("#storage-recovery-title") !== null);
      expect(container.querySelector('[data-testid="mock-canvas"]')).toBeNull();
      const saved = write.mock.calls.length;
      await act(async () => {
        staleEdit?.("Stale");
        await closeFlush();
        root.render(<></>);
      });
      expect(write.mock.calls).toHaveLength(saved);
      const stored = parseStoredWorkspaceText(primary);
      expect(stored.status === "ready" && stored.workspace.nodes.length).toBe(3);
    },
  );

  it("requires a fresh document preview after a workspace edit", async () => {
    const persistence = memoryPersistence(workspace(currentNodeId, "Current"));
    await renderApp({ persistence, security: unavailableWorkspaceSecurity, updateStatus: () => {} });
    await previewSyntheticDocument();
    await act(async () => { canvasHarness.editName?.("Updated while previewing"); });
    await click("workspace-restore-confirm");
    expect(container.querySelector(".document-import-error")).not.toBeNull();
    expect(container.querySelector(".document-import-draft")).not.toBeNull();
    expect((await find("mock-canvas")).textContent).toBe("Updated while previewing");
    expect(canvasHarness.canUndo).toBe(false);
  });

  it("masks marked content in unnamed filter options before shortening the label", async () => {
    const initial = workspace(currentNodeId, "Temporary");
    initial.nodes[0] = {
      id: currentNodeId,
      name: null,
      content: '[[li:secret]]private-value[[/li]] public\nTOTP: masked-value',
    };
    await renderApp({
      persistence: memoryPersistence(initial),
      security: unavailableWorkspaceSecurity,
      updateStatus: () => {},
    });
    await find("mock-canvas");
    const option = container.querySelector(`.reference-filter-picker option[value="${currentNodeId}"]`);
    expect(option?.textContent).toContain("public");
    expect(option?.textContent).not.toContain("private-value");
    expect(option?.textContent).not.toContain("masked-value");
  });

  it("publishes a capsule note only after durable commit and treats the full record as one undo transaction", async () => {
    const initial = workspace(currentNodeId, "Current workspace");
    const runtime = capsuleRuntime(initial);
    const receipt = deferred<CapsuleCommitResult>();
    vi.mocked(runtime.host.commit).mockImplementation(async (_nodeId, contents) => {
      const result = await receipt.promise;
      runtime.install(contents);
      return result;
    });
    await renderApp({
      capsuleHost: runtime.host,
      persistence: runtime.persistence,
      security: unavailableWorkspaceSecurity,
      updateStatus: () => {},
    });
    await waitUntil(() => vi.mocked(runtime.host.take).mock.calls.length > 0);
    await act(async () => { runtime.enqueue(capsuleNote()); });
    await waitUntil(() => vi.mocked(runtime.host.commit).mock.calls.length === 1);

    expect((await find("mock-canvas")).textContent).toBe("Current workspace");
    expect((await find("canvas-select") as HTMLSelectElement).options).toHaveLength(1);
    expect(runtime.disk.workspace.nodes).toEqual(initial.nodes);
    expect(canvasHarness.canUndo).toBe(false);
    expect(document.querySelector(".app-status-toast")?.textContent ?? "").not.toMatch(/Archived|已归档/);
    expect(runtime.host.reject).not.toHaveBeenCalled();
    await act(async () => { canvasHarness.editName?.("Blocked edit while committing"); });
    expect((await find("mock-canvas")).textContent).toBe("Current workspace");

    await act(async () => { receipt.resolve({ status: "committed" }); });
    await waitUntil(() => canvasHarness.canUndo);
    expect(runtime.host.commit).toHaveBeenCalledOnce();
    expect((await find("canvas-select") as HTMLSelectElement).options).toHaveLength(2);
    expect((await find("mock-canvas")).textContent).toBe("Current workspace");
    expect(runtime.disk.workspace.view.activeCanvasId).toBe(initial.view.activeCanvasId);
    expect(runtime.disk.workspace.nodes).toHaveLength(3);
    expect(runtime.disk.workspace.nodes.find((node) => node.id === capsuleNote().nodeId)).toMatchObject({
      name: capsuleNote().name,
      content: capsuleNote().content,
    });
    expect(runtime.disk.workspace.view.timeline?.captures).toHaveLength(1);
    expect(runtime.disk.workspace.view.timeline?.days).toHaveLength(1);
    expect(runtime.disk.workspace.references).toHaveLength(1);
    expect(document.querySelector(".app-status-toast")?.textContent).toMatch(/Archived|已归档/);
    const committed = runtime.disk.workspace;

    await act(async () => { canvasHarness.undo?.(); });
    expect(canvasHarness.canUndo).toBe(false);
    expect(canvasHarness.canRedo).toBe(true);
    expect(runtime.disk.workspace.nodes).toEqual(initial.nodes);
    expect(runtime.disk.workspace.references).toEqual(initial.references);
    expect(runtime.disk.workspace.view.canvases).toEqual(initial.view.canvases);
    expect(runtime.disk.workspace.view.timeline ?? null).toBeNull();
    const savesAfterUndo = vi.mocked(runtime.persistence.save).mock.calls.length;
    await act(async () => { canvasHarness.undo?.(); });
    expect(vi.mocked(runtime.persistence.save).mock.calls).toHaveLength(savesAfterUndo);

    await act(async () => { canvasHarness.redo?.(); });
    expect(canvasHarness.canUndo).toBe(true);
    expect(canvasHarness.canRedo).toBe(false);
    expect(runtime.disk.workspace.nodes).toEqual(committed.nodes);
    expect(runtime.disk.workspace.references).toEqual(committed.references);
    expect(runtime.disk.workspace.view.timeline).toEqual(committed.view.timeline);
    expect(runtime.host.commit).toHaveBeenCalledOnce();
  });

  it("archives a colliding capture name with a stable suffix as one unchanged-body transaction", async () => {
    const request = capsuleNote();
    const initial = workspace(currentNodeId, request.name);
    const runtime = capsuleRuntime(initial);
    await renderApp({
      capsuleHost: runtime.host,
      persistence: runtime.persistence,
      security: unavailableWorkspaceSecurity,
      updateStatus: () => {},
    });
    await waitUntil(() => vi.mocked(runtime.host.take).mock.calls.length > 0);
    await act(async () => { runtime.enqueue(request); });
    await waitUntil(() => canvasHarness.canUndo);
    expect(runtime.host.reject).not.toHaveBeenCalled();
    expect(runtime.host.commit).toHaveBeenCalledOnce();
    expect(runtime.disk.workspace.nodes.find((node) => node.id === currentNodeId)).toEqual(initial.nodes[0]);
    expect(runtime.disk.workspace.nodes.find((node) => node.id === request.nodeId)).toEqual({
      id: request.nodeId, name: `${request.name} (33333333)`, content: request.content,
    });
    expect(request.name).toBe("Synthetic capsule note");
    expect(runtime.disk.workspace.view.timeline?.captures).toHaveLength(1);
    await act(async () => { canvasHarness.undo?.(); });
    expect(runtime.disk.workspace.nodes).toEqual(initial.nodes);
    expect(runtime.disk.workspace.view.timeline ?? null).toBeNull();
  });

  it("keeps the old workspace editable after a confirmed capsule_commit_not_saved failure", async () => {
    const initial = workspace(currentNodeId, "Current workspace");
    const runtime = capsuleRuntime(initial);
    vi.mocked(runtime.host.commit).mockRejectedValue("capsule_commit_not_saved");
    await renderApp({
      capsuleHost: runtime.host,
      persistence: runtime.persistence,
      security: unavailableWorkspaceSecurity,
      updateStatus: () => {},
    });
    await waitUntil(() => vi.mocked(runtime.host.take).mock.calls.length > 0);
    await act(async () => { runtime.enqueue(capsuleNote()); });
    await waitUntil(() => vi.mocked(runtime.host.reject).mock.calls.length === 1);

    expect(runtime.host.reject).toHaveBeenCalledWith(capsuleNote().nodeId, "saveFailed");
    expect(runtime.disk.workspace.nodes).toEqual(initial.nodes);
    expect(runtime.disk.workspace.view.timeline ?? null).toBeNull();
    expect((await find("canvas-select") as HTMLSelectElement).options).toHaveLength(1);
    expect(canvasHarness.canUndo).toBe(false);
    expect(document.querySelector("#storage-recovery-title")).toBeNull();
    expect(document.querySelector(".app-status-toast")?.textContent).toMatch(/Save failed|保存失败/);
    await act(async () => { canvasHarness.editName?.("Editable after known failure"); });
    expect((await find("mock-canvas")).textContent).toBe("Editable after known failure");
  });

  it.each(["unknown-commit", "reload-rejected", "reload-invalid"] as const)(
    "enters recovery after %s and never flushes stale state while unmounting",
    async (failure) => {
      const runtime = capsuleRuntime(workspace(currentNodeId, "Old React snapshot"));
      await renderApp({
        capsuleHost: runtime.host,
        persistence: runtime.persistence,
        security: unavailableWorkspaceSecurity,
        updateStatus: () => {},
      });
      await waitUntil(() => vi.mocked(runtime.host.take).mock.calls.length > 0);
      if (failure === "unknown-commit") {
        vi.mocked(runtime.host.commit).mockImplementation(async (_nodeId, contents) => {
          runtime.install(contents);
          throw new Error("synthetic commit response lost");
        });
      } else if (failure === "reload-rejected") {
        vi.mocked(runtime.persistence.load).mockRejectedValueOnce(new Error("synthetic reread failed"));
      } else {
        vi.mocked(runtime.persistence.load).mockResolvedValueOnce({ status: "invalid", raw: "synthetic invalid bytes" });
      }
      await act(async () => { runtime.enqueue(capsuleNote()); });
      await waitUntil(() => document.querySelector("#storage-recovery-title") !== null);

      expect(document.querySelector('[data-testid="mock-canvas"]')).toBeNull();
      expect(runtime.disk.workspace.nodes.some((node) => node.id === capsuleNote().nodeId)).toBe(true);
      expect(runtime.host.reject).not.toHaveBeenCalled();
      expect(document.querySelector(".app-status-toast")).toBeNull();
      const savesAtRecovery = vi.mocked(runtime.persistence.save).mock.calls.length;
      await act(async () => {
        root.render(<></>);
        await new Promise((resolve) => window.setTimeout(resolve, 0));
      });
      expect(vi.mocked(runtime.persistence.save).mock.calls).toHaveLength(savesAtRecovery);
      expect(runtime.disk.workspace.nodes.some((node) => node.id === capsuleNote().nodeId)).toBe(true);
    },
  );

  it.each(["unknown-commit", "reload-rejected"] as const)(
    "rejects an already waiting close flush after %s without overwriting the committed record",
    async (failure) => {
      const runtime = capsuleRuntime(workspace(currentNodeId, "Old React snapshot"));
      let closeFlush: (() => Promise<void>) | null = null;
      let closeFailure: (() => void) | null = null;
      const lifecycle: WorkspaceLifecycle = {
        async registerCloseFlush(flush, onFailure) {
          closeFlush = flush;
          closeFailure = onFailure;
          return () => {};
        },
      };
      const commitRelease = deferred<void>();
      vi.mocked(runtime.host.commit).mockImplementation(async (_nodeId, contents) => {
        await commitRelease.promise;
        runtime.install(contents);
        if (failure === "unknown-commit") {
          throw new Error("synthetic committed response lost");
        }
        return { status: "committed" };
      });
      await renderApp({
        capsuleHost: runtime.host,
        lifecycle,
        persistence: runtime.persistence,
        security: unavailableWorkspaceSecurity,
        updateStatus: () => {},
      });
      await waitUntil(() => closeFlush !== null && vi.mocked(runtime.host.take).mock.calls.length > 0);
      if (failure === "reload-rejected") {
        vi.mocked(runtime.persistence.load).mockRejectedValueOnce(new Error("synthetic reread failed"));
      }
      await act(async () => { runtime.enqueue(capsuleNote()); });
      await waitUntil(() => vi.mocked(runtime.host.commit).mock.calls.length === 1);
      const savesBeforeClose = vi.mocked(runtime.persistence.save).mock.calls.length;
      const readyCallsBeforeClose = vi.mocked(runtime.host.setReady).mock.calls.filter(([ready]) => ready).length;
      const registeredFlush = closeFlush as (() => Promise<void>) | null;
      if (registeredFlush === null) {
        throw new Error("synthetic close flush was not registered");
      }
      let closeSettled = false;
      const closing = registeredFlush().then(
        () => {
          closeSettled = true;
          return { status: "resolved" as const };
        },
        (error: unknown) => {
          closeSettled = true;
          closeFailure?.();
          return { status: "rejected" as const, error };
        },
      );
      await act(async () => { await Promise.resolve(); });
      expect(closeSettled).toBe(false);
      expect(vi.mocked(runtime.persistence.save).mock.calls).toHaveLength(savesBeforeClose);

      await act(async () => {
        commitRelease.resolve(undefined);
        await closing;
      });
      expect(await closing).toEqual({
        status: "rejected",
        error: new Error("workspace_flush_not_authorized"),
      });
      expect(document.querySelector("#storage-recovery-title")).not.toBeNull();
      expect(document.querySelector('[data-testid="mock-canvas"]')).toBeNull();
      expect(vi.mocked(runtime.persistence.save).mock.calls).toHaveLength(savesBeforeClose);
      expect(vi.mocked(runtime.host.setReady).mock.calls.filter(([ready]) => ready)).toHaveLength(readyCallsBeforeClose);
      expect(runtime.disk.workspace.nodes.some((node) => node.id === capsuleNote().nodeId)).toBe(true);
      expect(runtime.host.reject).not.toHaveBeenCalled();
    },
  );

  it("requires matching PINs and a separate master password grant for each PIN change", async () => {
    const status = encryptedStatus();
    const authorize = vi.fn(async () => "single-use");
    const configure = vi.fn().mockResolvedValueOnce("enabled").mockResolvedValueOnce("disabled");
    await renderApp({
      persistence: memoryPersistence(workspace(currentNodeId, "Synthetic PIN workspace")),
      status,
      updateStatus: vi.fn(),
      security: {
        ...encryptedSecurity(status),
        authorizeSensitiveOperation: authorize,
        pin: { inspect: async () => "disabled", unlock: vi.fn(), configure },
      },
    });
    await openDataSecuritySettings();
    await click("pin-set");
    const input = (id: string) => document.querySelector<HTMLInputElement>("#" + id)!;
    const submit = () => act(async () => {
      input("pin-password").form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    input("pin-password").value = "synthetic master phrase";
    input("new-pin").value = "001234";
    input("confirm-pin").value = "001235";
    await submit();
    expect(authorize).not.toHaveBeenCalled();
    input("confirm-pin").value = "001234";
    await submit();
    expect(authorize).toHaveBeenCalledWith("pinChange", { method: "password", password: "synthetic master phrase" });
    expect(configure).toHaveBeenCalledWith("single-use", { action: "set", pin: "001234" });
    await click("pin-disable");
    expect(input("pin-password").value).toBe("");
    input("pin-password").value = "synthetic master phrase";
    await submit();
    expect(authorize).toHaveBeenCalledTimes(2);
    expect(configure).toHaveBeenLastCalledWith("single-use", { action: "disable" });
    expect(document.querySelector('[data-testid="pin-disable"]')).toBeNull();
  });

  it("keeps the original workspace editable after the encryption password blocklist rejects a password", async () => {
    const initial = workspace(currentNodeId, "Original plaintext workspace");
    const runtime = capsuleRuntime(initial);
    const status: WorkspaceSecurityStatus = {
      ...encryptedStatus(), encrypted: false, idleTimeoutMinutes: null,
    };
    const enable = vi.fn<WorkspaceSecurity["enable"]>().mockRejectedValue("workspace_vault_password_blocked");
    const updateStatus = vi.fn();
    await renderApp({
      capsuleHost: runtime.host,
      persistence: runtime.persistence,
      security: { ...encryptedSecurity(status), enable },
      status,
      updateStatus,
    });
    await openDataSecuritySettings();
    await clickButton(/^Enable encryption$|^启用加密$/);
    const password = document.querySelector<HTMLInputElement>("#workspace-security-password");
    const confirmation = document.querySelector<HTMLInputElement>("#workspace-security-password-confirmation");
    if (password === null || confirmation === null) {
      throw new Error("synthetic encryption form is missing");
    }
    await setInputValue(password, "synthetic-common-password");
    await setInputValue(confirmation, "synthetic-common-password");
    await act(async () => {
      password.form?.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    await waitUntil(() => /too common|过于常见/.test(document.querySelector(".security-error")?.textContent ?? ""));

    expect(enable).toHaveBeenCalledOnce();
    expect(enable).toHaveBeenCalledWith("synthetic-common-password");
    expect(updateStatus).toHaveBeenCalledWith(status);
    expect(document.querySelector("#storage-recovery-title")).toBeNull();
    expect(runtime.disk.workspace.nodes).toEqual(initial.nodes);
    expect(vi.mocked(runtime.host.setReady).mock.calls.filter(([ready]) => ready).length).toBeGreaterThanOrEqual(2);
    await clickButton(/^Cancel$|^取消$/);
    await click("canvas-navigation");
    await act(async () => { canvasHarness.editName?.("Editable after rejected encryption password"); });
    expect((await find("mock-canvas")).textContent).toBe("Editable after rejected encryption password");
  });

  it("passes the latest ordinary edit to native lock without waiting for an earlier hung save or the 300 ms timer", async () => {
    vi.useFakeTimers();
    const pendingSave = deferred<void>();
    try {
      const runtime = capsuleRuntime(workspace(currentNodeId, "Older saved name"));
      vi.mocked(runtime.persistence.save).mockReturnValue(pendingSave.promise);
      const status = encryptedStatus();
      const locked = { ...status, locked: true };
      const lock = vi.fn<WorkspaceSecurity["lock"]>(async () => locked);
      await renderApp({
        capsuleHost: runtime.host,
        persistence: runtime.persistence,
        security: { ...encryptedSecurity(status), lock },
        status,
        updateStatus: () => {},
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(300); });
      expect(runtime.persistence.save).toHaveBeenCalledOnce();
      await act(async () => {
        canvasHarness.editName?.("Latest edit before auto-save");
        canvasHarness.editContent?.("Latest synthetic body before auto-save");
      });
      await openDataSecuritySettings();
      const lockButton = await findButton(/Lock now|立即锁定/);
      await act(async () => {
        lockButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        lockButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(lock).toHaveBeenCalledOnce();
      const contents = lock.mock.calls[0][0];
      expect(contents).toEqual(expect.any(String));
      const snapshot = parseStoredWorkspaceText(contents!);
      expect(snapshot).toMatchObject({
        status: "ready",
        workspace: {
          nodes: [{
            id: currentNodeId,
            name: "Latest edit before auto-save",
            content: "Latest synthetic body before auto-save",
          }],
        },
      });
      expect(runtime.persistence.save).toHaveBeenCalledOnce();
    } finally {
      await act(async () => {
        root.render(<></>);
        pendingSave.resolve(undefined);
      });
      vi.useRealTimers();
    }
  });

  it("still invokes the native lock when the last workspace save fails", async () => {
    const runtime = capsuleRuntime(workspace(currentNodeId, "Synthetic encrypted node"));
    const status = encryptedStatus();
    const locked = { ...status, locked: true };
    const lock = vi.fn<WorkspaceSecurity["lock"]>(async () => locked);
    const updateStatus = vi.fn();
    await renderApp({
      capsuleHost: runtime.host,
      persistence: runtime.persistence,
      security: { ...encryptedSecurity(status), lock },
      status,
      updateStatus,
    });
    vi.mocked(runtime.persistence.save).mockRejectedValue(new Error("synthetic disk full"));
    await waitUntil(() => vi.mocked(runtime.host.take).mock.calls.length > 0);
    await act(async () => { runtime.enqueue(capsuleNote()); });
    await waitUntil(() => vi.mocked(runtime.host.reject).mock.calls.length === 1);
    await openDataSecuritySettings();
    const savesBeforeLock = vi.mocked(runtime.persistence.save).mock.calls.length;
    await clickButton(/Lock now|立即锁定/);
    await waitUntil(() => lock.mock.calls.length === 1);

    expect(runtime.persistence.save).toHaveBeenCalled();
    expect(vi.mocked(runtime.persistence.save).mock.calls).toHaveLength(savesBeforeLock);
    expect(lock).toHaveBeenCalledOnce();
    expect(parseStoredWorkspaceText(lock.mock.calls[0][0]!)).toMatchObject({
      status: "ready", workspace: { nodes: [{ id: currentNodeId, name: "Synthetic encrypted node" }] },
    });
    expect(updateStatus).toHaveBeenCalledWith(locked);
  });

  it("preserves an already prepared capsule snapshot when its ordinary-save drain is hung", async () => {
    const runtime = capsuleRuntime(workspace(currentNodeId, "Synthetic encrypted node"));
    const pendingSave = deferred<void>();
    vi.mocked(runtime.persistence.save).mockReturnValue(pendingSave.promise);
    const status = encryptedStatus();
    const lock = vi.fn<WorkspaceSecurity["lock"]>(async () => ({ ...status, locked: true }));
    await renderApp({
      capsuleHost: runtime.host,
      persistence: runtime.persistence,
      security: { ...encryptedSecurity(status), lock },
      status,
      updateStatus: () => {},
    });
    await waitUntil(() => vi.mocked(runtime.host.take).mock.calls.length > 0);
    const savesBeforeCapture = vi.mocked(runtime.persistence.save).mock.calls.length;
    await act(async () => { runtime.enqueue(capsuleNote()); });
    await waitUntil(() => vi.mocked(runtime.persistence.save).mock.calls.length === savesBeforeCapture + 1);
    expect(runtime.host.commit).not.toHaveBeenCalled();
    await openDataSecuritySettings();
    await clickButton(/Lock now|立即锁定/);

    expect(lock).toHaveBeenCalledOnce();
    const snapshot = parseStoredWorkspaceText(lock.mock.calls[0][0]!);
    if (snapshot.status !== "ready") throw new Error("missing synthetic locked capsule snapshot");
    expect(snapshot.workspace.nodes.some((node) => node.id === capsuleNote().nodeId)).toBe(true);
    expect(snapshot.workspace.view.timeline?.captures).toHaveLength(1);
    expect(snapshot.workspace.view.timeline?.days).toHaveLength(1);
    expect(runtime.host.commit).not.toHaveBeenCalled();
    await act(async () => {
      root.render(<></>);
      pendingSave.resolve(undefined);
    });
    expect(runtime.host.commit).not.toHaveBeenCalled();
    expect(vi.mocked(runtime.persistence.save).mock.calls).toHaveLength(savesBeforeCapture + 1);
  });

  it("does not restore editable UI or accept an old edit callback after a snapshot-lock failure", async () => {
    const runtime = capsuleRuntime(workspace(currentNodeId, "Synthetic encrypted node"));
    const status = encryptedStatus();
    const lock = vi.fn<WorkspaceSecurity["lock"]>().mockRejectedValue("workspace_lock_save_failed");
    const updateStatus = vi.fn();
    await renderApp({
      capsuleHost: runtime.host,
      persistence: runtime.persistence,
      security: { ...encryptedSecurity(status), lock },
      status,
      updateStatus,
    });
    const oldEdit = canvasHarness.editName;
    await openDataSecuritySettings();
    await clickButton(/Lock now|立即锁定/);
    expect(document.querySelector("#storage-recovery-title")).not.toBeNull();
    expect(document.querySelector('[data-testid="mock-canvas"]')).toBeNull();
    const savesAfterFailure = vi.mocked(runtime.persistence.save).mock.calls.length;
    await act(async () => { oldEdit?.("Must remain blocked after lock failure"); });
    expect(vi.mocked(runtime.persistence.save).mock.calls).toHaveLength(savesAfterFailure);
    expect(document.querySelector('[data-testid="mock-canvas"]')).toBeNull();
    expect(updateStatus).not.toHaveBeenCalled();
  });

  it("locks immediately while a capsule commit is hung and discards its late result", async () => {
    const runtime = capsuleRuntime(workspace(currentNodeId, "Synthetic encrypted node"));
    const receipt = deferred<CapsuleCommitResult>();
    vi.mocked(runtime.host.commit).mockReturnValue(receipt.promise);
    const status = encryptedStatus();
    const locked = { ...status, locked: true };
    const lock = vi.fn<WorkspaceSecurity["lock"]>(async () => locked);
    const updateStatus = vi.fn();
    await renderApp({
      capsuleHost: runtime.host,
      persistence: runtime.persistence,
      security: { ...encryptedSecurity(status), lock },
      status,
      updateStatus,
    });
    await waitUntil(() => vi.mocked(runtime.host.take).mock.calls.length > 0);
    await act(async () => { runtime.enqueue(capsuleNote()); });
    await waitUntil(() => vi.mocked(runtime.host.commit).mock.calls.length === 1);
    await openDataSecuritySettings();
    const savesBeforeLock = vi.mocked(runtime.persistence.save).mock.calls.length;
    const readsBeforeLock = vi.mocked(runtime.persistence.load).mock.calls.length;
    await clickButton(/Lock now|立即锁定/);

    expect(lock).toHaveBeenCalledOnce();
    expect(lock.mock.calls[0][0]).toBe(vi.mocked(runtime.host.commit).mock.calls[0][1]);
    expect(updateStatus).toHaveBeenCalledWith(locked);
    expect(vi.mocked(runtime.persistence.save).mock.calls).toHaveLength(savesBeforeLock);
    await act(async () => {
      root.render(<></>);
      receipt.resolve({ status: "committedLocked" });
      await Promise.resolve();
    });
    expect(vi.mocked(runtime.persistence.load).mock.calls).toHaveLength(readsBeforeLock);
    expect(vi.mocked(runtime.persistence.save).mock.calls).toHaveLength(savesBeforeLock);
    expect(runtime.host.reject).not.toHaveBeenCalled();
  });

  it.each(["undo", "redo"] as const)("rejects an old %s callback while another capsule record is committing", async (direction) => {
    const runtime = capsuleRuntime(workspace(currentNodeId, "Current workspace"));
    await renderApp({
      capsuleHost: runtime.host,
      persistence: runtime.persistence,
      security: unavailableWorkspaceSecurity,
      updateStatus: () => {},
    });
    await waitUntil(() => vi.mocked(runtime.host.take).mock.calls.length > 0);
    await act(async () => { runtime.enqueue(capsuleNote()); });
    await waitUntil(() => canvasHarness.canUndo);
    if (direction === "redo") {
      await act(async () => { canvasHarness.undo?.(); });
      expect(canvasHarness.canRedo).toBe(true);
    }
    const oldHistoryCallback = direction === "undo" ? canvasHarness.undo : canvasHarness.redo;
    const first = runtime.disk.workspace;
    const firstCaptureCount = first.view.timeline?.captures.length ?? 0;
    const receipt = deferred<CapsuleCommitResult>();
    vi.mocked(runtime.host.commit).mockImplementation(async (_nodeId, contents) => {
      const result = await receipt.promise;
      runtime.install(contents);
      return result;
    });
    await act(async () => {
      runtime.enqueue({ ...capsuleNote(), nodeId: "44444444-4444-4444-8444-444444444444", name: "Second synthetic note" });
    });
    await waitUntil(() => vi.mocked(runtime.host.commit).mock.calls.length === 2);
    const savesWhileCommitting = vi.mocked(runtime.persistence.save).mock.calls.length;
    await act(async () => { oldHistoryCallback?.(); });

    expect(vi.mocked(runtime.persistence.save).mock.calls).toHaveLength(savesWhileCommitting);
    expect(runtime.disk.workspace.nodes).toEqual(first.nodes);
    expect(runtime.disk.workspace.view.timeline?.captures.length ?? 0).toBe(firstCaptureCount);
    expect((await find("canvas-select") as HTMLSelectElement).options).toHaveLength(first.view.canvases.length);
    expect(direction === "undo" ? canvasHarness.canUndo : canvasHarness.canRedo).toBe(true);
    await act(async () => { receipt.resolve({ status: "committed" }); });
    await waitUntil(() => runtime.disk.workspace.view.timeline?.captures.length === firstCaptureCount + 1);
    expect(runtime.disk.workspace.nodes.some((node) => node.name === "Second synthetic note")).toBe(true);
  });

  it("drains a second capsule note that arrives before the first authoritative reload finishes", async () => {
    const runtime = capsuleRuntime(workspace(currentNodeId, "Current workspace"));
    await renderApp({
      capsuleHost: runtime.host,
      persistence: runtime.persistence,
      security: unavailableWorkspaceSecurity,
      updateStatus: () => {},
    });
    await waitUntil(() => vi.mocked(runtime.host.take).mock.calls.length > 0);
    const firstReload = deferred<{ status: "ready"; workspace: WorkspaceSnapshot }>();
    vi.mocked(runtime.persistence.load).mockReturnValueOnce(firstReload.promise);
    await act(async () => { runtime.enqueue(capsuleNote()); });
    await waitUntil(() => vi.mocked(runtime.persistence.load).mock.calls.length === 2);
    const firstCommitted = runtime.disk.workspace;
    const second = {
      ...capsuleNote(),
      nodeId: "44444444-4444-4444-8444-444444444444",
      name: "Second synthetic note",
      capturedAtMs: capsuleNote().capturedAtMs + 60_000,
    };
    await act(async () => { runtime.enqueue(second); });
    expect(runtime.host.commit).toHaveBeenCalledOnce();
    expect((await find("canvas-select") as HTMLSelectElement).options).toHaveLength(1);
    await act(async () => { firstReload.resolve({ status: "ready", workspace: firstCommitted }); });
    await waitUntil(() => vi.mocked(runtime.host.commit).mock.calls.length === 2);
    await waitUntil(() => runtime.disk.workspace.view.timeline?.captures.length === 2);

    expect(vi.mocked(runtime.host.commit).mock.calls.map(([nodeId]) => nodeId)).toEqual([
      capsuleNote().nodeId, second.nodeId,
    ]);
    expect(runtime.host.reject).not.toHaveBeenCalled();
    expect(runtime.disk.workspace.nodes).toHaveLength(4);
    expect(runtime.disk.workspace.view.timeline?.days).toHaveLength(1);
    expect(runtime.disk.workspace.references).toHaveLength(2);
    await act(async () => { canvasHarness.undo?.(); });
    expect(runtime.disk.workspace.view.timeline?.captures).toHaveLength(1);
    expect(runtime.disk.workspace.nodes.some((node) => node.id === second.nodeId)).toBe(false);
    await act(async () => { canvasHarness.undo?.(); });
    expect(runtime.disk.workspace.view.timeline ?? null).toBeNull();
    expect(canvasHarness.canUndo).toBe(false);
  });

  it("locks without a final snapshot while an admitted recovery swap is still pending, preserving both disk slots", async () => {
    const workspaceA = workspace(currentNodeId, "Workspace A");
    const workspaceB = workspace(recoveryNodeId, "Workspace B");
    let primary = workspaceB;
    let recovery = workspaceA;
    const swapRelease = deferred<void>();
    const swapFinished = deferred<void>();
    let swapAdmitted = false;
    const save = vi.fn<WorkspacePersistence["save"]>(async (next) => { primary = next; });
    const persistence: WorkspacePersistence = {
      async load() { return { status: "ready", workspace: primary }; },
      async loadRecovery() { return { status: "ready", workspace: recovery }; },
      async preserveForRecovery(next) { recovery = next; },
      runExclusiveTransaction(transaction) { return transaction(); },
      save,
      async swapWithRecovery() {
        // Model an operation that passed native owner admission before locking.
        const nextPrimary = recovery;
        const nextRecovery = primary;
        swapAdmitted = true;
        await swapRelease.promise;
        primary = nextPrimary;
        recovery = nextRecovery;
        swapFinished.resolve(undefined);
        return { status: "committed", workspace: primary };
      },
    };
    const status = encryptedStatus();
    const locked = { ...status, locked: true };
    const lock = vi.fn<WorkspaceSecurity["lock"]>(async (contents) => {
      if (contents !== undefined) {
        // A wrongly admitted final write would run after the native swap and
        // overwrite B with React's old A, leaving A in both primary/recovery.
        await swapRelease.promise;
        const parsed = parseStoredWorkspaceText(contents);
        if (parsed.status !== "ready") throw new Error("invalid synthetic final lock snapshot");
        primary = parsed.workspace;
      }
      return locked;
    });
    const updateStatus = vi.fn();
    await renderApp({ persistence, security: { ...encryptedSecurity(status), lock }, status, updateStatus });
    await openDataSecuritySettings();
    await click("restore-recovery-workspace");
    await click("workspace-restore-confirm");
    expect((await find("mock-canvas")).textContent).toBe("Workspace A");
    expect(primary.nodes).toEqual(workspaceA.nodes);
    expect(recovery.nodes).toEqual(workspaceB.nodes);
    await openDataSecuritySettings();
    const undo = await find("app-notice-action");
    const lockButton = await findButton(/Lock now|立即锁定/);
    const savesBeforeLock = save.mock.calls.length;
    try {
      await act(async () => {
        // Both genuine DOM handlers run before React replaces the old settings
        // screen with the swap's loading screen. Native admission is already done.
        undo.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        expect(swapAdmitted).toBe(true);
        lockButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });
      expect(lock).toHaveBeenCalledOnce();
      expect(lock).toHaveBeenCalledWith(undefined);
      expect(updateStatus).toHaveBeenCalledWith(locked);
      expect(primary.nodes).toEqual(workspaceA.nodes);
      await act(async () => {
        // The real security gate unmounts the owner on the native lock event.
        root.render(<></>);
        swapRelease.resolve(undefined);
        await swapFinished.promise;
      });
      expect(primary.nodes).toEqual(workspaceB.nodes);
      expect(recovery.nodes).toEqual(workspaceA.nodes);
      expect(save.mock.calls).toHaveLength(savesBeforeLock);
    } finally {
      swapRelease.resolve(undefined);
    }
  });

  it("does not reopen writes when locking between coordinator completion and the App continuation", async () => {
    const workspaceA = workspace(currentNodeId, "Synthetic workspace A");
    const workspaceB = workspace(recoveryNodeId, "Synthetic workspace B");
    let primary = workspaceB;
    let recovery = workspaceA;
    const save = vi.fn<WorkspacePersistence["save"]>(async (next) => { primary = next; });
    const persistence: WorkspacePersistence = {
      async load() { return { status: "ready", workspace: primary }; },
      async loadRecovery() { return { status: "ready", workspace: recovery }; },
      async preserveForRecovery(next) { recovery = next; },
      runExclusiveTransaction(transaction) { return transaction(); },
      save,
      async swapWithRecovery() {
        [primary, recovery] = [recovery, primary];
        return { status: "committed", workspace: primary };
      },
    };
    const status = encryptedStatus();
    const lock = vi.fn<WorkspaceSecurity["lock"]>(async () => ({ ...status, locked: true }));
    const setReady = vi.fn(async (_ready: boolean) => {});
    await renderApp({
      persistence, status, security: { ...encryptedSecurity(status), lock }, updateStatus: vi.fn(),
      capsuleHost: { ...unavailableCapsuleHost, setReady },
    });
    await openDataSecuritySettings();
    await click("restore-recovery-workspace");
    await click("workspace-restore-confirm");
    await openDataSecuritySettings();
    const undo = await find("app-notice-action");
    const lockButton = await findButton(/Lock now|立即锁定/);
    const actualSwap = recoveryOperation.swapWorkspaceRecovery;
    // The loading screen removes this button before the target microtask.
    // Capture its actual React handler while mounted, rather than dispatching
    // to a detached DOM node (which cannot reach React's delegated listener).
    const propsKey = Object.keys(lockButton).find((key) => key.startsWith("__reactProps$"));
    if (propsKey === undefined) throw new Error("synthetic lock button has no React props");
    const lockHandler = (Reflect.get(lockButton, propsKey) as { onClick?: () => void }).onClick;
    if (typeof lockHandler !== "function") throw new Error("synthetic lock handler missing");
    const outcomes: string[] = [];
    let buttonDetachedAtLock = false;
    vi.spyOn(recoveryOperation, "swapWorkspaceRecovery").mockImplementation((operation) =>
      actualSwap(operation).then((outcome) => {
        outcomes.push(outcome);
        // The real coordinator has already selected "committed". Queue lock
        // before the wrapper resolves into App's awaiting continuation.
        queueMicrotask(() => {
          buttonDetachedAtLock = !lockButton.isConnected;
          lockHandler();
        });
        return outcome;
      }),
    );
    const savesBeforeSwap = save.mock.calls.length;
    const readyBeforeSwap = setReady.mock.calls.filter(([ready]) => ready).length;
    await act(async () => {
      undo.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    expect(outcomes).toEqual(["committed"]);
    expect(buttonDetachedAtLock).toBe(true);
    expect(lock).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(primary.nodes).toEqual(workspaceB.nodes);
    expect(recovery.nodes).toEqual(workspaceA.nodes);
    // updateStatus is intentionally a no-op: this checks App's own gate rather
    // than relying on the parent security gate to unmount a wrongly reopened UI.
    expect(document.querySelector('[data-testid="mock-canvas"]')).toBeNull();
    expect(setReady.mock.calls.filter(([ready]) => ready)).toHaveLength(readyBeforeSwap);
    await act(async () => { root.render(<></>); });
    expect(save.mock.calls).toHaveLength(savesBeforeSwap);
  });

  it("does not treat a prepared extension metadata commit as a capsule lock snapshot", async () => {
    const initial = workspace(currentNodeId, "Synthetic encrypted node");
    initial.view.extensionMetadata["app.synthetic.metadata"] = {
      schemaVersion: 1, workspace: { synthetic: true }, byNodeId: {},
    };
    const runtime = capsuleRuntime(initial);
    const saveRelease = deferred<void>();
    const status = encryptedStatus();
    const locked = { ...status, locked: true };
    const lock = vi.fn<WorkspaceSecurity["lock"]>(async () => locked);
    const updateStatus = vi.fn();
    await renderApp({
      capsuleHost: runtime.host,
      persistence: runtime.persistence,
      security: { ...encryptedSecurity(status), lock },
      status,
      updateStatus,
    });
    await click("settings-navigation");
    await click("settings-tab-extensions");
    await clickButton(/^Clear metadata$|^清除元数据$/);
    const savesBeforeClear = vi.mocked(runtime.persistence.save).mock.calls.length;
    vi.mocked(runtime.persistence.save).mockImplementation(async (next) => {
      await saveRelease.promise;
      runtime.disk.workspace = next;
    });
    try {
      await clickButton(/^Click again to confirm clearing$|^再次点击确认清除$/);
      expect(vi.mocked(runtime.persistence.save).mock.calls).toHaveLength(savesBeforeClear + 1);
      const prepared = vi.mocked(runtime.persistence.save).mock.calls[savesBeforeClear][0];
      expect(prepared.view.extensionMetadata["app.synthetic.metadata"]).toBeUndefined();
      await click("settings-tab-dataSecurity");
      await clickButton(/Lock now|立即锁定/);

      expect(lock).toHaveBeenCalledOnce();
      expect(lock).toHaveBeenCalledWith(undefined);
      expect(updateStatus).toHaveBeenCalledWith(locked);
      await act(async () => {
        root.render(<></>);
        saveRelease.resolve(undefined);
      });
      expect(vi.mocked(runtime.persistence.save).mock.calls).toHaveLength(savesBeforeClear + 1);
    } finally {
      saveRelease.resolve(undefined);
    }
  });

  it("drops copied placements after replacement and disk undo even with reused IDs", async () => {
    const original = workspace(currentNodeId, "Original");
    const replacement = workspace(currentNodeId, "Replacement");
    await renderApp({
      persistence: {
        ...memoryPersistence(original),
        async loadRecovery() { return { status: "ready", workspace: replacement }; },
        async swapWithRecovery() { return { status: "committed", workspace: original }; },
      },
      security: unavailableWorkspaceSecurity,
      updateStatus: () => {},
    });
    await find("mock-canvas");
    await act(async () => { canvasHarness.capture?.([currentNodeId], "cut"); });
    expect(canvasHarness.canPaste).toBe(true);
    await openDataSecuritySettings();
    await click("restore-recovery-workspace");
    await click("workspace-restore-confirm");
    expect((await find("mock-canvas")).textContent).toBe("Replacement");
    expect(canvasHarness.canPaste).toBe(false);
    await act(async () => { canvasHarness.capture?.([currentNodeId], "copy"); });
    expect(canvasHarness.canPaste).toBe(true);
    await act(async () => { canvasHarness.undo?.(); });
    expect((await find("mock-canvas")).textContent).toBe("Original");
    expect(canvasHarness.canPaste).toBe(false);
  });

  it("blocks a real workspace edit while a disk undo swap is pending", async () => {
    let primary = workspace(currentNodeId, "Current workspace");
    let recovery = workspace(recoveryNodeId, "Recovery workspace");
    let saveCount = 0;
    let signalSwapStarted: () => void = () => {};
    const swapStarted = new Promise<void>((resolve) => {
      signalSwapStarted = resolve;
    });
    let releaseSwap: () => void = () => {};
    const swapBlocked = new Promise<void>((resolve) => {
      releaseSwap = resolve;
    });
    const persistence: WorkspacePersistence = {
      async load() {
        return { status: "ready", workspace: primary };
      },
      async loadRecovery() {
        return { status: "ready", workspace: recovery };
      },
      async preserveForRecovery(next) {
        recovery = next;
      },
      runExclusiveTransaction(transaction) {
        return transaction();
      },
      async save(next) {
        saveCount += 1;
        primary = next;
      },
      async swapWithRecovery() {
        signalSwapStarted();
        await swapBlocked;
        const previousPrimary = primary;
        primary = recovery;
        recovery = previousPrimary;
        return { status: "committed", workspace: primary };
      },
    };

    await act(async () => {
      root.render(
        <App
          documentImportLlmGateway={unavailableDocumentImportLlmGateway}
          embeddingGateway={unavailableEmbeddingGateway}
          embeddingVectorCache={unavailableEmbeddingVectorCache}
          embeddingSettingsStore={localEmbeddingSettingsStore}
          llmGateway={unavailableLlmGateway}
          llmSettingsStore={localLlmSettingsStore}
          localEmbeddingRuntime={unavailableLocalEmbeddingRuntime}
          localLlmRuntime={unavailableLocalLlmRuntime}
          lifecycle={{ async registerCloseFlush() { return () => {}; } }}
          offsiteBackup={unavailableOffsiteBackupService}
          persistence={persistence}
          secretClipboard={unavailableSecretClipboard}
          smartReferenceResultCache={memoryOnlySmartReferenceResultCache}
          updateWorkspaceSecurityStatus={() => {}}
          workspaceBackupHistory={unavailableWorkspaceBackupHistory}
          workspaceSecurity={unavailableWorkspaceSecurity}
          workspaceSecurityStatus={{
            encrypted: false,
            locked: false,
            systemUnlockAvailable: false,
            systemUnlockEnabled: false,
            idleTimeoutMinutes: null,
          }}
        />,
      );
      await Promise.resolve();
    });

    expect((await find("mock-canvas")).textContent).toBe("Current workspace");
    await click("settings-navigation");
    await click("settings-tab-dataSecurity");
    await click("restore-recovery-workspace");
    await click("workspace-restore-confirm");
    expect((await find("mock-canvas")).textContent).toBe("Recovery workspace");

    const editDuringSwap = canvasHarness.editName;
    expect(editDuringSwap).not.toBeNull();
    await click("app-notice-action");
    await swapStarted;
    const savesWhenSwapStarted = saveCount;
    await act(async () => {
      editDuringSwap?.("Must not be accepted");
      await Promise.resolve();
    });
    expect(saveCount).toBe(savesWhenSwapStarted);

    releaseSwap();
    await act(async () => {
      await swapBlocked;
      await Promise.resolve();
    });
    expect((await find("mock-canvas")).textContent).toBe("Current workspace");
    expect(primary.nodes[0]?.name).toBe("Current workspace");
  });

  it.each(["preserve", "save", "undo", "redo"] as const)(
    "keeps the real close interceptor active while replacement waits for %s",
    async (stage) => {
      const previous = workspace(currentNodeId, "Synthetic original");
      const replacement = workspace(recoveryNodeId, "Synthetic replacement");
      let primary = previous;
      let recovery = replacement;
      const release = deferred<void>();
      let blocked = false;
      let swaps = 0;
      const persistence: WorkspacePersistence = {
        async load() { return { status: "ready", workspace: primary }; },
        async loadRecovery() { return { status: "ready", workspace: recovery }; },
        async preserveForRecovery(next) {
          recovery = next;
          if (stage === "preserve") { blocked = true; await release.promise; }
        },
        runExclusiveTransaction(transaction) { return transaction(); },
        async save(next) {
          if (stage === "save" && next.nodes.some((node) => node.id === recoveryNodeId)) {
            blocked = true;
            await release.promise;
          }
          primary = next;
        },
        async swapWithRecovery() {
          swaps += 1;
          if (stage === "undo" || (stage === "redo" && swaps === 2)) {
            blocked = true;
            await release.promise;
          }
          [primary, recovery] = [recovery, primary];
          return { status: "committed", workspace: primary };
        },
      };
      let closeHandler: ((event: CloseRequestEvent) => void | Promise<void>) | null = null;
      const unregister = vi.fn(() => { closeHandler = null; });
      const exit = vi.fn(async () => {});
      const lifecycle = createTauriWorkspaceLifecycle({
        exit,
        async onCloseRequested(handler) { closeHandler = handler; return unregister; },
      });
      await renderApp({ persistence, lifecycle, security: unavailableWorkspaceSecurity, updateStatus: vi.fn() });
      await openDataSecuritySettings();
      await click("restore-recovery-workspace");
      try {
        if (stage === "undo" || stage === "redo") {
          await click("workspace-restore-confirm");
          if (stage === "redo") await click("app-notice-action");
          await click("app-notice-action");
        } else {
          await click("workspace-restore-confirm");
        }
        await waitUntil(() => blocked);
        expect(unregister).not.toHaveBeenCalled();
        const handler = closeHandler as ((event: CloseRequestEvent) => void | Promise<void>) | null;
        expect(handler).not.toBeNull();
        const preventDefault = vi.fn();
        await act(async () => { await handler?.({ preventDefault }); });
        expect(preventDefault).toHaveBeenCalledOnce();
        expect(exit).not.toHaveBeenCalled();
        expect(container.querySelector('[role="alert"]')?.textContent).toBe(i18n.t("storage.saveFailed"));
        expect(primary.nodes).toEqual((stage === "undo" ? replacement : previous).nodes);
        expect(recovery.nodes).toEqual((stage === "redo" ? replacement : previous).nodes);
        await act(async () => { release.resolve(undefined); await release.promise; });
        await waitUntil(() => document.querySelector('[data-testid="mock-canvas"]') !== null);
        const expected = stage === "undo" ? previous : replacement;
        expect(primary.nodes).toEqual(expected.nodes);
        await openDataSecuritySettings();
        expect(container.textContent).not.toContain(i18n.t("storage.saveFailed"));
        await act(async () => { await handler?.({ preventDefault }); });
        expect(exit).toHaveBeenCalledOnce();
        expect(primary.nodes).toEqual(expected.nodes);
      } finally {
        release.resolve(undefined);
      }
    },
  );

  it("quarantines an ordinary replacement save error without flushing the old snapshot", async () => {
    const previous = workspace(currentNodeId, "Synthetic previous");
    const replacement = workspace(recoveryNodeId, "Synthetic replacement");
    let primary = previous;
    let recovery = replacement;
    const save = vi.fn<WorkspacePersistence["save"]>(async (next) => {
      primary = next;
      if (next.nodes.some((node) => node.id === recoveryNodeId)) throw new Error("synthetic post-write failure");
    });
    const persistence: WorkspacePersistence = {
      async load() { return { status: "ready", workspace: primary }; },
      async loadRecovery() { return { status: "ready", workspace: recovery }; },
      async preserveForRecovery(next) { recovery = next; },
      runExclusiveTransaction(transaction) { return transaction(); },
      save,
      async swapWithRecovery() { throw new Error("not used"); },
    };
    await renderApp({ persistence, security: unavailableWorkspaceSecurity, updateStatus: vi.fn() });
    await openDataSecuritySettings();
    await click("restore-recovery-workspace");
    await click("workspace-restore-confirm");
    await waitUntil(() => document.querySelector("#storage-recovery-title") !== null);
    expect(document.querySelector('[data-testid="mock-canvas"]')).toBeNull();
    expect(primary.nodes).toEqual(replacement.nodes);
    expect(recovery.nodes).toEqual(previous.nodes);
    const saved = save.mock.calls.length;
    await act(async () => { root.render(<></>); });
    expect(save.mock.calls).toHaveLength(saved);
  });

  it("keeps the first replacement locked if owner revocation occurs at coordinator return", async () => {
    const replacement = workspace(recoveryNodeId, "Synthetic restored");
    let primary = workspace(currentNodeId, "Synthetic original");
    const save = vi.fn<WorkspacePersistence["save"]>(async (next) => { primary = next; });
    const persistence: WorkspacePersistence = {
      async load() { return { status: "ready", workspace: primary }; },
      async loadRecovery() { return { status: "ready", workspace: replacement }; },
      async preserveForRecovery() {},
      runExclusiveTransaction(transaction) { return transaction(); },
      save,
      async swapWithRecovery() { throw new Error("not used"); },
    };
    const status = encryptedStatus();
    const lock = vi.fn<WorkspaceSecurity["lock"]>(async () => ({ ...status, locked: true }));
    const setReady = vi.fn(async (_ready: boolean) => {});
    await renderApp({ persistence, status, security: { ...encryptedSecurity(status), lock },
      updateStatus: vi.fn(), capsuleHost: { ...unavailableCapsuleHost, setReady } });
    await openDataSecuritySettings();
    const lockButton = await findButton(/Lock now|立即锁定/);
    const propsKey = Object.keys(lockButton).find((key) => key.startsWith("__reactProps$"));
    if (propsKey === undefined) throw new Error("synthetic lock props missing");
    const lockHandler = (Reflect.get(lockButton, propsKey) as { onClick?: () => void }).onClick;
    if (typeof lockHandler !== "function") throw new Error("synthetic lock handler missing");
    const actual = replacementOperation.replaceWorkspace;
    const outcomes: string[] = [];
    vi.spyOn(replacementOperation, "replaceWorkspace").mockImplementation((operation) =>
      actual(operation).then((outcome) => {
        outcomes.push(outcome);
        queueMicrotask(lockHandler);
        return outcome;
      }),
    );
    await click("restore-recovery-workspace");
    const readyBefore = setReady.mock.calls.filter(([ready]) => ready).length;
    await click("workspace-restore-confirm");
    expect(outcomes).toEqual(["committed"]);
    expect(lock).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(document.querySelector('[data-testid="mock-canvas"]')).toBeNull();
    expect(primary.nodes).toEqual(replacement.nodes);
    expect(setReady.mock.calls.filter(([ready]) => ready)).toHaveLength(readyBefore);
    const saved = save.mock.calls.length;
    await act(async () => { root.render(<></>); });
    expect(save.mock.calls).toHaveLength(saved);
  });

  it("reloads the authoritative Rust workspace after a committed bootstrap restore", async () => {
    const preview = workspace(recoveryNodeId, "Preview workspace");
    const authoritative = workspace(recoveryNodeId, "Authoritative Rust workspace");
    let primary = workspace(currentNodeId, "Stale React workspace");
    let exclusiveTransactions = 0;
    let commitCalls = 0;
    let signalCommitStarted: () => void = () => {};
    const commitStarted = new Promise<void>((resolve) => {
      signalCommitStarted = resolve;
    });
    let releaseCommit: () => void = () => {};
    const commitBlocked = new Promise<void>((resolve) => {
      releaseCommit = resolve;
    });
    workspaceFileHarness.imported = {
      name: "encrypted-backup.json",
      text: JSON.stringify({
        format: "linked-info-encrypted-workspace-export",
        version: 1,
      }),
    };
    const persistence: WorkspacePersistence = {
      async load() {
        return { status: "ready", workspace: primary };
      },
      async loadRecovery() {
        return { status: "missing" };
      },
      async preserveForRecovery() {},
      async runExclusiveTransaction(transaction) {
        exclusiveTransactions += 1;
        return transaction();
      },
      async save(next) {
        primary = next;
      },
      async swapWithRecovery() {
        throw new Error("swap is not used in this test");
      },
    };
    const restoredStatus: WorkspaceSecurityStatus = {
      encrypted: true,
      locked: false,
      systemUnlockAvailable: true,
      systemUnlockEnabled: false,
      idleTimeoutMinutes: 15,
    };
    const security: WorkspaceSecurity = {
      ...unavailableWorkspaceSecurity,
      async prepareRestore() {
        return { id: "prepared-restore", plaintext: workspaceExport(preview) };
      },
      async commitRestore() {
        commitCalls += 1;
        signalCommitStarted();
        await commitBlocked;
        primary = authoritative;
        return { status: "committed", securityStatus: restoredStatus };
      },
    };
    const updateStatus = vi.fn();

    await renderApp({
      persistence,
      security,
      updateStatus,
    });
    await beginEncryptedBootstrapRestore();
    const confirm = await find("workspace-restore-confirm");
    await act(async () => {
      confirm.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      confirm.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    await commitStarted;
    expect(commitCalls).toBe(1);
    releaseCommit();
    await act(async () => {
      await commitBlocked;
      await Promise.resolve();
    });

    expect((await find("mock-canvas")).textContent).toBe(
      "Authoritative Rust workspace",
    );
    expect(exclusiveTransactions).toBe(1);
    expect(updateStatus).toHaveBeenCalledWith(restoredStatus);
    await act(async () => { root.unmount(); });
    expect(primary.nodes).toEqual(authoritative.nodes);
    root = createRoot(container);
    await renderApp({ persistence, security, updateStatus, status: restoredStatus });
    expect((await find("mock-canvas")).textContent).toBe("Authoritative Rust workspace");
    expect(primary.nodes).toEqual(authoritative.nodes);
  });

  it.each(["password", "cancel", "expired"] as const)(
    "preserves the current workspace through a bootstrap restore %s outcome",
    async (outcome) => {
      const original = workspace(currentNodeId, "Synthetic unchanged workspace");
      const preview = workspace(recoveryNodeId, "Synthetic restore candidate");
      let primary = original;
      const save = vi.fn<WorkspacePersistence["save"]>(async (next) => { primary = next; });
      const preserve = vi.fn(async () => {});
      const persistence: WorkspacePersistence = {
        async load() { return { status: "ready", workspace: primary }; },
        async loadRecovery() { return { status: "missing" }; },
        preserveForRecovery: preserve,
        runExclusiveTransaction(transaction) { return transaction(); },
        save,
        async swapWithRecovery() { throw new Error("unexpected recovery swap"); },
      };
      workspaceFileHarness.imported = {
        name: "synthetic-encrypted-backup.json",
        text: JSON.stringify({ format: "linked-info-encrypted-workspace-export", version: 1 }),
      };
      const cancelRestore = vi.fn(async () => {});
      const commitRestore = vi.fn<WorkspaceSecurity["commitRestore"]>(async () => {
        throw new Error("workspace_restore_not_prepared");
      });
      const prepareRestore = vi.fn<WorkspaceSecurity["prepareRestore"]>(async () => {
        if (outcome === "password") throw new Error("workspace_vault_invalid_password");
        return { id: "synthetic-prepared-restore", plaintext: workspaceExport(preview) };
      });
      const security = { ...unavailableWorkspaceSecurity, prepareRestore, cancelRestore, commitRestore };
      const updateStatus = vi.fn();
      await renderApp({ persistence, security, updateStatus });
      await find("mock-canvas");
      await beginEncryptedBootstrapRestore(outcome !== "password");
      expect(prepareRestore).toHaveBeenCalledOnce();
      if (outcome === "password") {
        await waitUntil(() => document.querySelector(".security-error") !== null);
        expect(document.querySelector(".security-error")?.textContent).toBe(i18n.t("security.invalidPassword"));
        expect(document.querySelector('[data-testid="workspace-restore-confirm"]')).toBeNull();
        const password = document.querySelector<HTMLInputElement>("#encrypted-import-password");
        const cancel = Array.from(password?.form?.querySelectorAll<HTMLButtonElement>("button") ?? [])
          .find((button) => button.type === "button");
        expect(cancel).toBeDefined();
        await act(async () => { cancel?.click(); });
        expect(document.querySelector("#encrypted-import-password")).toBeNull();
      } else if (outcome === "cancel") {
        await click("workspace-restore-cancel");
        expect(cancelRestore).toHaveBeenCalledExactlyOnceWith("synthetic-prepared-restore");
      } else {
        await click("workspace-restore-confirm");
        await waitUntil(() => commitRestore.mock.calls.length === 1);
        expect(commitRestore).toHaveBeenCalledWith("synthetic-prepared-restore");
        expect(updateStatus).not.toHaveBeenCalled();
        await click("workspace-restore-cancel");
        await waitUntil(() => container.textContent?.includes(i18n.t("backup.importFailed")) === true);
      }
      if (outcome !== "expired") expect(commitRestore).not.toHaveBeenCalled();
      expect(preserve).not.toHaveBeenCalled();
      expect(primary.nodes).toEqual(original.nodes);
      expect(save.mock.calls.every(([next]) => next.nodes[0]?.id === currentNodeId)).toBe(true);
      await act(async () => { root.unmount(); });
      expect(primary.nodes).toEqual(original.nodes);
      root = createRoot(container);
      await renderApp({ persistence, security, updateStatus });
      expect((await find("mock-canvas")).textContent).toBe("Synthetic unchanged workspace");
      expect(document.querySelector("#encrypted-import-password")).toBeNull();
      expect(document.querySelector('[data-testid="workspace-restore-confirm"]')).toBeNull();
    },
  );

  it("unmounts stale workspace state when bootstrap restore committed but locked", async () => {
    const preview = workspace(recoveryNodeId, "Committed workspace");
    let primary = workspace(currentNodeId, "Must not remain mounted");
    workspaceFileHarness.imported = {
      name: "encrypted-backup.json",
      text: JSON.stringify({
        format: "linked-info-encrypted-workspace-export",
        version: 1,
      }),
    };
    const persistence: WorkspacePersistence = {
      async load() {
        return { status: "ready", workspace: primary };
      },
      async loadRecovery() {
        return { status: "missing" };
      },
      async preserveForRecovery() {},
      runExclusiveTransaction(transaction) {
        return transaction();
      },
      async save(next) {
        primary = next;
      },
      async swapWithRecovery() {
        throw new Error("swap is not used in this test");
      },
    };
    const lockedStatus: WorkspaceSecurityStatus = {
      encrypted: true,
      locked: true,
      systemUnlockAvailable: true,
      systemUnlockEnabled: false,
      idleTimeoutMinutes: 15,
    };
    const security: WorkspaceSecurity = {
      ...unavailableWorkspaceSecurity,
      async prepareRestore() {
        return { id: "prepared-restore", plaintext: workspaceExport(preview) };
      },
      async commitRestore() {
        primary = preview;
        return { status: "committedLocked", securityStatus: lockedStatus };
      },
    };
    const updateStatus = vi.fn();

    await renderApp({ persistence, security, updateStatus });
    await beginEncryptedBootstrapRestore();
    await click("workspace-restore-confirm");

    expect(document.querySelector('[data-testid="mock-canvas"]')).toBeNull();
    expect(updateStatus).toHaveBeenCalledWith(lockedStatus);
  });

  it("creates an independent canvas and keeps nodes globally available after removing a placement", async () => {
    let primary = workspace(currentNodeId, "Global node");
    const persistence: WorkspacePersistence = {
      async load() {
        return { status: "ready", workspace: primary };
      },
      async loadRecovery() {
        return { status: "missing" };
      },
      async preserveForRecovery() {},
      runExclusiveTransaction(transaction) {
        return transaction();
      },
      async save(next) {
        primary = next;
      },
      async swapWithRecovery() {
        throw new Error("swap is not used in this test");
      },
    };

    await renderApp({
      persistence,
      security: unavailableWorkspaceSecurity,
      updateStatus: () => {},
    });
    expect((await find("mock-canvas")).textContent).toBe("Global node");

    await click("canvas-create");
    expect((await find("mock-canvas")).textContent).toBe("empty");
    const picker = (await find("canvas-select")) as HTMLSelectElement;
    expect(picker.options).toHaveLength(2);
    expect(primary.view.canvases).toHaveLength(2);

    await click("nodes-navigation");
    await click("node-list-row");
    expect((await find("inspector-heading")).textContent).toBe("Global node");
    expect(primary.view.canvases[1].layout).toEqual([]);
    await click("inspector-place");
    expect((await find("mock-canvas")).textContent).toBe("Global node");
    expect(primary.view.canvases[1].layout).toEqual([
      expect.objectContaining({ nodeId: currentNodeId }),
    ]);

    await act(async () => {
      canvasHarness.removeNodes?.([currentNodeId]);
      await Promise.resolve();
    });
    expect((await find("mock-canvas")).textContent).toBe("empty");
    expect(primary.nodes).toEqual([
      { id: currentNodeId, name: "Global node", content: null },
    ]);
    expect(primary.view.canvases[0].layout).toHaveLength(1);
    expect(primary.view.canvases[1].layout).toHaveLength(0);
  });

  it("does not reuse a completed bookmark rename as the next bookmark name", async () => {
    let primary = workspace(currentNodeId, "Global node");
    primary.view.bookmarks = [
      {
        id: "33333333-3333-4333-8333-333333333333",
        name: "Existing bookmark",
        canvasId: primary.view.activeCanvasId,
        x: 0,
        y: 0,
        zoom: 1,
      },
    ];
    const persistence: WorkspacePersistence = {
      async load() {
        return { status: "ready", workspace: primary };
      },
      async loadRecovery() {
        return { status: "missing" };
      },
      async preserveForRecovery() {},
      runExclusiveTransaction(transaction) {
        return transaction();
      },
      async save(next) {
        primary = next;
      },
      async swapWithRecovery() {
        throw new Error("swap is not used in this test");
      },
    };

    await renderApp({
      persistence,
      security: unavailableWorkspaceSecurity,
      updateStatus: () => {},
    });
    await click("canvas-bookmarks-toggle");
    await click("canvas-bookmark-rename");
    const renameInput = document.querySelector<HTMLInputElement>(
      ".canvas-bookmark-rename-input",
    );
    expect(renameInput?.value).toBe("Existing bookmark");

    await act(async () => {
      renameInput?.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }),
      );
      await Promise.resolve();
    });

    const createInput = (await find("canvas-bookmark-name")) as HTMLInputElement;
    expect(createInput.value).toBe("");
    await click("canvas-bookmark-save");

    expect(primary.view.bookmarks).toHaveLength(2);
    expect(primary.view.bookmarks?.[0].name).toBe("Existing bookmark");
    expect(primary.view.bookmarks?.[1].name).not.toBe("Existing bookmark");
  });

  it("does not optimistically apply an offsite target when config recovery is required", async () => {
    let primary = workspace(currentNodeId, "Encrypted workspace");
    const persistence: WorkspacePersistence = {
      async load() {
        return { status: "ready", workspace: primary };
      },
      async loadRecovery() {
        return { status: "missing" };
      },
      async preserveForRecovery() {},
      runExclusiveTransaction(transaction) {
        return transaction();
      },
      async save(next) {
        primary = next;
      },
      async swapWithRecovery() {
        throw new Error("swap is not used in this test");
      },
    };
    const encryptedStatus: WorkspaceSecurityStatus = {
      encrypted: true,
      locked: false,
      systemUnlockAvailable: false,
      systemUnlockEnabled: false,
      idleTimeoutMinutes: 15,
    };
    const security: WorkspaceSecurity = {
      ...unavailableWorkspaceSecurity,
      available: true,
      async inspect() {
        return encryptedStatus;
      },
      async authorizeSensitiveOperation() {
        return "one-time-authorization";
      },
    };
    const inspectTargets = vi.fn(async () => []);
    const configureS3Target = vi.fn(async () => ({
      status: "recoveryRequired" as const,
    }));
    const offsiteBackup: OffsiteBackupService = {
      ...unavailableOffsiteBackupService,
      available: true,
      inspectTargets,
      configureS3Target,
      async runDueAutomatic() {
        return [];
      },
    };

    await renderApp({
      persistence,
      security,
      updateStatus: () => {},
      offsiteBackup,
      status: encryptedStatus,
    });
    await click("settings-navigation");
    await click("settings-tab-dataSecurity");

    await setInputValue(
      (await find("offsite-s3-endpoint")) as HTMLInputElement,
      "https://example.r2.cloudflarestorage.com",
    );
    await setInputValue(
      (await find("offsite-s3-bucket")) as HTMLInputElement,
      "linked-info-backup",
    );
    await setInputValue(
      (await find("offsite-s3-access-key-id")) as HTMLInputElement,
      "access-key-id",
    );
    await setInputValue(
      (await find("offsite-s3-secret-access-key")) as HTMLInputElement,
      "secret-access-key",
    );
    await setInputValue(
      (await find("offsite-s3-session-token")) as HTMLInputElement,
      "session-token",
    );
    await click("offsite-save-target");

    const password = document.querySelector<HTMLInputElement>(
      "#workspace-security-current-password",
    );
    expect(password).not.toBeNull();
    if (password === null) {
      throw new Error("missing current-password input");
    }
    await setInputValue(password, "correct horse battery staple");
    await act(async () => {
      password.form?.dispatchEvent(
        new SubmitEvent("submit", { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
    });

    const message = await find("offsite-config-recovery-message");
    expect(message.textContent).toMatch(/paused|暂停/);
    expect(configureS3Target).toHaveBeenCalledOnce();
    expect(inspectTargets.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(
      (await find("offsite-s3-access-key-id") as HTMLInputElement).value,
    ).toBe("");
    expect(
      (await find("offsite-s3-secret-access-key") as HTMLInputElement).value,
    ).toBe("");
    expect(
      (await find("offsite-s3-session-token") as HTMLInputElement).value,
    ).toBe("");
    expect(
      document.querySelector("#workspace-security-current-password"),
    ).toBeNull();
    expect((await find("offsite-save-target") as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(document.querySelector(".offsite-target-selector")).toBeNull();
  });

  it("discards a deferred automatic result after config recovery and does not reschedule marking", async () => {
    const status = encryptedStatus();
    const targetId = "33333333-3333-4333-8333-333333333333";
    const initialTarget = offsiteTarget(targetId, "Initial target");
    const authoritativeTarget = offsiteTarget(targetId, "Authoritative target");
    const staleTarget = offsiteTarget(targetId, "Stale automatic target");
    const automatic = deferred<AutomaticBackupOutcome[]>();
    const inspectTargets = vi
      .fn<OffsiteBackupService["inspectTargets"]>()
      .mockResolvedValueOnce([initialTarget])
      .mockResolvedValueOnce([authoritativeTarget])
      .mockResolvedValue([staleTarget]);
    const markAutomaticPending = vi.fn<
      OffsiteBackupService["markAutomaticPending"]
    >(async () => ({ status: "committed", targets: [staleTarget] }));
    const runDueAutomatic = vi.fn<OffsiteBackupService["runDueAutomatic"]>(
      () => automatic.promise,
    );
    const configureS3Target = vi.fn<
      OffsiteBackupService["configureS3Target"]
    >(async () => ({ status: "recoveryRequired" }));
    const offsiteBackup: OffsiteBackupService = {
      ...unavailableOffsiteBackupService,
      available: true,
      inspectTargets,
      configureS3Target,
      markAutomaticPending,
      runDueAutomatic,
      async list() {
        return { items: [], nextCursor: null };
      },
    };

    await renderApp({
      persistence: memoryPersistence(workspace(currentNodeId, "Initial node")),
      security: encryptedSecurity(status),
      updateStatus: () => {},
      offsiteBackup,
      status,
    });
    await waitUntil(() => runDueAutomatic.mock.calls.length === 1);

    const editName = canvasHarness.editName;
    expect(editName).not.toBeNull();
    await act(async () => {
      editName?.("Changed while automatic upload is pending");
      await Promise.resolve();
    });
    await openDataSecuritySettings();
    await setInputValue(
      (await find("offsite-s3-endpoint")) as HTMLInputElement,
      "https://example.r2.cloudflarestorage.com",
    );
    await setInputValue(
      (await find("offsite-s3-bucket")) as HTMLInputElement,
      "linked-info-backup",
    );
    await setInputValue(
      (await find("offsite-s3-access-key-id")) as HTMLInputElement,
      "access-key-id",
    );
    await setInputValue(
      (await find("offsite-s3-secret-access-key")) as HTMLInputElement,
      "secret-access-key",
    );
    await click("offsite-save-target");
    await submitCurrentPassword();
    await find("offsite-config-recovery-message");

    const inspectCallsAfterRecovery = inspectTargets.mock.calls.length;
    automatic.resolve([
      {
        status: "committed",
        targetId,
        uploaded: true,
        error: null,
      },
    ]);
    await act(async () => {
      await automatic.promise;
      await Promise.resolve();
    });

    expect(inspectTargets).toHaveBeenCalledTimes(inspectCallsAfterRecovery);
    expect(markAutomaticPending).not.toHaveBeenCalled();
    expect(runDueAutomatic).toHaveBeenCalledOnce();
    expect(
      Array.from(
        document.querySelectorAll<HTMLOptionElement>(
          ".offsite-target-selector option",
        ),
      ).map((option) => option.textContent),
    ).toEqual(["Authoritative target"]);
  });

  it("keeps config recovery visible while allowing read-only refresh and restore after snapshot deletion", async ({ onTestFinished }) => {
    const startedAt = performance.now();
    const phases: Array<{ name: string; startMs: number; endMs?: number }> = [];
    async function phase<T>(name: string, operation: () => Promise<T>): Promise<T> {
      const entry = {
        name,
        startMs: Math.round(performance.now() - startedAt),
        endMs: undefined as number | undefined,
      };
      phases.push(entry);
      const result = await operation();
      entry.endMs = Math.round(performance.now() - startedAt);
      return result;
    }
    const status = encryptedStatus();
    const target = offsiteTarget(
      "44444444-4444-4444-8444-444444444444",
      "Recovery target",
    );
    const deletedSnapshot = offsiteSnapshot(
      "55555555-5555-4555-8555-555555555555",
      1_786_000_000_000,
    );
    const remainingSnapshot = offsiteSnapshot(
      "66666666-6666-4666-8666-666666666666",
      1_786_000_100_000,
    );
    const page = {
      items: [deletedSnapshot, remainingSnapshot],
      nextCursor: null,
    };
    const inspectTargets = vi.fn(async () => [target]);
    const list = vi.fn(async () => page);
    const deleteSnapshot = vi.fn<OffsiteBackupService["deleteSnapshot"]>(
      async () => ({ status: "recoveryRequired", snapshotDeleted: true }),
    );
    const download = vi.fn<OffsiteBackupService["download"]>(async () => ({
      metadata: remainingSnapshot,
      encryptedExport: "encrypted-restore-preview",
    }));
    function capture() {
      // Synthetic metadata only; freeze before unmount, even on test timeout.
      // Do not retain DOM nodes, text, passwords, target data or errors.
      return {
        phases: phases.map((entry) => ({ ...entry })),
        elapsedMs: Math.round(performance.now() - startedAt),
        calls: {
          inspect: inspectTargets.mock.calls.length,
          list: list.mock.calls.length,
          delete: deleteSnapshot.mock.calls.length,
          download: download.mock.calls.length,
        },
        mounted: container.isConnected && container.childElementCount > 0,
        entries: container.querySelectorAll(".offsite-entry-actions").length,
        recoveryBanner: container.querySelector(
          '[data-testid="offsite-config-recovery-message"]',
        ) !== null,
        restorePassword: container.querySelector("#encrypted-import-password") !== null,
      };
    }
    let report: ReturnType<typeof capture> | undefined;
    let completed = false;
    captureBeforeTeardown = () => { report = capture(); };
    onTestFinished(() => {
      console.info("recovery-readonly-phases", JSON.stringify(report));
      // Guard the actual hook ordering: the live UI must have been captured,
      // although React and its container have already been removed here.
      expect(container.isConnected).toBe(false);
      expect(report?.mounted).toBe(true);
      if (completed) {
        expect(report).toMatchObject({
          entries: 2,
          recoveryBanner: true,
          restorePassword: true,
        });
      }
    });
    const offsiteBackup: OffsiteBackupService = {
      ...unavailableOffsiteBackupService,
      available: true,
      inspectTargets,
      list,
      deleteSnapshot,
      download,
      async runDueAutomatic() {
        return [];
      },
    };

    await phase("render", () => renderApp({
      persistence: memoryPersistence(workspace(currentNodeId, "Encrypted node")),
      security: encryptedSecurity(status),
      updateStatus: () => {},
      offsiteBackup,
      status,
    }));
    await phase("settings", openDataSecuritySettings);
    await phase("initial-list", () => waitUntil(
      () => document.querySelectorAll(".offsite-entry-actions").length === 2,
    ));

    await phase("delete-request", () => clickButton(/删除快照|Delete snapshot/));
    await phase("reauthenticate", submitCurrentPassword);
    const recoveryBanner = await phase("recovery-banner", () => find("offsite-config-recovery-message"));
    const recoveryMessage = recoveryBanner.textContent;
    expect(recoveryBanner.textContent).toMatch(/deleted|删除/);
    expect(deleteSnapshot).toHaveBeenCalledOnce();
    expect(document.querySelectorAll(".offsite-entry-actions")).toHaveLength(0);
    expect(document.querySelector(".app-status-toast")).toBeNull();

    const refresh = await phase("refresh-button", () => findButton(/刷新|Refresh/));
    expect(refresh.disabled).toBe(false);
    await phase("refresh", () => clickButton(/刷新|Refresh/));
    await phase("refreshed-list", () => waitUntil(
      () => document.querySelectorAll(".offsite-entry-actions").length === 2,
    ));
    expect((await find("offsite-config-recovery-message")).textContent).toBe(
      recoveryMessage,
    );

    const restore = await phase("restore-button", () => findButton(/恢复预览|Restore preview/));
    expect(restore.disabled).toBe(false);
    await phase("restore-preview", () => clickButton(/恢复预览|Restore preview/));
    expect(download).toHaveBeenCalledOnce();
    expect(document.querySelector("#encrypted-import-password")).not.toBeNull();
    expect((await find("offsite-config-recovery-message")).textContent).toBe(
      recoveryMessage,
    );
    completed = true;
  });

  it("coordinates config recovery when the committed snapshot-delete refresh rejects", async () => {
    const status = encryptedStatus();
    const target = offsiteTarget(
      "99999999-9999-4999-8999-999999999999",
      "Refresh recovery target",
    );
    const snapshot = offsiteSnapshot(
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      1_786_000_150_000,
    );
    const inspectTargets = vi
      .fn<OffsiteBackupService["inspectTargets"]>()
      .mockResolvedValueOnce([target])
      .mockRejectedValueOnce(
        new Error("offsite_backup_config_recovery_required"),
      )
      .mockResolvedValue([target]);
    const deleteSnapshot = vi.fn<OffsiteBackupService["deleteSnapshot"]>(
      async () => ({
        status: "committed",
        snapshotDeleted: true,
        restoreDrillProofInvalidated: false,
        warning: null,
      }),
    );
    const offsiteBackup: OffsiteBackupService = {
      ...unavailableOffsiteBackupService,
      available: true,
      inspectTargets,
      async list() {
        return { items: [snapshot], nextCursor: null };
      },
      deleteSnapshot,
      async runDueAutomatic() {
        return [];
      },
    };

    await renderApp({
      persistence: memoryPersistence(workspace(currentNodeId, "Encrypted node")),
      security: encryptedSecurity(status),
      updateStatus: () => {},
      offsiteBackup,
      status,
    });
    await openDataSecuritySettings();
    await clickButton(/删除快照|Delete snapshot/);
    await submitCurrentPassword();

    const recoveryBanner = await find("offsite-config-recovery-message");
    expect(recoveryBanner.textContent).toMatch(/paused|暂停/);
    expect(deleteSnapshot).toHaveBeenCalledOnce();
    expect(inspectTargets.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(document.querySelector(".app-status-toast")).toBeNull();
  });

  it("closes the restore drill and clears its password when config recovery is required", async () => {
    const status = encryptedStatus();
    const target = offsiteTarget(
      "77777777-7777-4777-8777-777777777777",
      "Restore-drill target",
    );
    const snapshot = offsiteSnapshot(
      "88888888-8888-4888-8888-888888888888",
      1_786_000_200_000,
    );
    const testRestore = vi.fn<OffsiteBackupService["testRestore"]>(
      async () => ({
        status: "recoveryRequired",
      }),
    );
    const offsiteBackup: OffsiteBackupService = {
      ...unavailableOffsiteBackupService,
      available: true,
      async inspectTargets() {
        return [target];
      },
      async list() {
        return { items: [snapshot], nextCursor: null };
      },
      testRestore,
      async runDueAutomatic() {
        return [];
      },
    };

    await renderApp({
      persistence: memoryPersistence(workspace(currentNodeId, "Encrypted node")),
      security: encryptedSecurity(status),
      updateStatus: () => {},
      offsiteBackup,
      status,
    });
    await openDataSecuritySettings();
    await clickButton(/恢复演练|Recovery drill/);
    const password = document.querySelector<HTMLInputElement>(
      "#offsite-restore-drill-password",
    );
    expect(password).not.toBeNull();
    if (password === null) {
      throw new Error("missing restore-drill password input");
    }
    await setInputValue(password, "snapshot master password");
    await act(async () => {
      password.form?.dispatchEvent(
        new SubmitEvent("submit", { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
    });

    const recoveryBanner = await find("offsite-config-recovery-message");
    expect(recoveryBanner.textContent).toMatch(/drill|演练/);
    expect(testRestore).toHaveBeenCalledWith(
      target.id,
      snapshot.id,
      "snapshot master password",
    );
    expect(
      document.querySelector("#offsite-restore-drill-password"),
    ).toBeNull();
    expect(document.querySelector(".app-status-toast")).toBeNull();
    expect(document.body.textContent).not.toMatch(
      /恢复演练通过|Recovery drill passed/,
    );
  });
});
