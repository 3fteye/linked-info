import {
  migrateWorkspaceSnapshotV1,
  migrateWorkspaceSnapshotV2,
  migrateWorkspaceSnapshotV3,
  migrateWorkspaceSnapshotV4,
  migrateWorkspaceSnapshotV5,
  parseWorkspaceSnapshot,
  parseWorkspaceSnapshotV6,
  type WorkspaceSnapshot,
} from "./workspaceData";

export const currentWorkspaceStorageVersion = 6;

// Both envelopes use the same strict snapshot schema. Only the in-memory
// representation is allowed to omit empty view fields.
const readers = {
  1: migrateWorkspaceSnapshotV1,
  2: migrateWorkspaceSnapshotV2,
  3: migrateWorkspaceSnapshotV3,
  4: migrateWorkspaceSnapshotV4,
  5: migrateWorkspaceSnapshotV5,
  [currentWorkspaceStorageVersion]: parseWorkspaceSnapshotV6,
};

export function isWorkspaceVersion(value: unknown): value is keyof typeof readers {
  return typeof value === "number" && Object.prototype.hasOwnProperty.call(readers, value);
}

export function readWorkspaceDocument(
  version: keyof typeof readers,
  value: unknown,
): WorkspaceSnapshot | null {
  return readers[version](value);
}

export function workspaceDocumentForWrite(workspace: WorkspaceSnapshot) {
  const validated = parseWorkspaceSnapshot(workspace);
  if (validated === null) return null;
  return {
    ...validated,
    view: {
      ...validated.view,
      bookmarks: validated.view.bookmarks ?? [],
      timeline: validated.view.timeline ?? null,
    },
  };
}
