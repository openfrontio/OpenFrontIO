import type { UserMeResponse } from "@openfront/shared/ApiSchemas";
import { describe, expect, it } from "vitest";

// A profile without a publicId (as some tests build them) must not match
// "nothing saved" and read a save that isn't there.
const noId = { player: { showStaffTag: true } } as unknown as UserMeResponse;
const withId = (publicId: string, showStaffTag: boolean) =>
  ({ player: { publicId, showStaffTag } }) as unknown as UserMeResponse;

describe("staff tag save helpers", () => {
  it("leave the profile as it is with nothing saved yet", async () => {
    const { withLatestStaffTag, withSaveSince, staffTagConfirmations } =
      await import("../../src/client/StaffTagEvents");
    expect(withLatestStaffTag(noId)).toBe(noId);
    expect(withLatestStaffTag(false)).toBe(false);
    // A count other than the current one, so the check gets past it.
    expect(withSaveSince(noId, staffTagConfirmations() - 1)).toBe(noId);
  });

  it("apply a save to that account only", async () => {
    const {
      announceStaffTagSaved,
      withLatestStaffTag,
      withSaveSince,
      staffTagConfirmations,
    } = await import("../../src/client/StaffTagEvents");
    const before = staffTagConfirmations();
    announceStaffTagSaved({ publicId: "pubsample", showStaffTag: false });
    expect(withLatestStaffTag(withId("pubsample", true))).toMatchObject({
      player: { showStaffTag: false },
    });
    expect(withSaveSince(withId("pubsample", true), before)).toMatchObject({
      player: { showStaffTag: false },
    });
    const other = withId("pubother", true);
    expect(withLatestStaffTag(other)).toBe(other);
    expect(withLatestStaffTag(noId)).toBe(noId);
    expect(withSaveSince(noId, before)).toBe(noId);
  });
});

describe("unknown shows", () => {
  it("only a read started after it, a confirmed save or another session ends it", async () => {
    const ev = await import("../../src/client/StaffTagEvents");
    const before = ev.staffTagReadEpoch();
    const failed = ev.staffTagFailureEpoch();
    ev.markStaffTagShowUnknown("pubsample", failed);
    expect(ev.staffTagShowUnknown("pubsample")).toBe(true);
    ev.staffTagProfileRead("pubsample", before); // started before: no
    expect(ev.staffTagShowUnknown("pubsample")).toBe(true);
    ev.staffTagProfileRead("pubother", ev.staffTagReadEpoch()); // other account
    expect(ev.staffTagShowUnknown("pubsample")).toBe(true);
    ev.staffTagProfileRead("pubsample", ev.staffTagReadEpoch());
    expect(ev.staffTagShowUnknown("pubsample")).toBe(false);

    ev.markStaffTagShowUnknown("pubsample", ev.staffTagFailureEpoch());
    ev.announceStaffTagSaved({ publicId: "pubsample", showStaffTag: false });
    expect(ev.staffTagShowUnknown("pubsample")).toBe(false);

    ev.markStaffTagShowUnknown("pubsample", ev.staffTagFailureEpoch());
    document.dispatchEvent(
      new CustomEvent("userMeResponse", {
        detail: { player: { publicId: "pubsample" } },
      }),
    );
    expect(ev.staffTagShowUnknown("pubsample")).toBe(true); // same account
    document.dispatchEvent(
      new CustomEvent("userMeResponse", { detail: false }),
    );
    expect(ev.staffTagShowUnknown("pubsample")).toBe(false); // signed out
  });
});
