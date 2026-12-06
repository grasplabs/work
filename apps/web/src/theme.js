// Light, dark, or the system's colour scheme, through the root's
// `data-mode`, which Damsko's colours follow, and the `dark` class, the
// scheme as it resolves: an App page's frame follows it
// (src/pages/page-bridge.ts), and the drawings on a canvas repaint when
// it changes, as it does when the system's scheme flips under "system"
// (the dot brain, the chat's backdrop, an agent's figure); and Damsko's
// theme, its colours (Evergreen,
// Pine, Paper), as the root's `data-theme`, which index.html starts at
// Evergreen. Loaded as a classic
// script in <head>, so it runs before first paint and nothing flashes. A
// file, not inline: the CSP allows no inline script. The build copies it
// into `/assets/` under its content's hash (vite.config.ts), as it names
// every script, so a browser keeps it and never asks for it again before
// painting.
//
// The choice is the person's, kept in this browser (src/frame/theme.ts):
// `grasp-theme` holds the one applied last, so the first paint already has
// it, and the app writes it again once it knows who is signed in. It tells
// this script with a `grasp-theme` event; another tab, through `storage`.
//
// It also keeps Zod jitless. The page's CSP (core's src/security-headers.ts)
// allows no eval, and Zod probes for it with `new Function` when a schema is
// built, which the browser reports as a violation even though Zod catches
// the error. Zod reads this global when it loads, so set here, before any
// module runs, it holds for every schema whichever chunk builds it, without
// making the bundler run modules in import order.
globalThis.__zod_globalConfig = { jitless: true };

{
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const ids = new Set(["evergreen", "pine", "paper"]);
  const apply = () => {
    let theme = null;
    let id = null;
    try {
      theme = localStorage.getItem("grasp-theme");
      id = localStorage.getItem("grasp-theme-id");
    } catch {
      // Storage blocked: follow the system, in Evergreen.
    }
    const isDark = theme === "dark" || (theme !== "light" && dark.matches);
    document.documentElement.classList.toggle("dark", isDark);
    // Damsko's colours (packages/ui) read the choice from `data-mode`:
    // they follow the root's `color-scheme`, which its themes.css sets
    // from it.
    document.documentElement.dataset.mode =
      theme === "light" || theme === "dark" ? theme : "system";
    document.documentElement.dataset.theme = ids.has(id) ? id : "evergreen";
  };
  apply();
  // The shell index.html paints until the app first renders (styles.css's
  // `data-shell`): the product's frame where it will show, the sign-in
  // page's night where the person will sign in, or the page's own ground.
  // The router decides what shows once core says who is signed in; before
  // that, the address says which pages stand outside the frame (routes/:
  // the setup and the wait, an interview, a guest's, a chat link, an App's
  // own full page and draft), and this browser what it last knew of the
  // person: `grasp-signed-in`, until when they are signed in here as a
  // member (src/signed-in.ts). Anyone else is sent to sign in, but at a
  // decision, which asks them on its own ground. The sidebar as it was
  // left, folded or open (frame/app-frame.tsx's `sidebarKey`).
  let signedInUntil = 0;
  let sidebar = null;
  try {
    signedInUntil = Number(localStorage.getItem("grasp-signed-in"));
    sidebar = localStorage.getItem("grasp.sidebar");
  } catch {
    // Storage blocked: as for someone not signed in.
  }
  const path = location.pathname.toLowerCase().replace(/\/+$/u, "");
  const outside =
    /^\/(?:interview|setup|waiting|guest|chat-link)$|^\/apps\/[^/]+\/(?:full|draft)(?:\/|$)/u;
  const root = document.documentElement;
  if (path === "/sign-in") {
    root.dataset.shell = "sign-in";
  } else if (!outside.test(path)) {
    if (Date.now() < signedInUntil) {
      root.dataset.shell = "frame";
    } else if (!path.startsWith("/decisions/")) {
      root.dataset.shell = "sign-in";
    }
  }
  if (sidebar === "false") {
    root.dataset.shellSidebar = "folded";
  }
  dark.addEventListener("change", apply);
  document.addEventListener("grasp-theme", apply);
  addEventListener("storage", (event) => {
    if (event.key === "grasp-theme" || event.key === "grasp-theme-id") {
      apply();
    }
  });
}
