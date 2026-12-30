import { useEffect, useState, type ComponentProps } from "react";
import { ArrowDownLeft, ArrowUpRight, FileText, Inbox, Layers, Network, PencilLine, Plus, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { contentProcessorExtensionId, NodeContentHost } from "./contentProcessor";
import type { NodeCanvasMembership } from "./canvasMembership";
import type { InformationNode, WorkspaceViewMetadata } from "./workspaceData";
import type { WorkspaceDirectory } from "./workspaceDirectory";

export const libraryGroups = ["all", "unnamed", "unplaced", "unlinked"] as const;
export type LibraryGroup = typeof libraryGroups[number] | "available";
const groupIcons = { all: Layers, unnamed: PencilLine, unplaced: Inbox, unlinked: Network };
const pageSize = 80;

interface LibraryProps {
  group: LibraryGroup;
  counts: Record<LibraryGroup, number>;
  canvasName: string;
  onPlace: (nodeId: string) => void;
  onCancelPlacement: () => void;
  onGroup: (group: LibraryGroup) => void;
  nodes: InformationNode[];
  directory: WorkspaceDirectory;
  locations: ReadonlyMap<string, readonly NodeCanvasMembership[]>;
  view: WorkspaceViewMetadata;
  selectedId: string | null;
  focusId: string | null;
  filtered: boolean;
  onClear: () => void;
  onCreate: () => void;
  onInspect: (nodeId: string) => void;
  onDelete: (nodeId: string) => void;
  onLocate: (nodeId: string, canvasId: string) => void;
  labels: ComponentProps<typeof NodeContentHost>["enhancementLabels"];
  revision: number;
}

export default function NodeLibrary({
  group, counts, onGroup, nodes, directory, locations, view, selectedId, canvasName, onPlace, onCancelPlacement,
  focusId, filtered, onClear, onCreate, onInspect, onDelete, onLocate, labels, revision,
}: LibraryProps) {
  const { t } = useTranslation();
  const [page, setPage] = useState(0);
  const focusIndex = focusId === null ? -1 : nodes.findIndex((item) => item.id === focusId);
  const lastPage = Math.max(0, Math.ceil(nodes.length / pageSize) - 1);
  const current = focusIndex >= 0 ? Math.floor(focusIndex / pageSize) : Math.min(page, lastPage);
  useEffect(() => { setPage(current); }, [current]);
  const start = current * pageSize;
  return (
    <section className="node-library" aria-label={t("explorer.library")}>
      <nav className="library-scopes" aria-label={t("explorer.browsing")}>
        {group === "available" ? (
          <>
            <strong className="library-place-title">{t("explorer.pickFor", { canvas: canvasName })}</strong>
            <button type="button" data-testid="place-cancel" onClick={onCancelPlacement}>{t("actions.cancel")}</button>
          </>
        ) : libraryGroups.map((id) => {
          const Icon = groupIcons[id];
          return (
            <button type="button" key={id} data-testid={"library-" + id}
              aria-pressed={id === group} onClick={() => { setPage(0); onGroup(id); }}>
              <Icon size={15} aria-hidden="true" />
              {t(`explorer.${id}`)}<span>{counts[id]}</span>
            </button>
          );
        })}
      </nav>
      <div className="library-scroll" key={group + current}>
        {nodes.length === 0 ? (
          <div className="list-empty">
            <Inbox size={36} strokeWidth={1.5} aria-hidden="true" />
            <h2>{t(filtered ? "explorer.noMatches" : group === "all" ? "empty.nodes" : "explorer.groupEmpty")}</h2>
            {filtered || group !== "all" ? (
              <button type="button" className="secondary-button"
                onClick={group === "available" && !filtered ? onCancelPlacement : onClear}>
                {t(filtered ? "explorer.clear" : group === "available" ? "explorer.openCanvas" : "explorer.restoreAll")}
              </button>
            ) : (
              <button type="button" className="primary-button" onClick={onCreate}>
                <Plus size={16} />{t("workspace.firstNode")}
              </button>
            )}
          </div>
        ) : (
          <div className="library-table">
            <div className="library-heading">
              <span>{t("workspace.nodeName")}</span>
              <span>{t("explorer.locations")}</span>
              <span className="direction-key">
                <span><ArrowUpRight size={13} />{t("explorer.target")}</span>
                <span><ArrowDownLeft size={13} />{t("explorer.source")}</span>
              </span>
            </div>
            {nodes.slice(start, start + pageSize).map((node) => {
              const placements = locations.get(node.id) ?? [];
              const processorId = view.contentProcessorByNodeId[node.id] ?? null;
              const extensionId = contentProcessorExtensionId(processorId);
              const metadata = extensionId === null ? undefined : view.extensionMetadata[extensionId];
              const incoming = directory.incoming.get(node.id);
              const outgoing = directory.outgoing.get(node.id);
              const name = node.name ?? t("nodes.unnamed");
              return (
                <div className="library-row" key={node.id} data-current={selectedId === node.id}>
                  <button type="button" className="library-item" data-node-list-id={node.id}
                    data-testid="node-list-row" aria-pressed={selectedId === node.id}
                    onClick={() => onInspect(node.id)}>
                    <FileText className="library-document" size={19} aria-hidden="true" />
                    <span className="library-copy">
                      <strong data-unnamed={node.name === null}>{name}</strong>
                      <NodeContentHost
                        content={node.content}
                        directIncomingNodeIds={Array.from(incoming ?? [])}
                        directOutgoingNodeIds={Array.from(outgoing ?? [])}
                        emptyContent={t("nodes.noContent")}
                        enhancementLabels={labels}
                        extensionBaseRevision={revision}
                        extensionMetadata={metadata === undefined ? null : {
                          node: metadata.byNodeId[node.id] ?? {},
                          schemaVersion: metadata.schemaVersion,
                          workspace: metadata.workspace,
                        }}
                        nodeName={node.name}
                        nodeId={node.id}
                        processorId={processorId}
                        variant="list"
                      />
                      <span className="library-location-description" aria-hidden="true">
                        {placements.length ? placements.map((p) => p.canvasName).join(" · ") : t("search.unplaced")}
                      </span>
                    </span>
                  </button>
                  <div className="library-locations">
                    {placements.length ? (
                      <>
                        <button type="button" title={t("search.focusOnCanvas", { canvas: placements[0].canvasName })}
                          onClick={() => onLocate(node.id, placements[0].canvasId)}>
                          {placements[0].canvasName}
                        </button>
                        {placements.length > 1 && <button type="button" title={t("explorer.allLocations")}
                          onClick={() => onInspect(node.id)}>+{placements.length - 1}</button>}
                      </>
                    ) : <span>{t("explorer.noCanvas")}</span>}
                  </div>
                  <button className="library-counts" type="button" onClick={() => onInspect(node.id)}
                    aria-label={name + " · " + t("explorer.linksTo", { count: outgoing?.size ?? 0 })
                      + " · " + t("explorer.linkedHere", { count: incoming?.size ?? 0 })}>
                    <span title={t("explorer.linksTo", { count: outgoing?.size ?? 0 })}>
                      <ArrowUpRight size={15} />{outgoing?.size ?? 0}
                    </span>
                    <span title={t("explorer.linkedHere", { count: incoming?.size ?? 0 })}>
                      <ArrowDownLeft size={15} />{incoming?.size ?? 0}
                    </span>
                  </button>
                  {group === "available" ? (
                    <button className="rail-button place-node" type="button" data-testid="library-place"
                      title={t("explorer.place", { canvas: canvasName })}
                      aria-label={t("explorer.place", { canvas: canvasName })} onClick={() => onPlace(node.id)}>
                      <Plus size={17} />
                    </button>
                  ) : (
                  <button aria-label={t("nodes.deletePermanently", { name })}
                    title={t("nodes.deletePermanently", { name })} className="node-list-delete-button"
                    data-testid="node-delete-permanently" onClick={() => onDelete(node.id)} type="button">
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
      {lastPage > 0 && (
        <nav className="library-pagination" aria-label={t("explorer.library")}>
          <button type="button" disabled={!current} onClick={() => setPage(current - 1)}>{t("explorer.prevPage")}</button>
          <span>{current + 1} / {lastPage + 1}</span>
          <button type="button" disabled={current === lastPage} onClick={() => setPage(current + 1)}>{t("explorer.nextPage")}</button>
        </nav>
      )}
    </section>
  );
}
