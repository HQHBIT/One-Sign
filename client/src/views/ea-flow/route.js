// A route for each document — the small lookups the guided flow shares, so the
// path, the editor and the status lines all mean the same thing by an action.

// The stage kind each action behaves as on the server, and back again.
export const ACTION_KIND = { hold: "plain", sign: "signature", concern: "review", approve: "approval", inform: "cc", skip: "skip" };
export const KIND_ACTION = Object.fromEntries(Object.entries(ACTION_KIND).map(([a, k]) => [k, a]));
// The actions that name ONE person. An approval may name nobody.
export const takesPerson = (action) => action === "sign" || action === "concern" || action === "approve";
