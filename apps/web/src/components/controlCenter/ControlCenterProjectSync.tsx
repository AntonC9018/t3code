import { useAtomValue } from "@effect/atom-react";
import type {
  ControlCenterProjectSync,
  ControlCenterProjects,
  EnvironmentId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { CircleDashedIcon } from "lucide-react";
import { useEffect, useEffectEvent } from "react";

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { controlCenterProjects } from "../../state/controlCenterProjects";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsRow } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  controlCenterProjectSyncState,
  controlCenterSyncMenuItems,
  controlCenterSyncSelection,
} from "./controlCenterProjectSync.logic";

interface ProjectLocation {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
}

const snapshotOf = (result: AsyncResult.AsyncResult<ControlCenterProjects, unknown>) =>
  Option.getOrUndefined(AsyncResult.value(result));

function useSyncState(project: ProjectLocation) {
  const result = useAtomValue(controlCenterProjects.projectsOf(project.environmentId));
  return controlCenterProjectSyncState(snapshotOf(result), project.workspaceRoot);
}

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

/** The project context menu's control-center items, and what a click on one records. */
export function useControlCenterProjectSyncMenu() {
  const resolve = useMessages();
  const record = useRecordSync();
  return {
    items: (project: ProjectLocation) =>
      controlCenterSyncMenuItems(
        controlCenterProjectSyncState(
          snapshotOf(appAtomRegistry.get(controlCenterProjects.projectsOf(project.environmentId))),
          project.workspaceRoot,
        ),
        canEdit(project.environmentId),
        resolve,
      ),
    /** Records the choice a clicked item makes; false when the item is not one of these. */
    select: (project: ProjectLocation, itemId: string | null) => {
      const sync = controlCenterSyncSelection(itemId);
      if (sync === undefined) return false;
      record(project, sync);
      return true;
    },
  };
}

/** Marks a project whose server takes a control-center choice that nobody has made yet. */
export function ControlCenterUndecidedMark({ project }: { readonly project: ProjectLocation }) {
  const gt = useGT();
  const state = useSyncState(project);
  if (state !== "undecided") return null;
  const label = gt("Control center sync undecided");
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={label}
            className="inline-flex shrink-0 items-center text-sidebar-muted-foreground"
          />
        }
      >
        <CircleDashedIcon aria-hidden className="size-3" />
      </TooltipTrigger>
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

function ControlCenterProjectSyncRow({ project }: { readonly project: ProjectLocation }) {
  const gt = useGT();
  const state = useSyncState(project);
  const editable = useAtomValue(
    controlCenterProjects.setProjectSync.permissionAtom(project.environmentId),
  );
  const record = useRecordSync();
  if (state === null) return null;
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
