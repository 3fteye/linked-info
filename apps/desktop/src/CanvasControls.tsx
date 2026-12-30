import { useMemo } from "react";
import { ControlButton, Controls, useReactFlow, useStore } from "@xyflow/react";
import { useTranslation } from "react-i18next";

export function useCanvasControlLabels() {
  const { t } = useTranslation();
  return useMemo(() => ({
    "controls.ariaLabel": t("canvasControls.title"),
    "controls.zoomIn.ariaLabel": t("canvasControls.zoomIn"),
    "controls.zoomOut.ariaLabel": t("canvasControls.zoomOut"),
    "controls.fitView.ariaLabel": t("canvasControls.fit"),
    "minimap.ariaLabel": t("canvasControls.map"),
  }), [t]);
}

export default function CanvasControls() {
  const { t } = useTranslation();
  const flow = useReactFlow();
  // Subscribe only this control to a change in the displayed percentage.
  const zoom = useStore((state) => Math.round(state.transform[2] * 100));
  return (
    <Controls className="graph-controls" position="bottom-left" showInteractive={false} orientation="horizontal">
      <ControlButton
        aria-label={t("canvasControls.reset")}
        title={t("canvasControls.reset")}
        className="zoom-percentage"
        onClick={() => void flow.zoomTo(1, { duration: 120 })}
      >
        {t("canvasControls.percentage", { zoom })}
      </ControlButton>
    </Controls>
  );
}
