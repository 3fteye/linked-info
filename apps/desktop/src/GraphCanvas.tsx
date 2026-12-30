import type { ReferenceChange, WorkspaceDirectory } from "./workspaceDirectory";
import CanvasControls, { useCanvasControlLabels } from "./CanvasControls";
import { CanvasIllustration } from "./CanvasIllustration";
import {
  Background,
  BackgroundVariant,
  getViewportForBounds,
  Handle,
  MiniMap,
  NodeResizer,
  Panel,
  Position,
  ReactFlow,
  ViewportPortal,
  type Connection,
  type Edge,
  type FinalConnectionState,
  type Node,
  type NodeChange,
  type NodeMouseHandler,
  type NodeProps,
  type ReactFlowInstance,
  type Viewport,
  useNodesState,
  useKeyPress,
} from "@xyflow/react";
import {
  Copy,
  Crosshair,
  Filter,
  GripVertical,
  Keyboard,
  Library,
  LayoutGrid,
  Link2,
  Maximize2,
  PanelRightOpen,
  Pencil,
  Plus,
  Redo2,
  RotateCcw,
  Search,
  Scissors,
  Sparkles,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type {
  CanvasViewport,
  ExtensionMetadataPayload,
  InformationNode,
  NodeLayout,
  NodeReference,
  WorkspaceExtensionMetadata,
} from "./workspaceStore";
import {
  moveNodeLayoutToFront,
  maximumManualNodeDimension,
  minimumManualNodeHeight,
  minimumManualNodeWidth,
  normalizeNodeName,
  updateNodeLayoutDimensions,
  updateNodeLayoutSizeOverrides,
  updateNodeLayoutPositions,
} from "./workspaceStore";
import {
  avoidCanvasNodeOverlaps,
  type CanvasRectangle,
} from "./canvasOverlap";
import type {
  SmartArrangementMode,
  SmartArrangementSizeMode,
} from "./canvasAutoLayout";
import {
  referenceSearchCommand,
  shouldCreateMissingReferenceTarget,
} from "./referenceSearch";
import {
  NodeContentHost,
  contentContainsSensitive,
  contentProcessorExtensionId,
  contentProcessorUsesCodePresentation,
  type ContentEnhancementLabels,
  type ManagedExtensionActionInvoker,
} from "./contentProcessor";
import type {
  BuiltInExtensionActionHostResult,
  BuiltInExtensionMetadataInput,
} from "./builtinExtensionHost";
import { codePreviewLanguageFromProcessorId } from "./codePreviewLanguages";
import {
  canvasContentPreview,
  canvasExpandedCodeContentPreview,
  compactNodeContent,
  nodeDisplayLabel,
} from "./nodePreview";
import { CodePreviewSensitivityCache } from "./codePreviewSensitivity";
import type { CopySecret, PrepareNextCopy, TotpCopy } from "./secretClipboard";
import { TotpSecondClockProvider } from "./totpContent";
import type { CanvasOperationItem } from "./canvasOperations";
import type { CanvasPlacementClipboardMode } from "./canvasTransfer";
import type { AppearanceTheme } from "./appearancePreferences";
import {
  CONTENT_MARKER_NOTE_MAX_LENGTH,
  contentMarkerRegistry,
  type ContentMarkerSelection,
} from "./contentMarker";
import { buildCanvasReferencePresentation } from "./canvasReferencePresentation";
import {
  buildBatchedReferencePaths,
  buildReferenceCurves,
  findReferenceCurveAtPoint,
  partitionReferencesByMovingNodes,
  referenceCurveId,
  type ReferenceCurve,
} from "./batchedReferenceLayer";
import {
  canvasSelectionAutoPanDelta,
  canvasSelectionRectangle,
  nodesIntersectingCanvasSelection,
  selectedCanvasNodeBoundary,
  type CanvasSelectionPoint,
  type CanvasSelectionRectangle,
} from "./canvasSelection";
import {
  nodeEditorDraft,
  shouldCommitNodeEditor,
  updateNodeEditorContent,
  updateNodeEditorName,
} from "./nodeEditorState";
import "@xyflow/react/dist/style.css";

interface InformationNodeData extends Record<string, unknown> {
  name: string | null;
  content: string | null;
  directIncomingNodeIds?: ReadonlySet<string>;
  directOutgoingNodeIds?: ReadonlySet<string>;
  contentProcessorId: string | null;
  codeSourceContainsSensitive: boolean;
  contentProcessorLabel: string;
  contentProcessorOptions: readonly ContentProcessorOption[];
  contentMarkerOptions: readonly ContentMarkerOption[];
  contentFullyRendered: boolean;
  contentTruncated: boolean;
  editMarkerLabel: (markerLabel: string) => string;
  markSelectionLabel: string;
  markerNoteLabel: string;
  markerNotePlaceholder: string;
  markerPayloadInvalidLabel: (markerLabel: string) => string;
  markerSelectionConflictLabel: string;
  manualHeight: boolean;
  manualSize: boolean;
  manualWidth: boolean;
  removeMarkerLabel: string;
  saveMarkerNoteLabel: string;
  fitNodeContentLabel: string;
  unsupportedContentProcessorLabel: (processorId: string) => string;
  contentLabel: string;
  contentPlaceholder: string;
  enhancementLabels: ContentEnhancementLabels;
  extensionBaseRevision: number;
  extensionMetadata: BuiltInExtensionMetadataInput | null;
  editing: boolean;
  interactive: boolean;
  nameConflict: boolean;
  nameConflictLabel: string;
  nameLabel: string;
  namePlaceholder: string;
  incomingReferenceCount: number;
  incomingReferencesLabel: string;
  referencedTargets: Array<{ filterActive: boolean; id: string; label: string }>;
  collapsedIncomingReferenceLabel: string | null;
  referencesLabel: string;
  allTargetsLabel: string | null;
  unnamedLabel: string;
  filterActive: boolean;
  filterByNodeLabel: string;
  removeNodeFilterLabel: string;
  removeReferenceLabel: (name: string) => string;
  referenceRemovalBlocked: boolean;
  sourceLabel: string;
  targetLabel: string;
  onCommit: (nodeId: string) => void;
  onBrowseIncomingReferences: (
    nodeId: string,
    anchor: { bottom: number; left: number; top: number },
  ) => void;
  onContentChange: (nodeId: string, content: string) => void;
  onContentProcessorChange: (nodeId: string, processorId: string) => void;
  onExtensionMetadataChange: (
    nodeId: string,
    extensionId: string,
    schemaVersion: number,
    nodeMetadata: ExtensionMetadataPayload | null,
    workspaceMetadata: ExtensionMetadataPayload | null,
  ) => void;
  onExtensionProposal: (
    nodeId: string,
    result: BuiltInExtensionActionHostResult,
  ) => void;
  onManagedExtensionAction: ManagedExtensionActionInvoker;
  onEditorCommitBlockedChange: (nodeId: string, blocked: boolean) => void;
  onRemoveReference: (sourceNodeId: string, targetNodeId: string) => void;
  onCopyCodeSource: ((containsSensitive: boolean) => Promise<void>) | null;
  onCopyDerivedSecret: CopySecret | null;
  copyTitleLabel: string;
  inspectLabel: string;
  onInspect: (nodeId: string) => void;
  onCopyTitle: (title: string) => Promise<void>;
  onNameChange: (nodeId: string, name: string) => boolean;
  onFitNodeContent: (nodeId: string) => void;
  onResizeEnd: (
    nodeId: string,
    dimensions: { height: number; width: number; x: number; y: number },
  ) => void;
  onResizeStart: (nodeId: string) => void;
  onToggleReferenceFilter: (nodeId: string) => void;
}

interface ContentProcessorOption {
  id: string;
  label: string;
}

interface ContentMarkerOption {
  id: string;
  invalidPayloadLabel: string | null;
  label: string;
}

function contentMarkerAttributesWithNote(
  attributes: Readonly<Record<string, string>>,
  rawNote: string,
): Record<string, string> {
  const next = { ...attributes };
  const note = rawNote.trim();
  if (note.length === 0) {
    delete next.note;
  } else {
    next.note = note;
  }
  return next;
}

type InformationFlowNode = Node<InformationNodeData, "information">;

interface CanvasSelectionGesture {
  animationFrameId: number | null;
  autoPanDirection: string | null;
  autoPanStartedAt: number | null;
  currentClient: CanvasSelectionPoint;
  moved: boolean;
  pointerId: number;
  startClient: CanvasSelectionPoint;
  startFlow: CanvasSelectionPoint;
}

interface GraphLabels {
  addToCanvas: string;
  analyzingNode: string;
  canvasMemberships: string;
  cancel: string;
  confirmDeleteNode: (count: number) => string;
  createNode: string;
  deleteNode: string;
  deleteNodeBody: (names: string[]) => string;
  deleteNodeTitle: (count: number) => string;
  content: string;
  contentPlaceholder: string;
  contentProcessor: string;
  enhancementLabels: ContentEnhancementLabels;
  unsupportedContentProcessor: (processorId: string) => string;
  copySecret: string;
  copyNodes: string;
  copyCodeFailed: string;
  copyCodeSuccess: string;
  copyTitle: string;
  copyTitleSuccess: string;
  copyTitleFailed: string;
  copySecretFailed: string;
  copySecretSuccess: string;
  editMarker: (markerLabel: string) => string;
  markSelection: string;
  markerNote: string;
  markerNotePlaceholder: string;
  markerPayloadInvalid: (markerLabel: string) => string;
  markerSelectionConflict: string;
  removeMarker: string;
  saveMarkerNote: string;
  editNode: string;
  cutNodes: string;
  empty: string;
  emptyHint: string;
  inspect: string;
  selectionCount: (count: number) => string;
  arrangeSelection: string;
  moveSelection: string;
  addExisting: string;
  firstNode: string;
  noMatches: string;
  moveToCanvas: string;
  pasteNodes: string;
  filterByNode: string;
  fitNodeContent: string;
  arrangeNodes: (count: number) => string;
  arrangementApply: string;
  arrangementDescription: (count: number) => string;
  arrangementFailed: string;
  arrangementMode: string;
  arrangementModes: Record<SmartArrangementMode, string>;
  arrangementSize: string;
  arrangementSizes: Record<SmartArrangementSizeMode, string>;
  arrangementTitle: string;
  incomingReferenceBrowserFilter: string;
  incomingReferenceBrowserNoMatches: string;
  incomingReferenceBrowserSearch: string;
  incomingReferenceBrowserShowing: (count: number, total: number) => string;
  incomingReferenceBrowserTitle: string;
  incomingReferenceFocus: (name: string) => string;
  incomingReferences: (count: number) => string;
  allTargets: (count: number) => string;
  name: string;
  nameConflict: string;
  namePlaceholder: string;
  noContent: string;
  references: string;
  collapsedIncomingReferences: (count: number) => string;
  referenceSearchEmpty: string;
  referenceSearchCreate: (name: string) => string;
  referenceSearchCreateHint: string;
  referenceSearchHint: string;
  referenceSearchLabel: string;
  referenceSearchPlaceholder: string;
  redo: string;
  resetNodeSize: string;
  removeNodeFilter: string;
  removeReference: (name: string) => string;
  sourceHandle: string;
  smartReference: string;
  smartReferenceMultiple: (count: number) => string;
  shortcuts: {
    items: readonly CanvasOperationItem[];
    open: string;
    title: string;
  };
  targetHandle: string;
  undo: string;
  unnamed: string;
}

interface GraphCanvasProps {
  analyzingNodeId: string | null;
  appearanceTheme: AppearanceTheme;
  autoAvoidOverlaps: boolean;
  nodes: InformationNode[];
  layout: NodeLayout[];
  references: NodeReference[];
  contentProcessorByNodeId: Readonly<Record<string, string>>;
  extensionMetadata: Readonly<Record<string, WorkspaceExtensionMetadata>>;
  extensionBaseRevision?: number;
  contentProcessorOptions: readonly ContentProcessorOption[];
  contentMarkerOptions: readonly ContentMarkerOption[];
  viewport: CanvasViewport | null;
  editingNodeId: string | null;
  editorCommitBlockedNodeId: string | null;
  onEditorCommitBlockedChange: (nodeId: string | null) => void;
  canRedo: boolean;
  canPasteNodes: boolean;
  canUndo: boolean;
  historyBlocked: boolean;
  nodeFiltersActive: boolean;
  nameConflictNodeIds: Set<string>;
  referenceFilterNodeIds: string[];
  filteredNodeIds: ReadonlySet<string>;
  unmatchedNodeOpacity: number;
  labels: GraphLabels;
  focusRequest: { nodeIds: string[]; token: number } | null;
  pointSelection?: {
    cancelLabel: string;
    instruction: string;
    onCancel: () => void;
    onSelect: (position: { x: number; y: number }) => void;
  } | null;
  onOpenLibrary: () => void;
  onAnalyzeNodes: (nodeIds: string[]) => void;
  onInspect: (nodeId: string) => void;
  onBrowseNodeCanvases: (nodeId: string) => void;
  onCreateNode: (position: { x: number; y: number }) => void;
  onCreateReferencedNode: (
    sourceNodeId: string,
    name: string,
    position: { x: number; y: number },
  ) => string | null;
  onCopySecret: CopySecret | null;
  onPrepareNextTotpCopy?: PrepareNextCopy;
  onCaptureNodes: (
    nodeIds: string[],
    mode: CanvasPlacementClipboardMode,
  ) => void;
  onClearNodeFilters: () => void;
  onDeleteNodes: (nodeIds: string[]) => void;
  onEditNode: (nodeId: string) => void;
  onLayoutChange: (layout: NodeLayout[], viewport?: CanvasViewport) => void;
  onPasteNodes: (position: { x: number; y: number }) => void;
  onNodeCommit: (nodeId: string) => void;
  onNodeContentChange: (nodeId: string, content: string) => void;
  onNodeContentProcessorChange: (nodeId: string, processorId: string) => void;
  onNodeExtensionMetadataChange: (
    nodeId: string,
    extensionId: string,
    schemaVersion: number,
    nodeMetadata: ExtensionMetadataPayload | null,
    workspaceMetadata: ExtensionMetadataPayload | null,
  ) => void;
  onNodeExtensionProposal?: (
    nodeId: string,
    result: BuiltInExtensionActionHostResult,
  ) => void;
  onManagedExtensionAction: ManagedExtensionActionInvoker;
  onNodeBringToFront: (nodeId: string) => void;
  onNodeNameChange: (nodeId: string, name: string) => boolean;
  directory: WorkspaceDirectory;
  onBrowseRelated: (nodeId: string) => void;
  onReferenceChange: (change: ReferenceChange) => void;
  onRedo: () => void;
  onRequestCanvasTransfer: (
    nodeIds: string[],
    mode: CanvasPlacementClipboardMode,
    viewportSize: { height: number; width: number },
  ) => void;
  onToggleReferenceFilter: (nodeId: string) => void;
  onUndo: () => void;
  onViewportChange: (viewport: CanvasViewport) => void;
}

type ContextMenuState =
  | {
      kind: "pane";
      left: number;
      top: number;
      position: { x: number; y: number };
    }
  | {
      kind: "node";
      left: number;
      top: number;
      nodeId: string;
      nodeIds: string[];
    };

interface SmartArrangementState {
  busy: boolean;
  error: string | null;
  mode: SmartArrangementMode;
  nodeIds: string[];
  sizeMode: SmartArrangementSizeMode;
}

interface IncomingReferenceBrowserState {
  left: number;
  query: string;
  targetNodeId: string;
  top: number;
}

interface ReferenceSearchState {
  activeIndex: number;
  dropPosition: { x: number; y: number };
  left: number;
  query: string;
  selectedTargetNodeIds: string[];
  sourceNodeId: string;
  top: number;
}

export function InformationNodeCard({
  width,
  height,
  id,
  data,
  selected,
}: NodeProps<InformationFlowNode>) {
  const nodeRef = useRef<HTMLElement>(null);
  const nodeBodyRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const contentInputRef = useRef<HTMLTextAreaElement>(null);
  const contentMarkerNoteInputRef = useRef<HTMLInputElement>(null);
  const contentKeyboardSelectionRef = useRef(false);
  const referenceFilterClickTimerRef = useRef<number | null>(null);
  const processorSelectRef = useRef<HTMLSelectElement>(null);
  const processorFocusTransferRef = useRef(false);
  const [draft, setDraft] = useState(() => nodeEditorDraft(data.name, data.content));
  const [contentSelection, setContentSelection] =
    useState<ContentMarkerSelection | null>(null);
  const [contentMarkerNote, setContentMarkerNote] = useState("");
  const [contentMarkerError, setContentMarkerError] = useState<string | null>(null);
  const [bodyOverflowing, setBodyOverflowing] = useState(false);
  const [resizing, setResizing] = useState(false);
  const wasEditingRef = useRef(data.editing);

  const handleReferenceFilterClick = (
    event: ReactMouseEvent<HTMLButtonElement>,
    nodeId: string,
  ) => {
    event.stopPropagation();
    if (referenceFilterClickTimerRef.current !== null) {
      window.clearTimeout(referenceFilterClickTimerRef.current);
    }
    referenceFilterClickTimerRef.current = window.setTimeout(() => {
      referenceFilterClickTimerRef.current = null;
      data.onToggleReferenceFilter(nodeId);
    }, 260);
  };

  const handleReferenceFilterDoubleClick = (
    event: ReactMouseEvent<HTMLButtonElement>,
    nodeId: string,
    active: boolean,
  ) => {
    event.stopPropagation();
    if (referenceFilterClickTimerRef.current !== null) {
      window.clearTimeout(referenceFilterClickTimerRef.current);
      referenceFilterClickTimerRef.current = null;
    }
    if (active) {
      data.onToggleReferenceFilter(nodeId);
    }
  };

  useEffect(
    () => () => {
      if (referenceFilterClickTimerRef.current !== null) {
        window.clearTimeout(referenceFilterClickTimerRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    const blocked =
      data.editing && (data.nameConflict || draft.nameConflict);
    data.onEditorCommitBlockedChange(id, blocked);
    return () => {
      if (blocked) {
        data.onEditorCommitBlockedChange(id, false);
      }
    };
  }, [
    data.editing,
    data.nameConflict,
    data.onEditorCommitBlockedChange,
    draft.nameConflict,
    id,
  ]);

  useEffect(() => {
    if (data.editing) {
      return;
    }

    setDraft(nodeEditorDraft(data.name, data.content));
    setContentSelection(null);
    setContentMarkerNote("");
    setContentMarkerError(null);
  }, [data.content, data.editing, data.name]);

  useLayoutEffect(() => {
    if (data.editing && !wasEditingRef.current) {
      setDraft(nodeEditorDraft(data.name, data.content));
    }
    wasEditingRef.current = data.editing;
  }, [data.content, data.editing, data.name]);

  // React Flow hides a newly mounted node until its first measurement.
  // Re-sizing an editor must not move focus back from its text area.
  const measured = Boolean(width && height);
  useLayoutEffect(() => {
    if (data.editing && measured && !nodeRef.current?.contains(document.activeElement)) {
      nameInputRef.current?.focus({ preventScroll: true });
    }
  }, [data.editing, measured]);

  useLayoutEffect(() => {
    const body = nodeBodyRef.current;
    if (body === null) {
      return;
    }
    const update = () => {
      setBodyOverflowing(
        body.scrollHeight > body.clientHeight + 1 ||
          body.scrollWidth > body.clientWidth + 1,
      );
    };
    update();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(update);
    observer.observe(body);
    return () => observer.disconnect();
  }, [data.content, data.editing, data.manualSize, data.referencedTargets.length]);

  const contentOverflowing = data.contentTruncated || bodyOverflowing;

  useLayoutEffect(() => {
    if (!data.editing || !processorFocusTransferRef.current) {
      return;
    }
    const processorSelect = processorSelectRef.current;
    processorSelect?.focus({ preventScroll: true });
  }, [data.contentProcessorId, data.editing]);

  useEffect(() => {
    if (!data.editing) {
      return;
    }
    const clearProcessorFocusTransfer = (event: PointerEvent) => {
      const nodeElement = nodeRef.current;
      if (event.target instanceof Node && !nodeElement?.contains(event.target)) {
        processorFocusTransferRef.current = false;
      }
    };
    document.addEventListener("pointerdown", clearProcessorFocusTransfer, true);
    return () =>
      document.removeEventListener("pointerdown", clearProcessorFocusTransfer, true);
  }, [data.editing]);

  const commitWhenLeavingNode = (event: ReactFocusEvent<HTMLElement>) => {
    const nextTarget = event.relatedTarget;
    if (nextTarget instanceof HTMLElement && event.currentTarget.contains(nextTarget)) {
      return;
    }
    const blurredNodeElement = event.currentTarget;

    window.setTimeout(() => {
      if (processorFocusTransferRef.current && nextTarget === null) {
        processorSelectRef.current?.focus({ preventScroll: true });
        return;
      }
      if (!shouldCommitNodeEditor(draft, false)) {
        return;
      }
      const nodeElement = nodeRef.current;
      if (nodeElement !== blurredNodeElement) {
        return;
      }
      if (nodeElement?.contains(document.activeElement)) {
        return;
      }
      data.onCommit(id);
    }, 0);
  };

  const markSelectedContent = (markerId: string) => {
    if (contentSelection === null) {
      return;
    }
    const option = data.contentMarkerOptions.find(
      (candidate) => candidate.id === markerId,
    );
    const selectionStart =
      contentSelection.kind === "marker"
        ? contentSelection.located.start
        : contentSelection.start;
    const selectionEnd =
      contentSelection.kind === "marker"
        ? contentSelection.located.end
        : contentSelection.end;
    const result = contentMarkerRegistry.applyMarker(
      draft.content,
      selectionStart,
      selectionEnd,
      markerId,
      contentSelection.kind === "marker"
        ? contentMarkerAttributesWithNote(
            contentSelection.located.marker.attributes,
            contentMarkerNote,
          )
        : undefined,
    );
    if (!result.ok) {
      setContentMarkerError(
        result.reason === "conflict"
          ? data.markerSelectionConflictLabel
          : option?.invalidPayloadLabel ??
              data.markerPayloadInvalidLabel(option?.label ?? markerId),
      );
      return;
    }
    setDraft((current) => updateNodeEditorContent(current, result.content));
    const markerSelection = contentMarkerRegistry.inspectSelection(
      result.content,
      Math.max(0, result.caret - 1),
      Math.max(0, result.caret - 1),
    );
    setContentSelection(markerSelection);
    setContentMarkerNote(
      markerSelection?.kind === "marker"
        ? markerSelection.located.marker.attributes.note ?? ""
        : "",
    );
    setContentMarkerError(null);
    data.onContentChange(id, result.content);
    window.setTimeout(() => {
      if (markerSelection?.kind === "marker") {
        contentMarkerNoteInputRef.current?.focus({ preventScroll: true });
        contentMarkerNoteInputRef.current?.select();
      } else {
        contentInputRef.current?.focus({ preventScroll: true });
        contentInputRef.current?.setSelectionRange(result.caret, result.caret);
      }
    }, 0);
  };

  const saveSelectedMarkerNote = () => {
    if (contentSelection?.kind !== "marker") {
      return;
    }
    const note = contentMarkerNote.trim();
    const attributes = contentMarkerAttributesWithNote(
      contentSelection.located.marker.attributes,
      note,
    );
    const result = contentMarkerRegistry.applyMarker(
      draft.content,
      contentSelection.located.start,
      contentSelection.located.end,
      contentSelection.located.marker.id,
      attributes,
    );
    if (!result.ok) {
      setContentMarkerError(data.markerSelectionConflictLabel);
      return;
    }
    const markerSelection = contentMarkerRegistry.inspectSelection(
      result.content,
      Math.max(0, result.caret - 1),
      Math.max(0, result.caret - 1),
    );
    setDraft((current) => updateNodeEditorContent(current, result.content));
    setContentSelection(markerSelection);
    setContentMarkerNote(note);
    setContentMarkerError(null);
    data.onContentChange(id, result.content);
    window.setTimeout(() => {
      contentMarkerNoteInputRef.current?.focus({ preventScroll: true });
      contentMarkerNoteInputRef.current?.setSelectionRange(note.length, note.length);
    }, 0);
  };

  const removeSelectedMarker = () => {
    if (contentSelection?.kind !== "marker") {
      return;
    }
    const result = contentMarkerRegistry.removeMarker(
      draft.content,
      contentSelection.located.start,
      contentSelection.located.end,
    );
    if (!result.ok) {
      setContentMarkerError(data.markerSelectionConflictLabel);
      return;
    }
    setDraft((current) => updateNodeEditorContent(current, result.content));
    setContentSelection(null);
    setContentMarkerError(null);
    data.onContentChange(id, result.content);
    window.setTimeout(() => {
      contentInputRef.current?.focus({ preventScroll: true });
      contentInputRef.current?.setSelectionRange(result.caret, result.caret);
    }, 0);
  };

  const captureContentSelection = (input: HTMLTextAreaElement) => {
    const { selectionEnd, selectionStart } = input;
    const selection = contentMarkerRegistry.inspectSelection(
      input.value,
      selectionStart,
      selectionEnd,
    );
    setContentSelection(selection);
    setContentMarkerNote(
      selection?.kind === "marker"
        ? selection.located.marker.attributes.note ?? ""
        : "",
    );
    setContentMarkerError(
      selection?.kind === "conflict" ? data.markerSelectionConflictLabel : null,
    );
  };

  return (
    <article
      aria-disabled={!data.interactive}
      className="graph-node"
      data-editing={data.editing}
      data-interactive={data.interactive}
      data-manual-height={data.manualHeight || resizing}
      data-manual-size={data.manualSize || resizing}
      data-manual-width={data.manualWidth || resizing}
      data-node-id={id}
      data-overflowing={contentOverflowing}
      data-selected={selected}
      inert={!data.interactive}
      onBlur={commitWhenLeavingNode}
      onFocus={(event) => {
        if (event.target !== processorSelectRef.current) {
          processorFocusTransferRef.current = false;
        }
      }}
      onKeyDownCapture={(event) => {
        if (event.target === contentMarkerNoteInputRef.current) {
          return;
        }
        if (
          data.editing &&
          event.key === "Escape" &&
          (event.target instanceof HTMLInputElement ||
            event.target instanceof HTMLTextAreaElement)
        ) {
          event.preventDefault();
          event.stopPropagation();
          data.onCommit(id);
        }
      }}
      ref={nodeRef}
    >
      <NodeResizer
        handleClassName="graph-node-resize-handle"
        isVisible={selected && data.interactive}
        lineClassName="graph-node-resize-line"
        maxHeight={maximumManualNodeDimension}
        maxWidth={maximumManualNodeDimension}
        minHeight={minimumManualNodeHeight}
        minWidth={minimumManualNodeWidth}
        onResizeEnd={(_event, dimensions) => {
          setResizing(false);
          data.onResizeEnd(id, dimensions);
        }}
        onResizeStart={() => {
          setResizing(true);
          data.onResizeStart(id);
        }}
      />
      <Handle
        className="graph-handle graph-handle-target"
        isConnectable={data.interactive ? undefined : false}
        position={Position.Left}
        title={data.targetLabel}
        type="target"
      />
      <header className="graph-node-header">
        {data.editing ? (
          <>
            <GripVertical aria-hidden="true" className="graph-node-drag-handle" size={15} />
            <input
              aria-invalid={data.nameConflict || draft.nameConflict}
              aria-label={data.nameLabel}
              autoFocus
              className="nodrag nowheel graph-node-name-input"
              onChange={(event) => {
                const name = event.target.value;
                setDraft((current) =>
                  updateNodeEditorName(current, name, data.onNameChange(id, name)),
                );
              }}
              placeholder={data.namePlaceholder}
              ref={nameInputRef}
              value={draft.name}
            />
          </>
        ) : (
          <>
            <Link2 aria-hidden="true" size={14} />
            <strong data-unnamed={data.name === null}>{data.name ?? data.unnamedLabel}</strong>
          </>
        )}
        {!data.editing && (
          <button className="nodrag nowheel graph-node-inspect" type="button"
            aria-label={data.inspectLabel} title={data.inspectLabel} data-testid="node-inspect"
            disabled={!data.interactive} onPointerDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onClick={(event) => { event.stopPropagation(); data.onInspect(id); }}>
            <PanelRightOpen size={14} aria-hidden="true" />
          </button>
        )}
        <button
          aria-label={data.copyTitleLabel}
          className="nodrag nowheel graph-node-copy-title"
          disabled={!data.interactive || !(data.editing ? draft.name : data.name ?? "").trim()}
          onPointerDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onClick={(event) => {
            event.stopPropagation();
            const title = data.editing ? draft.name : data.name ?? "";
            if (data.interactive && title.trim()) void data.onCopyTitle(title);
          }}
          onDoubleClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          title={data.copyTitleLabel}
          type="button"
        >
          <Copy aria-hidden="true" size={13} />
        </button>
        {contentOverflowing && (
          <button
            aria-label={data.fitNodeContentLabel}
            className="nodrag nowheel graph-node-fit-button"
            onClick={(event) => {
              event.stopPropagation();
              data.onFitNodeContent(id);
            }}
            onPointerDown={(event) => event.stopPropagation()}
            title={data.fitNodeContentLabel}
            type="button"
          >
            <Maximize2 aria-hidden="true" size={13} />
          </button>
        )}
        <button
          aria-label={data.filterActive ? data.removeNodeFilterLabel : data.filterByNodeLabel}
          aria-pressed={data.filterActive}
          className="nodrag nowheel graph-node-filter-button"
          data-active={data.filterActive}
          onClick={(event) => handleReferenceFilterClick(event, id)}
          onDoubleClick={(event) =>
            handleReferenceFilterDoubleClick(event, id, data.filterActive)
          }
          onPointerDown={(event) => event.stopPropagation()}
          title={data.filterActive ? data.removeNodeFilterLabel : data.filterByNodeLabel}
          type="button"
        >
          <Filter aria-hidden="true" size={13} />
        </button>
      </header>
      <div className="graph-node-body" ref={nodeBodyRef}>
      {data.editing ? (
        <div className="graph-node-editor">
          <label className="graph-node-processor-field">
            <span>{data.contentProcessorLabel}</span>
            <select
              className="nodrag nowheel graph-node-processor-select"
              onChange={(event) => {
                processorFocusTransferRef.current = true;
                data.onContentProcessorChange(id, event.target.value);
              }}
              ref={processorSelectRef}
              value={data.contentProcessorId ?? "text"}
            >
              {data.contentProcessorId !== null &&
                !data.contentProcessorOptions.some(
                  (option) => option.id === data.contentProcessorId,
                ) && (
                  <option value={data.contentProcessorId}>
                    {data.unsupportedContentProcessorLabel(data.contentProcessorId)}
                  </option>
                )}
              {data.contentProcessorOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <textarea
            aria-label={data.contentLabel}
            className="nodrag nowheel graph-node-content-input"
            onBlur={() => {
              contentKeyboardSelectionRef.current = false;
            }}
            onChange={(event) => {
              const content = event.target.value;
              setDraft((current) => updateNodeEditorContent(current, content));
              setContentSelection(null);
              setContentMarkerNote("");
              setContentMarkerError(null);
              data.onContentChange(id, content);
            }}
            onKeyDown={(event) => {
              if (event.key === "Shift") {
                contentKeyboardSelectionRef.current = true;
              }
            }}
            onKeyUp={(event) => {
              if (event.key === "Shift") {
                contentKeyboardSelectionRef.current = false;
                captureContentSelection(event.currentTarget);
              } else if (!contentKeyboardSelectionRef.current) {
                captureContentSelection(event.currentTarget);
              }
            }}
            onMouseUp={(event) => {
              contentKeyboardSelectionRef.current = false;
              captureContentSelection(event.currentTarget);
            }}
            placeholder={data.contentPlaceholder}
            ref={contentInputRef}
            rows={4}
            value={draft.content}
          />
          {contentSelection !== null && contentSelection.kind !== "conflict" && (
            <div
              aria-label={
                contentSelection.kind === "marker"
                  ? data.editMarkerLabel(
                      data.contentMarkerOptions.find(
                        (option) =>
                          option.id === contentSelection.located.marker.id,
                      )?.label ?? contentSelection.located.marker.id,
                    )
                  : data.markSelectionLabel
              }
              className="graph-node-content-marker-toolbar"
            >
              <span>
                {contentSelection.kind === "marker"
                  ? data.editMarkerLabel(
                      data.contentMarkerOptions.find(
                        (option) =>
                          option.id === contentSelection.located.marker.id,
                      )?.label ?? contentSelection.located.marker.id,
                    )
                  : data.markSelectionLabel}
              </span>
              {data.contentMarkerOptions.map((option) => (
                <button
                  aria-pressed={
                    contentSelection.kind === "marker" &&
                    contentSelection.located.marker.id === option.id
                  }
                  className="nodrag nowheel graph-node-content-marker-button"
                  disabled={
                    contentSelection.kind === "marker" &&
                    contentSelection.located.marker.id === option.id
                  }
                  key={option.id}
                  onClick={() => markSelectedContent(option.id)}
                  onPointerDown={(event) => event.preventDefault()}
                  type="button"
                >
                  {option.label}
                </button>
              ))}
              {contentSelection.kind === "marker" && (
                <>
                  <label className="graph-node-content-marker-note-field">
                    <span>{data.markerNoteLabel}</span>
                    <input
                      aria-label={data.markerNoteLabel}
                      className="nodrag nowheel graph-node-content-marker-note-input"
                      maxLength={CONTENT_MARKER_NOTE_MAX_LENGTH}
                      onChange={(event) => setContentMarkerNote(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          event.stopPropagation();
                          saveSelectedMarkerNote();
                        } else if (event.key === "Escape") {
                          event.preventDefault();
                          event.stopPropagation();
                          const marker = contentSelection.located;
                          setContentMarkerNote(marker.marker.attributes.note ?? "");
                          contentInputRef.current?.focus({ preventScroll: true });
                          contentInputRef.current?.setSelectionRange(
                            marker.payloadStart,
                            marker.payloadEnd,
                          );
                        }
                      }}
                      placeholder={data.markerNotePlaceholder}
                      ref={contentMarkerNoteInputRef}
                      value={contentMarkerNote}
                    />
                  </label>
                  <button
                    className="nodrag nowheel graph-node-content-marker-button"
                    disabled={
                      contentMarkerNote.trim() ===
                      (contentSelection.located.marker.attributes.note ?? "")
                    }
                    onClick={saveSelectedMarkerNote}
                    onPointerDown={(event) => event.preventDefault()}
                    type="button"
                  >
                    {data.saveMarkerNoteLabel}
                  </button>
                  <button
                    className="nodrag nowheel graph-node-content-marker-button graph-node-content-marker-remove"
                    onClick={removeSelectedMarker}
                    onPointerDown={(event) => event.preventDefault()}
                    type="button"
                  >
                    {data.removeMarkerLabel}
                  </button>
                </>
              )}
            </div>
          )}
          {contentMarkerError !== null && (
            <span className="graph-node-error" role="alert">
              {contentMarkerError}
            </span>
          )}
          {(data.nameConflict || draft.nameConflict) && (
            <span className="graph-node-error" role="alert">
              {data.nameConflictLabel}
            </span>
          )}
        </div>
      ) : (
        <NodeContentHost
          canvasPreviewEnabled={
            !data.contentFullyRendered &&
            codePreviewLanguageFromProcessorId(data.contentProcessorId ?? "") === null
          }
          className="graph-node-content"
          codeSourceContainsSensitive={data.codeSourceContainsSensitive}
          content={data.content}
          directIncomingNodeIds={data.directIncomingNodeIds}
          directOutgoingNodeIds={data.directOutgoingNodeIds}
          enhancementLabels={data.enhancementLabels}
          extensionBaseRevision={data.extensionBaseRevision}
          extensionMetadata={data.extensionMetadata}
          hideWhenEmpty
          nodeName={data.name}
          nodeId={id}
          onCopyCodeSource={data.onCopyCodeSource ?? undefined}
          onCopySecret={data.onCopyDerivedSecret ?? undefined}
          onExtensionMetadataChange={(
            extensionId,
            schemaVersion,
            nodeMetadata,
            workspaceMetadata,
          ) =>
            data.onExtensionMetadataChange(
              id,
              extensionId,
              schemaVersion,
              nodeMetadata,
              workspaceMetadata,
            )
          }
          onExtensionProposal={(result) => data.onExtensionProposal(id, result)}
          onManagedExtensionAction={data.onManagedExtensionAction}
          processorId={data.contentProcessorId}
          sourceTruncated={data.contentTruncated}
          variant="canvas"
        />
      )}
      {data.referencedTargets.length > 0 && (
        <section aria-label={data.referencesLabel} className="graph-node-references">
          {data.allTargetsLabel ? (
            <button className="nodrag nowheel text-action" data-testid="all-targets" type="button"
              disabled={!data.interactive || data.referenceRemovalBlocked}
              onPointerDown={(event) => event.stopPropagation()}
              onDoubleClick={(event) => event.stopPropagation()}
              onClick={(event) => { event.stopPropagation(); data.onInspect(id); }}>
              {data.allTargetsLabel}
            </button>
          ) : (
            <span className="graph-node-references-label">{data.referencesLabel}</span>
          )}
          <div className="graph-node-reference-list">
            {data.referencedTargets.map((target) => (
              <div
                className="nodrag nowheel graph-node-reference-chip"
                data-active={target.filterActive}
                key={target.id}
              >
                <button
                  aria-pressed={target.filterActive}
                  className="graph-node-reference-filter"
                  onClick={(event) =>
                    handleReferenceFilterClick(event, target.id)
                  }
                  onDoubleClick={(event) =>
                    handleReferenceFilterDoubleClick(
                      event,
                      target.id,
                      target.filterActive,
                    )
                  }
                  onPointerDown={(event) => event.stopPropagation()}
                  title={
                    target.filterActive
                      ? data.removeNodeFilterLabel
                      : data.filterByNodeLabel
                  }
                  type="button"
                >
                  <Link2 aria-hidden="true" size={11} />
                  <span>{target.label}</span>
                </button>
                <button
                  aria-label={data.removeReferenceLabel(target.label)}
                  className="graph-node-reference-remove"
                  disabled={data.referenceRemovalBlocked}
                  onClick={(event) => {
                    event.stopPropagation();
                    data.onRemoveReference(id, target.id);
                  }}
                  onPointerDown={(event) => event.stopPropagation()}
                  title={data.removeReferenceLabel(target.label)}
                  type="button"
                >
                  <X aria-hidden="true" size={11} />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
      {data.incomingReferenceCount > 0 && (
        <button
          aria-haspopup="dialog"
          className="nodrag nowheel graph-node-incoming-button"
          onClick={(event) => {
            event.stopPropagation();
            const bounds = event.currentTarget.getBoundingClientRect();
            data.onBrowseIncomingReferences(id, {
              bottom: bounds.bottom,
              left: bounds.left,
              top: bounds.top,
            });
          }}
          onPointerDown={(event) => event.stopPropagation()}
          title={
            data.collapsedIncomingReferenceLabel ?? data.incomingReferencesLabel
          }
          type="button"
        >
          <Link2 aria-hidden="true" size={12} />
          <span>{data.incomingReferencesLabel}</span>
        </button>
      )}
      </div>
      <Handle
        className="graph-handle graph-handle-source"
        isConnectable={data.interactive ? undefined : false}
        position={Position.Right}
        title={data.sourceLabel}
        type="source"
      />
    </article>
  );
}

const nodeTypes = { information: InformationNodeCard };
const noFlowEdges: Edge[] = [];
const defaultCanvasViewport: Viewport = { x: 0, y: 0, zoom: 1 };
const minimumCanvasZoom = 0.25;
const maximumCanvasZoom = 2.2;
const canvasSelectionAutoPanDelayMs = 160;
const incomingReferenceBrowserRenderLimit = 100;
const outgoingPreviewLimit = 6;
const maximumFitContentNodeWidth = 900;
const maximumFitContentNodeHeight = 1_200;
const defaultAutomaticNodeWidth = 270;
const defaultAutomaticNodeHeight = 92;

function rectangleBounds(nodes: readonly CanvasRectangle[]) {
  let x = Infinity;
  let y = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const node of nodes) {
    x = Math.min(x, node.x);
    y = Math.min(y, node.y);
    right = Math.max(right, node.x + node.width);
    bottom = Math.max(bottom, node.y + node.height);
  }
  return { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) };
}

// Keep the current view when it already contains the arranged selection.
// The worker has geometry even for nodes React Flow has virtualized away.
function arrangedViewport(
  nodes: readonly CanvasRectangle[],
  viewport: CanvasViewport,
  canvas: DOMRect,
): CanvasViewport | undefined {
  const bounds = rectangleBounds(nodes);
  const left = viewport.x + bounds.x * viewport.zoom;
  const top = viewport.y + bounds.y * viewport.zoom;
  if (left >= 0 && top >= 0 &&
      left + bounds.width * viewport.zoom <= canvas.width &&
      top + bounds.height * viewport.zoom <= canvas.height) return undefined;
  return getViewportForBounds(
    bounds, canvas.width, canvas.height, minimumCanvasZoom, viewport.zoom, 0.2,
  );
}

function flowNodeWidth(node: InformationFlowNode): number {
  const styledWidth = node.style?.width;
  return (
    node.measured?.width ??
    node.width ??
    (typeof styledWidth === "number" ? styledWidth : defaultAutomaticNodeWidth)
  );
}

function flowNodeHeight(node: InformationFlowNode): number {
  const styledHeight = node.style?.height;
  return (
    node.measured?.height ??
    node.height ??
    (typeof styledHeight === "number" ? styledHeight : defaultAutomaticNodeHeight)
  );
}

export function finalizeNodeDragLayout(
  layout: NodeLayout[],
  movedNodes: ReadonlyArray<{
    id: string;
    position: { x: number; y: number };
  }>,
  frontNodeId: string,
): NodeLayout[] {
  const positionedLayout = updateNodeLayoutPositions(
    layout,
    movedNodes.map((node) => ({
      nodeId: node.id,
      x: node.position.x,
      y: node.position.y,
    })),
  );
  return moveNodeLayoutToFront(positionedLayout, frontNodeId);
}

function isTextEntryTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

function isCanvasShortcutBlockedTarget(target: EventTarget | null): boolean {
  if (isTextEntryTarget(target)) {
    return true;
  }
  const element = target instanceof Element ? target : null;
  if (element === null) {
    return false;
  }
  return (
    element.closest(
      ".node-inspector, .smart-reference-queue, button, select, option, a, [role='dialog'], [role='menu'], [role='listbox']",
    ) !== null
  );
}

function canvasViewportsEqual(
  left: CanvasViewport | null,
  right: CanvasViewport | null,
): boolean {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.x === right.x &&
      left.y === right.y &&
      left.zoom === right.zoom)
  );
}

export default function GraphCanvas({
  analyzingNodeId,
  appearanceTheme,
  autoAvoidOverlaps,
  contentMarkerOptions,
  contentProcessorByNodeId,
  contentProcessorOptions,
  extensionBaseRevision = 0,
  extensionMetadata,
  nodes,
  layout,
  references,
  viewport,
  editingNodeId,
  editorCommitBlockedNodeId,
  onEditorCommitBlockedChange,
  focusRequest,
  canPasteNodes,
  canRedo,
  canUndo,
  historyBlocked,
  nodeFiltersActive,
  nameConflictNodeIds,
  referenceFilterNodeIds,
  filteredNodeIds,
  unmatchedNodeOpacity,
  labels,
  pointSelection = null,
  onOpenLibrary,
  onAnalyzeNodes,
  onInspect,
  onBrowseNodeCanvases,
  onCreateNode,
  onCreateReferencedNode,
  onPrepareNextTotpCopy,
  onCopySecret,
  onCaptureNodes,
  onClearNodeFilters,
  onDeleteNodes,
  onEditNode,
  onLayoutChange,
  onPasteNodes,
  onNodeCommit,
  onNodeContentChange,
  onNodeContentProcessorChange,
  onNodeExtensionMetadataChange,
  onNodeExtensionProposal = () => undefined,
  onManagedExtensionAction,
  onNodeBringToFront,
  onNodeNameChange,
  directory,
  onBrowseRelated,
  onReferenceChange,
  onRedo,
  onRequestCanvasTransfer,
  onToggleReferenceFilter,
  onUndo,
  onViewportChange,
}: GraphCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const incomingReferenceBrowserRef = useRef<HTMLDivElement>(null);
  const referenceSearchInputRef = useRef<HTMLInputElement>(null);
  const referenceSearchPopoverRef = useRef<HTMLDivElement>(null);
  const connectionSourceRef = useRef<string | null>(null);
  const canvasPointerGestureRef = useRef<{
    moved: boolean;
    pointerId: number;
    startX: number;
    startY: number;
  } | null>(null);
  const canvasSelectionGestureRef = useRef<CanvasSelectionGesture | null>(null);
  const contextMenuSelectionRef = useRef<string[]>([]);
  const codePreviewSensitivityCacheRef = useRef(
    new CodePreviewSensitivityCache(),
  );
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const editingNodeIdRef = useRef(editingNodeId);
  editingNodeIdRef.current = editingNodeId;
  const onLayoutChangeRef = useRef(onLayoutChange);
  onLayoutChangeRef.current = onLayoutChange;
  const onReferenceChangeRef = useRef(onReferenceChange);
  onReferenceChangeRef.current = onReferenceChange;
  const [flowInstance, setFlowInstance] =
    useState<ReactFlowInstance<InformationFlowNode, Edge> | null>(null);
  const lastWorkspaceViewportRef = useRef<CanvasViewport | null>(viewport);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [incomingReferenceBrowser, setIncomingReferenceBrowser] =
    useState<IncomingReferenceBrowserState | null>(null);
  const [navigationFocusNodeId, setNavigationFocusNodeId] =
    useState<string | null>(null);
  const [fitContentNodeId, setFitContentNodeId] = useState<string | null>(null);
  const [smartArrangement, setSmartArrangement] =
    useState<SmartArrangementState | null>(null);
  const [pendingDeletionNodeIds, setPendingDeletionNodeIds] = useState<string[]>([]);
  const [secretClipboardNotice, setSecretClipboardNotice] = useState<{
    error: boolean;
    message: string;
  } | null>(null);
  const secretClipboardNoticeTimerRef = useRef<number | null>(null);
  const [referenceSearch, setReferenceSearch] =
    useState<ReferenceSearchState | null>(null);
  const [selectedReferenceId, setSelectedReferenceId] = useState<string | null>(null);
  const editorCommitBlockedNodeIdRef = useRef<string | null>(null);
  const updateEditorCommitBlocked = useCallback(
    (nodeId: string, blocked: boolean) => {
      if (!blocked && editorCommitBlockedNodeIdRef.current !== nodeId) return;
      editorCommitBlockedNodeIdRef.current = blocked ? nodeId : null;
      onEditorCommitBlockedChange(editorCommitBlockedNodeIdRef.current);
    },
    [onEditorCommitBlockedChange],
  );
  const [draggingNodeIds, setDraggingNodeIds] = useState<string[]>([]);
  const [canvasSelection, setCanvasSelection] =
    useState<CanvasSelectionRectangle | null>(null);
  const [flowNodes, setFlowNodes, applyNodeChanges] =
    useNodesState<InformationFlowNode>([]);
  const spacePanActive = useKeyPress("Space");
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const shortcutPopoverRef = useRef<HTMLElement>(null);
  const [shortcutHelpMaxHeight, setShortcutHelpMaxHeight] = useState(240);
  useEffect(() => {
    if (!shortcutHelpOpen || containerRef.current === null) return;
    const container = containerRef.current;
    const update = () => {
      const popover = shortcutPopoverRef.current;
      if (popover === null) return;
      setShortcutHelpMaxHeight(Math.max(0, container.getBoundingClientRect().bottom - popover.getBoundingClientRect().top - 8));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(container);
    window.addEventListener("resize", update);
    return () => { observer.disconnect(); window.removeEventListener("resize", update); };
  }, [shortcutHelpOpen]);
  const flowNodesRef = useRef(flowNodes);
  flowNodesRef.current = flowNodes;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const lastFilteredNodeIdsRef = useRef(filteredNodeIds);
  const settledNodeSizeByIdRef = useRef(
    new Map<string, { height: number; width: number }>(),
  );
  const commitAvoidanceFrameIdsRef = useRef(new Set<number>());
  const smartArrangementAbortControllerRef = useRef<AbortController | null>(null);
  const handledFocusRequestTokenRef = useRef<number | null>(null);

  useEffect(() => {
    if (pointSelection === null) {
      return;
    }
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        pointSelection.onCancel();
      }
    };
    window.addEventListener("keydown", cancelOnEscape, true);
    return () => window.removeEventListener("keydown", cancelOnEscape, true);
  }, [pointSelection]);

  useEffect(
    () => () => {
      smartArrangementAbortControllerRef.current?.abort();
      smartArrangementAbortControllerRef.current = null;
      for (const frameId of commitAvoidanceFrameIdsRef.current) {
        window.cancelAnimationFrame(frameId);
      }
      commitAvoidanceFrameIdsRef.current.clear();
    },
    [],
  );

  const canvasRectangles = useCallback(
    (
      anchorOverride?: {
        height: number;
        nodeId: string;
        width: number;
        x: number;
        y: number;
      },
    ): CanvasRectangle[] =>
      flowNodesRef.current.map((node) =>
        anchorOverride?.nodeId === node.id
          ? {
              height: anchorOverride.height,
              id: node.id,
              width: anchorOverride.width,
              x: anchorOverride.x,
              y: anchorOverride.y,
            }
          : {
              height: flowNodeHeight(node),
              id: node.id,
              width: flowNodeWidth(node),
              x: node.position.x,
              y: node.position.y,
            },
      ),
    [],
  );

  const layoutWithAutomaticAvoidance = useCallback(
    (
      baseLayout: NodeLayout[],
      nodeId: string,
      anchorOverride?: {
        height: number;
        nodeId: string;
        width: number;
        x: number;
        y: number;
      },
    ): NodeLayout[] => {
      if (!autoAvoidOverlaps) {
        return baseLayout;
      }
      const before = canvasRectangles(anchorOverride);
      const after = avoidCanvasNodeOverlaps(before, new Set([nodeId]));
      const moved = after.filter((node, index) => {
        const previous = before[index];
        return node.x !== previous.x || node.y !== previous.y;
      });
      return moved.length === 0
        ? baseLayout
        : updateNodeLayoutPositions(
            baseLayout,
            moved.map((node) => ({ nodeId: node.id, x: node.x, y: node.y })),
          );
    },
    [autoAvoidOverlaps, canvasRectangles],
  );
  const layoutWithAutomaticAvoidanceRef = useRef(layoutWithAutomaticAvoidance);
  layoutWithAutomaticAvoidanceRef.current = layoutWithAutomaticAvoidance;

  const commitNodeDimensions = useCallback(
    (
      nodeId: string,
      dimensions: { height: number; width: number; x: number; y: number } | null,
    ) => {
      const resized = updateNodeLayoutDimensions(
        layoutRef.current,
        nodeId,
        dimensions,
      );
      const avoided =
        dimensions === null
          ? resized
          : layoutWithAutomaticAvoidance(resized, nodeId, {
              ...dimensions,
              nodeId,
            });
      const nextLayout = moveNodeLayoutToFront(avoided, nodeId);
      if (nextLayout !== layoutRef.current) {
        onLayoutChange(nextLayout);
      }
    },
    [layoutWithAutomaticAvoidance, onLayoutChange],
  );

  const fitNodeContent = useCallback((nodeId: string) => {
    setFitContentNodeId(nodeId);
  }, []);

  useEffect(() => {
    if (fitContentNodeId === null) {
      return;
    }
    const animationFrame = window.requestAnimationFrame(() => {
      const nodeElement = containerRef.current?.querySelector<HTMLElement>(
        `.graph-node[data-node-id="${fitContentNodeId}"]`,
      );
      const body = nodeElement?.querySelector<HTMLElement>(".graph-node-body");
      const flowNode = flowNodesRef.current.find(
        (node) => node.id === fitContentNodeId,
      );
      if (
        nodeElement === undefined ||
        nodeElement === null ||
        body == null ||
        flowNode === undefined
      ) {
        setFitContentNodeId(null);
        return;
      }
      const header = nodeElement.querySelector<HTMLElement>(".graph-node-header");
      const width = Math.min(
        maximumFitContentNodeWidth,
        Math.max(
          minimumManualNodeWidth,
          nodeElement.offsetWidth,
          body.scrollWidth + 2,
          (header?.scrollWidth ?? 0) + 2,
        ),
      );
      const height = Math.min(
        maximumFitContentNodeHeight,
        Math.max(
          minimumManualNodeHeight,
          (header?.offsetHeight ?? 0) + body.scrollHeight + 2,
        ),
      );
      commitNodeDimensions(fitContentNodeId, {
        height,
        width,
        x: flowNode.position.x,
        y: flowNode.position.y,
      });
      setFitContentNodeId(null);
    });
    return () => window.cancelAnimationFrame(animationFrame);
  }, [commitNodeDimensions, fitContentNodeId]);

  const resetNodeSize = useCallback(
    (nodeId: string) => {
      setFitContentNodeId((current) => (current === nodeId ? null : current));
      commitNodeDimensions(nodeId, null);
    },
    [commitNodeDimensions],
  );

  const applyReferenceRemoval = useCallback(
    (sourceNodeId: string, targetNodeId: string) => {
      setSelectedReferenceId(null);
      onReferenceChangeRef.current({ kind: "remove", sourceNodeId, targetNodeId });
    },
    [],
  );

  const scheduleCommittedNodeAvoidance = useCallback(
    (
      nodeId: string,
      before: { height: number; width: number },
      onComplete?: () => void,
    ) => {
      let firstFrame = 0;
      let secondFrame = 0;
      firstFrame = window.requestAnimationFrame(() => {
        commitAvoidanceFrameIdsRef.current.delete(firstFrame);
        secondFrame = window.requestAnimationFrame(() => {
          commitAvoidanceFrameIdsRef.current.delete(secondFrame);
          const nodeElement = containerRef.current?.querySelector<HTMLElement>(
            `.graph-node[data-node-id="${nodeId}"]`,
          );
          const flowNode = flowNodesRef.current.find((node) => node.id === nodeId);
          if (nodeElement !== null && nodeElement !== undefined && flowNode !== undefined) {
            const after = {
              height: nodeElement.offsetHeight,
              width: nodeElement.offsetWidth,
            };
            settledNodeSizeByIdRef.current.set(nodeId, after);
            if (
              Math.abs(before.width - after.width) >= 1 ||
              Math.abs(before.height - after.height) >= 1
            ) {
              const nextLayout = layoutWithAutomaticAvoidanceRef.current(
                layoutRef.current,
                nodeId,
                {
                  ...after,
                  nodeId,
                  x: flowNode.position.x,
                  y: flowNode.position.y,
                },
              );
              if (nextLayout !== layoutRef.current) {
                onLayoutChangeRef.current(nextLayout);
              }
            }
          }
          onComplete?.();
        });
        commitAvoidanceFrameIdsRef.current.add(secondFrame);
      });
      commitAvoidanceFrameIdsRef.current.add(firstFrame);
    },
    [],
  );

  const commitNodeAndScheduleAvoidance = useCallback(
    (nodeId: string, onComplete?: () => void) => {
      if (editingNodeIdRef.current !== nodeId) {
        return false;
      }
      const before =
        settledNodeSizeByIdRef.current.get(nodeId) ??
        {
          height: defaultAutomaticNodeHeight,
          width: defaultAutomaticNodeWidth,
        };
      onNodeCommit(nodeId);
      if (autoAvoidOverlaps) {
        scheduleCommittedNodeAvoidance(nodeId, before, onComplete);
      } else {
        onComplete?.();
      }
      return true;
    },
    [autoAvoidOverlaps, onNodeCommit, scheduleCommittedNodeAvoidance],
  );

  const removeReference = useCallback(
    (sourceNodeId: string, targetNodeId: string) => {
      if (editorCommitBlockedNodeIdRef.current !== null) {
        return;
      }
      if (editingNodeId !== null) {
        if (
          commitNodeAndScheduleAvoidance(editingNodeId, () =>
            applyReferenceRemoval(sourceNodeId, targetNodeId),
          )
        ) {
          return;
        }
      }
      applyReferenceRemoval(sourceNodeId, targetNodeId);
    },
    [
      applyReferenceRemoval,
      commitNodeAndScheduleAvoidance,
      editingNodeId,
    ],
  );

  useEffect(() => {
    for (const node of flowNodes) {
      if (node.id === editingNodeId) {
        continue;
      }
      settledNodeSizeByIdRef.current.set(node.id, {
        height: flowNodeHeight(node),
        width: flowNodeWidth(node),
      });
    }
  }, [editingNodeId, flowNodes]);

  const openSmartArrangement = useCallback((nodeIds: readonly string[]) => {
    const uniqueNodeIds = Array.from(new Set(nodeIds));
    if (uniqueNodeIds.length < 2) {
      return;
    }
    setSmartArrangement({
      busy: false,
      error: null,
      mode: "auto",
      nodeIds: uniqueNodeIds,
      sizeMode: "equal-width",
    });
  }, []);

  const applySmartArrangement = useCallback(async () => {
    if (smartArrangement === null || smartArrangement.busy) {
      return;
    }
    setSmartArrangement((current) =>
      current === null ? null : { ...current, busy: true, error: null },
    );
    const abortController = new AbortController();
    smartArrangementAbortControllerRef.current?.abort();
    smartArrangementAbortControllerRef.current = abortController;
    try {
      const selectedNodeIds = new Set(smartArrangement.nodeIds);
      const selectedNodes = canvasRectangles().filter((node) =>
        selectedNodeIds.has(node.id),
      );
      if (selectedNodes.length < 2) {
        setSmartArrangement(null);
        return;
      }
      const { arrangeCanvasNodesInWorker } = await import(
        "./canvasAutoLayoutClient"
      );
      const result = await arrangeCanvasNodesInWorker(
        {
          mode: smartArrangement.mode,
          nodes: selectedNodes,
          references: references.filter(
            (reference) =>
              selectedNodeIds.has(reference.sourceNodeId) &&
              selectedNodeIds.has(reference.targetNodeId),
          ),
          sizeMode: smartArrangement.sizeMode,
        },
        abortController.signal,
      );
      if (abortController.signal.aborted) {
        return;
      }
      let nextLayout = updateNodeLayoutPositions(
        layoutRef.current,
        result.nodes.map((node) => ({
          nodeId: node.id,
          x: node.x,
          y: node.y,
        })),
      );
      if (smartArrangement.sizeMode !== "preserve") {
        nextLayout = updateNodeLayoutSizeOverrides(
          nextLayout,
          result.nodes.map((node) => ({
            nodeId: node.id,
            width: node.width,
            ...(smartArrangement.sizeMode === "equal-size"
              ? { height: node.height }
              : {}),
          })),
        );
      }
      if (nextLayout !== layoutRef.current) {
        const canvas = containerRef.current?.getBoundingClientRect();
        const nextViewport = canvas && flowInstance && result.nodes.length > 0
          ? arrangedViewport(result.nodes, flowInstance.getViewport(), canvas)
          : undefined;
        onLayoutChange(nextLayout, nextViewport);
      }
      setSmartArrangement(null);
    } catch {
      if (abortController.signal.aborted) {
        return;
      }
      setSmartArrangement((current) =>
        current === null
          ? null
          : { ...current, busy: false, error: labels.arrangementFailed },
      );
    } finally {
      if (smartArrangementAbortControllerRef.current === abortController) {
        smartArrangementAbortControllerRef.current = null;
      }
    }
  }, [
    canvasRectangles,
    flowInstance,
    labels.arrangementFailed,
    onLayoutChange,
    references,
    smartArrangement,
  ]);

  const frameCanvasNodes = useCallback(
    (nodesToFrame: readonly InformationFlowNode[], maximumZoom: number) => {
      const canvasBounds = containerRef.current?.getBoundingClientRect();
      if (
        flowInstance === null ||
        canvasBounds === undefined ||
        nodesToFrame.length === 0
      ) {
        return;
      }
      const bounds = rectangleBounds(nodesToFrame.map((node) => ({
        id: node.id,
        ...node.position,
        width: flowNodeWidth(node),
        height: flowNodeHeight(node),
      })));
      const nextViewport = getViewportForBounds(
        bounds,
        canvasBounds.width,
        canvasBounds.height,
        minimumCanvasZoom,
        maximumZoom,
        0.2,
      );
      void flowInstance.setViewport(nextViewport, { duration: 140 });
    },
    [flowInstance],
  );

  const canvasCenterPosition = useCallback(() => {
    const bounds = containerRef.current?.getBoundingClientRect();
    if (bounds === undefined || flowInstance === null) {
      return null;
    }
    return flowInstance.screenToFlowPosition({
      x: bounds.left + bounds.width / 2,
      y: bounds.top + bounds.height / 2,
    });
  }, [flowInstance]);

  const canvasViewportSize = useCallback(() => {
    const bounds = containerRef.current?.getBoundingClientRect();
    return {
      height: Math.max(1, bounds?.height ?? 1),
      width: Math.max(1, bounds?.width ?? 1),
    };
  }, []);

  const openIncomingReferenceBrowser = useCallback(
    (
      targetNodeId: string,
      anchor: { bottom: number; left: number; top: number },
    ) => {
      const canvasBounds = containerRef.current?.getBoundingClientRect();
      if (canvasBounds === undefined) {
        return;
      }
      const popoverWidth = 320;
      const popoverHeight = 380;
      const preferredTop = anchor.bottom - canvasBounds.top + 6;
      const top =
        preferredTop + popoverHeight <= canvasBounds.height - 8
          ? preferredTop
          : Math.max(8, anchor.top - canvasBounds.top - popoverHeight - 6);
      setContextMenu(null);
      setReferenceSearch(null);
      setIncomingReferenceBrowser({
        left: Math.min(
          Math.max(8, anchor.left - canvasBounds.left),
          Math.max(8, canvasBounds.width - popoverWidth - 8),
        ),
        query: "",
        targetNodeId,
        top,
      });
    },
    [],
  );

  useEffect(() => {
    return () => {
      if (secretClipboardNoticeTimerRef.current !== null) {
        window.clearTimeout(secretClipboardNoticeTimerRef.current);
      }
      const selectionGesture = canvasSelectionGestureRef.current;
      if (selectionGesture?.animationFrameId != null) {
        window.cancelAnimationFrame(selectionGesture.animationFrameId);
      }
    };
  }, []);

  const copyTextAsSecret = useCallback(async (text: string, totp?: TotpCopy) => {
    if (text.length === 0 || onCopySecret === null) {
      return;
    }
    if (secretClipboardNoticeTimerRef.current !== null) {
      window.clearTimeout(secretClipboardNoticeTimerRef.current);
    }
    let noticeMs = 6_000;
    try {
      await onCopySecret(text, totp);
      if (totp) {
        const expiresAt = (totp.counter + 1) * totp.period * 1_000;
        noticeMs = Math.min(noticeMs, expiresAt - Date.now());
      }
      setSecretClipboardNotice({
        error: false,
        message: totp ? labels.enhancementLabels.totp.copiedNotice : labels.copySecretSuccess,
      });
    } catch (error) {
      if (totp) {
        setSecretClipboardNotice(null);
        throw error;
      }
      setSecretClipboardNotice({ error: true, message: labels.copySecretFailed });
    }
    secretClipboardNoticeTimerRef.current = window.setTimeout(() => {
      setSecretClipboardNotice(null);
      secretClipboardNoticeTimerRef.current = null;
    }, noticeMs);
  }, [labels.copySecretFailed, labels.copySecretSuccess, labels.enhancementLabels.totp.copiedNotice, onCopySecret]);

  const copyText = useCallback(async (text: string, kind: "code" | "title" = "code") => {
    if (text.length === 0) {
      return;
    }
    if (secretClipboardNoticeTimerRef.current !== null) {
      window.clearTimeout(secretClipboardNoticeTimerRef.current);
    }
    try {
      await navigator.clipboard.writeText(text);
      setSecretClipboardNotice({ error: false, message: kind === "title" ? labels.copyTitleSuccess : labels.copyCodeSuccess });
    } catch {
      setSecretClipboardNotice({ error: true, message: kind === "title" ? labels.copyTitleFailed : labels.copyCodeFailed });
    }
    secretClipboardNoticeTimerRef.current = window.setTimeout(() => {
      setSecretClipboardNotice(null);
      secretClipboardNoticeTimerRef.current = null;
    }, 6_000);
  }, [labels.copyCodeFailed, labels.copyCodeSuccess, labels.copyTitleFailed, labels.copyTitleSuccess]);

  const copyTitle = useCallback((title: string) => copyText(title, "title"), [copyText]);

  const copyCodeSource = useCallback(async (
    nodeId: string,
    containsSensitive: boolean,
  ) => {
    const content = nodesRef.current.find((node) => node.id === nodeId)?.content;
    if (content === null || content === undefined || content.length === 0) {
      return;
    }
    if (containsSensitive) {
      await copyTextAsSecret(content);
    } else {
      await copyText(content);
    }
  }, [copyText, copyTextAsSecret]);

  const copyNodeContentAsSecret = async (nodeId: string) => {
    const content = nodes.find((node) => node.id === nodeId)?.content;
    if (content === null || content === undefined || content.length === 0) {
      return;
    }
    setContextMenu(null);
    await copyTextAsSecret(content);
  };

  useEffect(() => {
    if (
      selectedReferenceId !== null &&
      !references.some(
        (reference) => referenceCurveId(reference) === selectedReferenceId,
      )
    ) {
      setSelectedReferenceId(null);
    }
  }, [references, selectedReferenceId]);

  useLayoutEffect(() => {
    if (referenceSearch === null) {
      return;
    }
    referenceSearchInputRef.current?.focus({ preventScroll: true });
  }, [referenceSearch?.selectedTargetNodeIds.length, referenceSearch?.sourceNodeId]);

  useEffect(() => {
    if (
      referenceSearch !== null &&
      !nodes.some((node) => node.id === referenceSearch.sourceNodeId)
    ) {
      setReferenceSearch(null);
    }
  }, [nodes, referenceSearch]);

  useEffect(() => {
    if (referenceSearch === null) {
      return;
    }

    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (
        event.target instanceof globalThis.Node &&
        !referenceSearchPopoverRef.current?.contains(event.target)
      ) {
        setReferenceSearch(null);
      }
    };
    window.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => window.removeEventListener("pointerdown", closeOnOutsidePointer);
  }, [referenceSearch]);

  useEffect(() => {
    if (flowInstance === null) {
      return;
    }

    const previousViewport = lastWorkspaceViewportRef.current;
    if (canvasViewportsEqual(previousViewport, viewport)) {
      return;
    }
    lastWorkspaceViewportRef.current = viewport;

    if (viewport === null) {
      // A user-requested destination takes precedence over fitting the whole canvas.
      if (focusRequest !== null && focusRequest.token !== handledFocusRequestTokenRef.current) return;
      const fitTimer = window.setTimeout(() => {
        void flowInstance.fitView({ maxZoom: 1, padding: 0.25 });
      }, 0);
      return () => window.clearTimeout(fitTimer);
    }

    const currentViewport = flowInstance.getViewport();
    if (!canvasViewportsEqual(currentViewport, viewport)) {
      void flowInstance.setViewport(viewport, { duration: 0 });
    }
  }, [flowInstance, focusRequest, viewport]);

  const layoutByNode = useMemo(
    () => new Map(layout.map((item) => [item.nodeId, item])),
    [layout],
  );
  const stackOrderByNode = useMemo(
    () => new Map(layout.map((item, index) => [item.nodeId, index])),
    [layout],
  );

  const referenceFilterNodeIdSet = useMemo(
    () => new Set(referenceFilterNodeIds),
    [referenceFilterNodeIds],
  );

  const nodesById = useMemo(
    () => new Map(nodes.map((node) => [node.id, node])),
    [nodes],
  );

  const incomingReferenceBrowserTarget =
    incomingReferenceBrowser === null
      ? undefined
      : nodesById.get(incomingReferenceBrowser.targetNodeId);
  const incomingReferenceBrowserMatches = useMemo(() => {
    if (incomingReferenceBrowser === null) {
      return [];
    }
    const query = normalizeNodeName(incomingReferenceBrowser.query);
    return directory.related(directory.incoming.get(incomingReferenceBrowser.targetNodeId))
      .filter(
        (node) =>
          query.length === 0 ||
          normalizeNodeName(
            nodeDisplayLabel(node, labels.unnamed, labels.noContent),
          ).includes(query),
      )
      .sort((left, right) =>
        nodeDisplayLabel(left, labels.unnamed, labels.noContent).localeCompare(
          nodeDisplayLabel(right, labels.unnamed, labels.noContent),
        ),
      );
  }, [
    directory,
    incomingReferenceBrowser,
    labels.noContent,
    labels.unnamed,
  ]);
  const visibleIncomingReferenceBrowserSources =
    incomingReferenceBrowserMatches.slice(0, incomingReferenceBrowserRenderLimit);

  const canvasReferencePresentation = useMemo(
    () => buildCanvasReferencePresentation(references),
    [references],
  );

  const filteredOutNodeIdSet = useMemo(() => {
    const result = new Set<string>();
    for (const node of nodes) {
      if (
        editingNodeId === node.id ||
        navigationFocusNodeId === node.id ||
        referenceFilterNodeIdSet.has(node.id)
      ) {
        continue;
      }
      if (!filteredNodeIds.has(node.id)) {
        result.add(node.id);
      }
    }
    return result;
  }, [
    editingNodeId,
    filteredNodeIds,
    navigationFocusNodeId,
    nodes,
    referenceFilterNodeIdSet,
  ]);
  const clampedUnmatchedNodeOpacity = Math.max(
    0,
    Math.min(100, unmatchedNodeOpacity),
  );
  const hiddenNodeIdSet = useMemo(
    () =>
      clampedUnmatchedNodeOpacity === 0
        ? filteredOutNodeIdSet
        : new Set<string>(),
    [clampedUnmatchedNodeOpacity, filteredOutNodeIdSet],
  );
  const dimmedNodeIdSet = useMemo(
    () =>
      clampedUnmatchedNodeOpacity > 0 && clampedUnmatchedNodeOpacity < 100
        ? filteredOutNodeIdSet
        : new Set<string>(),
    [clampedUnmatchedNodeOpacity, filteredOutNodeIdSet],
  );

  const focusIncomingReferenceSource = useCallback(
    (nodeId: string) => {
      setIncomingReferenceBrowser(null);
      if (!nodesById.has(nodeId)) {
        onBrowseRelated(nodeId);
        return;
      }
      setNavigationFocusNodeId(nodeId);
      onNodeBringToFront(nodeId);
    },
    [nodesById, onNodeBringToFront, onBrowseRelated],
  );

  useEffect(() => {
    const previous = lastFilteredNodeIdsRef.current;
    const filterChanged =
      previous.size !== filteredNodeIds.size ||
      [...previous].some((nodeId) => !filteredNodeIds.has(nodeId));
    lastFilteredNodeIdsRef.current = filteredNodeIds;
    if (filterChanged) {
      setNavigationFocusNodeId(null);
    }
  }, [filteredNodeIds]);

  useEffect(() => {
    if (
      focusRequest === null ||
      handledFocusRequestTokenRef.current === focusRequest.token
    ) {
      return;
    }
    const requestedNodeIds = new Set(focusRequest.nodeIds);
    const targets = flowNodesRef.current.filter((node) =>
      requestedNodeIds.has(node.id),
    );
    // A shared node can still have its previous canvas position until React
    // Flow applies the destination layout. Keep the request pending until then.
    if (
      flowInstance === null ||
      targets.length !== requestedNodeIds.size ||
      targets.some(({ id, position }) => {
        const placement = layoutByNode.get(id);
        return !placement || placement.x !== position.x || placement.y !== position.y;
      })
    ) {
      return;
    }
    handledFocusRequestTokenRef.current = focusRequest.token;
    // A relationship can lead outside the current search. Reuse the incoming
    // browser's temporary reveal without counting this node as a search hit.
    if (targets.length === 1 && filteredOutNodeIdSet.has(targets[0].id)) {
      setNavigationFocusNodeId(targets[0].id);
      return;
    }
    setSelectedReferenceId(null);
    setFlowNodes((current) =>
      current.map((node) => ({
        ...node,
        selected: requestedNodeIds.has(node.id),
      })),
    );
    frameCanvasNodes(targets, targets.length === 1 ? 1.4 : 1);
  }, [focusRequest, filteredOutNodeIdSet, flowInstance, flowNodes, frameCanvasNodes, layoutByNode, setFlowNodes]);

  useEffect(() => {
    if (navigationFocusNodeId === null) {
      return;
    }
    if (!nodesById.has(navigationFocusNodeId)) {
      setNavigationFocusNodeId(null);
      return;
    }
    const focusTimer = window.setTimeout(() => {
      const target = flowNodesRef.current.find(
        (node) => node.id === navigationFocusNodeId,
      );
      if (target === undefined) {
        return;
      }
      setSelectedReferenceId(null);
      setFlowNodes((current) =>
        current.map((node) => ({
          ...node,
          selected: node.id === navigationFocusNodeId,
        })),
      );
      frameCanvasNodes([target], 1.4);
    }, 0);
    return () => window.clearTimeout(focusTimer);
  }, [
    frameCanvasNodes,
    navigationFocusNodeId,
    nodesById,
    setFlowNodes,
  ]);

  useEffect(() => {
    if (incomingReferenceBrowser === null) {
      return;
    }
    if (
      incomingReferenceBrowserTarget === undefined ||
      (directory.incoming.get(incomingReferenceBrowser.targetNodeId)?.size ??
        0) === 0
    ) {
      setIncomingReferenceBrowser(null);
    }
  }, [
    directory,
    incomingReferenceBrowser,
    incomingReferenceBrowserTarget,
  ]);

  const liveReferenceNodeGeometry = useMemo(
    () =>
      flowNodes.map((node) => ({
        height: flowNodeHeight(node),
        hidden: node.hidden === true,
        id: node.id,
        width: flowNodeWidth(node),
        x: node.position.x,
        y: node.position.y,
      })),
    [flowNodes],
  );
  const committedReferenceNodeGeometry = useMemo(
    () =>
      liveReferenceNodeGeometry.map((node) => {
        const savedLayout = layoutByNode.get(node.id);
        return savedLayout === undefined
          ? node
          : { ...node, x: savedLayout.x, y: savedLayout.y };
      }),
    [layoutByNode, liveReferenceNodeGeometry],
  );
  const draggingNodeIdSet = useMemo(
    () => new Set(draggingNodeIds),
    [draggingNodeIds],
  );
  const partitionedReferences = useMemo(
    () =>
      partitionReferencesByMovingNodes(
        canvasReferencePresentation.visibleReferences,
        draggingNodeIdSet,
      ),
    [canvasReferencePresentation, draggingNodeIdSet],
  );
  const stationaryReferenceCurves = useMemo(
    () =>
      buildReferenceCurves(
        partitionedReferences.stationary,
        committedReferenceNodeGeometry,
      ),
    [committedReferenceNodeGeometry, partitionedReferences.stationary],
  );
  const movingReferenceCurves = useMemo(
    () =>
      buildReferenceCurves(
        partitionedReferences.moving,
        liveReferenceNodeGeometry,
      ),
    [liveReferenceNodeGeometry, partitionedReferences.moving],
  );
  const referenceCurves = useMemo(
    () => [...stationaryReferenceCurves, ...movingReferenceCurves],
    [movingReferenceCurves, stationaryReferenceCurves],
  );
  const interactiveReferenceCurves = useMemo(
    () =>
      referenceCurves.filter(
        (curve) =>
          !filteredOutNodeIdSet.has(curve.sourceNodeId) &&
          !filteredOutNodeIdSet.has(curve.targetNodeId),
      ),
    [filteredOutNodeIdSet, referenceCurves],
  );
  const interactiveReferenceIdSet = useMemo(
    () => new Set(interactiveReferenceCurves.map((curve) => curve.id)),
    [interactiveReferenceCurves],
  );
  useEffect(() => {
    if (
      selectedReferenceId !== null &&
      !interactiveReferenceIdSet.has(selectedReferenceId)
    ) {
      setSelectedReferenceId(null);
    }
  }, [interactiveReferenceIdSet, selectedReferenceId]);
  const partitionCurvesByFilteredState = useCallback(
    (curves: readonly ReferenceCurve[]) => {
      const regular: ReferenceCurve[] = [];
      const dimmed: ReferenceCurve[] = [];
      for (const curve of curves) {
        (dimmedNodeIdSet.has(curve.sourceNodeId) ||
        dimmedNodeIdSet.has(curve.targetNodeId)
          ? dimmed
          : regular
        ).push(curve);
      }
      return { dimmed, regular };
    },
    [dimmedNodeIdSet],
  );
  const stationaryCurvesByFilteredState = useMemo(
    () => partitionCurvesByFilteredState(stationaryReferenceCurves),
    [partitionCurvesByFilteredState, stationaryReferenceCurves],
  );
  const movingCurvesByFilteredState = useMemo(
    () => partitionCurvesByFilteredState(movingReferenceCurves),
    [movingReferenceCurves, partitionCurvesByFilteredState],
  );
  const stationaryReferencePaths = useMemo(
    () => ({
      dimmed: buildBatchedReferencePaths(
        stationaryCurvesByFilteredState.dimmed,
        selectedReferenceId,
      ),
      regular: buildBatchedReferencePaths(
        stationaryCurvesByFilteredState.regular,
        selectedReferenceId,
      ),
    }),
    [selectedReferenceId, stationaryCurvesByFilteredState],
  );
  const movingReferencePaths = useMemo(
    () => ({
      dimmed: buildBatchedReferencePaths(
        movingCurvesByFilteredState.dimmed,
        selectedReferenceId,
      ),
      regular: buildBatchedReferencePaths(
        movingCurvesByFilteredState.regular,
        selectedReferenceId,
      ),
    }),
    [movingCurvesByFilteredState, selectedReferenceId],
  );
  const selection = useMemo(() => {
    const ids: string[] = [];
    const geometry = flowNodes.map((node) => {
      const hidden = node.hidden === true || filteredOutNodeIdSet.has(node.id);
      if (node.selected && !hidden && node.selectable !== false) ids.push(node.id);
      return {
        height: flowNodeHeight(node),
        hidden,
        id: node.id,
        selected: node.selected === true,
        width: flowNodeWidth(node),
        x: node.position.x,
        y: node.position.y,
      };
    });
    return { ids, boundary: selectedCanvasNodeBoundary(geometry) };
  }, [filteredOutNodeIdSet, flowNodes]);
  const selectedNodeBoundary = selection.boundary;

  const referenceSearchCandidates = useMemo(() => {
    if (referenceSearch === null) {
      return [];
    }
    return directory.targets(
      referenceSearch.sourceNodeId,
      referenceSearch.selectedTargetNodeIds,
      referenceSearch.query,
    ).sort((left, right) =>
      nodeDisplayLabel(left, labels.unnamed, labels.noContent).localeCompare(
        nodeDisplayLabel(right, labels.unnamed, labels.noContent),
      ),
    );
  }, [
    labels.noContent,
    labels.unnamed,
    directory,
    referenceSearch,
  ]);

  const referenceSearchCreationName = useMemo(() => {
    if (referenceSearch === null || referenceSearchCandidates.length > 0) {
      return null;
    }
    return directory.creationName(referenceSearch.query);
  }, [directory, referenceSearch, referenceSearchCandidates.length]);

  useEffect(() => {
    if (
      referenceSearch !== null &&
      filteredOutNodeIdSet.has(referenceSearch.sourceNodeId)
    ) {
      setReferenceSearch(null);
    }
  }, [filteredOutNodeIdSet, referenceSearch]);

  const sensitiveCodeContentByNodeId = useMemo(() => {
    return codePreviewSensitivityCacheRef.current.update(
      nodes,
      contentProcessorByNodeId,
      contentContainsSensitive,
    );
  }, [contentProcessorByNodeId, nodes]);

  useEffect(() => {
    setFlowNodes((current) => {
      const currentById = new Map(current.map((node) => [node.id, node]));
      return nodes.map((node, index) => {
        const savedLayout = layoutByNode.get(node.id);
        const currentNode = currentById.get(node.id);
        const targets = directory.outgoing.get(node.id);
        const sources = directory.incoming.get(node.id);
        const referencedNodes = directory.related(targets, outgoingPreviewLimit);
        const incomingCount = sources?.size ?? 0;
        const interactive = !filteredOutNodeIdSet.has(node.id);
        const manualWidth = savedLayout?.width !== undefined;
        const manualHeight = savedLayout?.height !== undefined;
        const manualSize = manualWidth || manualHeight;
        const contentProcessorId = contentProcessorByNodeId[node.id] ?? null;
        const usesCodePresentation = contentProcessorUsesCodePresentation(
          contentProcessorId,
        );
        const extensionId = contentProcessorExtensionId(contentProcessorId);
        const storedExtensionMetadata =
          extensionId === null ? undefined : extensionMetadata[extensionId];
        const nodeExtensionMetadata =
          storedExtensionMetadata === undefined
            ? null
            : {
                node: storedExtensionMetadata.byNodeId[node.id] ?? {},
                schemaVersion: storedExtensionMetadata.schemaVersion,
                workspace: storedExtensionMetadata.workspace,
              };
        const codeSourceContainsSensitive =
          sensitiveCodeContentByNodeId.get(node.id) ?? false;
        const editing = editingNodeId === node.id;
        const expanded = manualHeight || fitContentNodeId === node.id;
        const contentFullyRendered =
          editing || (!usesCodePresentation && expanded);
        const renderedContent = editing
          ? node.content
          : usesCodePresentation && expanded
            ? canvasExpandedCodeContentPreview(node.content)
            : contentFullyRendered
              ? node.content
              : canvasContentPreview(node.content);
        return {
          ...(currentNode ?? {}),
          connectable: interactive ? undefined : false,
          draggable: interactive ? undefined : false,
          id: node.id,
          type: "information",
          deletable: false,
          focusable: interactive ? undefined : false,
          position: savedLayout
            ? { x: savedLayout.x, y: savedLayout.y }
            : { x: 80 + (index % 4) * 300, y: 80 + Math.floor(index / 4) * 210 },
          selectable: interactive ? undefined : false,
          selected: interactive && (currentNode?.selected ?? false),
          style: {
            ...(manualHeight ? { height: savedLayout.height } : {}),
            ...(manualWidth ? { width: savedLayout.width } : {}),
            ...(!interactive
              ? {
                opacity: clampedUnmatchedNodeOpacity / 100,
                pointerEvents: "none" as const,
                }
              : {}),
          },
          zIndex: stackOrderByNode.get(node.id) ?? index,
          hidden: hiddenNodeIdSet.has(node.id),
          data: {
            name: node.name,
            content: renderedContent,
            directIncomingNodeIds: extensionId === null ? undefined : sources,
            directOutgoingNodeIds: extensionId === null ? undefined : targets,
            contentFullyRendered,
            contentTruncated: renderedContent !== node.content,
            contentProcessorId,
            codeSourceContainsSensitive,
            contentProcessorLabel: labels.contentProcessor,
            contentProcessorOptions,
            contentMarkerOptions,
            editMarkerLabel: labels.editMarker,
            markSelectionLabel: labels.markSelection,
            markerNoteLabel: labels.markerNote,
            markerNotePlaceholder: labels.markerNotePlaceholder,
            markerPayloadInvalidLabel: labels.markerPayloadInvalid,
            markerSelectionConflictLabel: labels.markerSelectionConflict,
            manualHeight,
            manualSize,
            manualWidth,
            removeMarkerLabel: labels.removeMarker,
            saveMarkerNoteLabel: labels.saveMarkerNote,
            fitNodeContentLabel: labels.fitNodeContent,
            unsupportedContentProcessorLabel: labels.unsupportedContentProcessor,
            contentLabel: labels.content,
            contentPlaceholder: labels.contentPlaceholder,
            enhancementLabels: labels.enhancementLabels,
            extensionBaseRevision,
            editing,
            extensionMetadata: nodeExtensionMetadata,
            interactive,
            nameConflict: nameConflictNodeIds.has(node.id),
            nameConflictLabel: labels.nameConflict,
            nameLabel: labels.name,
            namePlaceholder: labels.namePlaceholder,
            incomingReferenceCount: incomingCount,
            incomingReferencesLabel: labels.incomingReferences(
              incomingCount,
            ),
            referencedTargets: referencedNodes
              .map((target) => ({
                filterActive: referenceFilterNodeIdSet.has(target.id),
                id: target.id,
                label: nodeDisplayLabel(target, labels.unnamed, labels.noContent),
              }))
              .sort((left, right) => left.label.localeCompare(right.label)),
            collapsedIncomingReferenceLabel: (() => {
              const count =
                canvasReferencePresentation.collapsedIncomingByTarget.get(node.id) ?? 0;
              return count === 0 ? null : labels.collapsedIncomingReferences(count);
            })(),
            referencesLabel: labels.references,
            allTargetsLabel: targets && targets.size > outgoingPreviewLimit
              ? labels.allTargets(targets.size)
              : null,
            unnamedLabel: labels.unnamed,
            filterActive: referenceFilterNodeIdSet.has(node.id),
            filterByNodeLabel: labels.filterByNode,
            removeNodeFilterLabel: labels.removeNodeFilter,
            removeReferenceLabel: labels.removeReference,
            referenceRemovalBlocked: editorCommitBlockedNodeId !== null,
            sourceLabel: labels.sourceHandle,
            targetLabel: labels.targetHandle,
            onCommit: commitNodeAndScheduleAvoidance,
            onBrowseIncomingReferences: openIncomingReferenceBrowser,
            onContentChange: onNodeContentChange,
            onContentProcessorChange: onNodeContentProcessorChange,
            onExtensionMetadataChange: onNodeExtensionMetadataChange,
            onExtensionProposal: onNodeExtensionProposal,
            onManagedExtensionAction,
            onEditorCommitBlockedChange: updateEditorCommitBlocked,
            onRemoveReference: removeReference,
            onCopyCodeSource:
              codeSourceContainsSensitive && onCopySecret === null
                ? null
                : (containsSensitive) => copyCodeSource(node.id, containsSensitive),
            onCopyDerivedSecret:
              onCopySecret === null ? null : copyTextAsSecret,
            copyTitleLabel: labels.copyTitle,
            inspectLabel: labels.inspect,
            onInspect,
            onCopyTitle: copyTitle,
            onNameChange: onNodeNameChange,
            onFitNodeContent: fitNodeContent,
            onResizeEnd: commitNodeDimensions,
            onResizeStart: onNodeBringToFront,
            onToggleReferenceFilter,
          },
        };
      });
    });
  }, [
    contentMarkerOptions,
    contentProcessorByNodeId,
    contentProcessorOptions,
    copyCodeSource,
    copyTitle,
    copyTextAsSecret,
    commitNodeDimensions,
    commitNodeAndScheduleAvoidance,
    canvasReferencePresentation,
    editingNodeId,
    extensionBaseRevision,
    editorCommitBlockedNodeId,
    extensionMetadata,
    fitContentNodeId,
    clampedUnmatchedNodeOpacity,
    filteredOutNodeIdSet,
    hiddenNodeIdSet,
    fitNodeContent,
    directory,
    labels,
    layoutByNode,
    nameConflictNodeIds,
    nodes,
    onNodeContentChange,
    onNodeContentProcessorChange,
    onNodeExtensionMetadataChange,
    onNodeExtensionProposal,
    onManagedExtensionAction,
    onCopySecret,
    onNodeNameChange,
    onInspect,
    openIncomingReferenceBrowser,
    onToggleReferenceFilter,
    removeReference,
    referenceFilterNodeIdSet,
    setFlowNodes,
    sensitiveCodeContentByNodeId,
    stackOrderByNode,
    updateEditorCommitBlocked,
  ]);

  useEffect(() => {
    setPendingDeletionNodeIds((current) => {
      const next = current.filter((nodeId) => !filteredOutNodeIdSet.has(nodeId));
      return next.length === current.length ? current : next;
    });
    setContextMenu((current) =>
      current?.kind === "node" && filteredOutNodeIdSet.has(current.nodeId)
        ? null
        : current,
    );
  }, [filteredOutNodeIdSet]);

  useEffect(() => {
    if (incomingReferenceBrowser === null) {
      return;
    }
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (
        event.target instanceof globalThis.Node &&
        !incomingReferenceBrowserRef.current?.contains(event.target)
      ) {
        setIncomingReferenceBrowser(null);
      }
    };
    window.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => window.removeEventListener("pointerdown", closeOnOutsidePointer);
  }, [incomingReferenceBrowser]);

  useEffect(() => {
    if (contextMenu === null) {
      return;
    }

    const close = () => setContextMenu(null);
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        close();
      }
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (pendingDeletionNodeIds.length === 0) {
      return;
    }

    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPendingDeletionNodeIds([]);
      }
    };
    window.addEventListener("keydown", cancelOnEscape);
    return () => window.removeEventListener("keydown", cancelOnEscape);
  }, [pendingDeletionNodeIds.length]);

  useEffect(() => {
    const handleCanvasShortcut = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest(".node-inspector, .smart-reference-queue")) return;
      const key = event.key.toLowerCase();
      const canvasTransientControlFocused =
        key === "escape" &&
        event.target instanceof Element &&
        event.target.closest(
          ".graph-node-filter-button, .graph-node-reference-chip, .graph-node-incoming-button, .incoming-reference-browser",
        ) !== null;
      const modifierPressed = event.ctrlKey || event.metaKey;
      const placementClipboardShortcut =
        modifierPressed &&
        !event.altKey &&
        contextMenu === null &&
        (key === "c" || key === "x" || key === "v") &&
        !isTextEntryTarget(event.target) &&
        !(
          event.target instanceof Element &&
          event.target.closest("[role='dialog'], [role='menu'], [role='listbox']")
        );
      if (
        isCanvasShortcutBlockedTarget(event.target) &&
        !canvasTransientControlFocused &&
        !placementClipboardShortcut
      ) {
        return;
      }

      if (!modifierPressed && key === "?") {
        event.preventDefault();
        setShortcutHelpOpen((current) => !current);
        return;
      }
      if (key === "escape") {
        event.preventDefault();
        if (shortcutHelpOpen) {
          setShortcutHelpOpen(false);
          return;
        }
        if (incomingReferenceBrowser !== null) {
          setIncomingReferenceBrowser(null);
          return;
        }
        if (referenceSearch !== null) {
          setReferenceSearch(null);
          return;
        }
        if (contextMenu !== null) {
          setContextMenu(null);
          return;
        }
        if (pendingDeletionNodeIds.length > 0) {
          setPendingDeletionNodeIds([]);
          return;
        }
        const hadSelection =
          selectedReferenceId !== null ||
          flowNodesRef.current.some((node) => node.selected);
        setSelectedReferenceId(null);
        setFlowNodes((current) =>
          current.map((node) =>
            node.selected ? { ...node, selected: false } : node,
          ),
        );
        if (!hadSelection && nodeFiltersActive) {
          onClearNodeFilters();
        }
        return;
      }

      if (key === "home") {
        const visibleNodes = flowNodesRef.current.filter((node) => !node.hidden);
        if (visibleNodes.length > 0) {
          event.preventDefault();
          frameCanvasNodes(visibleNodes, 1);
        }
        return;
      }

      if (!modifierPressed && key === "f") {
        const selectedNodes = flowNodesRef.current.filter(
          (node) => node.selected && !node.hidden && node.selectable !== false,
        );
        if (selectedNodes.length > 0) {
          event.preventDefault();
          frameCanvasNodes(selectedNodes, 1.4);
        }
        return;
      }

      if (!modifierPressed && (key === "+" || key === "=")) {
        if (flowInstance !== null) {
          event.preventDefault();
          void flowInstance.zoomIn({ duration: 120 });
        }
        return;
      }

      if (!modifierPressed && (key === "-" || key === "_")) {
        if (flowInstance !== null) {
          event.preventDefault();
          void flowInstance.zoomOut({ duration: 120 });
        }
        return;
      }

      if (modifierPressed && key === "0") {
        if (flowInstance !== null) {
          event.preventDefault();
          void flowInstance.zoomTo(1, { duration: 120 });
        }
        return;
      }

      if (!modifierPressed && (key === "enter" || key === "f2")) {
        const selectedNodes = flowNodesRef.current.filter(
          (node) => node.selected && !node.hidden && node.selectable !== false,
        );
        if (selectedNodes.length === 1) {
          event.preventDefault();
          onEditNode(selectedNodes[0].id);
        }
        return;
      }

      if (modifierPressed && !event.altKey && (key === "c" || key === "x")) {
        const selectedNodeIds = flowNodesRef.current
          .filter(
            (node) => node.selected && !node.hidden && node.selectable !== false,
          )
          .map((node) => node.id);
        if (selectedNodeIds.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          onCaptureNodes(selectedNodeIds, key === "c" ? "copy" : "cut");
        }
        return;
      }

      if (modifierPressed && !event.altKey && key === "v" && canPasteNodes) {
        const center = canvasCenterPosition();
        if (center !== null) {
          event.preventDefault();
          event.stopPropagation();
          onPasteNodes(center);
        }
        return;
      }

      if (modifierPressed && key === "a") {
        event.preventDefault();
        setSelectedReferenceId(null);
        setFlowNodes((current) =>
          current.map((node) => ({
            ...node,
            selected: !node.hidden && node.selectable !== false,
          })),
        );
        return;
      }

      if (modifierPressed && key === "z") {
        if (historyBlocked) {
          return;
        }
        event.preventDefault();
        if (event.shiftKey) {
          onRedo();
        } else {
          onUndo();
        }
        return;
      }

      if (modifierPressed && key === "y") {
        if (historyBlocked) {
          return;
        }
        event.preventDefault();
        onRedo();
        return;
      }

      if (key === "delete" || key === "backspace") {
        const selectedNodeIds = flowNodesRef.current
          .filter(
            (node) => node.selected && !node.hidden && node.selectable !== false,
          )
          .map((node) => node.id);
        if (selectedNodeIds.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          setPendingDeletionNodeIds(selectedNodeIds);
          return;
        }
        if (
          selectedReferenceId !== null &&
          interactiveReferenceIdSet.has(selectedReferenceId)
        ) {
          event.preventDefault();
          event.stopPropagation();
          const edge = references.find((item) => referenceCurveId(item) === selectedReferenceId);
          if (edge) onReferenceChange({ ...edge, kind: "remove" });
          setSelectedReferenceId(null);
        }
      }
    };

    window.addEventListener("keydown", handleCanvasShortcut, true);
    return () => window.removeEventListener("keydown", handleCanvasShortcut, true);
  }, [
    canPasteNodes,
    canvasCenterPosition,
    contextMenu,
    frameCanvasNodes,
    flowInstance,
    historyBlocked,
    incomingReferenceBrowser,
    interactiveReferenceIdSet,
    nodeFiltersActive,
    onClearNodeFilters,
    onCaptureNodes,
    onEditNode,
    onPasteNodes,
    onRedo,
    onReferenceChange,
    onUndo,
    pendingDeletionNodeIds.length,
    references,
    referenceSearch,
    selectedReferenceId,
    setFlowNodes,
    shortcutHelpOpen,
  ]);

  const handleNodesChange = useCallback(
    (changes: NodeChange<InformationFlowNode>[]) => {
      applyNodeChanges(
        changes.filter(
          (change) =>
            change.type === "add" ||
            !filteredOutNodeIdSet.has(change.id) ||
            (change.type !== "position" &&
              change.type !== "select" &&
              change.type !== "remove"),
        ),
      );
    },
    [applyNodeChanges, filteredOutNodeIdSet],
  );

  const bringFlowNodeToFront = useCallback(
    (nodeId: string) => {
      if (filteredOutNodeIdSet.has(nodeId)) {
        return;
      }
      setFlowNodes((current) => {
        const target = current.find((node) => node.id === nodeId);
        if (target === undefined) {
          return current;
        }
        const maximumZIndex = current.reduce(
          (maximum, node) => Math.max(maximum, node.zIndex ?? 0),
          0,
        );
        if ((target.zIndex ?? 0) >= maximumZIndex) {
          return current;
        }
        return current.map((node) =>
          node.id === nodeId ? { ...node, zIndex: maximumZIndex + 1 } : node,
        );
      });
    },
    [filteredOutNodeIdSet, setFlowNodes],
  );

  const handleConnect = useCallback(
    (connection: Connection) => {
      if (connection.source === null || connection.target === null) {
        return;
      }
      if (
        filteredOutNodeIdSet.has(connection.source) ||
        filteredOutNodeIdSet.has(connection.target)
      ) {
        return;
      }

      onReferenceChange({
        kind: "add",
        sourceNodeId: connection.source,
        targetNodeId: connection.target,
      });
    },
    [filteredOutNodeIdSet, onReferenceChange],
  );

  const chooseReferenceSearchTarget = useCallback(
    (targetNodeId: string, closeAfterSelection: boolean) => {
      if (referenceSearch === null) {
        return;
      }
      if (filteredOutNodeIdSet.has(referenceSearch.sourceNodeId)) {
        return;
      }
      onReferenceChange({ kind: "add", sourceNodeId: referenceSearch.sourceNodeId, targetNodeId });
      if (closeAfterSelection) {
        setReferenceSearch(null);
        return;
      }
      setReferenceSearch({
        ...referenceSearch,
        activeIndex: 0,
        query: "",
        selectedTargetNodeIds: [
          ...referenceSearch.selectedTargetNodeIds,
          targetNodeId,
        ],
      });
    },
    [onReferenceChange, filteredOutNodeIdSet, referenceSearch],
  );

  const createReferenceSearchTarget = useCallback(
    () => {
      if (
        referenceSearch === null ||
        referenceSearchCreationName === null ||
        filteredOutNodeIdSet.has(referenceSearch.sourceNodeId)
      ) {
        return;
      }
      const nodeId = onCreateReferencedNode(
        referenceSearch.sourceNodeId,
        referenceSearchCreationName,
        referenceSearch.dropPosition,
      );
      if (nodeId === null) {
        return;
      }
      setReferenceSearch(null);
    },
    [
      filteredOutNodeIdSet,
      onCreateReferencedNode,
      referenceSearch,
      referenceSearchCreationName,
    ],
  );

  const handleConnectEnd = useCallback(
    (
      event: MouseEvent | TouchEvent,
      connectionState: FinalConnectionState,
    ) => {
      const sourceNodeId = connectionSourceRef.current;
      connectionSourceRef.current = null;
      const targetElement = event.target instanceof Element ? event.target : null;
      const droppedOnEmptyCanvas =
        targetElement !== null &&
        (targetElement.classList.contains("react-flow__pane") ||
          targetElement.closest(".react-flow__background") !== null);
      if (
        sourceNodeId === null ||
        filteredOutNodeIdSet.has(sourceNodeId) ||
        connectionState.isValid === true ||
        connectionState.toNode !== null ||
        !droppedOnEmptyCanvas ||
        !(event instanceof MouseEvent)
      ) {
        return;
      }

      const bounds = containerRef.current?.getBoundingClientRect();
      if (bounds === undefined || flowInstance === null) {
        return;
      }
      const popoverWidth = 300;
      const popoverHeight = 330;
      setReferenceSearch({
        activeIndex: 0,
        dropPosition: flowInstance.screenToFlowPosition({
          x: event.clientX,
          y: event.clientY,
        }),
        left: Math.min(
          Math.max(8, event.clientX - bounds.left),
          Math.max(8, bounds.width - popoverWidth - 8),
        ),
        query: "",
        selectedTargetNodeIds: [],
        sourceNodeId,
        top: Math.min(
          Math.max(8, event.clientY - bounds.top),
          Math.max(8, bounds.height - popoverHeight - 8),
        ),
      });
    },
    [filteredOutNodeIdSet, flowInstance],
  );

  const handleNodeDragStop = useCallback(
    (
      _event: MouseEvent | TouchEvent,
      node: InformationFlowNode,
      draggedNodes: InformationFlowNode[],
    ) => {
      setDraggingNodeIds([]);
      if (filteredOutNodeIdSet.has(node.id)) {
        return;
      }
      const movedNodes = (draggedNodes.length > 0 ? draggedNodes : [node]).filter(
        (movedNode) => !filteredOutNodeIdSet.has(movedNode.id),
      );
      const nextLayout = finalizeNodeDragLayout(
        layout,
        movedNodes,
        node.id,
      );
      if (nextLayout !== layout) {
        onLayoutChange(nextLayout);
      }
    },
    [filteredOutNodeIdSet, layout, onLayoutChange],
  );

  const positionContextMenu = useCallback((
    clientX: number,
    clientY: number,
    estimatedHeight = 70,
  ) => {
    const bounds = containerRef.current?.getBoundingClientRect();
    if (!bounds) {
      return { left: 0, top: 0 };
    }

    return {
      left: Math.min(clientX - bounds.left, Math.max(8, bounds.width - 190)),
      top: Math.min(
        clientY - bounds.top,
        Math.max(8, bounds.height - estimatedHeight - 8),
      ),
    };
  }, []);

  const handlePaneContextMenu = useCallback(
    (event: MouseEvent | ReactMouseEvent<Element, MouseEvent>) => {
      event.preventDefault();
      if (flowInstance === null) {
        return;
      }
      setSelectedReferenceId(null);
      const menuPosition = positionContextMenu(event.clientX, event.clientY);
      setContextMenu({
        kind: "pane",
        ...menuPosition,
        position: flowInstance.screenToFlowPosition({
          x: event.clientX,
          y: event.clientY,
        }),
      });
    },
    [flowInstance, positionContextMenu],
  );

  const handleNodeContextMenu: NodeMouseHandler<InformationFlowNode> = useCallback(
    (event, node) => {
      event.preventDefault();
      event.stopPropagation();
      if (filteredOutNodeIdSet.has(node.id)) {
        return;
      }
      setSelectedReferenceId(null);
      onNodeBringToFront(node.id);
      const currentSelectedNodeIds = flowNodesRef.current
        .filter(
          (candidate) =>
            candidate.selected &&
            !candidate.hidden &&
            candidate.selectable !== false,
        )
        .map((candidate) => candidate.id);
      const selectedNodeIds = contextMenuSelectionRef.current.includes(node.id)
        ? contextMenuSelectionRef.current
        : currentSelectedNodeIds;
      contextMenuSelectionRef.current = [];
      setContextMenu({
        kind: "node",
        ...positionContextMenu(event.clientX, event.clientY, 430),
        nodeId: node.id,
        nodeIds:
          selectedNodeIds.length > 1 ? selectedNodeIds : [node.id],
      });
    },
    [filteredOutNodeIdSet, onNodeBringToFront, positionContextMenu],
  );

  const createAtCenter = useCallback(() => {
    const bounds = containerRef.current?.getBoundingClientRect();
    if (bounds && flowInstance) {
      onCreateNode(
        flowInstance.screenToFlowPosition({
          x: bounds.left + bounds.width / 2,
          y: bounds.top + bounds.height / 2,
        }),
      );
    }
  }, [flowInstance, onCreateNode]);

  const updateCanvasSelectionGesture = useCallback(
    (gesture: CanvasSelectionGesture, currentViewport?: Viewport) => {
      const bounds = containerRef.current?.getBoundingClientRect();
      if (bounds === undefined || flowInstance === null) {
        return;
      }
      const viewportForSelection = currentViewport ?? flowInstance.getViewport();
      const endFlow = {
        x:
          (gesture.currentClient.x - bounds.left - viewportForSelection.x) /
          viewportForSelection.zoom,
        y:
          (gesture.currentClient.y - bounds.top - viewportForSelection.y) /
          viewportForSelection.zoom,
      };
      const flowRectangle = canvasSelectionRectangle(gesture.startFlow, endFlow);
      const selectedNodeIds = nodesIntersectingCanvasSelection(
        flowNodesRef.current.map((node) => ({
          height: flowNodeHeight(node),
          hidden: node.hidden === true || filteredOutNodeIdSet.has(node.id),
          id: node.id,
          width: flowNodeWidth(node),
          x: node.position.x,
          y: node.position.y,
        })),
        flowRectangle,
      );
      setFlowNodes((current) => {
        let changed = false;
        const next = current.map((node) => {
          const selected = selectedNodeIds.has(node.id);
          if (Boolean(node.selected) === selected) {
            return node;
          }
          changed = true;
          return { ...node, selected };
        });
        return changed ? next : current;
      });

      const startScreen = {
        x: gesture.startFlow.x * viewportForSelection.zoom + viewportForSelection.x,
        y: gesture.startFlow.y * viewportForSelection.zoom + viewportForSelection.y,
      };
      const currentScreen = {
        x: gesture.currentClient.x - bounds.left,
        y: gesture.currentClient.y - bounds.top,
      };
      setCanvasSelection(canvasSelectionRectangle(startScreen, currentScreen));
    },
    [filteredOutNodeIdSet, flowInstance, setFlowNodes],
  );

  const startCanvasSelectionAutoPan = useCallback(
    (gesture: CanvasSelectionGesture) => {
      const step = () => {
        if (canvasSelectionGestureRef.current !== gesture || !gesture.moved) {
          gesture.animationFrameId = null;
          return;
        }
        const bounds = containerRef.current?.getBoundingClientRect();
        if (bounds !== undefined && flowInstance !== null) {
          const delta = canvasSelectionAutoPanDelta(
            {
              x: gesture.currentClient.x - bounds.left,
              y: gesture.currentClient.y - bounds.top,
            },
            { height: bounds.height, width: bounds.width },
          );
          const direction = `${Math.sign(delta.x)},${Math.sign(delta.y)}`;
          if (delta.x === 0 && delta.y === 0) {
            gesture.autoPanDirection = null;
            gesture.autoPanStartedAt = null;
          } else if (gesture.autoPanDirection !== direction) {
            gesture.autoPanDirection = direction;
            gesture.autoPanStartedAt = performance.now();
          } else if (
            gesture.autoPanStartedAt !== null &&
            performance.now() - gesture.autoPanStartedAt >=
              canvasSelectionAutoPanDelayMs
          ) {
            const currentViewport = flowInstance.getViewport();
            const nextViewport = {
              x: currentViewport.x + delta.x,
              y: currentViewport.y + delta.y,
              zoom: currentViewport.zoom,
            };
            void flowInstance.setViewport(nextViewport, { duration: 0 });
            updateCanvasSelectionGesture(gesture, nextViewport);
          }
        }
        gesture.animationFrameId = window.requestAnimationFrame(step);
      };
      gesture.animationFrameId = window.requestAnimationFrame(step);
    },
    [flowInstance, updateCanvasSelectionGesture],
  );

  const finishCanvasSelectionGesture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
      const gesture = canvasSelectionGestureRef.current;
      if (gesture === null || gesture.pointerId !== event.pointerId) {
        return false;
      }
      if (!cancelled) {
        gesture.currentClient = { x: event.clientX, y: event.clientY };
      }
      if (gesture.animationFrameId !== null) {
        window.cancelAnimationFrame(gesture.animationFrameId);
      }
      if (gesture.moved) {
        updateCanvasSelectionGesture(gesture);
      }
      canvasSelectionGestureRef.current = null;
      setCanvasSelection(null);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      event.preventDefault();
      event.stopPropagation();
      return true;
    },
    [updateCanvasSelectionGesture],
  );

  const handleCanvasPointerDownCapture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const target = event.target instanceof Element ? event.target : null;
      contextMenuSelectionRef.current =
        event.button === 2
          ? flowNodesRef.current
              .filter(
                (node) =>
                  node.selected && !node.hidden && node.selectable !== false,
              )
              .map((node) => node.id)
          : [];
      const selectionSurface =
        target !== null &&
        (target.classList.contains("react-flow__pane") ||
          target.closest(".react-flow__background") !== null);
      if (pointSelection !== null) {
        canvasPointerGestureRef.current = null;
        canvasSelectionGestureRef.current = null;
        return;
      }
      if (
        event.button === 0 &&
        event.shiftKey &&
        selectionSurface &&
        flowInstance !== null
      ) {
        const startClient = { x: event.clientX, y: event.clientY };
        canvasPointerGestureRef.current = null;
        canvasSelectionGestureRef.current = {
          animationFrameId: null,
          autoPanDirection: null,
          autoPanStartedAt: null,
          currentClient: startClient,
          moved: false,
          pointerId: event.pointerId,
          startClient,
          startFlow: flowInstance.screenToFlowPosition(startClient),
        };
        setContextMenu(null);
        setSelectedReferenceId(null);
        event.currentTarget.setPointerCapture(event.pointerId);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (
        event.button !== 0 ||
        event.shiftKey ||
        event.ctrlKey ||
        event.metaKey ||
        target === null ||
        target.closest(
          ".react-flow__node, .react-flow__controls, .react-flow__minimap, .canvas-action-panel, .reference-search-popover, button, input, textarea",
        ) !== null
      ) {
        canvasPointerGestureRef.current = null;
        return;
      }
      canvasPointerGestureRef.current = {
        moved: false,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
      };
    },
    [flowInstance, pointSelection],
  );

  const handleCanvasPointerMoveCapture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const selectionGesture = canvasSelectionGestureRef.current;
      if (
        selectionGesture !== null &&
        selectionGesture.pointerId === event.pointerId
      ) {
        selectionGesture.currentClient = { x: event.clientX, y: event.clientY };
        if (
          !selectionGesture.moved &&
          Math.hypot(
            event.clientX - selectionGesture.startClient.x,
            event.clientY - selectionGesture.startClient.y,
          ) > 4
        ) {
          selectionGesture.moved = true;
          updateCanvasSelectionGesture(selectionGesture);
          startCanvasSelectionAutoPan(selectionGesture);
        } else if (selectionGesture.moved) {
          updateCanvasSelectionGesture(selectionGesture);
        }
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const gesture = canvasPointerGestureRef.current;
      if (gesture === null || gesture.pointerId !== event.pointerId || gesture.moved) {
        return;
      }
      if (
        Math.hypot(event.clientX - gesture.startX, event.clientY - gesture.startY) > 4
      ) {
        gesture.moved = true;
      }
    },
    [startCanvasSelectionAutoPan, updateCanvasSelectionGesture],
  );

  const handleCanvasPointerUpCapture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      finishCanvasSelectionGesture(event, false);
    },
    [finishCanvasSelectionGesture],
  );

  const handleCanvasPointerCancelCapture = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!finishCanvasSelectionGesture(event, true)) {
        canvasPointerGestureRef.current = null;
      }
    },
    [finishCanvasSelectionGesture],
  );

  const handleCanvasClickCapture = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (pointSelection !== null) {
        canvasPointerGestureRef.current = null;
        return;
      }
      const gesture = canvasPointerGestureRef.current;
      canvasPointerGestureRef.current = null;
      if (gesture === null || gesture.moved || flowInstance === null) {
        return;
      }
      const point = flowInstance.screenToFlowPosition({
        x: event.clientX,
        y: event.clientY,
      });
      const zoom = flowInstance.getViewport().zoom;
      const selected = findReferenceCurveAtPoint(
        interactiveReferenceCurves,
        point,
        9 / zoom,
      );
      if (selected === null) {
        setSelectedReferenceId(null);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setSelectedReferenceId(selected.id);
      setFlowNodes((current) =>
        current.map((node) => (node.selected ? { ...node, selected: false } : node)),
      );
    },
    [flowInstance, interactiveReferenceCurves, pointSelection, setFlowNodes],
  );

  const emptyStateLabel =
    nodes.length === 0
      ? labels.empty
      : filteredNodeIds.size === 0 && navigationFocusNodeId === null && editingNodeId === null
        ? labels.noMatches
        : null;
  const pendingDeletionNodes = pendingDeletionNodeIds
    .map((nodeId) => nodes.find((node) => node.id === nodeId))
    .filter((node): node is InformationNode => node !== undefined);

  const controlLabels = useCanvasControlLabels();

  return (
    <div
      className="graph-canvas"
      data-theme={appearanceTheme}
      data-flow-ready={flowInstance !== null}
      data-point-selection={pointSelection !== null}
      data-space-pan={spacePanActive}
      data-testid="graph-canvas"
      onClickCapture={handleCanvasClickCapture}
      onContextMenu={(event) => event.preventDefault()}
      onPointerCancelCapture={handleCanvasPointerCancelCapture}
      onPointerDownCapture={handleCanvasPointerDownCapture}
      onPointerMoveCapture={handleCanvasPointerMoveCapture}
      onPointerUpCapture={handleCanvasPointerUpCapture}
      ref={containerRef}
    >
      <TotpSecondClockProvider prepareNextCopy={onPrepareNextTotpCopy}>
        <ReactFlow<InformationFlowNode, Edge>
        ariaLabelConfig={controlLabels}
        colorMode={appearanceTheme === "starry-dark" ? "dark" : "light"}
        deleteKeyCode={["Backspace", "Delete"]}
        edges={noFlowEdges}
        edgesReconnectable={false}
        elementsSelectable={!spacePanActive && pointSelection === null}
        elevateNodesOnSelect={false}
        defaultViewport={viewport ?? defaultCanvasViewport}
        fitView={viewport === null && focusRequest === null}
        fitViewOptions={{ maxZoom: 1, padding: 0.25 }}
        maxZoom={maximumCanvasZoom}
        minZoom={minimumCanvasZoom}
        nodeTypes={nodeTypes}
        nodes={flowNodes}
        nodesConnectable={!spacePanActive && pointSelection === null}
        nodesDraggable={!spacePanActive && pointSelection === null}
        onlyRenderVisibleElements
        onConnect={handleConnect}
        onConnectEnd={handleConnectEnd}
        onConnectStart={(_event, params) => {
          connectionSourceRef.current =
            params.handleType === "source" &&
            params.nodeId !== null &&
            !filteredOutNodeIdSet.has(params.nodeId)
              ? params.nodeId
              : null;
        }}
        onInit={setFlowInstance}
        onNodeContextMenu={handleNodeContextMenu}
        onNodeClick={(_event, node) => {
          if (filteredOutNodeIdSet.has(node.id)) {
            return;
          }
          setSelectedReferenceId(null);
          onNodeBringToFront(node.id);
        }}
        onNodeDoubleClick={(_event, node) => {
          if (!filteredOutNodeIdSet.has(node.id)) {
            onEditNode(node.id);
          }
        }}
        onNodeDragStart={(_event, node, draggedNodes) => {
          if (filteredOutNodeIdSet.has(node.id)) {
            setDraggingNodeIds([]);
            return;
          }
          setDraggingNodeIds(
            Array.from(
              new Set(
                (draggedNodes.length > 0 ? draggedNodes : [node]).map(
                  (draggedNode) => draggedNode.id,
                ),
              ),
            ),
          );
          bringFlowNodeToFront(node.id);
        }}
        onNodeDragStop={handleNodeDragStop}
        onNodesChange={handleNodesChange}
        onMoveEnd={(_event, nextViewport) => onViewportChange(nextViewport)}
        onPaneClick={(event) => {
          if (pointSelection !== null && flowInstance !== null) {
            pointSelection.onSelect(
              flowInstance.screenToFlowPosition({
                x: event.clientX,
                y: event.clientY,
              }),
            );
            return;
          }
          setContextMenu(null);
          setSelectedReferenceId(null);
        }}
        onPaneContextMenu={
          pointSelection === null ? handlePaneContextMenu : undefined
        }
        // 空格由 spacePanActive 禁用节点操作；库的平移激活键还会强制滚轮平移。
        panActivationKeyCode={null}
        panOnDrag={spacePanActive || pointSelection === null ? [0, 1] : [1]}
        proOptions={{ hideAttribution: true }}
        multiSelectionKeyCode={["Control", "Shift"]}
        selectionKeyCode={null}
        zoomOnDoubleClick={false}
        zIndexMode="manual"
      >
        <ViewportPortal>
          <svg
            aria-hidden="true"
            className="graph-reference-layer"
            height="1"
            width="1"
          >
            {stationaryReferencePaths.dimmed.normal.length > 0 && (
              <path
                className="graph-reference-path graph-reference-path-dimmed"
                d={stationaryReferencePaths.dimmed.normal}
                style={{ opacity: clampedUnmatchedNodeOpacity / 100 }}
              />
            )}
            {stationaryReferencePaths.dimmed.selected.length > 0 && (
              <path
                className="graph-reference-path graph-reference-path-selected graph-reference-path-dimmed"
                d={stationaryReferencePaths.dimmed.selected}
                style={{ opacity: clampedUnmatchedNodeOpacity / 100 }}
              />
            )}
            <path
              className="graph-reference-path"
              d={stationaryReferencePaths.regular.normal}
            />
            {stationaryReferencePaths.regular.selected.length > 0 && (
              <path
                className="graph-reference-path graph-reference-path-selected"
                d={stationaryReferencePaths.regular.selected}
              />
            )}
            {movingReferencePaths.dimmed.normal.length > 0 && (
              <path
                className="graph-reference-path graph-reference-path-dimmed"
                d={movingReferencePaths.dimmed.normal}
                style={{ opacity: clampedUnmatchedNodeOpacity / 100 }}
              />
            )}
            {movingReferencePaths.dimmed.selected.length > 0 && (
              <path
                className="graph-reference-path graph-reference-path-selected graph-reference-path-dimmed"
                d={movingReferencePaths.dimmed.selected}
                style={{ opacity: clampedUnmatchedNodeOpacity / 100 }}
              />
            )}
            {movingReferencePaths.regular.normal.length > 0 && (
              <path
                className="graph-reference-path"
                d={movingReferencePaths.regular.normal}
              />
            )}
            {movingReferencePaths.regular.selected.length > 0 && (
              <path
                className="graph-reference-path graph-reference-path-selected"
                d={movingReferencePaths.regular.selected}
              />
            )}
          </svg>
          {selectedNodeBoundary !== null && (
            <div
              aria-hidden="true"
              className="graph-selected-nodes-boundary"
              data-testid="selected-node-boundary"
              style={{
                height: selectedNodeBoundary.height,
                transform: `translate(${selectedNodeBoundary.x}px, ${selectedNodeBoundary.y}px)`,
                width: selectedNodeBoundary.width,
              }}
            />
          )}
        </ViewportPortal>
        <Background color="var(--grid-dot)" gap={24} size={1.05} variant={BackgroundVariant.Dots} />
        {nodes.length > 0 && (
          <MiniMap
            className="graph-minimap"
            maskColor="var(--map-mask)"
            nodeColor="var(--accent-soft)"
            nodeStrokeColor="var(--accent)"
            pannable
            zoomable
          />
        )}
        <CanvasControls />
        {pointSelection !== null && (
          <Panel
            className="canvas-point-selection-panel"
            data-testid="canvas-point-selection"
            position="top-center"
          >
            <Crosshair aria-hidden="true" size={16} />
            <span>{pointSelection.instruction}</span>
            <button onClick={pointSelection.onCancel} type="button">
              {pointSelection.cancelLabel}
            </button>
          </Panel>
        )}
        {selection.ids.length > 1 && pointSelection === null && editingNodeId === null && (
          <Panel className="selection-actions" position="bottom-center" data-testid="selection-actions">
            <strong>{labels.selectionCount(selection.ids.length)}</strong>
            <button type="button" onClick={() => openSmartArrangement(selection.ids)}>
              <LayoutGrid size={15} />{labels.arrangeSelection}
            </button>
            <button type="button" onClick={() => onAnalyzeNodes(selection.ids)}>
              <Sparkles size={15} />{labels.smartReference}
            </button>
            <button type="button" onClick={() => onRequestCanvasTransfer(selection.ids, "cut", canvasViewportSize())}>
              <Scissors size={15} />{labels.moveSelection}
            </button>
          </Panel>
        )}
        <Panel className="canvas-action-panel" position="top-right">
          {pointSelection === null && directory.byId.size > nodes.length && (
            <button className="canvas-icon-button" type="button" data-testid="canvas-add-existing"
              aria-label={labels.addExisting} title={labels.addExisting} onClick={onOpenLibrary}>
              <Library size={17} />
            </button>
          )}
          <button
            aria-label={labels.undo}
            className="canvas-icon-button"
            disabled={historyBlocked || !canUndo}
            onClick={onUndo}
            title={labels.undo}
            type="button"
          >
            <Undo2 size={18} />
          </button>
          <button
            aria-label={labels.redo}
            className="canvas-icon-button"
            disabled={historyBlocked || !canRedo}
            onClick={onRedo}
            title={labels.redo}
            type="button"
          >
            <Redo2 size={18} />
          </button>
          <button
            aria-label={labels.createNode}
            className="canvas-icon-button"
            data-testid="create-node"
            onClick={createAtCenter}
            title={labels.createNode}
            type="button"
          >
            <Plus size={18} />
          </button>
          <button
            aria-expanded={shortcutHelpOpen}
            aria-label={labels.shortcuts.open}
            className="canvas-icon-button"
            data-testid="canvas-shortcuts-toggle"
            onClick={() => setShortcutHelpOpen((current) => !current)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && shortcutHelpOpen) {
                event.preventDefault();
                setShortcutHelpOpen(false);
              }
            }}
            title={labels.shortcuts.open}
            type="button"
          >
            <Keyboard size={18} />
          </button>
          {shortcutHelpOpen && (
            <aside
              aria-label={labels.shortcuts.title}
              className="canvas-shortcuts-popover nowheel nopan"
              data-testid="canvas-shortcuts-popover"
              ref={shortcutPopoverRef}
              style={{ maxHeight: shortcutHelpMaxHeight }}
            >
              <strong>{labels.shortcuts.title}</strong>
              <dl>
                {labels.shortcuts.items.map((item) => (
                  <div key={item.id}>
                    <dt>{item.action}</dt>
                    <dd><kbd>{item.keys}</kbd></dd>
                  </div>
                ))}
              </dl>
            </aside>
          )}
        </Panel>
        </ReactFlow>
      </TotpSecondClockProvider>

      {canvasSelection !== null && (
        <div
          aria-hidden="true"
          className="graph-canvas-selection"
          data-testid="canvas-selection-marquee"
          style={{
            height: canvasSelection.height,
            transform: `translate(${canvasSelection.x}px, ${canvasSelection.y}px)`,
            width: canvasSelection.width,
          }}
        />
      )}

      {incomingReferenceBrowser !== null &&
        incomingReferenceBrowserTarget !== undefined && (
          <div
            aria-label={labels.incomingReferenceBrowserTitle}
            className="incoming-reference-browser"
            data-testid="incoming-reference-browser"
            onPointerDown={(event) => event.stopPropagation()}
            ref={incomingReferenceBrowserRef}
            role="dialog"
            style={{
              left: incomingReferenceBrowser.left,
              top: incomingReferenceBrowser.top,
            }}
          >
            <header className="incoming-reference-browser-header">
              <div>
                <strong>{labels.incomingReferenceBrowserTitle}</strong>
                <span>
                  {nodeDisplayLabel(
                    incomingReferenceBrowserTarget,
                    labels.unnamed,
                    labels.noContent,
                  )}
                </span>
              </div>
              <button
                aria-label={labels.cancel}
                onClick={() => setIncomingReferenceBrowser(null)}
                title={labels.cancel}
                type="button"
              >
                <X aria-hidden="true" size={15} />
              </button>
            </header>
            <label className="incoming-reference-browser-search">
              <Search aria-hidden="true" size={14} />
              <input
                aria-label={labels.incomingReferenceBrowserSearch}
                autoFocus
                onChange={(event) =>
                  setIncomingReferenceBrowser((current) =>
                    current === null
                      ? null
                      : { ...current, query: event.target.value },
                  )
                }
                placeholder={labels.incomingReferenceBrowserSearch}
                value={incomingReferenceBrowser.query}
              />
            </label>
            <div className="incoming-reference-browser-list">
              {visibleIncomingReferenceBrowserSources.length === 0 ? (
                <p>{labels.incomingReferenceBrowserNoMatches}</p>
              ) : (
                visibleIncomingReferenceBrowserSources.map((sourceNode) => {
                  const sourceLabel = nodeDisplayLabel(
                    sourceNode,
                    labels.unnamed,
                    labels.noContent,
                  );
                  return (
                    <button
                      aria-label={labels.incomingReferenceFocus(sourceLabel)}
                      key={sourceNode.id}
                      onClick={() =>
                        focusIncomingReferenceSource(sourceNode.id)
                      }
                      type="button"
                    >
                      <Link2 aria-hidden="true" size={13} />
                      <span>{sourceLabel}</span>
                    </button>
                  );
                })
              )}
            </div>
            {(canvasReferencePresentation.collapsedIncomingByTarget.get(
              incomingReferenceBrowser.targetNodeId,
            ) ?? 0) > 0 && (
              <p className="incoming-reference-browser-note">
                {labels.collapsedIncomingReferences(
                  canvasReferencePresentation.collapsedIncomingByTarget.get(
                    incomingReferenceBrowser.targetNodeId,
                  ) ?? 0,
                )}
              </p>
            )}
            <footer className="incoming-reference-browser-footer">
              <span>
                {labels.incomingReferenceBrowserShowing(
                  visibleIncomingReferenceBrowserSources.length,
                  incomingReferenceBrowserMatches.length,
                )}
              </span>
              <button
                onClick={() => {
                  onToggleReferenceFilter(
                    incomingReferenceBrowser.targetNodeId,
                  );
                  setIncomingReferenceBrowser(null);
                }}
                type="button"
              >
                <Filter aria-hidden="true" size={13} />
                <span>
                  {referenceFilterNodeIdSet.has(
                    incomingReferenceBrowser.targetNodeId,
                  )
                    ? labels.removeNodeFilter
                    : labels.incomingReferenceBrowserFilter}
                </span>
              </button>
            </footer>
          </div>
        )}

      {referenceSearch !== null && (
        <div
          className="reference-search-popover"
          onPointerDown={(event) => event.stopPropagation()}
          ref={referenceSearchPopoverRef}
          style={{ left: referenceSearch.left, top: referenceSearch.top }}
        >
          <label className="reference-search-input-shell">
            <Search aria-hidden="true" size={15} />
            <input
              aria-activedescendant={
                referenceSearchCandidates[referenceSearch.activeIndex] === undefined
                  ? referenceSearchCreationName === null
                    ? undefined
                    : "reference-search-create-option"
                  : `reference-search-option-${referenceSearchCandidates[referenceSearch.activeIndex].id}`
              }
              aria-autocomplete="list"
              aria-controls="reference-search-results"
              aria-expanded="true"
              aria-label={labels.referenceSearchLabel}
              onChange={(event) =>
                setReferenceSearch((current) =>
                  current === null
                    ? null
                    : { ...current, activeIndex: 0, query: event.target.value },
                )
              }
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) {
                  return;
                }
                const command = referenceSearchCommand(event.key);
                if (command === null) {
                  return;
                }
                event.preventDefault();
                event.stopPropagation();
                if (command === "close") {
                  setReferenceSearch(null);
                  return;
                }
                if (command === "move-next" || command === "move-previous") {
                  if (referenceSearchCandidates.length === 0) {
                    return;
                  }
                  const offset = command === "move-next" ? 1 : -1;
                  setReferenceSearch((current) =>
                    current === null
                      ? null
                      : {
                          ...current,
                          activeIndex:
                            (current.activeIndex +
                              offset +
                              referenceSearchCandidates.length) %
                            referenceSearchCandidates.length,
                        },
                  );
                  return;
                }
                const candidate =
                  referenceSearchCandidates[referenceSearch.activeIndex];
                if (candidate !== undefined) {
                  chooseReferenceSearchTarget(
                    candidate.id,
                    command === "select-and-close",
                  );
                } else if (referenceSearchCreationName !== null) {
                  if (shouldCreateMissingReferenceTarget(command)) {
                    createReferenceSearchTarget();
                  }
                } else if (command === "select-and-close") {
                  setReferenceSearch(null);
                }
              }}
              placeholder={labels.referenceSearchPlaceholder}
              ref={referenceSearchInputRef}
              role="combobox"
              value={referenceSearch.query}
            />
          </label>
          <div
            aria-label={labels.referenceSearchLabel}
            className="reference-search-results"
            id="reference-search-results"
            role="listbox"
          >
            {referenceSearchCandidates.length === 0 ? (
              referenceSearchCreationName === null ? (
                <p className="reference-search-empty">{labels.referenceSearchEmpty}</p>
              ) : (
                <button
                  aria-selected="true"
                  className="reference-search-option reference-search-create-option"
                  data-active="true"
                  id="reference-search-create-option"
                  onClick={createReferenceSearchTarget}
                  role="option"
                  type="button"
                >
                  <Plus aria-hidden="true" size={15} />
                  <strong>
                    {labels.referenceSearchCreate(referenceSearchCreationName)}
                  </strong>
                </button>
              )
            ) : (
              referenceSearchCandidates.map((node, index) => (
                <button
                  aria-selected={index === referenceSearch.activeIndex}
                  className="reference-search-option"
                  data-active={index === referenceSearch.activeIndex}
                  id={`reference-search-option-${node.id}`}
                  key={node.id}
                  onClick={() => chooseReferenceSearchTarget(node.id, false)}
                  onMouseEnter={() =>
                    setReferenceSearch((current) =>
                      current === null ? null : { ...current, activeIndex: index },
                    )
                  }
                  role="option"
                  type="button"
                >
                  <strong>{node.name ?? labels.unnamed}</strong>
                  {node.name === null && (
                    <span>{compactNodeContent(node) || labels.noContent}</span>
                  )}
                </button>
              ))
            )}
          </div>
          <p className="reference-search-hint">
            {referenceSearchCreationName === null
              ? labels.referenceSearchHint
              : labels.referenceSearchCreateHint}
          </p>
        </div>
      )}

      {emptyStateLabel !== null && pointSelection === null && (
        <div className="graph-empty" aria-live="polite">
          {nodes.length === 0 ? (
            <>
              <CanvasIllustration />
              <h2>{emptyStateLabel}</h2>
              <p>{labels.emptyHint}</p>
              <button className="primary-button" type="button" onClick={createAtCenter} disabled={!flowInstance}>
                <Plus size={17} aria-hidden="true" />{labels.firstNode}
              </button>
              {directory.byId.size > 0 && (
                <button type="button" className="text-action" data-testid="empty-open-library" onClick={onOpenLibrary}>
                  {labels.addExisting}
                </button>
              )}
            </>
          ) : (
            <span className="empty-search-result">{emptyStateLabel}</span>
          )}
        </div>
      )}

      {contextMenu !== null && (
        <div
          className="graph-context-menu"
          data-kind={contextMenu.kind}
          onPointerDown={(event) => event.stopPropagation()}
          style={{ left: contextMenu.left, top: contextMenu.top }}
        >
          {contextMenu.kind === "pane" ? (
            <>
              <button
                onClick={() => {
                  onCreateNode(contextMenu.position);
                  setContextMenu(null);
                }}
                type="button"
              >
                <Plus size={16} />
                <span>{labels.createNode}</span>
              </button>
              {canPasteNodes && (
                <button
                  data-testid="paste-nodes-context-action"
                  onClick={() => {
                    onPasteNodes(contextMenu.position);
                    setContextMenu(null);
                  }}
                  type="button"
                >
                  <Copy size={16} />
                  <span>{labels.pasteNodes}</span>
                </button>
              )}
            </>
          ) : (
            <>
              <button
                onClick={() => {
                  onEditNode(contextMenu.nodeId);
                  setContextMenu(null);
                }}
                type="button"
              >
                <Pencil size={16} />
                <span>{labels.editNode}</span>
              </button>
              <button
                onClick={() => {
                  fitNodeContent(contextMenu.nodeId);
                  setContextMenu(null);
                }}
                type="button"
              >
                <Maximize2 size={16} />
                <span>{labels.fitNodeContent}</span>
              </button>
              {layoutByNode.get(contextMenu.nodeId)?.width !== undefined && (
                <button
                  onClick={() => {
                    resetNodeSize(contextMenu.nodeId);
                    setContextMenu(null);
                  }}
                  type="button"
                >
                  <RotateCcw size={16} />
                  <span>{labels.resetNodeSize}</span>
                </button>
              )}
              {onCopySecret !== null &&
                (nodes.find((node) => node.id === contextMenu.nodeId)?.content
                  ?.length ?? 0) > 0 && (
                  <button
                    onClick={() => void copyNodeContentAsSecret(contextMenu.nodeId)}
                    type="button"
                  >
                    <Copy size={16} />
                    <span>{labels.copySecret}</span>
                  </button>
                )}
              <button
                data-testid="browse-node-canvases-context-action"
                onClick={() => {
                  onBrowseNodeCanvases(contextMenu.nodeId);
                  setContextMenu(null);
                }}
                type="button"
              >
                <Crosshair size={16} />
                <span>{labels.canvasMemberships}</span>
              </button>
              <button
                data-testid="copy-nodes-context-action"
                onClick={() => {
                  onCaptureNodes(contextMenu.nodeIds, "copy");
                  setContextMenu(null);
                }}
                type="button"
              >
                <Copy size={16} />
                <span>{labels.copyNodes}</span>
              </button>
              <button
                data-testid="cut-nodes-context-action"
                onClick={() => {
                  onCaptureNodes(contextMenu.nodeIds, "cut");
                  setContextMenu(null);
                }}
                type="button"
              >
                <Scissors size={16} />
                <span>{labels.cutNodes}</span>
              </button>
              <button
                data-testid="add-to-canvas-context-action"
                onClick={() => {
                  onRequestCanvasTransfer(
                    contextMenu.nodeIds,
                    "copy",
                    canvasViewportSize(),
                  );
                  setContextMenu(null);
                }}
                type="button"
              >
                <Copy size={16} />
                <span>{labels.addToCanvas}</span>
              </button>
              <button
                data-testid="move-to-canvas-context-action"
                onClick={() => {
                  onRequestCanvasTransfer(
                    contextMenu.nodeIds,
                    "cut",
                    canvasViewportSize(),
                  );
                  setContextMenu(null);
                }}
                type="button"
              >
                <Scissors size={16} />
                <span>{labels.moveToCanvas}</span>
              </button>
              {contextMenu.nodeIds.length > 1 && (
                <button
                  data-node-count={contextMenu.nodeIds.length}
                  data-testid="arrange-nodes-context-action"
                  onClick={() => {
                    openSmartArrangement(contextMenu.nodeIds);
                    setContextMenu(null);
                  }}
                  type="button"
                >
                  <LayoutGrid size={16} />
                  <span>{labels.arrangeNodes(contextMenu.nodeIds.length)}</span>
                </button>
              )}
              <button
                data-node-count={contextMenu.nodeIds.length}
                data-testid="smart-reference-context-action"
                onClick={() => {
                  onAnalyzeNodes(contextMenu.nodeIds);
                  setContextMenu(null);
                }}
                type="button"
              >
                <Sparkles size={16} />
                <span>
                  {analyzingNodeId === contextMenu.nodeId && contextMenu.nodeIds.length === 1
                    ? labels.analyzingNode
                    : contextMenu.nodeIds.length > 1
                      ? labels.smartReferenceMultiple(contextMenu.nodeIds.length)
                      : labels.smartReference}
                </span>
              </button>
              <button
                className="danger-menu-item"
                onClick={() => {
                  setPendingDeletionNodeIds([contextMenu.nodeId]);
                  setContextMenu(null);
                }}
                type="button"
              >
                <Trash2 size={16} />
                <span>{labels.deleteNode}</span>
              </button>
            </>
          )}
        </div>
      )}

      {secretClipboardNotice !== null && (
        <div
          className="graph-status-toast"
          data-error={secretClipboardNotice.error}
          role={secretClipboardNotice.error ? "alert" : "status"}
        >
          {secretClipboardNotice.message}
        </div>
      )}

      {smartArrangement !== null && (
        <div className="modal-backdrop" role="presentation">
          <section
            aria-labelledby="smart-arrangement-dialog-title"
            aria-modal="true"
            className="confirmation-dialog smart-arrangement-dialog"
            data-testid="smart-arrangement-dialog"
            onKeyDown={(event) => {
              if (event.key === "Escape" && !smartArrangement.busy) {
                event.preventDefault();
                setSmartArrangement(null);
              }
            }}
            role="dialog"
          >
            <h2 id="smart-arrangement-dialog-title">
              {labels.arrangementTitle}
            </h2>
            <p>{labels.arrangementDescription(smartArrangement.nodeIds.length)}</p>
            <div className="smart-arrangement-options">
              <label>
                <span>{labels.arrangementMode}</span>
                <select
                  autoFocus
                  disabled={smartArrangement.busy}
                  onChange={(event) =>
                    setSmartArrangement((current) =>
                      current === null
                        ? null
                        : {
                            ...current,
                            error: null,
                            mode: event.target.value as SmartArrangementMode,
                          },
                    )
                  }
                  value={smartArrangement.mode}
                >
                  {(
                    [
                      "auto",
                      "overlap",
                      "relationship",
                      "grid",
                    ] as SmartArrangementMode[]
                  ).map((mode) => (
                    <option key={mode} value={mode}>
                      {labels.arrangementModes[mode]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>{labels.arrangementSize}</span>
                <select
                  disabled={smartArrangement.busy}
                  onChange={(event) =>
                    setSmartArrangement((current) =>
                      current === null
                        ? null
                        : {
                            ...current,
                            error: null,
                            sizeMode: event.target
                              .value as SmartArrangementSizeMode,
                          },
                    )
                  }
                  value={smartArrangement.sizeMode}
                >
                  {(
                    [
                      "preserve",
                      "equal-width",
                      "equal-size",
                    ] as SmartArrangementSizeMode[]
                  ).map((sizeMode) => (
                    <option key={sizeMode} value={sizeMode}>
                      {labels.arrangementSizes[sizeMode]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {smartArrangement.error !== null && (
              <p className="dialog-error" role="alert">
                {smartArrangement.error}
              </p>
            )}
            <div className="confirmation-dialog-actions">
              <button
                className="secondary-button"
                disabled={smartArrangement.busy}
                onClick={() => setSmartArrangement(null)}
                type="button"
              >
                {labels.cancel}
              </button>
              <button
                className="primary-button"
                disabled={smartArrangement.busy}
                onClick={() => void applySmartArrangement()}
                type="button"
              >
                {labels.arrangementApply}
              </button>
            </div>
          </section>
        </div>
      )}

      {pendingDeletionNodes.length > 0 && (
        <div className="modal-backdrop" role="presentation">
          <section
            aria-labelledby="delete-node-dialog-title"
            aria-modal="true"
            className="confirmation-dialog"
            role="dialog"
          >
            <h2 id="delete-node-dialog-title">
              {labels.deleteNodeTitle(pendingDeletionNodes.length)}
            </h2>
            <p>
              {labels.deleteNodeBody(
                pendingDeletionNodes.map((node) =>
                  nodeDisplayLabel(node, labels.unnamed, labels.noContent),
                ),
              )}
            </p>
            <div className="confirmation-dialog-actions">
              <button
                className="secondary-button"
                onClick={() => setPendingDeletionNodeIds([])}
                type="button"
              >
                {labels.cancel}
              </button>
              <button
                className="danger-button"
                onClick={() => {
                  onDeleteNodes(pendingDeletionNodes.map((node) => node.id));
                  setPendingDeletionNodeIds([]);
                }}
                type="button"
              >
                <Trash2 size={15} />
                {labels.confirmDeleteNode(pendingDeletionNodes.length)}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
