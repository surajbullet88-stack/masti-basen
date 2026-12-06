import { afterEach, describe, expect, it } from "vitest";
import { db } from "../db";

describe("hosted account role mapping", () => {
  afterEach(() => {
    db.__hydrate({ users: [] });
    db.__applyAuthRoles({});
  });

  it("ignores a saved admin label unless the hosted role map grants it", () => {
    db.__hydrate({
      users: [
        {
          id: "usr_role_mapping_test",
          authUserId: "auth-role-mapping-test",
          email: "member@example.com",
          name: "Member",
          passwordHash: "",
          role: "admin",
          apiKey: "mb_live_role_mapping_test",
        },
      ],
    });

    db.__applyAuthRoles({});
    expect(db.findUserByIdentifier("usr_role_mapping_test")?.role).toBe("user");

    db.__applyAuthRoles({ "auth-role-mapping-test": "admin" });
    expect(db.findUserByIdentifier("usr_role_mapping_test")?.role).toBe("admin");

    const saved = db.__snapshot(false).users[0];
    expect(saved).toBeDefined();
    if (!saved) throw new Error("Role-mapping fixture was not saved");
    expect("role" in saved).toBe(false);
  });
});