import { useAtomValue } from "@effect/atom-react";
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
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsRow } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  controlCenterFolderMark,
  controlCenterFolderMenuItems,
  controlCenterFolderTarget,
  controlCenterHostProjects,
  controlCenterMemberLabels,
  controlCenterProjectSyncState,
  controlCenterSyncSelection,
  type ControlCenterHostProjects,
} from "./controlCenterProjectSync.logic";

interface ProjectLocation {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
}

/** A sidebar folder: one project, or several grouped by repository or path. */
interface ProjectFolder {
  readonly memberProjects: ReadonlyArray<ProjectLocation>;
}

function useHostProjects(environmentId: EnvironmentId) {
  return controlCenterHostProjects(useAtomValue(controlCenterProjects.projectsOf(environmentId)));
}

const membersOf = <Project extends ProjectLocation>(
  projects: ReadonlyArray<Project>,
  read: (environmentId: EnvironmentId) => ControlCenterHostProjects,
) =>
  projects.map((project) => ({
    project,
    state: controlCenterProjectSyncState(read(project.environmentId), project.workspaceRoot),
  }));

const readHostProjects = (environmentId: EnvironmentId) =>
  controlCenterHostProjects(appAtomRegistry.get(controlCenterProjects.projectsOf(environmentId)));

// Keyed by the members' locations, so a folder header re-renders only when its mark changes.
const folderMarkAtom = Atom.family((key: string) =>
  Atom.make((get) => {
    const locations: ReadonlyArray<ProjectLocation> = JSON.parse(key);
    const members = membersOf(locations, (environmentId) =>
      controlCenterHostProjects(get(controlCenterProjects.projectsOf(environmentId))),
    );
    return controlCenterFolderMark(members.map((member) => member.state));
  }),
);

const canEdit = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(controlCenterProjects.setProjectSync.permissionAtom(environmentId));

function useRecordSync() {
  const setProjectSync = useAtomCommand(controlCenterProjects.setProjectSync);
  return (project: ProjectLocation, sync: ControlCenterProjectSync) =>
    void setProjectSync({
      environmentId: project.environmentId,
      input: { workspaceRoot: project.workspaceRoot, sync },
    });
}

/** A folder context menu's control-center items, and what a click on one does. */
export function useControlCenterProjectSyncMenu<Folder extends ProjectFolder>(
  openProjectSettings: (folder: Folder) => void,
) {
  const resolve = useMessages();
  const record = useRecordSync();
  const membersOfFolder = (folder: Folder) => membersOf(folder.memberProjects, readHostProjects);
  return {
    items: (folder: Folder) =>
      controlCenterFolderMenuItems(
        membersOfFolder(folder),
        (project) => canEdit(project.environmentId),
        resolve,
      ),
    /** Acts on a clicked item of these; false when the item is not one of them. */
    select: (folder: Folder, itemId: string | null) => {
      const selection = controlCenterSyncSelection(itemId);
      if (selection === undefined) return false;
      if (selection === "settings") {
        openProjectSettings(folder);
        return true;
      }
      const target = controlCenterFolderTarget(membersOfFolder(folder));
      if (target !== null && target !== "settings") record(target.project, selection);
      return true;
    },
  };
}

/** Marks a folder with a checkout whose control-center choice nobody made, or cannot be read. */
export function ControlCenterFolderMark({ folder }: { readonly folder: ProjectFolder }) {
  const gt = useGT();
  const mark = useAtomValue(
    folderMarkAtom(
      JSON.stringify(
        folder.memberProjects.map(({ environmentId, workspaceRoot }) => ({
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
  const record = useRecordSync();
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
  const labels = controlCenterMemberLabels(projects);
  const refreshHosts = useEffectEvent(() => {
    for (const environmentId of new Set(projects.map((project) => project.environmentId))) {
      appAtomRegistry.refresh(controlCenterProjects.projectsOf(environmentId));
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- other tools edit the host's file, so opening Project settings re-reads it
  useEffect(() => refreshHosts(), []);
  return projects.map((project, index) => (
    <ControlCenterProjectSyncRow
      key={`${project.environmentId}:${project.workspaceRoot}`}
      project={project}
      label={labels[index] ?? null}
    />
  ));
}
