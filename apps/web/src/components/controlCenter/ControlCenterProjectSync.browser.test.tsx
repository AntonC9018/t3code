import { createMemoryHistory } from "@tanstack/react-router";
import {
  AuthSettingsWriteScope,
  CONTROL_CENTER_WS_METHODS,
  ControlCenterProjectsError,
  ProjectId,
  type ControlCenterProjectSync,
  type ControlCenterSetProjectSyncInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent, type Locator } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { controlCenterProjects } from "~/state/controlCenterProjects";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const WORKSPACE_ROOT = "/workspace/render";

/** A host whose file starts with `initial`, recording each choice the app makes. */
function installProjectsFile(initial: Record<string, ControlCenterProjectSync> = {}) {
  const decided = { ...initial };
  const recorded: ControlCenterSetProjectSyncInput[] = [];
  let reads = 0;
  const answers = [
    answerRpc(CONTROL_CENTER_WS_METHODS.getProjects, () =>
      Effect.sync(() => {
        reads++;
        return { enabled: true, projects: { ...decided } };
      }),
    ),
    answerRpc(CONTROL_CENTER_WS_METHODS.setProjectSync, (input: ControlCenterSetProjectSyncInput) =>
      Effect.sync(() => {
        recorded.push(input);
        decided[input.workspaceRoot] = input.sync;
      }),
    ),
  ];
  return {
    recorded,
    reads: () => reads,
    [Symbol.dispose]: () => answers.forEach((answer) => answer[Symbol.dispose]()),
  };
}

/** Serves the session without the settings grant, as for a guest or a limited pairing. */
function withoutSettingsGrant(): Disposable {
  const served = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const response = await served(input, init);
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    if (url.pathname !== "/api/auth/session") return response;
    const session: { readonly scopes: ReadonlyArray<string> } = await response.json();
    const scopes = session.scopes.filter((scope) => scope !== AuthSettingsWriteScope);
    return Response.json({
      ...session,
      scopes,
      permissions: scopes,
    });
  };
  return { [Symbol.dispose]: () => (globalThis.fetch = served) };
}

