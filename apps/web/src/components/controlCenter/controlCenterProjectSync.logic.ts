import {
  isControlCenterProjectsError,
  type ControlCenterProjectSync,
  type ControlCenterProjects,
  type ControlCenterProjectsError,
} from "@t3tools/contracts/controlCenterProjects";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mSource, msg } from "gt-react";

import { type MessageResolver } from "../../i18n/messages";
import { normalizeSearchText } from "../../lib/utils";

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

/** Whether a host has control-center project sync configured (including when its file is unreadable). */
export function isControlCenterHostEnabled(host: ControlCenterHostProjects): boolean {
  if (host === undefined) return false;
  if (isControlCenterProjectsError(host)) return true;
  return host.enabled;
}

/** The project's choice, or null when its server does not take one. */
export function controlCenterProjectSyncState(
  host: ControlCenterHostProjects,
  workspaceRoot: string,
): ControlCenterProjectSyncState | null {
  if (host === undefined) return null;
  if (isControlCenterProjectsError(host)) return "unreadable";
  if (!host.enabled) return null;
  return Object.hasOwn(host.projects, workspaceRoot) ? host.projects[workspaceRoot]! : "undecided";
}

export const CONTROL_CENTER_SYNC_MENU_IDS = {
  synced: "control-center-sync:synced",
  "local-only": "control-center-sync:local-only",
} as const satisfies Record<ControlCenterProjectSync, string>;
export const CONTROL_CENTER_SETTINGS_MENU_ID = "control-center-sync:settings";
export type ControlCenterSyncMenuId =
  | (typeof CONTROL_CENTER_SYNC_MENU_IDS)[keyof typeof CONTROL_CENTER_SYNC_MENU_IDS]
  | typeof CONTROL_CENTER_SETTINGS_MENU_ID;

export interface ControlCenterMember<Project> {
  readonly project: Project;
  readonly state: ControlCenterProjectSyncState | null;
}

/** A folder's marker: a file its host cannot read comes first, then a checkout nobody decided. */
export function controlCenterFolderMark(
  states: ReadonlyArray<ControlCenterProjectSyncState | null>,
): "unreadable" | "undecided" | null {
  if (states.includes("unreadable")) return "unreadable";
  return states.includes("undecided") ? "undecided" : null;
}

/**
 * The one checkout a folder's menu decides for directly. Several that take a choice, or a file
 * that cannot be read, go to Project settings, which lists and explains each one.
 */
export function controlCenterFolderTarget<Project>(
  members: ReadonlyArray<ControlCenterMember<Project>>,
):
  | { readonly project: Project; readonly state: ControlCenterProjectSync | "undecided" }
  | "settings"
  | null {
  const deciders = members.filter((member) => member.state !== null);
  const [only] = deciders;
  if (only === undefined) return null;
  if (deciders.length > 1 || only.state === null || only.state === "unreadable") return "settings";
  return { project: only.project, state: only.state };
}

export function controlCenterFolderMenuItems<Project>(
  members: ReadonlyArray<ControlCenterMember<Project>>,
  canEdit: (project: Project) => boolean,
  resolve: MessageResolver = mSource,
): ContextMenuItem<ControlCenterSyncMenuId>[] {
  const target = controlCenterFolderTarget(members);
  if (target === null) return [];
  if (target !== "settings") return syncMenuItems(target.state, canEdit(target.project), resolve);
  const mark = controlCenterFolderMark(members.map((member) => member.state));
  return [
    {
      id: CONTROL_CENTER_SETTINGS_MENU_ID,
      label: resolve(msg("Control center sync…")),
      separatorBefore: true,
      ...(mark === "unreadable"
        ? {
            detail: resolve(msg({ context: "control center projects file" })`File unreadable`),
          }
        : mark === "undecided"
          ? { detail: resolve(undecidedDetail) }
          : {}),
    },
  ];
}

const undecidedDetail = msg({ context: "control center sync not chosen yet" })`Undecided`;

/**
 * A checkbox for "synced"; clearing it records "local-only". An undecided project shows it clear
 * but marked, and also offers recording "local-only" directly, since clearing a clear box cannot.
 */
