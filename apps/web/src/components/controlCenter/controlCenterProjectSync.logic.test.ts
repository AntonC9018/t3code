import { ControlCenterProjectsError, type ControlCenterProjects } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import {
  CONTROL_CENTER_SETTINGS_MENU_ID,
  CONTROL_CENTER_SYNC_MENU_IDS,
  controlCenterHostProjects,
  controlCenterProjectSyncState,
  controlCenterSyncMenuItems,
  controlCenterSyncSelection,
} from "./controlCenterProjectSync.logic";

const unreadable = new ControlCenterProjectsError({
  reason: "invalid-file",
  path: "/home/me/.config/control-center/projects.json",
});

describe("controlCenterHostProjects", () => {
  it("reports the host's own error as an unreadable file", () => {
    expect(controlCenterHostProjects(AsyncResult.failure(Cause.fail(unreadable)))).toBe(unreadable);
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

describe("controlCenterSyncMenuItems", () => {
  it("adds nothing when the server does not take the choice", () => {
    expect(controlCenterSyncMenuItems(null, true)).toEqual([]);
  });

  it("checks the box for a synced project, and clearing it records local-only", () => {
    const [checkbox, ...rest] = controlCenterSyncMenuItems("synced", true);
    expect(rest).toEqual([]);
    expect(checkbox).toMatchObject({ label: "Synced to control center", checked: true });
    expect(controlCenterSyncSelection(checkbox!.id)).toBe("local-only");
  });

  it("clears the box for a local-only project, and checking it records synced", () => {
    const [checkbox, ...rest] = controlCenterSyncMenuItems("local-only", true);
    expect(rest).toEqual([]);
    expect(checkbox).toMatchObject({ checked: false });
    expect(checkbox).not.toHaveProperty("detail");
    expect(controlCenterSyncSelection(checkbox!.id)).toBe("synced");
  });

  it("marks an undecided project and offers recording local-only directly", () => {
    const [checkbox, keepLocal] = controlCenterSyncMenuItems("undecided", true);
    expect(checkbox).toMatchObject({ checked: false, detail: "Undecided" });
    expect(controlCenterSyncSelection(checkbox!.id)).toBe("synced");
    expect(keepLocal).toMatchObject({ label: "Keep local-only" });
    expect(controlCenterSyncSelection(keepLocal!.id)).toBe("local-only");
  });

  it("sends an unreadable file to Project settings", () => {
    const items = controlCenterSyncMenuItems("unreadable", true);
    expect(items).toMatchObject([
      { id: CONTROL_CENTER_SETTINGS_MENU_ID, detail: "File unreadable" },
    ]);
    expect(controlCenterSyncSelection(CONTROL_CENTER_SETTINGS_MENU_ID)).toBe("settings");
  });

  it("disables the items for a session that cannot change settings", () => {
    const items = controlCenterSyncMenuItems("undecided", false);
    expect(items.every((item) => item.disabled === true)).toBe(true);
  });
});

describe("controlCenterSyncSelection", () => {
  it("ignores other menu items and a dismissed menu", () => {
    expect(controlCenterSyncSelection("project-settings")).toBeUndefined();
    expect(controlCenterSyncSelection(null)).toBeUndefined();
    expect(controlCenterSyncSelection(CONTROL_CENTER_SYNC_MENU_IDS.synced)).toBe("synced");
  });
});
