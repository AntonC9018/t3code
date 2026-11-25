import { useAtomValue } from "@effect/atom-react";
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
  controlCenterHostProjects,
  controlCenterProjectSyncState,
  controlCenterSyncMenuItems,
  controlCenterSyncSelection,
} from "./controlCenterProjectSync.logic";

interface ProjectLocation {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
}

function useHostProjects(environmentId: EnvironmentId) {
  return controlCenterHostProjects(useAtomValue(controlCenterProjects.projectsOf(environmentId)));
}

const readHostProjects = (environmentId: EnvironmentId) =>
  controlCenterHostProjects(appAtomRegistry.get(controlCenterProjects.projectsOf(environmentId)));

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

/** The project context menu's control-center items, and what a click on one does. */
export function useControlCenterProjectSyncMenu<Project extends ProjectLocation>(
  openProjectSettings: (project: Project) => void,
) {
  const resolve = useMessages();
  const record = useRecordSync();
  return {
    items: (project: Project) =>
      controlCenterSyncMenuItems(
        controlCenterProjectSyncState(
          readHostProjects(project.environmentId),
          project.workspaceRoot,
        ),
        canEdit(project.environmentId),
        resolve,
      ),
    /** Acts on a clicked item of these; false when the item is not one of them. */
    select: (project: Project, itemId: string | null) => {
      const selection = controlCenterSyncSelection(itemId);
      if (selection === undefined) return false;
      if (selection === "settings") openProjectSettings(project);
      else record(project, selection);
      return true;
    },
  };
}

/** Marks a project whose control-center choice nobody has made yet, or cannot be read. */
export function ControlCenterSyncMark({ project }: { readonly project: ProjectLocation }) {
  const gt = useGT();
  const state = controlCenterProjectSyncState(
    useHostProjects(project.environmentId),
    project.workspaceRoot,
  );
  if (state !== "undecided" && state !== "unreadable") return null;
  const label =
    state === "unreadable"
      ? gt("Control center projects file unreadable")
      : gt("Control center sync undecided");
  const Icon = state === "unreadable" ? TriangleAlertIcon : CircleDashedIcon;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={label}
            className={cn(
              "inline-flex shrink-0 items-center",
              state === "unreadable" ? "text-warning" : "text-sidebar-muted-foreground",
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

function ControlCenterProjectSyncRow({ project }: { readonly project: ProjectLocation }) {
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
              onClick={() => record(project, "local-only")}
            >
              <T>Keep local-only</T>
            </Button>
          ) : null}
          <Switch
            checked={state === "synced"}
            disabled={!editable}
            onCheckedChange={(checked) => record(project, checked ? "synced" : "local-only")}
            aria-label={gt("Synced to control center")}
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
  readonly projects: ReadonlyArray<ProjectLocation>;
}) {
  const refreshHosts = useEffectEvent(() => {
    for (const environmentId of new Set(projects.map((project) => project.environmentId))) {
      appAtomRegistry.refresh(controlCenterProjects.projectsOf(environmentId));
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- other tools edit the host's file, so opening Project settings re-reads it
  useEffect(() => refreshHosts(), []);
  return projects.map((project) => (
    <ControlCenterProjectSyncRow
      key={`${project.environmentId}:${project.workspaceRoot}`}
      project={project}
    />
  ));
}
