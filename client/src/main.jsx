import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import "./index.css";

// Escape with a select's list open closes the list, not the dialog behind it. A
// list the page draws (StyleTag) lets the key through; the browser's own did not.
if (window.CSS?.supports?.("selector(:open)")) {
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && e.target.closest?.("select")?.matches(":open")) e.stopPropagation();
  }, true);
}

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <App />
  </StrictMode>
);

// Register the service worker so the app is installable ("Add to Home Screen").
// Production only — during dev a SW would fight Vite's HMR. See public/sw.js:
// it caches nothing, so a new deploy is never served stale.
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => { /* non-fatal */ });
  });
}
