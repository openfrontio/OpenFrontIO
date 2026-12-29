// Whether the client shows Jingle Jam at all: the homepage banner, the lobby tracker
// and the GOSH Charity pack button. Off since the 2026 event ended. While it is off
// nothing renders and /jinglejam.json is never requested.
//
// To bring it back next year, set this to true, update the copy and dates under
// `jingle_jam` in en.json, and set the new dates on the admin Jingle Jam page.
export const JINGLE_JAM_ENABLED: boolean = false;
