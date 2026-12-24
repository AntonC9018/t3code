import {
  ControlCenterProjectsError,
  type ControlCenterProjects,
} from "@t3tools/contracts/controlCenterProjects";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";

import {
  CONTROL_CENTER_SETTINGS_MENU_ID,
  CONTROL_CENTER_SYNC_MENU_IDS,
  controlCenterHostProjects,
  controlCenterProjectSyncState,
  controlCenterFolderMark,
  controlCenterFolderMenuItems,
  controlCenterFolderTarget,
  controlCenterMemberLabels,
  type ControlCenterProjectSyncState,
  type ControlCenterSyncListEntry,
  controlCenterEnvironmentLabels,
  controlCenterSyncEntryGroup,
  controlCenterSyncSelection,
  filterControlCenterSyncEntries,
  isControlCenterHostEnabled,
  nextControlCenterBulkSync,
  sortControlCenterSyncEntries,
} from "./controlCenterProjectSync.logic";

const unreadable = new ControlCenterProjectsError({
  reason: "invalid-file",
  path: "/home/me/.config/control-center/projects.json",
});

describe("controlCenterHostProjects", () => {
  it("reports the host's own error as an unreadable file even after a previous success", () => {
    const snapshot: ControlCenterProjects = { enabled: true, projects: {} };
    expect(controlCenterHostProjects(AsyncResult.failure(Cause.fail(unreadable)))).toBe(unreadable);
    expect(
      controlCenterHostProjects(
        AsyncResult.failure(Cause.fail(unreadable), {
          previousSuccess: Option.some(AsyncResult.success(snapshot)),
        }),
      ),
    ).toBe(unreadable);
  });

  it("keeps the last answer through a connection failure", () => {
    const snapshot: ControlCenterProjects = { enabled: true, projects: {} };
    const result = AsyncResult.failure<ControlCenterProjects, Error>(
      Cause.fail(new Error("offline")),
      { previousSuccess: Option.some(AsyncResult.success(snapshot)) },
    );
    expect(controlCenterHostProjects(result)).toBe(snapshot);
    expect(controlCenterHostProjects(AsyncResult.initial())).toBeUndefined();
  });
});

describe("controlCenterProjectSyncState", () => {
  it("is unreadable when the host cannot read its file", () => {
    expect(controlCenterProjectSyncState(unreadable, "/work/app")).toBe("unreadable");
  });

  it("is null when the server does not take the choice", () => {
    expect(controlCenterProjectSyncState(undefined, "/work/app")).toBeNull();
    expect(controlCenterProjectSyncState({ enabled: false, projects: {} }, "/work/app")).toBeNull();
  });

  it("reads a missing entry as undecided", () => {
    const snapshot = { enabled: true, projects: { "/work/other": "synced" as const } };
    expect(controlCenterProjectSyncState(snapshot, "/work/app")).toBe("undecided");
    expect(controlCenterProjectSyncState(snapshot, "/work/other")).toBe("synced");
  });
});

type State = ControlCenterProjectSyncState | null;
const one = (state: State) => [{ project: "/work/app", state }];
const itemsFor = (members: ReadonlyArray<{ project: string; state: State }>, canEdit = true) =>
  controlCenterFolderMenuItems(members, () => canEdit);

describe("controlCenterFolderMenuItems for a folder of one checkout", () => {
  it("adds nothing when the server does not take the choice", () => {
    expect(itemsFor(one(null))).toEqual([]);
  });

  it("checks the box for a synced project, and clearing it records local-only", () => {
    const [checkbox, ...rest] = itemsFor(one("synced"));
    expect(rest).toEqual([]);
    expect(checkbox).toMatchObject({ label: "Synced to control center", checked: true });
    expect(controlCenterSyncSelection(checkbox!.id)).toBe("local-only");
  });

  it("clears the box for a local-only project, and checking it records synced", () => {
    const [checkbox, ...rest] = itemsFor(one("local-only"));
    expect(rest).toEqual([]);
    expect(checkbox).toMatchObject({ checked: false });
    expect(checkbox).not.toHaveProperty("detail");
    expect(controlCenterSyncSelection(checkbox!.id)).toBe("synced");
  });

  it("marks an undecided project and offers recording local-only directly", () => {
    const [checkbox, keepLocal] = itemsFor(one("undecided"));
    expect(checkbox).toMatchObject({ checked: false, detail: "Undecided" });
    expect(controlCenterSyncSelection(checkbox!.id)).toBe("synced");
    expect(keepLocal).toMatchObject({ label: "Keep local-only" });
    expect(controlCenterSyncSelection(keepLocal!.id)).toBe("local-only");
  });

  it("sends an unreadable file to Project settings", () => {
    expect(itemsFor(one("unreadable"))).toMatchObject([
      { id: CONTROL_CENTER_SETTINGS_MENU_ID, detail: "File unreadable" },
    ]);
    expect(controlCenterSyncSelection(CONTROL_CENTER_SETTINGS_MENU_ID)).toBe("settings");
  });

  it("disables the items for a session that cannot change settings", () => {
    const items = itemsFor(one("undecided"), false);
    expect(items.every((item) => item.disabled === true)).toBe(true);
  });
});

