import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import { AuthOrchestrationReadScope, AuthSettingsWriteScope } from "./auth.ts";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Whether the host's backup tooling sends a project to the user's control center. */
export const ControlCenterProjectSync = Schema.Literals(["synced", "local-only"]);
export type ControlCenterProjectSync = typeof ControlCenterProjectSync.Type;

export const ControlCenterProjects = Schema.Struct({
  /** False without an absolute projects file path on the server; clients then hide the choice. */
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

export const ControlCenterProjectsErrorReason = Schema.Literals([
  "disabled",
  "invalid-file",
  "invalid-workspace-root",
  "read-failed",
  "encode-failed",
  "write-failed",
]);
export type ControlCenterProjectsErrorReason = typeof ControlCenterProjectsErrorReason.Type;

export class ControlCenterProjectsError extends Schema.TaggedError<ControlCenterProjectsError>()(
  "ControlCenterProjectsError",
  {
    reason: ControlCenterProjectsErrorReason,
    /** The projects file, or the workspace root an `invalid-workspace-root` names. */
    path: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    const file = this.path === undefined ? "the control center projects file" : this.path;
    switch (this.reason) {
      case "disabled":
        return "Control center sync is off: T3CODE_CONTROL_CENTER_PROJECTS_FILE is not set to an absolute path on this server.";
      case "invalid-file":
        return `Control center projects: ${file} is not a version 1 projects file; it was left untouched.`;
      case "invalid-workspace-root":
        return `Control center projects: ${this.path ?? "the workspace root"} is not an absolute path.`;
      case "read-failed":
        return `Control center projects: failed to read ${file}.`;
      case "encode-failed":
        return `Control center projects: failed to encode the projects for ${file}.`;
      case "write-failed":
        return `Control center projects: failed to write ${file}.`;
    }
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