async function renderApp() {
  appAtomRegistry.reset();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    boringSidebarEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/thread-control-center`] }),
  );
  await router.load();
  // AppRoot brings its own router.
  return render(<AppRoot router={router} />, { router: false });
}

async function openFolderMenu(folder: Locator = page.getByTestId("sidebar-project-folder")) {
  const button = folder.getByRole("button").first();
  await expect.element(button).toBeVisible();
  await act(() =>
    button
      .element()
      .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
}

const thread = () => threadWithHistory("thread-control-center", 1);
const undecidedMark = () => page.getByRole("img", { name: "Control center sync undecided" });

it("records an undecided project as synced from its folder's context menu", async () => {
  using _environment = installFakeEnvironment([thread()]);
  using projectsFile = installProjectsFile();
  await using _app = await renderApp();

  await expect.element(undecidedMark()).toBeVisible();
  await openFolderMenu();
  await expect.element(page.getByRole("menuitem", { name: "Keep local-only" })).toBeVisible();
  await userEvent.click(
    page.getByRole("menuitemradio", { name: "Synced to control center, Undecided" }),
  );

  await expect
    .poll(() => projectsFile.recorded)
    .toEqual([{ workspaceRoot: WORKSPACE_ROOT, sync: "synced" }]);
  await expect.element(undecidedMark()).not.toBeInTheDocument();
});

it("turns sync on from Project settings, which re-reads the file when it opens", async () => {
  using _environment = installFakeEnvironment([thread()]);
  using projectsFile = installProjectsFile({ [WORKSPACE_ROOT]: "local-only" });
  await using _app = await renderApp();

  await expect.poll(() => projectsFile.reads()).toBeGreaterThan(0);
  const readsBeforeOpening = projectsFile.reads();
  await openFolderMenu();
  await userEvent.click(page.getByRole("menuitem", { name: "Project settings" }));

  const toggle = page.getByRole("switch", { name: "Synced to control center" });
  await expect.element(toggle).not.toBeChecked();
  expect(projectsFile.reads()).toBeGreaterThan(readsBeforeOpening);
  await userEvent.click(toggle);
  await expect
    .poll(() => projectsFile.recorded)
    .toEqual([{ workspaceRoot: WORKSPACE_ROOT, sync: "synced" }]);
  await expect.element(toggle).toBeChecked();
});

it("keeps an undecided project local-only from Project settings", async () => {
  using _environment = installFakeEnvironment([thread()]);
  using projectsFile = installProjectsFile();
  await using _app = await renderApp();

  await openFolderMenu();
  await userEvent.click(page.getByRole("menuitem", { name: "Project settings" }));
  const keepLocal = page.getByRole("button", { name: "Keep local-only" });
  await userEvent.click(keepLocal);

  await expect
    .poll(() => projectsFile.recorded)
    .toEqual([{ workspaceRoot: WORKSPACE_ROOT, sync: "local-only" }]);
  await expect.element(keepLocal).not.toBeInTheDocument();
  await expect.element(undecidedMark()).not.toBeInTheDocument();
});

it("disables the choice for a session without the settings grant", async () => {
  using _environment = installFakeEnvironment([thread()]);
  using _limited = withoutSettingsGrant();
  using projectsFile = installProjectsFile();
  await using _app = await renderApp();

  await expect
    .poll(() =>
      appAtomRegistry.get(controlCenterProjects.setProjectSync.permissionAtom(ENVIRONMENT_ID)),
    )
    .toBe(false);
  await openFolderMenu();
  await expect
    .element(page.getByRole("menuitemradio", { name: "Synced to control center, Undecided" }))
    .toHaveAttribute("aria-disabled", "true");
  await userEvent.click(page.getByRole("menuitem", { name: "Project settings" }));

  await expect
    .element(page.getByRole("switch", { name: "Synced to control center" }))
    .toBeDisabled();
  await expect.element(page.getByRole("button", { name: "Keep local-only" })).toBeDisabled();
  expect(projectsFile.recorded).toEqual([]);
});

it("sends a folder of several checkouts to Project settings, one labeled row each", async () => {
  const repositoryIdentity = {
    canonicalKey: "github.com/example/shared-repo",
    locator: {
      source: "git-remote" as const,
      remoteName: "origin",
      remoteUrl: "https://github.com/example/shared-repo.git",
    },
  };
  const appAId = ProjectId.make("project-app-a");
  using _environment = installFakeEnvironment(
    [thread(), { ...threadWithHistory("thread-shared-repo", 1), projectId: appAId }],
    {
      extraProjects: [
        { id: appAId, title: "app-a", repositoryIdentity },
        { id: ProjectId.make("project-app-b"), title: "app-b", repositoryIdentity },
      ],
    },
  );
  using projectsFile = installProjectsFile({ "/workspace/app-a": "synced" });
  await using _app = await renderApp();

  await expect
    .poll(() =>
      appAtomRegistry.get(controlCenterProjects.setProjectSync.permissionAtom(ENVIRONMENT_ID)),
    )
    .toBe(true);
  const folder = page.getByTestId("sidebar-project-folder").filter({ hasText: "app-" });
  await expect
    .element(folder.getByRole("img", { name: "Control center sync undecided" }))
    .toBeVisible();
  await openFolderMenu(folder);
  await expect
    .element(page.getByRole("menuitemradio", { name: /Synced to control center/ }))
    .not.toBeInTheDocument();
  await userEvent.click(page.getByRole("menuitem", { name: "Control center sync…, Undecided" }));

  await expect
    .element(page.getByRole("switch", { name: "Sync /workspace/app-a to control center" }))
    .toBeChecked();
  await userEvent.click(page.getByRole("button", { name: "Keep /workspace/app-b local-only" }));
  await expect
    .poll(() => projectsFile.recorded)
    .toEqual([{ workspaceRoot: "/workspace/app-b", sync: "local-only" }]);
  await expect
    .element(folder.getByRole("img", { name: "Control center sync undecided" }))
    .not.toBeInTheDocument();
});

it("shows an unreadable-file warning in the sidebar and Project settings", async () => {
  const path = "/home/me/.config/control-center/projects.json";
  using _environment = installFakeEnvironment([thread()]);
  using _unreadable = answerRpc(CONTROL_CENTER_WS_METHODS.getProjects, () =>
    Effect.fail(new ControlCenterProjectsError({ reason: "invalid-file", path })),
  );
  await using _app = await renderApp();

  await expect
    .element(page.getByRole("img", { name: "Control center projects file unreadable" }))
    .toBeVisible();
  await openFolderMenu();
  await userEvent.click(
    page.getByRole("menuitem", { name: "Control center sync…, File unreadable" }),
  );
  await expect
    .element(page.getByText(`Its host can't read ${path}. Fix or empty the file to choose here.`))
    .toBeVisible();
});

