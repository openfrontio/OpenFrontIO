import fs from "fs";
import path from "path";
import { PATCHNOTES_VERSION, patchNotesUrl } from "../../src/client/PatchNotes";

const page = fs.readFileSync(
  path.join(__dirname, "../../resources/public/patchnotes.html"),
  "utf-8",
);
const notes: {
  version: string;
  name: string;
  date: string;
  sections: { title: string; items: string[] }[];
}[] = JSON.parse(
  page.match(
    /<script id="patchnotes" type="application\/json">([\s\S]*?)<\/script>/,
  )![1],
);

describe("patch notes", () => {
  test("the version on the home page is the newest entry of the page", () => {
    expect(notes[0].version).toBe(PATCHNOTES_VERSION);
  });

  test("versions are unique, newest first, and every entry has content", () => {
    const versions = notes.map((n) => n.version);
    expect(new Set(versions).size).toBe(versions.length);
    const dates = notes.map((n) => n.date);
    expect([...dates].sort().reverse()).toEqual(dates);
    for (const n of notes) {
      expect(n.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(n.name.length).toBeGreaterThan(0);
      expect(n.sections.length).toBeGreaterThan(0);
      for (const s of n.sections) expect(s.items.length).toBeGreaterThan(0);
    }
  });

  test("the link opens the page on that version", () => {
    expect(patchNotesUrl()).toBe(`/patchnotes.html#v${PATCHNOTES_VERSION}`);
    expect(patchNotesUrl("1.0.0")).toBe("/patchnotes.html#v1.0.0");
  });
});
