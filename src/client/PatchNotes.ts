// GrosFront: the version shown on the home page. It opens /patchnotes.html,
// whose newest entry (resources/public/patchnotes.html) must carry the same
// number; tests/client/PatchNotes.test.ts checks it. Bump both on every update.
export const PATCHNOTES_VERSION = "1.5.0";

/** The patch notes page, opened on the given version. */
export function patchNotesUrl(version: string = PATCHNOTES_VERSION): string {
  return `/patchnotes.html#v${version}`;
}