describe("a folder of several checkouts", () => {
  it("decides directly for the only checkout whose host takes the choice", () => {
    const members = [
      { project: "/work/app", state: null },
      { project: "/other/app", state: "local-only" as const },
    ];
    expect(controlCenterFolderTarget(members)).toEqual({
      project: "/other/app",
      state: "local-only",
    });
    expect(itemsFor(members)).toMatchObject([{ checked: false }]);
  });

  it("sends several deciding checkouts to Project settings, marked by the most urgent", () => {
    const members = [
      { project: "/work/app", state: "synced" as const },
      { project: "/other/app", state: "undecided" as const },
    ];
    expect(controlCenterFolderTarget(members)).toBe("settings");
    expect(itemsFor(members)).toMatchObject([
      { id: CONTROL_CENTER_SETTINGS_MENU_ID, label: "Control center sync…", detail: "Undecided" },
    ]);
    expect(controlCenterFolderMark(["synced", "undecided", null])).toBe("undecided");
    expect(controlCenterFolderMark(["undecided", "unreadable"])).toBe("unreadable");
    expect(controlCenterFolderMark(["synced", "local-only", null])).toBeNull();
  });
});

describe("controlCenterMemberLabels", () => {
  it("leaves a folder of one checkout unlabeled", () => {
    expect(
      controlCenterMemberLabels([{ environmentLabel: "Laptop", workspaceRoot: "/a" }]),
    ).toEqual([null]);
  });

  it("names whichever of environment and path tells checkouts apart", () => {
    expect(
      controlCenterMemberLabels([
        { environmentLabel: "Laptop", workspaceRoot: "/work/app" },
        { environmentLabel: "Server", workspaceRoot: "/work/app" },
      ]),
    ).toEqual(["Laptop", "Server"]);
    expect(
      controlCenterMemberLabels([
        { environmentLabel: "Laptop", workspaceRoot: "/work/app" },
        { environmentLabel: "Laptop", workspaceRoot: "/work/app-copy" },
      ]),
    ).toEqual(["/work/app", "/work/app-copy"]);
    expect(
      controlCenterMemberLabels([
        { environmentLabel: "Laptop", workspaceRoot: "/work/app" },
        { environmentLabel: null, workspaceRoot: "/srv/app" },
      ]),
    ).toEqual(["Laptop · /work/app", "/srv/app"]);
    expect(
      controlCenterMemberLabels([
        { environmentId: "env-a", environmentLabel: "Laptop", workspaceRoot: "/work/app" },
        { environmentId: "env-b", environmentLabel: "Laptop", workspaceRoot: "/work/app" },
      ]),
    ).toEqual(["Laptop (env-a)", "Laptop (env-b)"]);
  });
});

describe("controlCenterSyncSelection", () => {
  it("ignores other menu items and a dismissed menu", () => {
    expect(controlCenterSyncSelection("project-settings")).toBeUndefined();
    expect(controlCenterSyncSelection(null)).toBeUndefined();
    expect(controlCenterSyncSelection(CONTROL_CENTER_SYNC_MENU_IDS.synced)).toBe("synced");
  });
});

