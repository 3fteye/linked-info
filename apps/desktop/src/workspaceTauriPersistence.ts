import {
  parseStoredWorkspaceText,
  serializeStoredWorkspace,
  type WorkspaceLoadResult,
  type WorkspacePersistence,
  type WorkspaceStorageSlot,
  type WorkspaceSwapResult,
} from "./workspaceStore";

export interface WorkspaceFileBridge {
  /** Capture authorization when a write is queued, never when it later runs. */
  captureWrite?(): WorkspaceFileBridge["write"];
  captureSwap?(): WorkspaceFileBridge["swap"];
  read(slot: WorkspaceStorageSlot): Promise<string | null>;
  swap(): Promise<WorkspaceFileSwapResult>;
  write(slot: WorkspaceStorageSlot, contents: string): Promise<void>;
}

export type WorkspaceFileSwapResult =
  | { status: "committed"; contents: string }
  | { status: "committedLocked" }
  | { status: "recoveryRequired" };

export interface LegacyWorkspaceSource {
  load(slot: WorkspaceStorageSlot): WorkspaceLoadResult;
  remove(slot: WorkspaceStorageSlot): void;
}

export interface ManagedWorkspacePersistence extends WorkspacePersistence {
  dispose(): void;
}

function hasDurableResult(result: unknown): boolean {
  if (typeof result !== "object" || result === null || !("status" in result)) {
    return false;
  }
  return result.status === "committed" ||
    result.status === "committedLocked" ||
    result.status === "recoveryRequired";
}

export function createTauriWorkspacePersistence(
  bridge: WorkspaceFileBridge,
  legacy: LegacyWorkspaceSource,
): ManagedWorkspacePersistence {
  let writeTail: Promise<void> = Promise.resolve();
  let writeGeneration = 0;
  let phase: "idle" | "swap" | "exclusive" | "reloadRequired" = "idle";
  let disposed = false;

  function assertActive() {
    if (disposed) {
      throw new Error("workspace_session_disposed");
    }
  }

  // Reserve both slots synchronously, before awaiting outstanding saves.
  // Only an authoritative primary read can release a committed quarantine.
  function assertTransactionAvailable() {
    assertActive();
    if (phase === "reloadRequired") {
      throw new Error("workspace_persistence_reload_required");
    }
    if (phase !== "idle") {
      throw new Error("workspace_persistence_transaction_in_progress");
    }
  }

  function assertReadable() {
    assertActive();
    if (phase === "exclusive" || phase === "swap") {
      throw new Error("workspace_persistence_transaction_in_progress");
    }
  }

  function enqueueWrite(
    slot: WorkspaceStorageSlot,
    contents: string,
  ): Promise<void> {
    assertActive();
    if (phase === "exclusive" || phase === "reloadRequired") {
      return Promise.reject(new Error("workspace_persistence_reload_required"));
    }
    const generation = writeGeneration;
    const writeCaptured = bridge.captureWrite?.() ?? bridge.write.bind(bridge);
    const write = writeTail
      .catch(() => undefined)
      .then(() => {
        assertActive();
        if (phase === "reloadRequired") {
          throw new Error("workspace_persistence_reload_required");
        }
        if (generation !== writeGeneration) {
          throw new Error("workspace_persistence_stale_operation");
        }
        return writeCaptured(slot, contents);
      })
      .then(() => {
        assertActive();
        if (generation !== writeGeneration) {
          throw new Error("workspace_persistence_stale_operation");
        }
      });
    writeTail = write;
    return write;
  }

  async function loadSlot(slot: WorkspaceStorageSlot): Promise<WorkspaceLoadResult> {
    assertReadable();
    const generation = writeGeneration;
    const contents = await bridge.read(slot);
    assertReadable();
    if (generation !== writeGeneration) {
      throw new Error("workspace_persistence_stale_operation");
    }
    if (contents !== null) {
      const loaded = parseStoredWorkspaceText(contents);
      if (slot === "primary" && loaded.status === "ready" && phase === "reloadRequired") {
        // A successful Rust primary read first completes any pending recovery
        // transaction. A remounted App can persist again only after that
        // authoritative read has succeeded.
        writeGeneration += 1;
        phase = "idle";
      }
      return loaded;
    }

    const legacyWorkspace = legacy.load(slot);
    if (legacyWorkspace.status === "ready") {
      await enqueueWrite(slot, serializeStoredWorkspace(legacyWorkspace.workspace));
      assertActive();
      legacy.remove(slot);
    }
    return legacyWorkspace;
  }

  async function saveSlot(
    slot: WorkspaceStorageSlot,
    workspace: Parameters<WorkspacePersistence["save"]>[0],
  ): Promise<void> {
    await enqueueWrite(slot, serializeStoredWorkspace(workspace));
    assertActive();
    legacy.remove(slot);
  }

  async function swapWithRecovery(): Promise<WorkspaceSwapResult> {
    assertTransactionAvailable();
    const swapCaptured = bridge.captureSwap?.() ?? bridge.swap.bind(bridge);
    phase = "swap";
    // Join the queue before yielding. Later saves stay behind this swap and
    // remain valid only if the native operation rejects before committing.
    const swap = writeTail.catch(() => undefined).then(async (): Promise<WorkspaceSwapResult> => {
      assertActive();
      const result = await swapCaptured();
      writeGeneration += 1;
      phase = "reloadRequired";
      if (disposed || result.status !== "committed") {
        return { status: "reloadRequired" };
      }
      try {
        const parsed = parseStoredWorkspaceText(result.contents);
        if (parsed.status !== "ready") {
          return { status: "reloadRequired" };
        }
        legacy.remove("primary");
        legacy.remove("recovery");
        phase = "idle";
        return { status: "committed", workspace: parsed.workspace };
      } catch {
        // The native swap has already committed. A local conversion or cleanup
        // failure must not re-enable writes from the pre-swap document.
        return { status: "reloadRequired" };
      }
    });
    writeTail = swap.then(
      () => undefined,
      () => {
        if (phase === "swap") phase = "idle";
      },
    );
    return swap;
  }

  return {
    dispose() {
      disposed = true;
      writeGeneration += 1;
    },
    load() {
      return loadSlot("primary");
    },
    loadRecovery() {
      return loadSlot("recovery");
    },
    preserveForRecovery(workspace) {
      return saveSlot("recovery", workspace);
    },
    async runExclusiveTransaction(transaction) {
      assertTransactionAvailable();
      phase = "exclusive";
      try {
        await writeTail.catch(() => undefined);
        assertActive();
        writeGeneration += 1;
        const result = await transaction();
        // A completed durable transaction is not a pre-commit rejection just
        // because its owner unmounted while the response was in flight.
        if (!hasDurableResult(result)) {
          assertActive();
        }
        phase = "reloadRequired";
        return result;
      } catch (error) {
        // The transaction contract only rejects before its durable commit
        // point. A structured committed/recovery-required result keeps the
        // quarantine active until an authoritative Rust read succeeds.
        writeGeneration += 1;
        phase = "idle";
        throw error;
      }
    },
    save(workspace) {
      return saveSlot("primary", workspace);
    },
    swapWithRecovery,
  };
}