function syncMenuItems(
  state: ControlCenterProjectSync | "undecided",
  canEdit: boolean,
  resolve: MessageResolver,
): ContextMenuItem<ControlCenterSyncMenuId>[] {
  const checkbox: ContextMenuItem<ControlCenterSyncMenuId> = {
    id: CONTROL_CENTER_SYNC_MENU_IDS[state === "synced" ? "local-only" : "synced"],
    label: resolve(msg("Synced to control center")),
    checked: state === "synced",
    separatorBefore: true,
    disabled: !canEdit,
    ...(state === "undecided" ? { detail: resolve(undecidedDetail) } : {}),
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

/**
 * How Project settings tells a folder's checkouts apart: by environment, by path, or both, as they
 * differ. Colliding environment labels append the environment id so rows stay distinct. A folder
 * of one checkout needs no label.
 */
export function controlCenterMemberLabels(
  members: ReadonlyArray<{
    readonly environmentId?: string;
    readonly environmentLabel: string | null;
    readonly workspaceRoot: string;
  }>,
): Array<string | null> {
  if (members.length < 2) return members.map(() => null);
  const differ = (values: ReadonlyArray<string | null | undefined>) => new Set(values).size > 1;
  const distinctEnvironments = new Map<string, Set<string>>();
  for (const member of members) {
    if (!member.environmentId) continue;
    const key = member.environmentLabel ?? "";
    const ids = distinctEnvironments.get(key) ?? new Set<string>();
    ids.add(member.environmentId);
    distinctEnvironments.set(key, ids);
  }
  const envName = (member: (typeof members)[number]): string | null => {
    const base = member.environmentLabel;
    const collides = (distinctEnvironments.get(base ?? "")?.size ?? 0) > 1;
    if (!collides) return base;
    return base ? `${base} (${member.environmentId})` : (member.environmentId ?? null);
  };
  const envNames = members.map(envName);
  const byEnvironment = differ(envNames);
  const byRoot = !byEnvironment || differ(members.map((member) => member.workspaceRoot));
  return members.map((member, index) => {
    const environment = byEnvironment ? envNames[index]! : null;
    const root = byRoot || environment === null ? member.workspaceRoot : null;
    return [environment, root].filter((part) => part !== null).join(" · ");
  });
}

export function isControlCenterSyncMenuId(id: string | null): id is ControlCenterSyncMenuId {
  return controlCenterSyncSelection(id) !== undefined;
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

const GROUP_RANK: Readonly<Record<ControlCenterProjectSyncState, number>> = {
  undecided: 0,
  synced: 1,
  "local-only": 2,
  unreadable: 3,
};

export interface ControlCenterSyncListEntry {
  readonly key: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly environmentLabel: string | null;
  readonly state: ControlCenterProjectSyncState;
  readonly editable: boolean;
}

/** Group an entry belongs to, respecting held placements so toggled rows do not jump. */
export function controlCenterSyncEntryGroup(
  entry: Pick<ControlCenterSyncListEntry, "key" | "state">,
  heldGroups: ReadonlyMap<string, ControlCenterProjectSyncState> = new Map(),
): ControlCenterProjectSyncState {
  return heldGroups.get(entry.key) ?? entry.state;
}

/** Disambiguates colliding environment labels by appending the environment id. */
export function controlCenterEnvironmentLabels(
  environments: ReadonlyArray<{ readonly environmentId: string; readonly label: string }>,
): Map<string, string> {
  const counts = new Map<string, number>();
  for (const environment of environments) {
    counts.set(environment.label, (counts.get(environment.label) ?? 0) + 1);
  }
  return new Map(
    environments.map((environment) => [
      environment.environmentId,
      (counts.get(environment.label) ?? 0) > 1
        ? `${environment.label} (${environment.environmentId})`
        : environment.label,
    ]),
  );
}

/**
 * Orders projects for the Control center settings list: undecided first so they are easy to
 * resolve, then synced, then local-only, then unreadable; alphabetical within each group.
 * Optional `heldGroups` keeps recently toggled rows in place until a bulk toggle or re-open.
 */
export function sortControlCenterSyncEntries<Entry extends ControlCenterSyncListEntry>(
  entries: ReadonlyArray<Entry>,
  heldGroups: ReadonlyMap<string, ControlCenterProjectSyncState> = new Map(),
): Entry[] {
  return entries.toSorted(
    (left, right) =>
      GROUP_RANK[controlCenterSyncEntryGroup(left, heldGroups)] -
        GROUP_RANK[controlCenterSyncEntryGroup(right, heldGroups)] ||
      left.title.localeCompare(right.title, undefined, { sensitivity: "base" }) ||
      left.workspaceRoot.localeCompare(right.workspaceRoot) ||
      (left.environmentLabel ?? "").localeCompare(right.environmentLabel ?? ""),
  );
}

export function filterControlCenterSyncEntries<Entry extends ControlCenterSyncListEntry>(
  entries: ReadonlyArray<Entry>,
  query: string,
): Entry[] {
  const normalized = normalizeSearchText(query);
  if (normalized.length === 0) return [...entries];
  const tokens = normalized.split(" ");
  return entries.filter((entry) => {
    const fields = [
      normalizeSearchText(entry.title),
      normalizeSearchText(entry.workspaceRoot),
      ...(entry.environmentLabel ? [normalizeSearchText(entry.environmentLabel)] : []),
    ];
    return tokens.every((token) => fields.some((field) => field.includes(token)));
  });
}

/** Syncs undecided projects when any exist, disables all when all are synced, and never overwrites local-only. */
export function nextControlCenterBulkSync<Entry extends ControlCenterSyncListEntry>(
  entries: ReadonlyArray<Entry>,
):
  | {
      readonly kind: "sync-undecided";
      readonly targetSync: "synced";
      readonly affected: Entry[];
    }
  | {
      readonly kind: "disable-all";
      readonly targetSync: "local-only";
      readonly affected: Entry[];
    }
  | null {
  const actionable = entries.filter((entry) => entry.editable && entry.state !== "unreadable");
  if (actionable.length === 0) return null;
  const undecided = actionable.filter((entry) => entry.state === "undecided");
  if (undecided.length > 0) {
    return { kind: "sync-undecided", targetSync: "synced", affected: undecided };
  }
  if (actionable.every((entry) => entry.state === "synced")) {
    return { kind: "disable-all", targetSync: "local-only", affected: actionable };
  }
  return null;
}
