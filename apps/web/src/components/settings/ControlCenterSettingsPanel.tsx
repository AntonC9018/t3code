import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  isControlCenterProjectsError,
  type ControlCenterProjectSync,
  type ControlCenterProjectsError,
  type EnvironmentId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { CircleDashedIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useEffectEvent, useId, useState } from "react";

import { cn } from "../../lib/utils";
import { controlCenterProjects } from "../../state/controlCenterProjects";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { ProjectFavicon } from "../ProjectFavicon";
import {
  refreshControlCenterHosts,
  useControlCenterEnvironmentsState,
  useRecordControlCenterSync,
  useRecordControlCenterSyncBatch,
} from "../controlCenter/ControlCenterProjectSync";
import {
  controlCenterEnvironmentLabels,
  controlCenterHostProjects,
  controlCenterProjectSyncState,
  controlCenterSyncEntryGroup,
  filterControlCenterSyncEntries,
  isControlCenterHostEnabled,
  nextControlCenterBulkSync,
  sortControlCenterSyncEntries,
  type ControlCenterHostProjects,
  type ControlCenterProjectSyncState,
  type ControlCenterSyncListEntry,
} from "../controlCenter/controlCenterProjectSync.logic";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

interface HostSyncSnapshot {
  readonly host: ControlCenterHostProjects;
  readonly editable: boolean;
}

interface ControlCenterSyncRowEntry extends ControlCenterSyncListEntry {
  readonly project: EnvironmentProject;
  readonly hostLabel: string | null;
}

const hostsSnapshotAtom = Atom.family((key: string) => {
  const ids: ReadonlyArray<EnvironmentId> = JSON.parse(key);
  return Atom.make((get) => {
    const snapshots = new Map<EnvironmentId, HostSyncSnapshot>();
    for (const environmentId of ids) {
      snapshots.set(environmentId, {
        host: controlCenterHostProjects(get(controlCenterProjects.projectsOf(environmentId))),
        editable: get(controlCenterProjects.setProjectSync.permissionAtom(environmentId)),
      });
    }
    return snapshots;
  });
});

