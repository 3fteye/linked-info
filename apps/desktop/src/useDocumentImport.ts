import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  buildDocumentImportWorkspace,
  mergeDocumentImportCandidates,
  parseExternalDocumentImportFile,
  splitDocumentForImport,
  validateExternalDocumentImportReferences,
  validateExternalDocumentImportIsRestored,
  type DocumentImportBuildResult,
  type DocumentImportCandidate,
  type DocumentImportDraft,
  type DocumentImportLlmGateway,
  type DocumentImportPlacement,
} from "./documentImport";
import { importDocumentDraft, importTextDocument } from "./documentImportBridge";
import type { LocalLlmModelId } from "./localLlmModels";
import { sha256Text } from "./textHash";
import { normalizeNodeName, type WorkspaceSnapshot } from "./workspaceData";

interface ImportOptions {
  workspaceRef: { readonly current: WorkspaceSnapshot };
  gateway: DocumentImportLlmGateway;
  model: LocalLlmModelId;
  stopAnalysis: () => Promise<void>;
  startAnalysis: () => void;
  showCanvas: () => void;
  showNotice: (message: string) => void;
  commit: (workspace: WorkspaceSnapshot) => Promise<void>;
}

interface ImportPreview {
  base: WorkspaceSnapshot;
  draft: DocumentImportDraft;
  placement: DocumentImportPlacement;
  workspace: WorkspaceSnapshot;
}

type ImportScreen = "closed" | "dialog" | "placement" | ImportPreview;
type ImportJob = "file" | "external" | "analysis" | "commit";

function errorReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function useDocumentImport({
  workspaceRef, gateway, model, startAnalysis, stopAnalysis, showCanvas, showNotice, commit,
}: ImportOptions) {
  const { t } = useTranslation();
  const [screen, setScreen] = useState<ImportScreen>("closed");
  const [sourceName, setSourceName] = useState("");
  const [sourceText, setSourceText] = useState("");
  const [draft, setDraft] = useState<DocumentImportDraft | null>(null);
  const [placement, setPlacement] = useState<DocumentImportPlacement | null>(null);
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [job, setJob] = useState<ImportJob | null>(null);
  const activeJob = useRef<{ kind: ImportJob } | null>(null);
  const preview = typeof screen === "object" ? screen : null;

  useEffect(() => () => { activeJob.current = null; }, []);

  function reset(next: "closed" | "dialog" = "closed") {
    if (activeJob.current?.kind === "commit") return;
    const stop = activeJob.current?.kind === "analysis";
    activeJob.current = null;
    setJob(null);
    setScreen(next);
    setDraft(null);
    setPlacement(null);
    setSourceName("");
    setSourceText("");
    setProgress(null);
    setError(null);
    if (stop) void stopAnalysis();
  }

  // A cancelled picker, digest or model can still settle after a new dialog
  // opens. Only the job that owns the dialog may publish or clear its state.
  async function run(
    kind: ImportJob,
    work: (current: () => boolean) => Promise<void>,
  ) {
    if (activeJob.current !== null) return;
    const token = { kind };
    activeJob.current = token;
    const current = () => activeJob.current === token;
    setJob(kind);
    setError(null);
    try {
      await work(current);
    } catch (cause) {
      if (!current()) return;
      const reason = errorReason(cause);
      if (kind === "commit") {
        setScreen("dialog");
        setError(t("documentImport.errors.save"));
      } else if (kind === "file") {
        setError(t("documentImport.errors.file", { reason }));
      } else if (kind === "external") {
        setError(t("documentImport.errors.externalDraft", { reason }));
      } else if (reason !== "document_import_cancelled") {
        setError(
          reason === "documentImportTooLarge" || reason === "documentImportTooManyChunks"
            ? t(`documentImport.errors.${reason}`)
            : t("documentImport.errors.analysis", { reason }),
        );
      }
    } finally {
      if (current()) {
        activeJob.current = null;
        setJob(null);
        setProgress(null);
      }
    }
  }

  function chooseFile() {
    return run("file", async (current) => {
      const file = await importTextDocument();
      if (file === null || !current()) return;
      setSourceName(file.name);
      setSourceText(file.text);
    });
  }

  function chooseExternalDraft() {
    return run("external", async (current) => {
      const file = await importDocumentDraft();
      if (file === null || !current()) return;
      const external = parseExternalDocumentImportFile(file.text);
      validateExternalDocumentImportIsRestored(external);
      const sourceHash = await sha256Text(external.sourceText);
      if (!current()) return;
      const candidates = mergeDocumentImportCandidates(external.responses, workspaceRef.current);
      validateExternalDocumentImportReferences(candidates, workspaceRef.current);
      setSourceName(external.sourceName);
      setSourceText(external.sourceText);
      setDraft({
        sourceNodeId: crypto.randomUUID(),
        sourceName: external.sourceName,
        sourceText: external.sourceText,
        sourceHash,
        importedAtMs: Date.now(),
        modelId: "external",
        candidates,
      });
    });
  }

  function analyze() {
    if (!sourceText.trim()) return;
    return run("analysis", async (current) => {
      startAnalysis();
      const chunks = splitDocumentForImport(sourceText);
      const name = sourceName.trim() || t("documentImport.pastedSource");
      const responses = [];
      for (let index = 0; index < chunks.length; index += 1) {
        setProgress({ current: index + 1, total: chunks.length });
        responses.push(await gateway.extractChunk(model, {
          sourceName: name, chunkIndex: index, chunkCount: chunks.length, text: chunks[index],
        }));
        if (!current()) return;
      }
      const sourceHash = await sha256Text(sourceText);
      if (!current()) return;
      setDraft({
        sourceNodeId: crypto.randomUUID(),
        sourceName: name,
        sourceText,
        sourceHash,
        importedAtMs: Date.now(),
        modelId: model,
        candidates: mergeDocumentImportCandidates(responses, workspaceRef.current),
      });
    });
  }

  function updateCandidate(
    candidateId: string,
    patch: Partial<DocumentImportCandidate>,
  ) {
    setDraft((current) =>
      current === null
        ? null
        : {
            ...current,
            candidates: current.candidates.map((candidate) => {
              if (candidate.id !== candidateId) return candidate;
              const next = { ...candidate, ...patch };
              if (patch.name !== undefined) {
                const normalizedName = normalizeNodeName(patch.name);
                next.matchedNodeId =
                  workspaceRef.current.nodes.find(
                    (node) =>
                      node.name !== null &&
                      normalizeNodeName(node.name) === normalizedName,
                  )?.id ?? null;
              }
              return next;
            }),
          },
    );
    setError(null);
  }

  function openPreview() {
    if (draft === null || placement === null || activeJob.current !== null) return;
    try {
      const base = workspaceRef.current;
      const result = buildDocumentImportWorkspace(base, draft, placement);
      setScreen({ draft, placement, base, workspace: result.workspace });
      setError(null);
    } catch (cause) {
      setError(t("documentImport.errors.draft", { reason: errorReason(cause) }));
    }
  }

  function confirmPreview() {
    if (preview === null || activeJob.current !== null) return;
    if (workspaceRef.current !== preview.base) {
      setScreen("dialog");
      setError(t("documentImport.errors.previewChanged"));
      return;
    }
    let prepared: DocumentImportBuildResult;
    try {
      prepared = buildDocumentImportWorkspace(preview.base, preview.draft, preview.placement);
    } catch (cause) {
      setScreen("dialog");
      setError(t("documentImport.errors.outdated", { reason: errorReason(cause) }));
      return;
    }
    return run("commit", async (current) => {
      await commit(prepared.workspace);
      if (!current()) return;
      setScreen("closed");
      setDraft(null);
      setPlacement(null);
      setSourceName("");
      setSourceText("");
      showCanvas();
      showNotice(t("documentImport.success", {
        nodes: prepared.addedNodeCount,
        matched: prepared.matchedNodeCount,
        references: prepared.addedReferenceCount,
      }));
    });
  }

  return {
    open: () => reset("dialog"),
    discard: () => reset(),
    dialogOpen: screen === "dialog",
    analyzing: job === "analysis",
    choosingPlacement: screen === "placement",
    cancelPlacement: () => setScreen("dialog"),
    selectPlacement(position: DocumentImportPlacement) {
      setPlacement({
        x: Math.round(position.x / 20) * 20,
        y: Math.round(position.y / 20) * 20,
      });
      setScreen("dialog");
    },
    preview,
    confirmPreview,
    cancelPreview() {
      if (activeJob.current === null) setScreen("dialog");
    },
    dialog: {
      busy: job === "analysis",
      loadingExternalDraft: job === "external",
      loadingFile: job === "file",
      draft, error, progress, placement, sourceName, sourceText,
      onAnalyze: analyze,
      onCancel: () => reset(),
      onChooseFile: chooseFile,
      onChooseExternalDraft: chooseExternalDraft,
      onChoosePlacement() {
        if (activeJob.current !== null) return;
        setScreen("placement");
        showCanvas();
      },
      onPreview: openPreview,
      onSourceNameChange: setSourceName,
      onSourceTextChange: setSourceText,
      onUpdateCandidate: updateCandidate,
    },
  };
}
