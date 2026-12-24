import {
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  mcpClientScopes,
} from "@t3tools/contracts/auth";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { clientRpcRequiredScopes } from "@t3tools/contracts/clientRpcPermissions";
import { CONTROL_CENTER_WS_METHODS } from "@t3tools/contracts/controlCenterProjects";
import { WsRpcGroup } from "@t3tools/contracts/rpc";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as RpcTest from "effect/rpc/RpcTest";

import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import { requiredScopeForRpcMethod } from "../auth/RpcAuthorization.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ControlCenterProjects from "./ControlCenterProjects.ts";

const KNOWN_WORKSPACE_ROOTS = ["/work/app", "/work/a", "/work/b"];

const projectRow = (workspaceRoot: string): ProjectStore.ProjectRow => ({
  projectId: ProjectId.make(`project-${workspaceRoot}`),
  title: workspaceRoot,
  hasCustomTitle: false,
  workspaceRoot,
  defaultModelSelection: null,
  defaultThreadEnvMode: null,
  autoPull: false,
  faviconPath: null,
  projectIcon: null,
  scripts: [],
  trackedFolders: [],
  pinnedAt: null,
  archivedAt: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: null,
});

const layerWithKnownProjects = ControlCenterProjects.layer.pipe(
  Layer.provide(
    Layer.mock(ProjectStore.ProjectStoreV2)({
      findActiveByWorkspaceRoot: (workspaceRoot) =>
        Effect.succeed(
          KNOWN_WORKSPACE_ROOTS.includes(workspaceRoot)
            ? Option.some(projectRow(workspaceRoot))
            : Option.none(),
        ),
    }),
  ),
);

const withProjectsFile = <A, E, R>(
  filePath: string | undefined,
  use: (service: ControlCenterProjects.ControlCenterProjects["Service"]) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    return yield* use(yield* ControlCenterProjects.ControlCenterProjects);
  }).pipe(
    Effect.provide(layerWithKnownProjects),
    Effect.provideService(
      HostProcess.Environment,
      filePath === undefined ? {} : { [ControlCenterProjects.PROJECTS_FILE_ENV]: filePath },
    ),
  );

const tempProjectsFile = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-control-center-" });
  return path.join(directory, "control-center", "projects.json");
});

const readJson = (filePath: string) =>
  Effect.flatMap(FileSystem.FileSystem, (fileSystem) => fileSystem.readFileString(filePath)).pipe(
    Effect.map((contents) => JSON.parse(contents) as unknown),
  );

const writeText = (filePath: string, contents: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fileSystem.makeDirectory(path.dirname(filePath), { recursive: true });
    yield* fileSystem.writeFileString(filePath, contents);
  });

const writeJson = (filePath: string, value: unknown) => writeText(filePath, JSON.stringify(value));

