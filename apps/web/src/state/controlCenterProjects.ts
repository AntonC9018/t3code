import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { CONTROL_CENTER_WS_METHODS } from "@t3tools/contracts/controlCenterProjects";
import * as Effect from "effect/Effect";

import { connectionAtomRuntime } from "../connection/runtime";

const projects = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:control-center:projects",
  tag: CONTROL_CENTER_WS_METHODS.getProjects,
  // Other tools on the host edit the file too; a slow poll picks their choices up.
  refreshIntervalMs: 60_000,
  // Hosts without a configured projects file do not need periodic polling.
  isFinal: (snapshot) => !snapshot.enabled,
});

const projectsOf = (environmentId: EnvironmentId) => projects({ environmentId, input: {} });

/** One query per environment carries every project's choice; recording one refreshes it. */
export const controlCenterProjects = {
  projectsOf,
  setProjectSync: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:control-center:set-project-sync",
    tag: CONTROL_CENTER_WS_METHODS.setProjectSync,
    concurrency: {
      mode: "serial",
      key: ({ environmentId, input }) => `${environmentId}:${input.workspaceRoot}`,
    },
    onSettled: (target, registry) =>
      Effect.sync(() => registry.refresh(projectsOf(target.environmentId))),
  }),
};
