import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { Atom } from "effect/reactivity";
import {
  isControlCenterProjectsError,
  type ControlCenterProjectSync,
  type EnvironmentId,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { CircleDashedIcon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useEffectEvent } from "react";

import { cn } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { controlCenterProjects } from "../../state/controlCenterProjects";
import { useEnvironments } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsRow } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  controlCenterFolderMark,
  controlCenterFolderMenuItems,
  controlCenterFolderTarget,
  controlCenterHostProjects,
  controlCenterMemberLabels,
  controlCenterProjectSyncState,
  controlCenterSyncSelection,
  isControlCenterHostEnabled,
  type ControlCenterHostProjects,
} from "./controlCenterProjectSync.logic";

interface ProjectLocation {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
  readonly isScratch?: boolean;
}

/** A sidebar folder: one project, or several grouped by repository or path. */
interface ProjectFolder {
  readonly memberProjects: ReadonlyArray<ProjectLocation>;
}

const syncableProjects = <Project extends ProjectLocation>(projects: ReadonlyArray<Project>) =>
  projects.filter((project) => !project.isScratch);

function useHostProjects(environmentId: EnvironmentId) {
  return controlCenterHostProjects(useAtomValue(controlCenterProjects.projectsOf(environmentId)));
}

const membersOf = <Project extends ProjectLocation>(
  projects: ReadonlyArray<Project>,
  read: (environmentId: EnvironmentId) => ControlCenterHostProjects,
) =>
  syncableProjects(projects).map((project) => ({
    project,
    state: controlCenterProjectSyncState(read(project.environmentId), project.workspaceRoot),
  }));

const readHostProjects = (environmentId: EnvironmentId) =>
  controlCenterHostProjects(appAtomRegistry.get(controlCenterProjects.projectsOf(environmentId)));

// Keyed by the members' locations, so a folder header re-renders only when its mark changes.
const folderMarkAtom = Atom.family((key: string) => {
  const locations: ReadonlyArray<ProjectLocation> = JSON.parse(key);
  return Atom.make((get) => {
    const members = membersOf(locations, (environmentId) =>
      controlCenterHostProjects(get(controlCenterProjects.projectsOf(environmentId))),
    );
    return controlCenterFolderMark(members.map((member) => member.state));
  });
});

const canEdit = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(controlCenterProjects.setProjectSync.permissionAtom(environmentId));

const controlCenterEnvironmentsAtom = Atom.family((key: string) => {
  const ids: ReadonlyArray<EnvironmentId> = JSON.parse(key);
  return Atom.make((get) => {
    let isLoading = false;
    let allConfirmedDisabled = true;
    let enabled = false;
    for (const environmentId of ids) {
      const result = get(controlCenterProjects.projectsOf(environmentId));
      if (result._tag === "Initial") {
        isLoading = true;
        allConfirmedDisabled = false;
        continue;
      }
      const host = controlCenterHostProjects(result);
      if (isControlCenterHostEnabled(host)) {
        enabled = true;
        allConfirmedDisabled = false;
      } else if (result._tag !== "Success") {
        // Offline or transport failure: do not treat as confirmed disabled.
        allConfirmedDisabled = false;
      }
    }
    return { enabled, allConfirmedDisabled, isLoading };
  });
});

/** Tracks whether any environment enables control-center sync, and whether all confirmed disabled. */
export function useControlCenterEnvironmentsState() {
  const { isReady, environments } = useEnvironments();
  const ids = environments.map((environment) => environment.environmentId).toSorted();
  const state = useAtomValue(controlCenterEnvironmentsAtom(JSON.stringify(ids)));
  return {
    enabled: state.enabled,
    allConfirmedDisabled: isReady && state.allConfirmedDisabled,
    isLoading: !isReady || state.isLoading,
  };
}

