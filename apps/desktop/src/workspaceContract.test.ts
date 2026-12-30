import { describe, expect, it } from "vitest";
import { parseWorkspaceExport, serializeWorkspaceExport } from "./workspaceBackup";
import contract from "../../../fixtures/workspace-contract.json";
import {
  currentWorkspaceStorageVersion,
  parseStoredWorkspaceText,
  serializeStoredWorkspace,
} from "./workspaceStore";

describe("shared workspace contract", () => {
  for (const fixture of contract.cases) {
    it(fixture.name, () => {
      const parsed = parseStoredWorkspaceText(JSON.stringify(fixture.storage));
      expect(parsed.status === "ready").toBe(fixture.valid);
      const { version, ...workspace } = fixture.storage;
      const imported = parseWorkspaceExport(JSON.stringify({
        format: "linked-info-workspace",
        version,
        exportedAt: "2026-01-01T00:00:00.000Z",
        workspace,
      }));
      expect(imported.ok).toBe(fixture.valid);
      if (parsed.status === "ready") {
        const normalized = JSON.parse(
          serializeStoredWorkspace(parsed.workspace),
        ) as { version: number; view: { timeline: unknown } };
        expect(imported).toMatchObject({ ok: true, workspace: parsed.workspace });
        const portable = JSON.parse(serializeWorkspaceExport(parsed.workspace));
        expect({ version: portable.version, ...portable.workspace }).toEqual(normalized);
        expect(normalized.version).toBe(currentWorkspaceStorageVersion);
        expect(normalized.view).toHaveProperty("timeline");
        if (fixture.storage.version < 6) {
          expect(parsed.workspace.view.timeline).toBeNull();
          expect(normalized.view.timeline).toBeNull();
        }
      }
    });
  }
});
