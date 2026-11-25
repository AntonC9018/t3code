import {
  isControlCenterProjectsError,
  type ContextMenuItem,
  type ControlCenterProjectSync,
  type ControlCenterProjects,
  type ControlCenterProjectsError,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";

/** A host's answer: its choices, the error its unreadable file gave, or nothing while off or loading. */
export type ControlCenterHostProjects =
  | ControlCenterProjects
  | ControlCenterProjectsError
  | undefined;

export function controlCenterHostProjects(
  result: AsyncResult.AsyncResult<ControlCenterProjects, unknown>,
): ControlCenterHostProjects {
  // A lost connection keeps the last answer; only the host's own error means its file is unreadable.
  const error = Option.getOrUndefined(AsyncResult.error(result));
  if (isControlCenterProjectsError(error)) return error;
  return Option.getOrUndefined(AsyncResult.value(result));
}

export type ControlCenterProjectSyncState = ControlCenterProjectSync | "undecided" | "unreadable";

/** The project's choice, or null when its server does not take one. */
export function controlCenterProjectSyncState(
  host: ControlCenterHostProjects,
  workspaceRoot: string,
): ControlCenterProjectSyncState | null {
  if (host === undefined) return null;
  if (isControlCenterProjectsError(host)) return "unreadable";
  if (!host.enabled) return null;
  return host.projects[workspaceRoot] ?? "undecided";
}

export const CONTROL_CENTER_SYNC_MENU_IDS = {
  synced: "control-center-sync:synced",
  "local-only": "control-center-sync:local-only",
} as const satisfies Record<ControlCenterProjectSync, string>;
export const CONTROL_CENTER_SETTINGS_MENU_ID = "control-center-sync:settings";
type ControlCenterSyncMenuId =
  | (typeof CONTROL_CENTER_SYNC_MENU_IDS)[keyof typeof CONTROL_CENTER_SYNC_MENU_IDS]
  | typeof CONTROL_CENTER_SETTINGS_MENU_ID;

/**
 * A checkbox for "synced"; clearing it records "local-only". An undecided project shows it clear
 * but marked, and also offers recording "local-only" directly, since clearing a clear box cannot.
 * An unreadable file offers only Project settings, which says what is wrong.
 */
export function controlCenterSyncMenuItems(
  state: ControlCenterProjectSyncState | null,
  canEdit: boolean,
  resolve: MessageResolver = m,
): ContextMenuItem<ControlCenterSyncMenuId>[] {
  if (state === null) return [];
  if (state === "unreadable") {
    return [
      {
        id: CONTROL_CENTER_SETTINGS_MENU_ID,
        label: resolve(msg("Control center sync…")),
        detail: resolve(msg("File unreadable", { $context: "control center projects file" })),
        separatorBefore: true,
      },
    ];
  }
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

/** What a clicked item does: record a choice, open Project settings, or nothing of ours. */
export function controlCenterSyncSelection(
  id: string | null,
): ControlCenterProjectSync | "settings" | undefined {
  if (id === CONTROL_CENTER_SETTINGS_MENU_ID) return "settings";
  return (Object.keys(CONTROL_CENTER_SYNC_MENU_IDS) as ControlCenterProjectSync[]).find(
    (sync) => CONTROL_CENTER_SYNC_MENU_IDS[sync] === id,
  );
}
