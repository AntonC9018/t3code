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
import { memo, useEffect, useEffectEvent, useState } from "react";

import { cn } from "../../lib/utils";
import { controlCenterProjects } from "../../state/controlCenterProjects";
import { useProjects } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { ProjectFavicon } from "../ProjectFavicon";
import {
  refreshControlCenterHosts,
  useRecordControlCenterSync,
} from "../controlCenter/ControlCenterProjectSync";
import {
  controlCenterHostProjects,
  controlCenterProjectSyncState,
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
  const { environments } = useEnvironments();
  const projects = useProjects();
  const record = useRecordControlCenterSync();

  const environmentIds = environments.map((environment) => environment.environmentId).toSorted();
  const snapshots = useAtomValue(hostsSnapshotAtom(JSON.stringify(environmentIds)));

  const refreshHosts = useEffectEvent(() => {
    refreshControlCenterHosts(environmentIds);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- other tools edit the host's file, so opening Control center settings re-reads it
  useEffect(() => refreshHosts(), []);

  const [filter, setFilter] = useState("");
  const [heldGroups, setHeldGroups] = useState<ReadonlyMap<string, ControlCenterProjectSyncState>>(
    () => new Map(),
  );

  const labelByEnvironmentId = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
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
    rawEntries.push({
      key: `${project.environmentId}:${project.workspaceRoot}`,
      project,
      title: project.title,
      workspaceRoot: project.workspaceRoot,
      environmentLabel: showEnvironmentLabels
        ? (labelByEnvironmentId.get(project.environmentId) ?? null)
        : null,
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
  const bulk = nextControlCenterBulkSync(rawEntries);
  const hasActionable = rawEntries.some((entry) => entry.editable && entry.state !== "unreadable");

  const handleSetSync = (entry: ControlCenterSyncRowEntry, sync: ControlCenterProjectSync) => {
    if (!entry.editable || entry.state === "unreadable" || entry.state === sync) return;
    setHeldGroups((current) =>
      current.has(entry.key) ? current : new Map(current).set(entry.key, entry.state),
    );
    record(entry.project, sync);
  };

  const handleBulkToggle = () => {
    if (bulk.affected.length === 0) return;
    setHeldGroups(new Map());
    for (const entry of bulk.affected) {
      record(entry.project, bulk.targetSync);
    }
  };

  const groupOf = (entry: ControlCenterSyncRowEntry) => heldGroups.get(entry.key) ?? entry.state;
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
                {label !== null ? `${label}: ` : ""}
                {error.path !== undefined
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
              {hasActionable ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  disabled={bulk.affected.length === 0}
                  onClick={handleBulkToggle}
                >
                  {bulk.allSynced ? gt("Disable all") : gt("Enable all")}
                </Button>
              ) : null}
              <span className="text-xs text-muted-foreground">
                {gt("{count, plural, one {{count} project} other {{count} projects}}", {
                  count: rawEntries.length,
                })}
                {syncedCount > 0
                  ? ` · ${gt("{count, plural, other {{count} synced}}", { count: syncedCount })}`
                  : ""}
                {undecidedCount > 0
                  ? ` · ${gt("{count, plural, other {{count} undecided}}", {
                      count: undecidedCount,
                    })}`
                  : ""}
              </span>
            </div>
          </div>

          <div className="mt-2 -mx-2">
            {visibleEntries.length === 0 ? (
              <p className="px-2 py-2 text-xs text-muted-foreground">
                {isFiltering
                  ? gt("No projects match.")
                  : gt("No projects on a control-center-enabled host yet.")}
              </p>
            ) : null}
            {visibleEntries.map((entry, index) => {
              const group = groupOf(entry);
              const previous = visibleEntries[index - 1];
              const startsGroup = previous === undefined || groupOf(previous) !== group;
              return (
                <div key={entry.key}>
                  {startsGroup ? (
                    <div
                      className={cn(
                        "px-2 pb-1.5 text-2xs text-muted-foreground",
                        index === 0 ? "pt-1" : "pt-5",
                      )}
                    >
                      {groupHeading(group)}
                    </div>
                  ) : null}
                  <ControlCenterSyncProjectRow entry={entry} onSetSync={handleSetSync} />
                </div>
              );
            })}
          </div>
        </div>
      </SettingsSection>
    </SettingsPageContainer>
  );
}

const ControlCenterSyncProjectRow = memo(function ControlCenterSyncProjectRow({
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
      ? gt("This connection lacks permission to change settings on the selected environment.")
      : isSynced
        ? gt("Synced to control center")
        : isUndecided
          ? gt("Undecided. Turn on to sync to control center.")
          : gt("Kept local-only on its host.");

  const projectLabel = entry.environmentLabel
    ? `${entry.title} (${entry.environmentLabel})`
    : entry.title;

  return (
    <div
      data-control-center-project={entry.workspaceRoot}
      className={cn(
        "grid h-8 grid-cols-[1rem_minmax(0,1fr)_auto_auto] items-center gap-2 rounded-md px-2 transition-colors hover:bg-muted/30",
        isMuted && "opacity-60",
      )}
    >
      <ProjectFavicon project={entry.project} className="size-4 shrink-0" />
      <Tooltip>
        <TooltipTrigger
          render={
            <span tabIndex={0} className="flex min-w-0 items-baseline gap-2 overflow-hidden" />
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
              aria-label={gt("Keep {project} local-only", { project: projectLabel })}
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
            aria-label={gt("Sync {project} to control center", { project: projectLabel })}
          />
        </TooltipTrigger>
        <TooltipPopup side="top">{switchTooltip}</TooltipPopup>
      </Tooltip>
    </div>
  );
});
