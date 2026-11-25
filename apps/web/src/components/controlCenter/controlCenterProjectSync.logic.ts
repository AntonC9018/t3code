import type {
  ContextMenuItem,
  ControlCenterProjectSync,
  ControlCenterProjects,
} from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";

export type ControlCenterProjectSyncState = ControlCenterProjectSync | "undecided";

/** The project's choice, or null when its server does not take one. */
export function controlCenterProjectSyncState(
  snapshot: ControlCenterProjects | undefined,
  workspaceRoot: string,
): ControlCenterProjectSyncState | null {
  if (snapshot === undefined || !snapshot.enabled) return null;
  return snapshot.projects[workspaceRoot] ?? "undecided";
}

export const CONTROL_CENTER_SYNC_MENU_IDS = {
  synced: "control-center-sync:synced",
  "local-only": "control-center-sync:local-only",
} as const satisfies Record<ControlCenterProjectSync, string>;
type ControlCenterSyncMenuId =
  (typeof CONTROL_CENTER_SYNC_MENU_IDS)[keyof typeof CONTROL_CENTER_SYNC_MENU_IDS];

/**
 * A checkbox for "synced"; clearing it records "local-only". An undecided project shows it clear
 * but marked, and also offers recording "local-only" directly, since clearing a clear box cannot.
 */
export function controlCenterSyncMenuItems(
  state: ControlCenterProjectSyncState | null,
  canEdit: boolean,
  resolve: MessageResolver = m,
): ContextMenuItem<ControlCenterSyncMenuId>[] {
  if (state === null) return [];
  const checkbox: ContextMenuItem<ControlCenterSyncMenuId> = {
    id: CONTROL_CENTER_SYNC_MENU_IDS[state === "synced" ? "local-only" : "synced"],
    label: resolve(msg("Synced to control center")),
    checked: state === "synced",
    separatorBefore: true,
    disabled: !canEdit,
    ...(state === "undecided"
      ? { detail: resolve(msg("Undecided", { $context: "control center sync not chosen yet" })) }
      : {}),
  };
  if (state !== "undecided") return [checkbox];
  return [
    checkbox,
    {
      id: CONTROL_CENTER_SYNC_MENU_IDS["local-only"],
      label: resolve(msg("Keep local-only")),
      disabled: !canEdit,
    },
  ];
}

/** The choice a clicked item records, or undefined for any other item. */
export function controlCenterSyncSelection(
  id: string | null,
): ControlCenterProjectSync | undefined {
  return (Object.keys(CONTROL_CENTER_SYNC_MENU_IDS) as ControlCenterProjectSync[]).find(
    (sync) => CONTROL_CENTER_SYNC_MENU_IDS[sync] === id,
  );
}
