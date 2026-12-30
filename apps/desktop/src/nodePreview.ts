import { contentForReadOnlyPreview } from "./contentEnhancer";
import { contentMarkerRegistry } from "./contentMarker";
import type { InformationNode } from "./workspaceData";

export const maximumCanvasContentPreviewCharacters = 600;
export const maximumExpandedCodePreviewCharacters = 20_000;
export const maximumExpandedCodePreviewLines = 500;

// Filter sorting and reference chips can request the same immutable node many
// times. Keep only the short, masked text, never a second copy of its body.
const summaries = new WeakMap<InformationNode, string>();

function shorten(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

export function compactNodeContent(node: InformationNode): string {
  const cached = summaries.get(node);
  if (cached !== undefined) {
    return cached;
  }
  const text = contentForReadOnlyPreview(node.content) ?? "";
  const summary = shorten(text.replace(/\s+/gu, " ").trim(), 32);
  summaries.set(node, summary);
  return summary;
}

export function nodeDisplayLabel(
  node: InformationNode,
  unnamedLabel: string,
  noContentLabel: string,
): string {
  return node.name ?? `${unnamedLabel} · ${compactNodeContent(node) || noContentLabel}`;
}

export function restoreNodePreview(node: InformationNode): string {
  return shorten(contentForReadOnlyPreview(node.content) ?? "", maximumCanvasContentPreviewCharacters);
}

// The interactive host needs intact marker syntax to render the appropriate
// control. Never give a renderer an incomplete sensitive marker at the cut.
function boundedCanvasContentPreview(
  text: string | null,
  maximumCharacters: number,
): string | null {
  if (text === null || text.length <= maximumCharacters) {
    return text;
  }
  let preview = "";
  for (const segment of contentMarkerRegistry.segment(text)) {
    const source = segment.kind === "text" ? segment.text : segment.marker.raw;
    const remaining = maximumCharacters - preview.length;
    if (source.length <= remaining) {
      preview += source;
      continue;
    }
    if (
      segment.kind === "marker" &&
      segment.marker.definition?.excludeFromSemanticAnalysis === true
    ) {
      return `${preview}…`;
    }
    return `${preview}${source.slice(0, Math.max(0, remaining))}…`;
  }
  return `${preview.slice(0, maximumCharacters)}…`;
}

export function canvasContentPreview(text: string | null): string | null {
  return boundedCanvasContentPreview(
    text,
    maximumCanvasContentPreviewCharacters,
  );
}

export function canvasExpandedCodeContentPreview(
  text: string | null,
): string | null {
  if (text === null) {
    return null;
  }
  let maximumCharacters = Math.min(
    text.length,
    maximumExpandedCodePreviewCharacters,
  );
  let newlineCount = 0;
  for (let index = 0; index < maximumCharacters; index += 1) {
    if (text[index] === "\n") {
      newlineCount += 1;
      if (newlineCount >= maximumExpandedCodePreviewLines) {
        maximumCharacters = index;
        break;
      }
    }
  }
  return boundedCanvasContentPreview(text, maximumCharacters);
}