it("shows an error toast when recording a sync choice fails", async () => {
  const path = "/home/me/.config/control-center/projects.json";
  using _environment = installFakeEnvironment([thread()]);
  using _get = answerRpc(CONTROL_CENTER_WS_METHODS.getProjects, () =>
    Effect.succeed({ enabled: true, projects: {} }),
  );
  using _set = answerRpc(CONTROL_CENTER_WS_METHODS.setProjectSync, () =>
    Effect.fail(new ControlCenterProjectsError({ reason: "write-failed", path })),
  );
  await using _app = await renderApp();

  await expect.element(undecidedMark()).toBeVisible();
  await openFolderMenu();
  await userEvent.click(
    page.getByRole("menuitemradio", { name: "Synced to control center, Undecided" }),
  );
  await expect
    .element(page.getByText(`Control center projects: failed to write ${path}.`))
    .toBeVisible();
});

it("manages every project's sync toggle from the Control center settings page", async () => {
  const betaId = ProjectId.make("project-beta");
  const gammaId = ProjectId.make("project-gamma");
  using _environment = installFakeEnvironment([thread()], {
    extraProjects: [
      { id: betaId, title: "beta" },
      { id: gammaId, title: "gamma" },
    ],
  });
  using projectsFile = installProjectsFile({
    [WORKSPACE_ROOT]: "synced",
    "/workspace/beta": "local-only",
  });
  await using _app = await renderApp();

  await expect
    .poll(() =>
      appAtomRegistry.get(controlCenterProjects.setProjectSync.permissionAtom(ENVIRONMENT_ID)),
    )
    .toBe(true);
  await openFolderMenu();
  await userEvent.click(page.getByRole("menuitem", { name: "Project settings" }));

  const navItem = page.getByRole("button", { name: "Control center" });
  await expect.element(navItem).toBeVisible();
  await userEvent.click(navItem);

  const renderSwitch = page.getByRole("switch", { name: "Sync render to control center" });
  const betaSwitch = page.getByRole("switch", { name: "Sync beta to control center" });
  const gammaSwitch = page.getByRole("switch", { name: "Sync gamma to control center" });
  await expect.element(renderSwitch).toBeChecked();
  await expect.element(betaSwitch).not.toBeChecked();
  await expect.element(gammaSwitch).not.toBeChecked();

  // Sync undecided gamma via bulk action (leaving explicit local-only beta untouched).
  await userEvent.click(page.getByRole("button", { name: "Sync all undecided (1)" }));
  await expect
    .poll(() => projectsFile.recorded)
    .toEqual([{ workspaceRoot: "/workspace/gamma", sync: "synced" }]);
  await expect.element(gammaSwitch).toBeChecked();
  await expect.element(betaSwitch).not.toBeChecked();

  // Turn beta on individually; now all three are synced so "Disable all" appears.
  await userEvent.click(betaSwitch);
  await expect
    .poll(() => projectsFile.recorded)
    .toEqual([
      { workspaceRoot: "/workspace/gamma", sync: "synced" },
      { workspaceRoot: "/workspace/beta", sync: "synced" },
    ]);
  await expect.element(betaSwitch).toBeChecked();

  const disableAll = page.getByRole("button", { name: "Disable all" });
  await expect.element(disableAll).toBeVisible();
  await userEvent.click(disableAll);
  await expect
    .poll(() =>
      projectsFile.recorded
        .slice(2)
        .map((item) => item.workspaceRoot)
        .toSorted(),
    )
    .toEqual(["/workspace/beta", "/workspace/gamma", WORKSPACE_ROOT]);
  expect(projectsFile.recorded.slice(2).every((item) => item.sync === "local-only")).toBe(true);
  await expect.element(renderSwitch).not.toBeChecked();
  await expect.element(betaSwitch).not.toBeChecked();
  await expect.element(gammaSwitch).not.toBeChecked();
});
