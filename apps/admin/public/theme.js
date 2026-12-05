// Light or dark before first paint, so dark mode never flashes light: what
// staff chose in the sidebar's menu (kept in this browser), or the system's.
//
// It also keeps Zod jitless, as the frontend's theme.js does. The page's
// CSP (src/security-headers.ts) allows no eval, and Zod probes for it with
// `new Function` when a schema is built, which the browser reports as a
// violation even though Zod catches the error. Zod reads this global when
// it loads, so set here, before any module runs, it holds for every schema.
globalThis.__zod_globalConfig = { jitless: true };

{
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const apply = () => {
    let mode = "system";
    try {
      mode = localStorage.getItem("grasp.admin.theme") ?? "system";
    } catch {
      // Storage refused: the system's.
    }
    document.documentElement.classList.toggle(
      "dark",
      mode === "dark" || (mode === "system" && dark.matches)
    );
    // Damsko's parts read the same choice from `data-mode`: their colours
    // follow the root's `color-scheme`, which its themes.css sets from it.
    document.documentElement.dataset.mode = mode;
  };
  apply();
  dark.addEventListener("change", apply);
}
