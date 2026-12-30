import { useMemo } from "react";
import { availableReferenceTargets, referenceTargetCreationName } from "./referenceSearch";
import type { InformationNode, NodeReference } from "./workspaceData";

export type ReferenceChange = NodeReference & { kind: "add" | "remove" };

export function indexReferences(references: readonly NodeReference[]) {
  const outgoing = new Map<string, Set<string>>();
  const incoming = new Map<string, Set<string>>();
  for (const { sourceNodeId, targetNodeId } of references) {
    const targets = outgoing.get(sourceNodeId) ?? new Set<string>();
    const sources = incoming.get(targetNodeId) ?? new Set<string>();
    targets.add(targetNodeId);
    sources.add(sourceNodeId);
    outgoing.set(sourceNodeId, targets);
    incoming.set(targetNodeId, sources);
  }
  return { outgoing, incoming };
}

// The directory spans the workspace. Only geometry depends on canvas membership.
export function useWorkspaceDirectory(nodes: InformationNode[], references: NodeReference[]) {
  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const links = useMemo(() => indexReferences(references), [references]);
  return useMemo(() => ({
    byId,
    ...links,
    related(ids?: ReadonlySet<string>, limit = Infinity, matches?: (node: InformationNode) => boolean) {
      const items: InformationNode[] = [];
      for (const id of ids ?? []) {
        const node = byId.get(id);
        if (node && (!matches || matches(node))) items.push(node);
        if (items.length >= limit) break;
      }
      return items;
    },
    targets(source: string, selected: string[], query: string) {
      return availableReferenceTargets(nodes, references, source, selected, query);
    },
    creationName(query: string) {
      return referenceTargetCreationName(nodes, query);
    },
  }), [byId, links, nodes, references]);
}

export type WorkspaceDirectory = ReturnType<typeof useWorkspaceDirectory>;