describe("isControlCenterHostEnabled", () => {
  it("is true for enabled hosts and unreadable files, false when disabled or loading", () => {
    expect(isControlCenterHostEnabled(undefined)).toBe(false);
    expect(isControlCenterHostEnabled({ enabled: false, projects: {} })).toBe(false);
    expect(isControlCenterHostEnabled({ enabled: true, projects: {} })).toBe(true);
    expect(isControlCenterHostEnabled(unreadable)).toBe(true);
  });
});

describe("Control center settings list helpers", () => {
  const entry = (
    key: string,
    title: string,
    state: ControlCenterProjectSyncState,
    overrides: Partial<ControlCenterSyncListEntry> = {},
  ): ControlCenterSyncListEntry => ({
    key,
    title,
    workspaceRoot: `/work/${title}`,
    environmentLabel: null,
    state,
    editable: true,
    ...overrides,
  });

  it("orders undecided first, then synced, local-only, and unreadable, holding toggled placements", () => {
    const entries = [
      entry("l", "alpha", "local-only"),
      entry("s", "beta", "synced"),
      entry("u", "gamma", "undecided"),
      entry("e", "broken", "unreadable"),
    ];
    expect(sortControlCenterSyncEntries(entries).map((item) => item.key)).toEqual([
      "u",
      "s",
      "l",
      "e",
    ]);
    // After toggling "alpha" from local-only -> synced, unheld sorting moves it before "beta".
    const afterToggle = entries.map((item) =>
      item.key === "l" ? { ...item, state: "synced" as const } : item,
    );
    expect(sortControlCenterSyncEntries(afterToggle).map((item) => item.key)).toEqual([
      "u",
      "l",
      "s",
      "e",
    ]);
    // With a held placement for "l", it stays in its original local-only slot.
    expect(
      sortControlCenterSyncEntries(afterToggle, new Map([["l", "local-only"]])).map(
        (item) => item.key,
      ),
    ).toEqual(["u", "s", "l", "e"]);
    expect(controlCenterSyncEntryGroup(afterToggle[0]!, new Map([["l", "local-only"]]))).toBe(
      "local-only",
    );
  });

  it("disambiguates colliding environment labels with environment ids", () => {
    const labels = controlCenterEnvironmentLabels([
      { environmentId: "env-a", label: "Laptop" },
      { environmentId: "env-b", label: "Laptop" },
      { environmentId: "env-c", label: "Server" },
    ]);
    expect(labels.get("env-a")).toBe("Laptop (env-a)");
    expect(labels.get("env-b")).toBe("Laptop (env-b)");
    expect(labels.get("env-c")).toBe("Server");
  });

  it("filters across title, path, and environment label", () => {
    const entries = [
      entry("a", "api", "synced", { environmentLabel: "Server" }),
      entry("b", "web", "local-only", {
        workspaceRoot: "/srv/frontend",
        environmentLabel: "Laptop",
      }),
    ];
    expect(filterControlCenterSyncEntries(entries, "frontend").map((item) => item.key)).toEqual([
      "b",
    ]);
    expect(filterControlCenterSyncEntries(entries, "server api").map((item) => item.key)).toEqual([
      "a",
    ]);
    expect(filterControlCenterSyncEntries(entries, "").map((item) => item.key)).toEqual(["a", "b"]);
  });

  it("syncs only undecided projects when present, disables all when all editable are synced, and never overwrites explicit local-only choices", () => {
    const withUndecided = [
      entry("a", "alpha", "synced"),
      entry("b", "beta", "undecided"),
      entry("c", "gamma", "local-only"),
      entry("d", "delta", "undecided", { editable: false }),
      entry("e", "epsilon", "unreadable"),
    ];
    expect(nextControlCenterBulkSync(withUndecided)).toEqual({
      kind: "sync-undecided",
      targetSync: "synced",
      affected: [withUndecided[1]],
    });

    const mixedDecided = [entry("a", "alpha", "synced"), entry("c", "gamma", "local-only")];
    expect(nextControlCenterBulkSync(mixedDecided)).toBeNull();

    const allEditableSynced = [
      entry("a", "alpha", "synced"),
      entry("b", "beta", "synced"),
      entry("c", "gamma", "local-only", { editable: false }),
    ];
    expect(nextControlCenterBulkSync(allEditableSynced)).toEqual({
      kind: "disable-all",
      targetSync: "local-only",
      affected: [allEditableSynced[0], allEditableSynced[1]],
    });
  });
});
