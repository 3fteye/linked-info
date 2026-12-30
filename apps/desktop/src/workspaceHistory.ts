import { jsonValuesEqual } from "./workspaceComparison";
import type {
  InformationNode,
  NodeReference,
  WorkspaceSnapshot,
  WorkspaceViewMetadata,
} from "./workspaceData";

export interface WorkspaceHistoryViewMetadata
  extends Omit<WorkspaceViewMetadata, "activeCanvasId"> {}

export interface WorkspaceHistoryState {
  nodes: InformationNode[];
  references: NodeReference[];
  view: WorkspaceHistoryViewMetadata;
}

export interface WorkspaceHistoryEntry {
  before: WorkspaceHistoryState;
  after: WorkspaceHistoryState;
}

export type HistoryDirection = "undo" | "redo";

export interface WorkspaceHistoryTimeline {
  // A replacement lives in the recovery slot, outside the in-memory stack.
  replacement: HistoryDirection | null;
  undo: WorkspaceHistoryEntry[];
  redo: WorkspaceHistoryEntry[];
}

export interface WorkspaceHistoryStep {
  state: WorkspaceHistoryState;
  timeline: WorkspaceHistoryTimeline;
}

export function emptyWorkspaceHistoryTimeline(
  replacement: HistoryDirection | null = null,
): WorkspaceHistoryTimeline {
  return { undo: [], redo: [], replacement };
}

export function canSwapWorkspaceHistory(
  timeline: WorkspaceHistoryTimeline,
  direction: HistoryDirection,
): boolean {
  return timeline.replacement === direction && timeline[direction].length === 0;
}

export function workspaceHistoryAvailability(timeline: WorkspaceHistoryTimeline) {
  return {
    canUndo: timeline.undo.length > 0 || timeline.replacement === "undo",
    canRedo: timeline.redo.length > 0 || timeline.replacement === "redo",
  };
}

export function captureWorkspaceHistory(
  workspace: WorkspaceSnapshot,
): WorkspaceHistoryState {
  return {
    nodes: workspace.nodes,
    references: workspace.references,
    view: {
      canvases: workspace.view.canvases,
      contentProcessorByNodeId: workspace.view.contentProcessorByNodeId,
      extensionMetadata: workspace.view.extensionMetadata,
      bookmarks: workspace.view.bookmarks ?? [],
      timeline: workspace.view.timeline ?? null,
    },
  };
}

export function workspaceHistoryStatesEqual(
  left: WorkspaceHistoryState,
  right: WorkspaceHistoryState,
): boolean {
  const withoutViewports = (state: WorkspaceHistoryState) => ({
    ...state,
    view: {
      ...state.view,
      bookmarks: state.view.bookmarks ?? [],
      timeline: state.view.timeline ?? null,
      canvases: state.view.canvases.map(({ viewport: _viewport, ...canvas }) =>
        canvas,
      ),
    },
  });
  return jsonValuesEqual(withoutViewports(left), withoutViewports(right));
}

export function appendWorkspaceHistory(
  timeline: WorkspaceHistoryTimeline,
  before: WorkspaceHistoryState,
  after: WorkspaceHistoryState,
  limit: number,
): WorkspaceHistoryTimeline {
  if (workspaceHistoryStatesEqual(before, after)) {
    return timeline;
  }
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new Error("Workspace history limit must be a positive integer.");
  }

  return {
    replacement: timeline.replacement === "redo" ? null : timeline.replacement,
    undo: [...timeline.undo, { before, after }].slice(-limit),
    redo: [],
  };
}

export function stepWorkspaceHistoryBackward(
  timeline: WorkspaceHistoryTimeline,
): WorkspaceHistoryStep | null {
  const entry = timeline.undo[timeline.undo.length - 1];
  if (entry === undefined) {
    return null;
  }
  return {
    state: entry.before,
    timeline: {
      replacement: timeline.replacement,
      undo: timeline.undo.slice(0, -1),
      redo: [...timeline.redo, entry],
    },
  };
}

export function stepWorkspaceHistoryForward(
  timeline: WorkspaceHistoryTimeline,
): WorkspaceHistoryStep | null {
  const entry = timeline.redo[timeline.redo.length - 1];
  if (entry === undefined) {
    return null;
  }
  return {
    state: entry.after,
    timeline: {
      replacement: timeline.replacement,
      undo: [...timeline.undo, entry],
      redo: timeline.redo.slice(0, -1),
    },
  };
}

export function restoreWorkspaceHistory(
  state: WorkspaceHistoryState,
  currentView: WorkspaceViewMetadata,
): WorkspaceSnapshot {
  const currentCanvasById = new Map(
    currentView.canvases.map((canvas) => [canvas.id, canvas]),
  );
  const canvases = state.view.canvases.map((canvas) => {
    const currentCanvas = currentCanvasById.get(canvas.id);
    return {
      ...canvas,
      viewport:
        currentCanvas === undefined ? canvas.viewport : currentCanvas.viewport,
    };
  });
  const fallbackCanvas = canvases[0];
  if (fallbackCanvas === undefined) {
    throw new Error("Workspace history must contain at least one canvas.");
  }
  const activeCanvasId = canvases.some(
    (canvas) => canvas.id === currentView.activeCanvasId,
  )
    ? currentView.activeCanvasId
    : fallbackCanvas.id;

  return {
    nodes: state.nodes,
    references: state.references,
    view: {
      activeCanvasId,
      canvases,
      contentProcessorByNodeId: state.view.contentProcessorByNodeId,
      extensionMetadata: state.view.extensionMetadata,
      bookmarks: state.view.bookmarks ?? currentView.bookmarks ?? [],
      timeline: state.view.timeline ?? null,
    },
  };
}
