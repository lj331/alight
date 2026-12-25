import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type ThemeMode = "system" | "dark" | "light";
export type EffectiveTheme = "dark" | "light";

export function resolveEffectiveTheme(
  mode: ThemeMode | string | undefined,
  systemPrefersDark: boolean
): EffectiveTheme {
  if (mode === "dark") return "dark";
  if (mode === "light") return "light";
  return systemPrefersDark ? "dark" : "light";
}

export function getSystemPrefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function applyDocumentTheme(
  mode: ThemeMode | string | undefined,
  overrideSystemDark?: boolean
): EffectiveTheme {
  const sysDark =
    typeof overrideSystemDark === "boolean"
      ? overrideSystemDark
      : getSystemPrefersDark();
  const effective = resolveEffectiveTheme(mode, sysDark);
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = effective;
  }
  return effective;
}

export function subscribeSystemTheme(
  onChange: (isDark: boolean) => void
): () => void {
  let active = true;
  const cleanups: Array<() => void> = [];

  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = (ev: MediaQueryListEvent) => {
      if (active) onChange(ev.matches);
    };
    mq.addEventListener("change", listener);
    cleanups.push(() => mq.removeEventListener("change", listener));
  }

  let unlisten: UnlistenFn | null = null;
  listen<{ isDark?: boolean }>("launcher://system-theme-changed", (event) => {
    if (active && typeof event.payload?.isDark === "boolean") {
      onChange(event.payload.isDark);
    }
  })
    .then((fn) => {
      if (active) unlisten = fn;
      else fn();
    })
    .catch(() => {});

  return () => {
    active = false;
    for (const fn of cleanups) fn();
    if (unlisten) unlisten();
  };
}