/** Re-reads control-center sync choices for the given environments when not already loading. */
export function refreshControlCenterHosts(environmentIds: Iterable<EnvironmentId>) {
  for (const environmentId of new Set(environmentIds)) {
    const atom = controlCenterProjects.projectsOf(environmentId);
    const current = appAtomRegistry.get(atom);
    if (current._tag !== "Initial" && !current.waiting) appAtomRegistry.refresh(atom);
  }
}

export function useRecordControlCenterSync() {
  const gt = useGT();
  const resolve = useMessages();
  const setProjectSync = useAtomCommand(controlCenterProjects.setProjectSync, {
    reportFailure: false,
  });
  const showFailure = (error: unknown) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt("Synced to control center"),
        description:
          thrownErrorMessage(error, resolve) ??
          (error instanceof Error ? error.message : gt("An error occurred.")),
      }),
    );
  };
  return (project: ProjectLocation, sync: ControlCenterProjectSync) => {
    void setProjectSync({
      environmentId: project.environmentId,
      input: { workspaceRoot: project.workspaceRoot, sync },
    }).then((result) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      showFailure(squashAtomCommandFailure(result));
    });
  };
}

/** Records sync choices for multiple projects, combining any failures into a single error toast. */
export function useRecordControlCenterSyncBatch() {
  const gt = useGT();
  const resolve = useMessages();
  const setProjectSync = useAtomCommand(controlCenterProjects.setProjectSync, {
    reportFailure: false,
  });
  return (projects: ReadonlyArray<ProjectLocation>, sync: ControlCenterProjectSync) => {
    void Promise.all(
      projects.map((project) =>
        setProjectSync({
          environmentId: project.environmentId,
          input: { workspaceRoot: project.workspaceRoot, sync },
        }),
      ),
    ).then((results) => {
      const failures = results.flatMap((result) =>
        result._tag === "Failure" && !isAtomCommandInterrupted(result) ? [result] : [],
      );
      if (failures.length === 0) return;
      const firstError = squashAtomCommandFailure(failures[0]!);
      const firstMessage =
        thrownErrorMessage(firstError, resolve) ??
        (firstError instanceof Error ? firstError.message : gt("An error occurred."));
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Synced to control center"),
          description:
            failures.length === 1
              ? firstMessage
              : gt("{count} projects failed to update. {error}", {
                  count: failures.length,
                  error: firstMessage,
                }),
        }),
      );
    });
  };
}

/** A folder context menu's control-center items, and what a click on one does. */
export function useControlCenterProjectSyncMenu<Folder extends ProjectFolder, Target = undefined>(
  openProjectSettings: (folder: Folder, target?: Target) => void,
) {
  const resolve = useMessages();
  const record = useRecordControlCenterSync();
  return {
    /** Snapshots the folder's target when opening the menu so clicks act on what was shown. */
    prepare: (
      folder: Folder,
      options?: {
        readonly members?: ReadonlyArray<ProjectLocation>;
        readonly settingsTarget?: Target;
      },
    ) => {
      const members = membersOf(options?.members ?? folder.memberProjects, readHostProjects);
      const target = controlCenterFolderTarget(members);
      return {
        items: controlCenterFolderMenuItems(
          members,
          (project) => canEdit(project.environmentId),
          resolve,
        ),
        /** Acts on a clicked item of these; false when the item is not one of them. */
        select: (itemId: string | null) => {
          const selection = controlCenterSyncSelection(itemId);
          if (selection === undefined) return false;
          if (selection === "settings" || target === "settings") {
            openProjectSettings(folder, options?.settingsTarget);
            return true;
          }
          if (target !== null) record(target.project, selection);
          return true;
        },
      };
    },
  };
}

/** Marks a single checkout whose control-center choice nobody made, or cannot be read. */
export function ControlCenterProjectMark({ project }: { readonly project: ProjectLocation }) {
  return <ControlCenterFolderMark folder={{ memberProjects: [project] }} />;
}

