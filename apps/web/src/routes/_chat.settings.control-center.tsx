import { createFileRoute, Navigate } from "@tanstack/react-router";

import { useControlCenterEnvironmentsState } from "../components/controlCenter/ControlCenterProjectSync";
import { ControlCenterSettingsPanel } from "../components/settings/ControlCenterSettingsPanel";

export const Route = createFileRoute("/_chat/settings/control-center")({
  component: ControlCenterSettingsRoute,
});

function ControlCenterSettingsRoute() {
  const { enabled, allConfirmedDisabled } = useControlCenterEnvironmentsState();
  if (!enabled && allConfirmedDisabled) return <Navigate to="/settings/general" replace />;
  return <ControlCenterSettingsPanel />;
}
