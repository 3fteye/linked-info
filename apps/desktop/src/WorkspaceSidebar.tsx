import {
  CalendarDays, Library, LockKeyhole, LayoutTemplate, PanelsTopLeft, Shield, Sparkles,
  PanelLeftClose, PanelLeftOpen, Pencil, Plus, Settings, Upload,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { maximumWorkspaceCanvasCount, type WorkspaceCanvas } from "./workspaceStore";

export type WorkspaceView = "canvas" | "nodes" | "settings";

interface SidebarProps {
  view: WorkspaceView;
  collapsed: boolean;
  disabled: boolean;
  canvases: WorkspaceCanvas[];
  currentId: string;
  nodeCount: number;
  timelineId?: string;
  encrypted: boolean;
  queueCount: number;
  queueOpen: boolean;
  onQueue: () => void;
  onSecurity: () => void;
  onNavigate: (view: WorkspaceView) => void;
  onToggle: () => void;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onTemplates: () => void;
  onImport: () => void;
  onCapture?: () => void;
}

function WorkspaceMark() {
  return (
    <svg aria-hidden="true" className="brand-mark" viewBox="0 0 36 36" fill="none">
      <path d="M18 2 34 11 18 20 2 11Z" fill="currentColor"/>
      <path d="m2 15 16 9 16-9v5l-16 9-16-9Z" fill="currentColor" opacity=".78"/>
      <path d="m2 23 16 9 16-9v4l-16 9-16-9Z" fill="currentColor" opacity=".48"/>
      <path d="m18 8 5.3 3-5.3 3-5.3-3Z" fill="var(--rail)" />
    </svg>
  );
}

export default function WorkspaceSidebar({
  view, collapsed, disabled, canvases, currentId, nodeCount, onNavigate,
  timelineId, encrypted, queueCount, queueOpen, onQueue, onSecurity,
  onToggle, onSelect, onCreate, onTemplates, onImport, onCapture,
}: SidebarProps) {
  const { t } = useTranslation();
  const toggleLabel = t(collapsed ? "workspace.expand" : "workspace.collapse");
  const ToggleIcon = collapsed ? PanelLeftOpen : PanelLeftClose;
  const security = t(encrypted ? "explorer.encrypted" : "explorer.plaintext");

  return (
    <aside className="sidebar">
      <div className="brand">
        <WorkspaceMark />
        <span>{t("app.name")}</span>
        <button className="rail-button rail-toggle" aria-label={toggleLabel} title={toggleLabel}
          data-testid="sidebar-toggle" aria-expanded={!collapsed} onClick={onToggle} type="button">
          <ToggleIcon size={17} />
        </button>
      </div>
      <div className="sidebar-scroll">
        <nav className="primary-nav" aria-label={t("workspace.label")}>
          <h2 className="sidebar-section-heading">{t("explorer.sections")}</h2>
          <button type="button" className="nav-item" data-testid="nodes-navigation" data-active={view === "nodes"}
            aria-label={t("explorer.library")} title={t("explorer.library")}
            aria-current={view === "nodes" ? "page" : undefined}
            disabled={disabled} onClick={() => onNavigate("nodes")}>
            <Library size={18} /><span>{t("explorer.library")}</span>
            <span className="nav-count">{nodeCount}</span>
          </button>
          <button type="button" className="nav-item" data-testid="queue-toggle" data-active={queueOpen}
            aria-label={t("explorer.referenceQueue")} title={t("smartReference.queue.title")}
            aria-expanded={queueOpen} onClick={onQueue} disabled={disabled}>
            <Sparkles size={17} /><span>{t("explorer.referenceQueue")}</span>
            {queueCount > 0 && <span className="nav-count task-count">{queueCount}</span>}
          </button>
        </nav>
        <section className="sidebar-section" aria-label={t("workspace.canvases")}>
          <div className="sidebar-section-heading">
            <button type="button" className="canvases-home" data-testid="canvas-navigation"
              aria-label={t("explorer.openCanvas")} title={t("explorer.openCanvas")}
              disabled={disabled} onClick={() => onNavigate("canvas")}>
              <PanelsTopLeft size={17} /><span>{t("explorer.views")}</span>
            </button>
            <button type="button" className="rail-button" data-testid="canvas-create"
              aria-label={t("canvases.create")} title={t("canvases.create")}
              disabled={disabled || canvases.length >= maximumWorkspaceCanvasCount} onClick={onCreate}>
              <Plus size={17} />
            </button>
          </div>
          <div className="canvas-directory">
            {canvases.map((canvas) => (
              <button type="button" className="nav-item canvas-link" key={canvas.id}
                data-active={view === "canvas" && currentId === canvas.id}
                data-testid="sidebar-canvas" title={canvas.name} disabled={disabled}
                aria-current={view === "canvas" && currentId === canvas.id ? "true" : undefined}
                onClick={() => onSelect(canvas.id)}>
                {timelineId === canvas.id
                  ? <CalendarDays size={16} aria-label={t("explorer.timeline")} />
                  : <PanelsTopLeft size={16} />}
                <span>{canvas.name}</span>
                <span className="nav-count">{canvas.layout.length}</span>
              </button>
            ))}
          </div>
        </section>
        <section className="sidebar-section" aria-label={t("workspace.tools")}>
          <h2 className="sidebar-section-heading">{t("explorer.inputTools")}</h2>
          <button className="nav-item" data-testid="templates-open" type="button"
            aria-label={t("nodeTemplates.title")} title={t("nodeTemplates.title")} disabled={disabled} onClick={onTemplates}>
            <LayoutTemplate size={17} /><span>{t("nodeTemplates.title")}</span>
          </button>
          <button className="nav-item" data-testid="document-import-open" type="button"
            aria-label={t("documentImport.action")} title={t("documentImport.action")} disabled={disabled} onClick={onImport}>
            <Upload size={17} /><span>{t("documentImport.action")}</span>
          </button>
          {onCapture && (
            <button className="nav-item" data-testid="capsule-open" title={t("capsule.open")}
              aria-label={t("capsule.open")} disabled={disabled} onClick={onCapture} type="button">
              <Pencil size={17} /><span>{t("capsule.open")}</span>
            </button>
          )}
        </section>
      </div>
      <div className="sidebar-footer">
        <button className="nav-item" data-active={view === "settings"} data-testid="settings-navigation"
          aria-current={view === "settings" ? "page" : undefined} title={t("navigation.settings")}
          aria-label={t("navigation.settings")} disabled={disabled} onClick={() => onNavigate("settings")} type="button">
          <Settings size={18} /><span>{t("navigation.settings")}</span>
        </button>
        <button type="button" className="nav-item security-link" title={t("explorer.security") + " · " + security}
          aria-label={t("explorer.security") + " · " + security} disabled={disabled}
          data-testid="security-navigation" onClick={onSecurity}>
          {encrypted ? <LockKeyhole size={17} /> : <Shield size={17} />}
          <span>{t("explorer.security")}</span>
          <span className="nav-count" data-protected={encrypted}>{security}</span>
        </button>
      </div>
    </aside>
  );
}
