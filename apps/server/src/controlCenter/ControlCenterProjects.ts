import {
  ControlCenterProjectSync,
  ControlCenterProjectsError,
  CONTROL_CENTER_WS_METHODS,
  type ControlCenterProjects as ControlCenterProjectsSnapshot,
  type ControlCenterSetProjectSyncInput,
} from "@t3tools/contracts/controlCenterProjects";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { isFilesystemRoot } from "../worktreesDirectory.ts";

/**
 * Set on hosts whose backup tooling reads per-project sync choices; unset or relative turns the
 * feature off. The server reads its own environment, so for the desktop app the variable belongs in
 * the graphical session or the desktop launcher's environment, not only in a shell profile.
 */
export const PROJECTS_FILE_ENV = "T3CODE_CONTROL_CENTER_PROJECTS_FILE";

/**
 * The file is shared with tools outside T3: keys this module does not know, and project values it
 * does not understand, are decoded as they are and written back untouched.
 */
const ProjectsDocument = Schema.StructWithRest(
  Schema.Struct({
    version: Schema.Literal(1),
    projects: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  }),
  [Schema.Record(Schema.String, Schema.Unknown)],
);
type ProjectsDocument = typeof ProjectsDocument.Type;
const decodeProjectsDocument = Schema.decodeEffect(Schema.fromJsonString(ProjectsDocument));
const encodeProjectsDocument = Schema.encodeEffect(fromJsonStringPretty(ProjectsDocument));
const isProjectSync = Schema.is(ControlCenterProjectSync);

function decidedProjects(
  document: ProjectsDocument,
): Readonly<Record<string, ControlCenterProjectSync>> {
  return Object.fromEntries(
    Object.entries(document.projects ?? {}).filter(
      (entry): entry is [string, ControlCenterProjectSync] => isProjectSync(entry[1]),
    ),
  );
}

const DISABLED_PROJECTS: ControlCenterProjectsSnapshot = { enabled: false, projects: {} };
const disabledProjectsError = new ControlCenterProjectsError({ reason: "disabled" });

export class ControlCenterProjects extends Context.Service<
  ControlCenterProjects,
  {
    readonly getProjects: Effect.Effect<ControlCenterProjectsSnapshot, ControlCenterProjectsError>;
    readonly setProjectSync: (
      input: ControlCenterSetProjectSyncInput,
    ) => Effect.Effect<void, ControlCenterProjectsError>;
  }
>()("t3/controlCenter/ControlCenterProjects") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const writeSemaphore = yield* Semaphore.make(1);
  const warnedRelativePath = yield* Ref.make<string | undefined>(undefined);

  // Read per call rather than at layer build, so the environment the server runs in decides.
  const configuredFile = Effect.gen(function* () {
    const configured = (yield* HostProcess.Environment)[PROJECTS_FILE_ENV]?.trim();
    if (!configured) return undefined;
    if (path.isAbsolute(configured)) return path.normalize(configured);
    if ((yield* Ref.getAndSet(warnedRelativePath, configured)) !== configured) {
      yield* Effect.logWarning(
        `${PROJECTS_FILE_ENV} must be an absolute path; control center sync stays off.`,
      ).pipe(Effect.annotateLogs({ configured }));
    }
    return undefined;
  });

  const readDocument = Effect.fn("ControlCenterProjects.readDocument")(function* (target: string) {
    const contents = yield* fileSystem.readFileString(target).pipe(
      Effect.asSome,
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeedNone,
      ),
      Effect.mapError(
        (cause) => new ControlCenterProjectsError({ reason: "read-failed", path: target, cause }),
      ),
    );
    // An empty file is what `touch` or a truncating tool leaves behind; nothing is decided yet.
    if (Option.isNone(contents) || contents.value.trim() === "") return { version: 1 as const };
    return yield* decodeProjectsDocument(contents.value).pipe(
      Effect.mapError(
        (issue) =>
          new ControlCenterProjectsError({ reason: "invalid-file", path: target, cause: issue }),
      ),
    );
  });

  const getProjects = Effect.gen(function* () {
    const filePath = yield* configuredFile;
    if (filePath === undefined) return DISABLED_PROJECTS;
    return { enabled: true, projects: decidedProjects(yield* readDocument(filePath)) };
  }).pipe(Effect.withSpan("ControlCenterProjects.getProjects"));

  // Project roots are stored resolved, so the same resolution makes a client's root comparable.
  const knownWorkspaceRoot = Effect.fn("ControlCenterProjects.knownWorkspaceRoot")(function* (
    workspaceRoot: string,
  ) {
    const unknownProject = new ControlCenterProjectsError({
      reason: "unknown-project",
      path: workspaceRoot,
    });
    if (!path.isAbsolute(workspaceRoot)) return yield* unknownProject;
    const resolved = path.resolve(workspaceRoot);
    if (isFilesystemRoot(resolved, path)) return yield* unknownProject;
    const project = yield* projectStore.findActiveByWorkspaceRoot(resolved).pipe(
      Effect.mapError(
        (cause) =>
          new ControlCenterProjectsError({
            reason: "project-lookup-failed",
            path: resolved,
            cause,
          }),
      ),
    );
    if (Option.isNone(project)) return yield* unknownProject;
    return resolved;
  });

  // Re-read under the lock so a write keeps whatever other tools saved since the last read.
  const setProjectSync = Effect.fn("ControlCenterProjects.setProjectSync")(function* (
    input: ControlCenterSetProjectSyncInput,
  ) {
    const filePath = yield* configuredFile;
    if (filePath === undefined) return yield* disabledProjectsError;
    const workspaceRoot = yield* knownWorkspaceRoot(input.workspaceRoot);
    yield* writeSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const document = yield* readDocument(filePath);
        const contents = yield* encodeProjectsDocument({
          ...document,
          projects: { ...document.projects, [workspaceRoot]: input.sync },
        }).pipe(
          Effect.mapError(
            (cause) =>
              new ControlCenterProjectsError({ reason: "encode-failed", path: filePath, cause }),
          ),
        );
        yield* writeFileStringAtomically({ filePath, contents: `${contents}\n` }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.provideService(HostProcess.Platform, platform),
          Effect.mapError(
            (cause) =>
              new ControlCenterProjectsError({ reason: "write-failed", path: filePath, cause }),
          ),
        );
      }),
    );
  });

  return ControlCenterProjects.of({ getProjects, setProjectSync });
});

export const layer = Layer.effect(ControlCenterProjects, make);

/**
 * WebSocket handlers, spread into the server's RPC handler table. A connection built without the
 * service, as in tests and embedders, answers as a server with the feature off.
 */
export const rpcHandlers = (service: Option.Option<ControlCenterProjects["Service"]>) => ({
  [CONTROL_CENTER_WS_METHODS.getProjects]: () =>
    Option.match(service, {
      onNone: () => Effect.succeed(DISABLED_PROJECTS),
      onSome: (projects) => projects.getProjects,
    }),
  [CONTROL_CENTER_WS_METHODS.setProjectSync]: (input: ControlCenterSetProjectSyncInput) =>
    Option.match(service, {
      onNone: () => Effect.fail(disabledProjectsError),
      onSome: (projects) => projects.setProjectSync(input),
    }),
});
