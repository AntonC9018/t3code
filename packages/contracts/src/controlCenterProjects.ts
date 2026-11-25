import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { AuthOrchestrationReadScope, AuthSettingsWriteScope } from "./auth.ts";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Whether the host's backup tooling sends a project to the user's control center. */
export const ControlCenterProjectSync = Schema.Literals(["synced", "local-only"]);
export type ControlCenterProjectSync = typeof ControlCenterProjectSync.Type;

export const ControlCenterProjects = Schema.Struct({
  /** False when this server has no projects file configured; clients then hide the choice. */
  enabled: Schema.Boolean,
  /** Decisions keyed by workspace root. A root that is missing is undecided. */
  projects: Schema.Record(Schema.String, ControlCenterProjectSync),
});
export type ControlCenterProjects = typeof ControlCenterProjects.Type;

export const ControlCenterSetProjectSyncInput = Schema.Struct({
  workspaceRoot: TrimmedNonEmptyString,
  sync: ControlCenterProjectSync,
});
export type ControlCenterSetProjectSyncInput = typeof ControlCenterSetProjectSyncInput.Type;

export class ControlCenterProjectsError extends Schema.TaggedError<ControlCenterProjectsError>()(
  "ControlCenterProjectsError",
  {
    reason: Schema.Literals(["disabled", "invalid-file", "invalid-workspace-root", "io"]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return `Control center projects: ${this.detail}`;
  }
}

export const CONTROL_CENTER_WS_METHODS = {
  getProjects: "controlCenter.getProjects",
  setProjectSync: "controlCenter.setProjectSync",
} as const;

/** Spread at the head of the server's RPC group, away from where upstream appends. */
export const CONTROL_CENTER_RPCS = [
  Rpc.make(CONTROL_CENTER_WS_METHODS.getProjects, {
    payload: Schema.Struct({}),
    success: ControlCenterProjects,
    error: ControlCenterProjectsError,
  }),
  Rpc.make(CONTROL_CENTER_WS_METHODS.setProjectSync, {
    payload: ControlCenterSetProjectSyncInput,
    success: Schema.Void,
    error: ControlCenterProjectsError,
  }),
] as const;

/** Choosing what leaves this host is a host setting, so it takes the settings grant. */
export const CONTROL_CENTER_CLIENT_GUARDED_RPC_SCOPES = {
  [CONTROL_CENTER_WS_METHODS.setProjectSync]: AuthSettingsWriteScope,
} as const;

/** The unguarded methods; the server's scope table also takes the guarded ones above. */
export const CONTROL_CENTER_RPC_SCOPES = {
  [CONTROL_CENTER_WS_METHODS.getProjects]: AuthOrchestrationReadScope,
} as const;