/** Marks a folder with a checkout whose control-center choice nobody made, or cannot be read. */
export function ControlCenterFolderMark({ folder }: { readonly folder: ProjectFolder }) {
  const gt = useGT();
  const mark = useAtomValue(
    folderMarkAtom(
      JSON.stringify(
        syncableProjects(folder.memberProjects).map(({ environmentId, workspaceRoot }) => ({
          environmentId,
          workspaceRoot,
        })),
      ),
    ),
  );
  if (mark === null) return null;
  const label =
    mark === "unreadable"
      ? gt("Control center projects file unreadable")
      : gt("Control center sync undecided");
  const Icon = mark === "unreadable" ? TriangleAlertIcon : CircleDashedIcon;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={label}
            className={cn(
              "inline-flex shrink-0 items-center",
              mark === "unreadable" ? "text-warning" : "text-sidebar-muted-foreground",
            )}
          />
        }
      >
        <Icon aria-hidden className="size-3" />
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

function ControlCenterProjectSyncRow({
  project,
  label,
}: {
  readonly project: ProjectLocation;
  /** Which of the folder's checkouts this is, when it has several. */
  readonly label: string | null;
}) {
  const gt = useGT();
  const host = useHostProjects(project.environmentId);
  const state = controlCenterProjectSyncState(host, project.workspaceRoot);
  const editable = useAtomValue(
    controlCenterProjects.setProjectSync.permissionAtom(project.environmentId),
  );
  const record = useRecordControlCenterSync();
  if (state === null) return null;
  if (state === "unreadable") {
    return (
      <SettingsRow
        title={gt("Synced to control center")}
        status={label}
        description={
          <span className="text-destructive">
            {isControlCenterProjectsError(host) && host.path !== undefined
              ? gt("Its host can't read {path}. Fix or empty the file to choose here.", {
                  path: host.path,
                })
              : gt("Its host can't read its control center projects file.")}
          </span>
        }
      />
    );
  }
  const controls = (
    <div className="flex items-center gap-2">
      {state === "undecided" ? (
        <Button
          size="sm"
          variant="outline"
          disabled={!editable}
          aria-label={
            label === null
              ? gt("Keep local-only")
              : gt("Keep {location} local-only", { location: label })
          }
          onClick={() => record(project, "local-only")}
        >
          <T>Keep local-only</T>
        </Button>
      ) : null}
      <Switch
        checked={state === "synced"}
        disabled={!editable}
        onCheckedChange={(checked) => record(project, checked ? "synced" : "local-only")}
        aria-label={
          label === null
            ? gt("Synced to control center")
            : gt("Sync {location} to control center", { location: label })
        }
      />
    </div>
  );
  return (
    <SettingsRow
      title={gt("Synced to control center")}
      status={label}
      description={
        state === "undecided"
          ? gt("Undecided. Its host backs it up to the control center only once it is synced.")
          : state === "synced"
            ? gt("Its host backs it up to the control center.")
            : gt("Kept local-only on its host.")
      }
      control={
        editable ? (
          controls
        ) : (
          <Tooltip>
            <TooltipTrigger render={<div className="inline-flex cursor-not-allowed" />}>
              {controls}
            </TooltipTrigger>
            <TooltipPopup side="top">
              {gt(
                "This connection lacks permission to change settings on the selected environment.",
              )}
            </TooltipPopup>
          </Tooltip>
        )
      }
    />
  );
}

/** One row per checkout whose host takes a control-center choice; none when no host does. */
export function ControlCenterProjectSyncSettings({
  projects,
}: {
  readonly projects: ReadonlyArray<ProjectLocation & { readonly environmentLabel: string | null }>;
}) {
  const candidates = syncableProjects(projects);
  const labels = controlCenterMemberLabels(candidates);
  const refreshHosts = useEffectEvent(() => {
    refreshControlCenterHosts(candidates.map((project) => project.environmentId));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- other tools edit the host's file, so opening Project settings re-reads it
  useEffect(() => refreshHosts(), []);
  return candidates.map((project, index) => (
    <ControlCenterProjectSyncRow
      key={`${project.environmentId}:${project.workspaceRoot}`}
      project={project}
      label={labels[index] ?? null}
    />
  ));
}