export function ControlCenterSettingsPanel() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const groupHeadingIdPrefix = useId();
  const { environments } = useEnvironments();
  const { isLoading } = useControlCenterEnvironmentsState();
  const projects = useProjects();
  const record = useRecordControlCenterSync();
  const recordBatch = useRecordControlCenterSyncBatch();

  const environmentIds = environments.map((environment) => environment.environmentId).toSorted();
  const environmentIdsKey = JSON.stringify(environmentIds);
  const snapshots = useAtomValue(hostsSnapshotAtom(environmentIdsKey));

  const refreshHosts = useEffectEvent((idsKey: string) => {
    const ids: ReadonlyArray<EnvironmentId> = JSON.parse(idsKey);
    if (ids.length > 0) refreshControlCenterHosts(ids);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- other tools edit the host's file, so opening Control center settings re-reads it once environments are known
  useEffect(() => {
    refreshHosts(environmentIdsKey);
  }, [environmentIdsKey]);

  const [filter, setFilter] = useState("");
  const [heldGroups, setHeldGroups] = useState<ReadonlyMap<string, ControlCenterProjectSyncState>>(
    () => new Map(),
  );

  const labelByEnvironmentId = controlCenterEnvironmentLabels(environments);
  const enabledEnvironmentIds = environmentIds.filter((environmentId) =>
    isControlCenterHostEnabled(snapshots.get(environmentId)?.host),
  );
  const showEnvironmentLabels = enabledEnvironmentIds.length > 1;

  const unreadableHosts: Array<{
    readonly environmentId: EnvironmentId;
    readonly label: string | null;
    readonly error: ControlCenterProjectsError;
  }> = [];
  for (const environmentId of enabledEnvironmentIds) {
    const host = snapshots.get(environmentId)?.host;
    if (isControlCenterProjectsError(host)) {
      unreadableHosts.push({
        environmentId,
        label: showEnvironmentLabels ? (labelByEnvironmentId.get(environmentId) ?? null) : null,
        error: host,
      });
    }
  }

  const rawEntries: ControlCenterSyncRowEntry[] = [];
  for (const project of projects) {
    if (project.isScratch) continue;
    const snapshot = snapshots.get(project.environmentId);
    const state = controlCenterProjectSyncState(snapshot?.host, project.workspaceRoot);
    if (state === null) continue;
    const hostLabel = labelByEnvironmentId.get(project.environmentId) ?? null;
    rawEntries.push({
      key: `${project.environmentId}:${project.id}`,
      project,
      title: project.title,
      workspaceRoot: project.workspaceRoot,
      environmentLabel: showEnvironmentLabels ? hostLabel : null,
      hostLabel,
      state,
      editable: snapshot?.editable ?? false,
    });
  }

  const sortedEntries = sortControlCenterSyncEntries(rawEntries, heldGroups);
  const visibleEntries = filterControlCenterSyncEntries(sortedEntries, filter);
  const isFiltering = filter.trim().length > 0;
  const showFilter = rawEntries.length >= 6 || filter.length > 0;

  const syncedCount = rawEntries.filter((entry) => entry.state === "synced").length;
  const undecidedCount = rawEntries.filter((entry) => entry.state === "undecided").length;
  const bulk = nextControlCenterBulkSync(visibleEntries);

  const handleSetSync = (entry: ControlCenterSyncRowEntry, sync: ControlCenterProjectSync) => {
    if (!entry.editable || entry.state === "unreadable" || entry.state === sync) return;
    setHeldGroups((current) =>
      current.has(entry.key) ? current : new Map(current).set(entry.key, entry.state),
    );
    record(entry.project, sync);
  };

  const handleBulkToggle = () => {
    if (bulk === null || bulk.affected.length === 0) return;
    setHeldGroups(new Map());
    recordBatch(
      bulk.affected.map((entry) => entry.project),
      bulk.targetSync,
    );
  };

  const groupHeading = (group: ControlCenterProjectSyncState) => {
    switch (group) {
      case "undecided":
        return gt("Undecided", { $context: "control center sync group heading" });
      case "synced":
        return gt("Synced", { $context: "control center sync group heading" });
      case "local-only":
        return gt("Local-only", { $context: "control center sync group heading" });
      case "unreadable":
        return gt("File unreadable", { $context: "control center sync group heading" });
    }
  };

  const groupedVisibleEntries: Array<{
    readonly group: ControlCenterProjectSyncState;
    readonly entries: ControlCenterSyncRowEntry[];
  }> = [];
  for (const entry of visibleEntries) {
    const group = controlCenterSyncEntryGroup(entry, heldGroups);
    const last = groupedVisibleEntries.at(-1);
    if (last && last.group === group) {
      last.entries.push(entry);
    } else {
      groupedVisibleEntries.push({ group, entries: [entry] });
    }
  }

  const bulkLabel =
    bulk === null
      ? null
      : bulk.kind === "sync-undecided"
        ? gt("Sync all undecided ({count})", { count: bulk.affected.length })
        : isFiltering
          ? gt("Disable matching ({count})", { count: bulk.affected.length })
          : gt("Disable all");

  const summaryText =
    syncedCount > 0 && undecidedCount > 0
      ? gt(
          "{count, plural, one {{count} project} other {{count} projects}} · {synced} synced · {undecided} undecided",
          { count: rawEntries.length, synced: syncedCount, undecided: undecidedCount },
        )
      : syncedCount > 0
        ? gt("{count, plural, one {{count} project} other {{count} projects}} · {synced} synced", {
            count: rawEntries.length,
            synced: syncedCount,
          })
        : undecidedCount > 0
          ? gt(
              "{count, plural, one {{count} project} other {{count} projects}} · {undecided} undecided",
              { count: rawEntries.length, undecided: undecidedCount },
            )
          : gt("{count, plural, one {{count} project} other {{count} projects}}", {
              count: rawEntries.length,
            });

  return (
    <SettingsPageContainer>
      <SettingsSection {...setting("control-center-projects")}>
        <div className="px-3 py-3 sm:px-4">
          <p className="mb-3 text-xs text-muted-foreground">
            <T>
              Choose which projects each host backs up to the control center. Undecided projects
              stay local-only until you turn sync on.
            </T>
          </p>

          {unreadableHosts.map(({ environmentId, label, error }) => (
            <div
              key={environmentId}
              role="alert"
              className="mb-3 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
            >
              <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span>
                {label !== null && error.path !== undefined
                  ? gt("{host} can't read {path}. Fix or empty the file to choose here.", {
                      host: label,
                      path: error.path,
                    })
                  : label !== null
                    ? gt("{host} can't read its control center projects file.", { host: label })
                    : error.path !== undefined
                      ? gt("Its host can't read {path}. Fix or empty the file to choose here.", {
                          path: error.path,
                        })
                      : gt("Its host can't read its control center projects file.")}
              </span>
            </div>
          ))}

          <div className="flex flex-wrap items-center justify-between gap-2">
            {showFilter ? (
              <Input
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key !== "Escape" ||
                    event.nativeEvent.isComposing ||
                    event.keyCode === 229
                  ) {
                    return;
                  }
                  if (!filter && !event.repeat) return;
                  event.stopPropagation();
                  setFilter("");
                }}
                placeholder={gt("Filter projects")}
                size="sm"
                className="w-56 max-w-full"
                spellCheck={false}
                aria-label={gt("Filter projects")}
              />
            ) : null}
            <div className="flex items-center gap-2">
              {bulkLabel !== null ? (
                <Button type="button" size="xs" variant="ghost-muted" onClick={handleBulkToggle}>
                  {bulkLabel}
                </Button>
              ) : null}
              <span className="text-xs text-muted-foreground">{summaryText}</span>
            </div>
          </div>

          <div className="mt-2 -mx-2">
            {visibleEntries.length === 0 ? (
              <p className="px-2 py-2 text-xs text-muted-foreground">
                {isFiltering
                  ? gt("No projects match.")
                  : isLoading
                    ? gt("Loading projects…")
                    : gt("No projects on a control-center-enabled host yet.")}
              </p>
            ) : null}
            {groupedVisibleEntries.map(({ group, entries }, groupIndex) => {
              const headingId = `${groupHeadingIdPrefix}-${group}`;
              return (
                <div key={group} role="group" aria-labelledby={headingId}>
                  <div
                    id={headingId}
                    className={cn(
                      "px-2 pb-1.5 text-2xs text-muted-foreground",
                      groupIndex === 0 ? "pt-1" : "pt-5",
                    )}
                  >
                    {groupHeading(group)}
                  </div>
                  {entries.map((entry) => (
                    <ControlCenterSyncProjectRow
                      key={entry.key}
                      entry={entry}
                      onSetSync={handleSetSync}
                    />
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      </SettingsSection>
    </SettingsPageContainer>
  );
}

function ControlCenterSyncProjectRow({
  entry,
  onSetSync,
}: {
  readonly entry: ControlCenterSyncRowEntry;
  readonly onSetSync: (entry: ControlCenterSyncRowEntry, sync: ControlCenterProjectSync) => void;
}) {
  const gt = useGT();
  const isSynced = entry.state === "synced";
  const isUndecided = entry.state === "undecided";
  const isUnreadable = entry.state === "unreadable";
  const isMuted = entry.state === "local-only" || isUnreadable;

  const switchTooltip = isUnreadable
    ? gt("Control center projects file unreadable")
    : !entry.editable
      ? entry.hostLabel !== null
        ? gt("This connection lacks permission to change settings on {host}.", {
            host: entry.hostLabel,
          })
        : gt("This connection lacks permission to change settings on this host.")
      : isSynced
        ? gt("Synced to control center")
        : isUndecided
          ? gt("Undecided. Turn on to sync to control center.")
          : gt("Kept local-only on its host.");

  const switchAriaLabel =
    entry.environmentLabel !== null
      ? gt("Sync {project} on {host} to control center", {
          project: entry.title,
          host: entry.environmentLabel,
        })
      : gt("Sync {project} to control center", { project: entry.title });

  const keepLocalAriaLabel =
    entry.environmentLabel !== null
      ? gt("Keep local-only: {project} on {host}", {
          project: entry.title,
          host: entry.environmentLabel,
        })
      : gt("Keep local-only: {project}", { project: entry.title });

  return (
    <div
      data-control-center-project={entry.workspaceRoot}
      className="grid h-8 grid-cols-[1rem_minmax(0,1fr)_auto_auto] items-center gap-2 rounded-md px-2 transition-colors hover:bg-muted/30"
    >
      <span className={cn("flex shrink-0 items-center", isMuted && "opacity-60")}>
        <ProjectFavicon project={entry.project} className="size-4 shrink-0" />
      </span>
      <Tooltip>
        <TooltipTrigger
          render={
            <span
              className={cn(
                "flex min-w-0 items-baseline gap-2 overflow-hidden",
                isMuted && "opacity-60",
              )}
            />
          }
        >
          <span
            className={cn(
              "max-w-full shrink-0 truncate text-xs",
              isMuted ? "text-muted-foreground" : "text-foreground/90",
            )}
          >
            {entry.title}
          </span>
          <code className="truncate font-mono text-2xs text-muted-foreground/70">
            {entry.workspaceRoot}
          </code>
          {entry.environmentLabel !== null ? (
            <span className="shrink-0 text-2xs text-muted-foreground/70">
              · {entry.environmentLabel}
            </span>
          ) : null}
        </TooltipTrigger>
        <TooltipPopup side="top" align="start">
          <div>{entry.title}</div>
          <code className="font-mono text-2xs text-muted-foreground">{entry.workspaceRoot}</code>
          {entry.environmentLabel !== null ? (
            <div className="text-2xs text-muted-foreground">{entry.environmentLabel}</div>
          ) : null}
        </TooltipPopup>
      </Tooltip>
      <span className="flex shrink-0 items-center justify-end gap-1.5">
        {isUndecided ? (
          <>
            <CircleDashedIcon aria-hidden className="size-3 shrink-0 text-muted-foreground/80" />
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              disabled={!entry.editable}
              aria-label={keepLocalAriaLabel}
              onClick={() => onSetSync(entry, "local-only")}
            >
              <T>Keep local-only</T>
            </Button>
          </>
        ) : null}
      </span>
      {/* Disabled switches receive no pointer events; wrap the tooltip trigger. */}
      <Tooltip>
        <TooltipTrigger render={<span className="flex shrink-0 items-center" />}>
          <Switch
            size="sm"
            checked={isSynced}
            disabled={!entry.editable || isUnreadable}
            onCheckedChange={(checked) => onSetSync(entry, checked ? "synced" : "local-only")}
            aria-label={switchAriaLabel}
          />
        </TooltipTrigger>
        <TooltipPopup side="top">{switchTooltip}</TooltipPopup>
      </Tooltip>
    </div>
  );
}
