import { useEffect, useRef, useState } from "react";
import { ArrowDownLeft, ArrowLeft, ArrowUpRight, ChevronRight, FileText, Filter, MapPin, Pencil, Plus, Search, Sparkles, Unlink2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { NodeCanvasMembership } from "./canvasMembership";
import { nodeDisplayLabel, restoreNodePreview } from "./nodePreview";
import { normalizeNodeName, type InformationNode } from "./workspaceData";
import type { ReferenceChange, WorkspaceDirectory } from "./workspaceDirectory";

interface InspectorProps {
  node: InformationNode;
  directory: WorkspaceDirectory;
  processor: string;
  locations: readonly NodeCanvasMembership[];
  canvasId: string;
  canvasName: string;
  onClose: () => void;
  onPrevious?: () => void;
  onFollow: (nodeId: string) => void;
  onLocate: (canvasId: string) => void;
  onPlace: () => void;
  onEdit: () => void;
  onAnalyze: () => void;
  onChange: (change: ReferenceChange) => void;
  onFilterTarget?: (nodeId: string) => void;
  onFilter: () => void;
}

const batch = 30;
type Direction = "incoming" | "outgoing";

export default function NodeInspector({
  node, directory, processor, locations, canvasId, canvasName, onClose,
  onPrevious, onFollow, onLocate, onPlace, onEdit, onAnalyze, onChange, onFilter, onFilterTarget,
}: InspectorProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [limit, setLimit] = useState(batch);
  const [direction, setDirection] = useState<Direction>(
    !directory.outgoing.has(node.id) && directory.incoming.has(node.id) ? "incoming" : "outgoing",
  );
  const field = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const label = (item: InformationNode) => nodeDisplayLabel(item, t("nodes.unnamed"), t("nodes.noContent"));
  const needle = normalizeNodeName(query);
  const links = directory[direction].get(node.id);
  const related = adding
    ? directory.targets(node.id, [], query)
    : directory.related(links, limit + 1, (item) => !needle || normalizeNodeName(label(item)).includes(needle));
  const placedHere = locations.some((location) => location.canvasId === canvasId);

  useEffect(() => {
    if (adding) field.current?.focus();
  }, [adding]);
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, []);

  function show(next: Direction, create = false) {
    setDirection(next);
    setAdding(create);
    setQuery("");
    setLimit(batch);
  }

  return (
    <aside ref={panel} className="node-inspector" tabIndex={-1}
      aria-label={t("explorer.details")} data-testid="node-inspector"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.stopPropagation();
        event.preventDefault();
        if (query) setQuery("");
        else if (adding) show("outgoing");
        else onClose();
      }}>
      <header className="inspector-bar">
        {onPrevious && <button type="button" className="rail-button" onClick={onPrevious}
          data-testid="inspector-back" aria-label={t("explorer.previous")} title={t("explorer.previous")}>
          <ArrowLeft size={17} />
        </button>}
        <strong>{t("explorer.details")}</strong>
        <button type="button" className="rail-button" data-testid="inspector-close" onClick={onClose}
          aria-label={t("explorer.close")} title={t("explorer.close")}><X size={17} /></button>
      </header>
      <div className="inspector-body">
        <section className="inspector-content">
          <div className="inspector-format"><FileText size={14} />{processor}</div>
          <h2 data-testid="inspector-heading">{node.name ?? t("nodes.unnamed")}</h2>
          <p aria-label={t("explorer.readOnly")}>{restoreNodePreview(node) || t("nodes.noContent")}</p>
          <div className="inspector-actions">
            {locations.length > 0 && (
              <button type="button" className="secondary-button" onClick={onEdit} data-testid="inspector-edit">
                <Pencil size={14} />{t("actions.editNode")}
              </button>
            )}
            <button type="button" className="secondary-button" onClick={onAnalyze} data-testid="inspector-analyze">
              <Sparkles size={15} />{t("smartReference.action")}
            </button>
          </div>
        </section>
        <section className="inspector-links">
          <div className="inspector-section-title">
            <h3>{t("explorer.relations")}</h3>
            <button type="button" className="text-action" data-testid="inspector-add" aria-expanded={adding}
              onClick={() => show("outgoing", !adding)}>
              {adding ? <X size={14} /> : <Plus size={14} />}
              {t(adding ? "actions.cancel" : "explorer.addLink")}
            </button>
          </div>
          {!adding && (
            <div className="relation-directions" role="group" aria-label={t("explorer.relations")}>
              {(["outgoing", "incoming"] as const).map((id) => (
                <button type="button" key={id} aria-pressed={id === direction}
                  data-testid={"inspector-" + id} onClick={() => show(id)}>
                  {id === "outgoing" ? <ArrowUpRight size={16} /> : <ArrowDownLeft size={16} />}
                  {t(`explorer.${id}`)}<span>{directory[id].get(node.id)?.size ?? 0}</span>
                </button>
              ))}
            </div>
          )}
          {(adding || (links?.size ?? 0) > 6 || query) && (
            <label className="inspector-search">
              <Search size={15} />
              <input ref={field} value={query} data-testid="inspector-query"
                aria-label={t(adding ? "explorer.pickTarget" : "explorer.searchWithin")}
                placeholder={t(adding ? "explorer.pickTarget" : "explorer.searchWithin")}
                onChange={(event) => { setQuery(event.currentTarget.value); setLimit(batch); }} />
            </label>
          )}
          {related.length === 0 && (
            <p className="inspector-hint">{t(adding ? "explorer.noTarget" : query ? "explorer.noMatches"
              : direction === "outgoing" ? "explorer.noOutgoing" : "explorer.noIncoming")}</p>
          )}
          {related.slice(0, limit).map((other) => (
            <div className="relation-row" key={other.id}>
              <button type="button" className="relation-target" data-testid={adding ? "reference-choice" : "relation-follow"}
                onClick={() => {
                  if (!adding) return onFollow(other.id);
                  onChange({ kind: "add", sourceNodeId: node.id, targetNodeId: other.id });
                  show("outgoing");
                }}>
                {adding ? <Plus size={15} /> : <FileText size={15} />}
                <span>{label(other)}</span>
                {!adding && <ChevronRight size={14} />}
              </button>
              {!adding && direction === "outgoing" && onFilterTarget && (
                <button type="button" className="rail-button" data-testid="relation-filter"
                  title={t("references.incomingBrowserFilter")}
                  aria-label={t("references.incomingBrowserFilter") + " · " + label(other)}
                  onClick={() => onFilterTarget(other.id)}>
                  <Filter size={14} />
                </button>
              )}
              {!adding && direction === "outgoing" && (
                <button type="button" className="rail-button" data-testid="relation-unlink"
                  title={t("references.remove", { name: label(other) })}
                  aria-label={t("references.remove", { name: label(other) })}
                  onClick={() => onChange({ kind: "remove", sourceNodeId: node.id, targetNodeId: other.id })}>
                  <Unlink2 size={14} />
                </button>
              )}
            </div>
          ))}
          {related.length > limit && (
            <button className="text-action" type="button" onClick={() => setLimit(limit + batch)}>
              {t("explorer.more")}
            </button>
          )}
          {!adding && direction === "incoming" && links?.size ? (
            <button type="button" className="text-action" data-testid="inspector-filter" onClick={onFilter}>
              {t("explorer.findInLibrary")}<ArrowUpRight size={14} />
            </button>
          ) : null}
        </section>
        <section className="inspector-placements">
          <h3>{t("explorer.locations")}<span>{locations.length}</span></h3>
          {locations.length === 0 && <p className="inspector-hint">{t("explorer.placeHint")}</p>}
          {locations.length > 1 && <p className="inspector-hint">{t("explorer.shared", { count: locations.length })}</p>}
          {locations.map((location) => (
            <button type="button" className="relation-target" data-testid="inspector-locate"
              key={location.canvasId} onClick={() => onLocate(location.canvasId)}>
              <MapPin size={15} /><span>{location.canvasName}</span>
              <small>{t(location.canvasId === canvasId ? "explorer.current" : "explorer.locate")}</small>
              <ChevronRight size={14} />
            </button>
          ))}
          {!placedHere && (
            <button type="button" className="text-action" data-testid="inspector-place" onClick={onPlace}>
              <Plus size={15} />{t("explorer.place", { canvas: canvasName })}
            </button>
          )}
        </section>
      </div>
    </aside>
  );
}
