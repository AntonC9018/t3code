import { describe, expect, it } from "vite-plus/test";

import {
  CONTROL_CENTER_SYNC_MENU_IDS,
  controlCenterProjectSyncState,
  controlCenterSyncMenuItems,
  controlCenterSyncSelection,
} from "./controlCenterProjectSync.logic";

describe("controlCenterProjectSyncState", () => {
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
