import { DEFAULT_SETTINGS } from "../../core/settingsStore";
import type {
  AppShortcutEntry,
  BridgesStatus,
  RunPresetEntry,
} from "../../core/types";
import {
  DEFAULT_WEB_ENGINES,
  normalizeConfiguredEngines,
  type ConfiguredWebEngine,
} from "../../modules/web-search";

export const DEFAULT_APP_SHORTCUTS: AppShortcutEntry[] =
  (DEFAULT_SETTINGS.modules["mod-app-launcher"]?.config
    .shortcuts as AppShortcutEntry[]) ?? [
    { id: "mod-app-launcher.wechat", title: "快速启动微信", appPath: "" },
  ];

export const DEFAULT_RUN_PRESETS: RunPresetEntry[] =
  (DEFAULT_SETTINGS.modules["mod-run"]?.config.presets as RunPresetEntry[]) ?? [];

export function getBridgeIconUrl(
  moduleId: string,
  bridgeStatus: BridgesStatus | null | undefined
): string | undefined {
  if (moduleId === "bridge-arke") return bridgeStatus?.arke?.iconDataUrl;
  if (moduleId === "bridge-tools3000") {
    return bridgeStatus?.tools3000?.iconDataUrl;
  }
  if (moduleId === "bridge-argus") return bridgeStatus?.argus?.iconDataUrl;
  if (moduleId === "bridge-tailremote")
    return bridgeStatus?.tailremote?.iconDataUrl;
  if (moduleId === "bridge-mi-hyperconnect")
    return bridgeStatus?.miHyperconnect?.iconDataUrl;
  return undefined;
}

export function formatTimestamp(
  ts: number | null | undefined,
  emptyFallback = "尚未备份"
): string {
  if (ts === null || ts === undefined || !Number.isFinite(ts) || ts <= 0) {
    return emptyFallback;
  }
  const ms = ts < 1e12 ? ts * 1000 : ts;
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(
    d.getDate()
  )} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatFxTime(ts: number | undefined): string {
  return formatTimestamp(ts, "刚刚");
}

export function getConfiguredShortcuts(
  modConfig: Record<string, unknown> | undefined
): AppShortcutEntry[] {
  if (
    modConfig &&
    "shortcuts" in modConfig &&
    Array.isArray(modConfig.shortcuts)
  ) {
    return (modConfig.shortcuts as AppShortcutEntry[]).filter(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        typeof item.id === "string" &&
        typeof item.title === "string" &&
        typeof item.appPath === "string"
    );
  }
  return DEFAULT_APP_SHORTCUTS.map((item) => ({ ...item }));
}

export function getConfiguredEngines(
  modConfig: Record<string, unknown> | undefined
): ConfiguredWebEngine[] {
  if (modConfig && "engines" in modConfig && Array.isArray(modConfig.engines)) {
    return normalizeConfiguredEngines(modConfig.engines);
  }
  return DEFAULT_WEB_ENGINES.map((e) => ({ ...e }));
}

export function getConfiguredPresets(
  modConfig: Record<string, unknown> | undefined
): RunPresetEntry[] {
  if (modConfig && "presets" in modConfig && Array.isArray(modConfig.presets)) {
    return (modConfig.presets as RunPresetEntry[]).filter(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        typeof item.id === "string" &&
        typeof item.title === "string" &&
        typeof item.command === "string"
    );
  }
  return DEFAULT_RUN_PRESETS.map((item) => ({ ...item }));
}

export function looksLikeFileOrUrl(raw: string): boolean {
  const s = raw.trim();
  if (!s) return false;
  return (
    /^[a-zA-Z]:[\\/]/.test(s) ||
    s.startsWith("\\\\") ||
    /^https?:\/\//i.test(s)
  );
}

export function formatCompactPath(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) {
    return s.replace(/^https?:\/\/(?:www\.)?/i, "");
  }
  if (/^[a-zA-Z]:[\\/]/.test(s) || s.startsWith("\\\\")) {
    const sep = s.includes("\\") ? "\\" : "/";
    const isUnc = s.startsWith("\\\\");
    const parts = s.split(/[\\/]+/).filter(Boolean);
    if (parts.length >= 4) {
      const head = isUnc ? `\\\\${parts[0]}\\${parts[1]}` : parts[0];
      const tail = parts.slice(-2).join(sep);
      return `${head}${sep}…${sep}${tail}`;
    }
  }
  return s;
}
