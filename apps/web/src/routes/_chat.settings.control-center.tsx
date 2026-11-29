import { createFileRoute, Navigate } from "@tanstack/react-router";

import { useControlCenterEnvironmentsState } from "../components/controlCenter/ControlCenterProjectSync";
import { ControlCenterSettingsPanel } from "../components/settings/ControlCenterSettingsPanel";

export const Route = createFileRoute("/_chat/settings/control-center")({
  component: ControlCenterSettingsRoute,
});

function ControlCenterSettingsRoute() {
  const { enabled, allReported } = useControlCenterEnvironmentsState();
  if (!enabled && allReported) return <Navigate to="/settings/general" replace />;
  return <ControlCenterSettingsPanel />;
}