it.layer(NodeServices.layer)("ControlCenterProjects", (it) => {
  it.effect("is off without a configured file and refuses writes", () =>
    withProjectsFile(undefined, (service) =>
      Effect.gen(function* () {
        assert.deepEqual(yield* service.getProjects, { enabled: false, projects: {} });
        const error = yield* Effect.flip(
          service.setProjectSync({ workspaceRoot: "/work/app", sync: "synced" }),
        );
        assert.equal(error.reason, "disabled");
      }),
    ),
  );

  it.effect("stays off for a relative path in the variable", () =>
    withProjectsFile("control-center/projects.json", (service) =>
      Effect.gen(function* () {
        assert.deepEqual(yield* service.getProjects, { enabled: false, projects: {} });
        const error = yield* Effect.flip(
          service.setProjectSync({ workspaceRoot: "/work/app", sync: "synced" }),
        );
        assert.equal(error.reason, "disabled");
      }),
    ),
  );

  it.effect("reads the variable on each call, not once at startup", () =>
    Effect.gen(function* () {
      const filePath = yield* tempProjectsFile;
      const environment: Record<string, string> = {};
      const snapshots = yield* Effect.gen(function* () {
        const service = yield* ControlCenterProjects.ControlCenterProjects;
        const before = yield* service.getProjects;
        environment[ControlCenterProjects.PROJECTS_FILE_ENV] = filePath;
        return [before, yield* service.getProjects];
      }).pipe(
        Effect.provide(layerWithKnownProjects),
        Effect.provideService(HostProcess.Environment, environment),
      );
      assert.deepEqual(snapshots, [
        { enabled: false, projects: {} },
        { enabled: true, projects: {} },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("reads a missing file as every project undecided", () =>
    Effect.gen(function* () {
      const filePath = yield* tempProjectsFile;
      const snapshot = yield* withProjectsFile(filePath, (service) => service.getProjects);
      assert.deepEqual(snapshot, { enabled: true, projects: {} });
    }).pipe(Effect.scoped),
  );

  it.effect("reads an empty file as every project undecided and writes over it", () =>
    Effect.gen(function* () {
      const filePath = yield* tempProjectsFile;
      yield* writeText(filePath, "\n");
      const snapshot = yield* withProjectsFile(filePath, (service) =>
        service.getProjects.pipe(
          Effect.tap(() => service.setProjectSync({ workspaceRoot: "/work/app", sync: "synced" })),
        ),
      );
      assert.deepEqual(snapshot, { enabled: true, projects: {} });
      assert.deepEqual(yield* readJson(filePath), {
        version: 1,
        projects: { "/work/app": "synced" },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("loses neither of two concurrent choices", () =>
    Effect.gen(function* () {
      const filePath = yield* tempProjectsFile;
      yield* withProjectsFile(filePath, (service) =>
        Effect.all(
          [
            service.setProjectSync({ workspaceRoot: "/work/a", sync: "synced" }),
            service.setProjectSync({ workspaceRoot: "/work/b", sync: "local-only" }),
          ],
          { concurrency: 2 },
        ),
      );
      assert.deepEqual(yield* readJson(filePath), {
        version: 1,
        projects: { "/work/a": "synced", "/work/b": "local-only" },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("reports a malformed file on read and leaves it untouched on write", () =>
    Effect.gen(function* () {
      const filePath = yield* tempProjectsFile;
      yield* writeText(filePath, "{ not json");
      const [readError, writeError] = yield* withProjectsFile(filePath, (service) =>
        Effect.all([
          Effect.flip(service.getProjects),
          Effect.flip(service.setProjectSync({ workspaceRoot: "/work/app", sync: "synced" })),
        ]),
      );
      assert.equal(readError.reason, "invalid-file");
      assert.equal(readError.path, filePath);
      assert.equal(writeError.reason, "invalid-file");
      const contents = yield* Effect.flatMap(FileSystem.FileSystem, (fs) =>
        fs.readFileString(filePath),
      );
      assert.equal(contents, "{ not json");
    }).pipe(Effect.scoped),
  );

  it.effect("creates the file and its directory in the shared format", () =>
    Effect.gen(function* () {
      const filePath = yield* tempProjectsFile;
      yield* withProjectsFile(filePath, (service) =>
        service.setProjectSync({ workspaceRoot: "/work/app", sync: "synced" }),
      );
      assert.deepEqual(yield* readJson(filePath), {
        version: 1,
        projects: { "/work/app": "synced" },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("keeps unknown keys and other projects' entries", () =>
    Effect.gen(function* () {
      const filePath = yield* tempProjectsFile;
      yield* writeJson(filePath, {
        version: 1,
        updatedBy: "backup-tool",
        projects: { "/work/other": "local-only", "/work/odd": "archived", "/work/app": "synced" },
      });
      const snapshot = yield* withProjectsFile(filePath, (service) =>
        Effect.andThen(
          service.setProjectSync({ workspaceRoot: "/work/app", sync: "local-only" }),
          service.getProjects,
        ),
      );
      assert.deepEqual(snapshot.projects, {
        "/work/other": "local-only",
        "/work/app": "local-only",
      });
      assert.deepEqual(yield* readJson(filePath), {
        version: 1,
        updatedBy: "backup-tool",
        projects: {
          "/work/other": "local-only",
          "/work/odd": "archived",
          "/work/app": "local-only",
        },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("re-reads the file before each write so outside edits survive", () =>
    Effect.gen(function* () {
      const filePath = yield* tempProjectsFile;
      yield* withProjectsFile(filePath, (service) =>
        Effect.gen(function* () {
          yield* service.setProjectSync({ workspaceRoot: "/work/a", sync: "synced" });
          yield* writeJson(filePath, {
            version: 1,
            projects: { "/work/a": "synced", "/work/external": "local-only" },
          });
          yield* service.setProjectSync({ workspaceRoot: "/work/b", sync: "local-only" });
        }),
      );
      assert.deepEqual(yield* readJson(filePath), {
        version: 1,
        projects: { "/work/a": "synced", "/work/external": "local-only", "/work/b": "local-only" },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("leaves a file it cannot read as version 1 untouched", () =>
    Effect.gen(function* () {
      const filePath = yield* tempProjectsFile;
      yield* writeJson(filePath, { version: 2, projects: {} });
      const error = yield* withProjectsFile(filePath, (service) =>
        Effect.flip(service.setProjectSync({ workspaceRoot: "/work/app", sync: "synced" })),
      );
      assert.equal(error.reason, "invalid-file");
      assert.deepEqual(yield* readJson(filePath), { version: 2, projects: {} });
    }).pipe(Effect.scoped),
  );

  it.effect("refuses roots that are not this server's projects", () =>
    Effect.gen(function* () {
      const filePath = yield* tempProjectsFile;
      const reasons = yield* withProjectsFile(filePath, (service) =>
        Effect.forEach(["work/app", "/", "/work/unknown", "/work/app/../other"], (workspaceRoot) =>
          Effect.flip(service.setProjectSync({ workspaceRoot, sync: "synced" })).pipe(
            Effect.map((error) => error.reason),
          ),
        ),
      );
      assert.deepEqual(reasons, Array(4).fill("unknown-project"));
      assert.isFalse(yield* Effect.flatMap(FileSystem.FileSystem, (fs) => fs.exists(filePath)));
    }).pipe(Effect.scoped),
  );

  it.effect("records a project under its resolved root", () =>
    Effect.gen(function* () {
      const filePath = yield* tempProjectsFile;
      yield* withProjectsFile(filePath, (service) =>
        service.setProjectSync({ workspaceRoot: "/work/other/../app/", sync: "synced" }),
      );
      assert.deepEqual(yield* readJson(filePath), {
        version: 1,
        projects: { "/work/app": "synced" },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("answers as off on a connection built without the service", () =>
    Effect.gen(function* () {
      const handlers = ControlCenterProjects.rpcHandlers(Option.none());
      assert.deepEqual(yield* handlers["controlCenter.getProjects"](), {
        enabled: false,
        projects: {},
      });
      const error = yield* Effect.flip(
        handlers["controlCenter.setProjectSync"]({ workspaceRoot: "/work/app", sync: "synced" }),
      );
      assert.equal(error.reason, "disabled");
    }),
  );

  it.effect("rejects non-record projects fields and reports read-failed on a directory", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-control-center-" });
      const arrayFile = path.join(directory, "array.json");
      const nullFile = path.join(directory, "null.json");
      yield* writeJson(arrayFile, { version: 1, projects: [] });
      yield* writeJson(nullFile, { version: 1, projects: null });
      const arrayError = yield* withProjectsFile(arrayFile, (service) =>
        Effect.flip(service.getProjects),
      );
      const nullError = yield* withProjectsFile(nullFile, (service) =>
        Effect.flip(service.getProjects),
      );
      const dirError = yield* withProjectsFile(directory, (service) =>
        Effect.flip(service.getProjects),
      );
      assert.equal(arrayError.reason, "invalid-file");
      assert.equal(nullError.reason, "invalid-file");
      assert.equal(dirError.reason, "read-failed");
    }).pipe(Effect.scoped),
  );

  it.effect("preserves a symlink at the configured projects file path", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-control-center-" });
      const target = path.join(directory, "target.json");
      const link = path.join(directory, "projects.json");
      yield* writeJson(target, { version: 1, projects: {} });
      yield* fileSystem.symlink(target, link);
      yield* withProjectsFile(link, (service) =>
        service.setProjectSync({ workspaceRoot: "/work/app", sync: "synced" }),
      );
      assert.equal(yield* fileSystem.readLink(link), target);
      assert.deepEqual(yield* readJson(target), {
        version: 1,
        projects: { "/work/app": "synced" },
      });
    }).pipe(Effect.scoped),
  );

  it.effect("maps project-store failures to project-lookup-failed", () =>
    Effect.gen(function* () {
      const filePath = yield* tempProjectsFile;
      const failingLayer = ControlCenterProjects.layer.pipe(
        Layer.provide(
          Layer.mock(ProjectStore.ProjectStoreV2)({
            findActiveByWorkspaceRoot: () => Effect.fail(new Error("db locked") as never),
          }),
        ),
      );
      const error = yield* Effect.gen(function* () {
        const service = yield* ControlCenterProjects.ControlCenterProjects;
        return yield* Effect.flip(
          service.setProjectSync({ workspaceRoot: "/work/app", sync: "synced" }),
        );
      }).pipe(
        Effect.provide(failingLayer),
        Effect.provideService(HostProcess.Environment, {
          [ControlCenterProjects.PROJECTS_FILE_ENV]: filePath,
        }),
      );
      assert.equal(error.reason, "project-lookup-failed");
    }).pipe(Effect.scoped),
  );

  it.effect("enforces orchestration:read and settings:write through RpcAuthorization", () =>
    Effect.gen(function* () {
      const tested = [
        CONTROL_CENTER_WS_METHODS.getProjects,
        CONTROL_CENTER_WS_METHODS.setProjectSync,
      ] as const;
      const group = WsRpcGroup.omit(
        ...[...WsRpcGroup.requests.keys()].filter(
          (
            tag,
          ): tag is Exclude<
            keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
            (typeof tested)[number]
          > => !(tested as ReadonlyArray<string>).includes(tag),
        ),
      );
      const handlers = Layer.mergeAll(
        group.toLayerHandler(CONTROL_CENTER_WS_METHODS.getProjects, () =>
          Effect.succeed({ enabled: true, projects: {} }),
        ),
        group.toLayerHandler(CONTROL_CENTER_WS_METHODS.setProjectSync, () => Effect.void),
      );
      const clientWith = (scopes: Parameters<typeof RpcAuthorization.layer>[0]) =>
        RpcTest.makeClient(group).pipe(
          Effect.provide(Layer.merge(handlers, RpcAuthorization.layer(scopes))),
        );

      const noScopes = yield* clientWith([]);
      const readDenied = yield* Effect.flip(noScopes[CONTROL_CENTER_WS_METHODS.getProjects]({}));
      assert.equal(readDenied._tag, "EnvironmentAuthorizationError");

      const readOnly = yield* clientWith([AuthOrchestrationReadScope]);
      assert.deepEqual(yield* readOnly[CONTROL_CENTER_WS_METHODS.getProjects]({}), {
        enabled: true,
        projects: {},
      });
      const writeDenied = yield* Effect.flip(
        readOnly[CONTROL_CENTER_WS_METHODS.setProjectSync]({
          workspaceRoot: "/work/app",
          sync: "synced",
        }),
      );
      assert.equal(writeDenied._tag, "EnvironmentAuthorizationError");

      const writer = yield* clientWith([AuthOrchestrationReadScope, AuthSettingsWriteScope]);
      yield* writer[CONTROL_CENTER_WS_METHODS.setProjectSync]({
        workspaceRoot: "/work/app",
        sync: "synced",
      });
    }).pipe(Effect.scoped),
  );
});

it("takes the settings grant to change a project, beyond what an auto-mode agent holds", () => {
  const method = CONTROL_CENTER_WS_METHODS.setProjectSync;
  assert.equal(requiredScopeForRpcMethod(method), AuthSettingsWriteScope);
  assert.deepEqual(clientRpcRequiredScopes(method, undefined), [AuthSettingsWriteScope]);
  assert.notInclude(mcpClientScopes("auto"), AuthSettingsWriteScope);
});
