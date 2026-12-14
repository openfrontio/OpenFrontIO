import { describe, expect, it, vi } from "vitest";

vi.mock("../../../src/client/Utils", () => ({
  translateText: (key: string, params?: Record<string, unknown>) =>
    params === undefined ? key : `${key} ${JSON.stringify(params)}`,
}));

import type { DesktopWorkshopBridge } from "../../../src/client/DesktopShell";
import {
  MAX_PREVIEW_BYTES,
  publishToWorkshop,
  workshopTitle,
} from "../../../src/client/scenario/WorkshopPublish";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46]);

function bridge() {
  const publish = vi.fn<DesktopWorkshopBridge["publish"]>(async () => ({
    ok: true,
    itemId: "123",
    created: true,
    legalAgreementRequired: false,
  }));
  const workshop: DesktopWorkshopBridge = {
    publish,
    subscribedScenarios: vi.fn(async () => []),
    open: vi.fn(async () => true),
  };
  return { workshop, publish };
}

// jsdom has no canvas, so the webp -> PNG conversion is passed in.
const toPng = vi.fn(async () => new Uint8Array([...PNG_SIGNATURE, 0, 0]));

const scenario = {
  id: "abcd1234",
  name: "Battle of the Bulge",
  description: "Ardennes, winter 1944.",
  version: 3,
  thumbnail: WEBP,
};

describe("publishToWorkshop", () => {
  it("sends the scenario's id, name, description, change note and PNG preview", async () => {
    const { workshop, publish } = bridge();
    const result = await publishToWorkshop(workshop, scenario, toPng);
    expect(result).toEqual({
      ok: true,
      itemId: "123",
      created: true,
      legalAgreementRequired: false,
    });
    expect(toPng).toHaveBeenCalledWith(WEBP, MAX_PREVIEW_BYTES);
    const request = publish.mock.calls[0][0];
    expect(request).toMatchObject({
      scenarioId: "abcd1234",
      title: "Battle of the Bulge",
      description: "Ardennes, winter 1944.",
      changeNote: 'scenario_editor.version {"version":3}',
    });
    expect([...request.previewPng.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
  });

  it("falls back to a stock description when the scenario has none", async () => {
    const { workshop, publish } = bridge();
    await publishToWorkshop(
      workshop,
      { ...scenario, description: "  \n " },
      toPng,
    );
    expect(publish.mock.calls[0][0].description).toBe(
      "scenario_editor.workshop_description",
    );
  });

  it("passes the shell's failure through", async () => {
    const { workshop, publish } = bridge();
    publish.mockResolvedValueOnce({ ok: false, error: "submit_failed" });
    await expect(publishToWorkshop(workshop, scenario, toPng)).resolves.toEqual(
      { ok: false, error: "submit_failed" },
    );
  });
});

describe("workshopTitle", () => {
  it("keeps a name that fits", () => {
    expect(workshopTitle("  Europe 1939 ")).toBe("Europe 1939");
  });

  it("names an untitled scenario", () => {
    expect(workshopTitle("   ")).toBe("scenario_editor.untitled");
  });

  // 64 characters, the most a name has, of 4 bytes each: 256 bytes.
  it("cuts a long name to 128 UTF-8 bytes on a code point", () => {
    const title = workshopTitle("🗺".repeat(64));
    expect(new TextEncoder().encode(title).length).toBe(128);
    expect(title).toBe("🗺".repeat(32));
  });
});
