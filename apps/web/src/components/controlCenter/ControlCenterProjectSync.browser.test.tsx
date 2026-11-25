import { createMemoryHistory } from "@tanstack/react-router";
import {
  CONTROL_CENTER_WS_METHODS,
  type ControlCenterProjectSync,
  type ControlCenterSetProjectSyncInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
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

it("records an undecided project as synced from its folder's context menu", async () => {
  const thread = threadWithHistory("thread-control-center", 1);
  using _environment = installFakeEnvironment([thread]);
  const decided: Record<string, ControlCenterProjectSync> = {};
  const recorded: ControlCenterSetProjectSyncInput[] = [];
  using _projects = answerRpc(CONTROL_CENTER_WS_METHODS.getProjects, () =>
    Effect.sync(() => ({ enabled: true, projects: { ...decided } })),
  );
  using _record = answerRpc(
    CONTROL_CENTER_WS_METHODS.setProjectSync,
    (input: ControlCenterSetProjectSyncInput) =>
      Effect.sync(() => {
        recorded.push(input);
        decided[input.workspaceRoot] = input.sync;
      }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    boringSidebarEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  const undecided = page.getByRole("img", { name: "Control center sync undecided" });
  await expect.element(undecided).toBeVisible();
  const folder = page.getByTestId("sidebar-project-folder").getByRole("button").first();
  await act(() =>
    folder
      .element()
      .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
  await expect.element(page.getByRole("menuitem", { name: "Keep local-only" })).toBeVisible();
  await userEvent.click(
    page.getByRole("menuitemradio", { name: "Synced to control center, Undecided" }),
  );

  await expect.poll(() => recorded).toEqual([{ workspaceRoot: WORKSPACE_ROOT, sync: "synced" }]);
  await expect.element(undecided).not.toBeInTheDocument();
});
