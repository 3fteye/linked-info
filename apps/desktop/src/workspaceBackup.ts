import type { WorkspaceSnapshot } from "./workspaceData";
import {
  currentWorkspaceStorageVersion,
  isWorkspaceVersion,
  readWorkspaceDocument,
  workspaceDocumentForWrite,
} from "./workspaceDocument";

const exportFormat = "linked-info-workspace";

export type WorkspaceImportFailure =
  | "invalidJson"
  | "invalidFormat"
  | "unsupportedVersion"
  | "invalidWorkspace";

export type WorkspaceImportResult =
  | {
      ok: true;
      exportedAt: string;
      workspace: WorkspaceSnapshot;
    }
  | {
      ok: false;
      reason: WorkspaceImportFailure;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function serializeWorkspaceExport(workspace: WorkspaceSnapshot): string {
  const validated = workspaceDocumentForWrite(workspace);
  if (validated === null) {
    throw new Error("refusing to export an invalid workspace snapshot");
  }

  return JSON.stringify(
    {
      format: exportFormat,
      version: currentWorkspaceStorageVersion,
      exportedAt: new Date().toISOString(),
      workspace: validated,
    },
    null,
    2,
  );
}

export function parseWorkspaceExport(text: string): WorkspaceImportResult {
  let document: unknown;
  try {
    document = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, reason: "invalidJson" };
  }

  if (!isRecord(document) || document.format !== exportFormat) {
    return { ok: false, reason: "invalidFormat" };
  }
  if (!isWorkspaceVersion(document.version)) {
    return { ok: false, reason: "unsupportedVersion" };
  }
  if (
    typeof document.exportedAt !== "string" ||
    Number.isNaN(Date.parse(document.exportedAt))
  ) {
    return { ok: false, reason: "invalidFormat" };
  }
  const workspace = readWorkspaceDocument(document.version, document.workspace);
  if (workspace === null) {
    return { ok: false, reason: "invalidWorkspace" };
  }
  return { ok: true, exportedAt: document.exportedAt, workspace };
}
