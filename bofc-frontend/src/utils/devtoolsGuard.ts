// Makes the browser's developer tools harder to use on the live site, where players opened them to
// script the Keepy-Uppy game. A page cannot really turn developer tools off (the browser menu
// still opens them, and undocked tools cannot be seen from the page), so this is a deterrent only:
// the server-side replay checks in GameRunVerifier stay the real protection.
//
// Production builds only, so local development keeps its developer tools.

const enabled = process.env.NODE_ENV === "production";

/** How much the window's outer size may grow over its inner size before we call it docked tools. */
const DOCKED_TOOLS_PX = 160;

let baseDpr = 0;
let baseDiffW = 0;
let baseDiffH = 0;

function diffs() {
  return { w: window.outerWidth - window.innerWidth, h: window.outerHeight - window.innerHeight };
}

/** Remember the normal gap between the outer and inner window size (toolbars, zoom). */
function takeBaseline() {
  baseDpr = window.devicePixelRatio;
  const d = diffs();
  baseDiffW = d.w;
  baseDiffH = d.h;
}

function isBlockedShortcut(e: KeyboardEvent): boolean {
  const key = e.key.toLowerCase();
  if (e.key === "F12") return true;
  const mod = e.ctrlKey || e.metaKey;
  // Ctrl+Shift+I/J/C/K (Windows, Linux), Cmd+Option+I/J/C (Mac): the developer tools panels.
  if (mod && (e.shiftKey || e.altKey) && ["i", "j", "c", "k"].includes(key)) return true;
  // Ctrl+U / Cmd+Option+U: view source.
  if (mod && key === "u") return true;
  return false;
}

/** Blocks the developer-tools keyboard shortcuts on the whole site. Call once at start-up. */
export function installDevtoolsGuard() {
  if (!enabled) return;
  takeBaseline();
  window.addEventListener(
    "keydown",
    (e) => {
      if (!isBlockedShortcut(e)) return;
      e.preventDefault();
      e.stopPropagation();
    },
    true
  );
}

/**
 * True when docked developer tools look open: the window's outer size grew well past its inner
 * size since the page loaded. A zoom change resets the baseline, so zooming is not mistaken for
 * the tools. Tools that were open before the page loaded, or are undocked, are not seen.
 */
export function devtoolsLookOpen(): boolean {
  if (!enabled) return false;
  // Phones and tablets have no docked tools, and their outer sizes are not reliable.
  if (window.matchMedia?.("(pointer: coarse)").matches) return false;
  if (!baseDpr || window.devicePixelRatio !== baseDpr) {
    takeBaseline();
    return false;
  }
  const d = diffs();
  return d.w - baseDiffW > DOCKED_TOOLS_PX || d.h - baseDiffH > DOCKED_TOOLS_PX;
}
