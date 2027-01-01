// A finger rather than a mouse: phones and tablets. A touch-screen laptop with
// a mouse answers "fine", so it keeps the mouse layout.
export const isCoarse = () =>
  typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches;
