import React, { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { normalizeAccelerator } from "../../core/keyboard";
import { searchApps } from "../../core/search";
import { DEFAULT_SETTINGS, getCommandStatus } from "../../core/settingsStore";
import { ALL_MODULES } from "../../modules";
import type {
  AppShortcutEntry,
  BridgeStatus,
  BridgesStatus,
  ClashInitOverrideResult,
  ClashStatePayload,
  CommandDecl,
  LauncherModule,
  RunPresetEntry,
  ScriptCommandEntry,
  SettingsFieldSchema,
} from "../../core/types";
import { findWeChatApp, normalizePathKey } from "../../modules/app-launcher";
import {
  DEFAULT_WEB_ENGINES,
  type ConfiguredWebEngine,
} from "../../modules/web-search";
import { clearCalcHistory } from "../../modules/calculator";
import {
  DEFAULT_COLLOQUIAL_CONNECTORS,
  QUICK_TOOLS_GUIDE_GROUPS,
  getEffectiveConnectors,
} from "../../modules/quick-tools";
import {
  btDeviceCommandId,
  normalizeMacCompact,
} from "../../modules/bluetooth";
import {
  WINDOWS_SETTING_CATEGORIES,
  WINDOWS_SETTING_PAGES,
  winsetCommandId,
  type WindowsSettingCategory,
} from "../../modules/windows-settings/pages";
import {
  FILE_SEARCH_ENGINE_FIELD,
  RUN_MODE_LABEL,
  RUN_MODE_OPTIONS,
  RUN_SHELL_LABEL,
  RUN_SHELL_OPTIONS,
  SCRIPT_MODE_LABEL,
} from "../../modules/sharedSettings";
import type { IndexedApp } from "../../types/command";
import { ClashOverrideSetupPanel } from "../ClashOverrideSetupPanel";
import { ModuleIcon } from "../ModuleIcon";
import { OverlayScrollbar } from "../OverlayScrollbar";
import { KiteSelect } from "../KiteSelect";
import { KiteSlider } from "../KiteControls";
import { KiteTooltip } from "../KiteTooltip";
import { BRIDGE_USAGE_GUIDES } from "./bridgeGuides";
import { CommandSettingRow } from "./CommandSettingRow";
import {
  DEFAULT_APP_SHORTCUTS,
  DEFAULT_RUN_PRESETS,
  formatCompactPath,
  formatFxTime,
  getBridgeIconUrl,
  getConfiguredEngines,
  getConfiguredPresets,
  getConfiguredShortcuts,
} from "./settingsUtils";
import type { SharedPageProps } from "./types";

interface ModuleDetailPageProps extends SharedPageProps {
  mod: LauncherModule;
  onToggleModule: (moduleId: string, enabled: boolean) => Promise<void>;
  onUpdateModuleConfig: (
    moduleId: string,
    patch: Record<string, unknown>
  ) => Promise<void>;
  onUpdateCommandState: (
    commandId: string,
    enabled?: boolean,
    alias?: string
  ) => Promise<void>;
  onCommitCommandHotkey: (
    commandId: string,
    accelerator: string
  ) => Promise<boolean>;
  onRescanScripts: () => Promise<ScriptCommandEntry[]>;
  onRefreshBridges: () => Promise<BridgesStatus | null>;
}

function fileBaseTitle(filePath: string): string {
  const clean = filePath.replace(/\\/g, "/");
  const last = clean.split("/").pop() || filePath;
  return last.replace(/\.(exe|lnk)$/i, "") || last;
}

const TextFieldControl: React.FC<{
  value: string;
  placeholder?: string;
  onCommit: (next: string) => void;
}> = ({ value, placeholder, onCommit }) => {
  const [draft, setDraft] = useState(value);
  const skipNextBlurRef = useRef(false);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const commit = () => {
    const trimmed = draft.trim();
    setDraft(trimmed);
    if (trimmed !== value) {
      onCommit(trimmed);
    }
  };

  return (
    <input
      type="text"
      className="ctrl-text"
      value={draft}
      placeholder={placeholder}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (skipNextBlurRef.current) {
          skipNextBlurRef.current = false;
          return;
        }
        commit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          skipNextBlurRef.current = true;
          commit();
          (e.currentTarget as HTMLInputElement).blur();
        }
      }}
    />
  );
};

const NumberFieldControl: React.FC<{
  value: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  onCommit: (next: number) => void;
}> = ({ value, min, max, unit, onCommit }) => {
  const [draft, setDraft] = useState(String(value));
  const skipNextBlurRef = useRef(false);

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      setDraft(String(value));
      return;
    }
    const parsed = Number(trimmed);
    if (Number.isNaN(parsed)) {
      setDraft(String(value));
      return;
    }
    let clamped = parsed;
    if (typeof min === "number") clamped = Math.max(min, clamped);
    if (typeof max === "number") clamped = Math.min(max, clamped);
    setDraft(String(clamped));
    if (clamped !== value) {
      onCommit(clamped);
    }
  };

  return (
    <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
      <input
        type="text"
        inputMode="numeric"
        className="ctrl-number"
        value={draft}
        onChange={(e) => setDraft(e.target.value.replace(/[^\d.-]/g, ""))}
        onBlur={() => {
          if (skipNextBlurRef.current) {
            skipNextBlurRef.current = false;
            return;
          }
          commit();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            skipNextBlurRef.current = true;
            commit();
            (e.currentTarget as HTMLInputElement).blur();
          }
        }}
      />
      {unit && (
        <span style={{ fontSize: "12px", color: "var(--text-2)" }}>{unit}</span>
      )}
    </div>
  );
};

const PathListControl: React.FC<{
  field: SettingsFieldSchema;
  paths: string[];
  onChange: (nextPaths: string[]) => void;
}> = ({ field, paths, onChange }) => {
  const [input, setInput] = useState("");

  const addPath = () => {
    const trimmed = input.trim();
    if (!trimmed) return;
    if (paths.some((p) => p.toLowerCase() === trimmed.toLowerCase())) {
      setInput("");
      return;
    }
    onChange([...paths, trimmed]);
    setInput("");
  };

  return (
    <div className="card-row-stack">
      <div className="row-text">
        <div className="row-title">{field.label}</div>
        {field.description && (
          <div className="row-sub">{field.description}</div>
        )}
      </div>
      {paths.length > 0 && (
        <div className="path-list-items">
          {paths.map((p, idx) => (
            <div key={`${p}-${idx}`} className="path-chip-row">
              <KiteTooltip text={p}>
                <span className="path-chip-text">{formatCompactPath(p)}</span>
              </KiteTooltip>
              <button
                type="button"
                className="ctrl-btn danger"
                style={{ height: "22px", padding: "0 7px", fontSize: "11px" }}
                onClick={() => onChange(paths.filter((_, i) => i !== idx))}
              >
                移除
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="path-add-row">
        <input
          type="text"
          className="ctrl-text"
          value={input}
          placeholder={field.placeholder ?? "输入目录路径…"}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addPath();
            }
          }}
        />
        <button type="button" className="ctrl-btn" onClick={addPath}>
          添加目录
        </button>
      </div>
    </div>
  );
};

export const ModuleDetailPage: React.FC<ModuleDetailPageProps> = ({
  mod,
  settings,
  conflictIds,
  bridgesStatus,
  scripts,
  apps,
  bluetoothDevices,
  fxRates,
  recordingTarget,
  onStartRecord,
  onCancelRecord,
  onShowToast,
  onToggleModule,
  onUpdateModuleConfig,
  onUpdateCommandState,
  onCommitCommandHotkey,
  onUpsertDynamicCommand,
  onDeleteDynamicCommand,
  onRefreshFx,
  onRefreshBluetooth,
  onRescanScripts,
  onRefreshBridges,
}) => {
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Web search inline add state
  const [showAddEngine, setShowAddEngine] = useState(false);
  const [engPrefix, setEngPrefix] = useState("");
  const [engLabel, setEngLabel] = useState("");
  const [engUrl, setEngUrl] = useState("");

  // App launcher inline picker state
  const [showAppPicker, setShowAppPicker] = useState(false);
  const [appPickerQuery, setAppPickerQuery] = useState("");

  // Run preset inline add state
  const [showAddPreset, setShowAddPreset] = useState(false);
  const [presetTitle, setPresetTitle] = useState("");
  const [presetCmd, setPresetCmd] = useState("");
  const [presetShell, setPresetShell] = useState<"powershell" | "cmd" | "wt">(
    "powershell"
  );
  const [presetMode, setPresetMode] = useState<"output" | "terminal" | "admin">(
    "output"
  );

  // Quick-tools colloquial connector input state
  const [connectorInput, setConnectorInput] = useState("");

  // Windows settings filter state (merged into mod-system-actions)
  const [winsetQuery, setWinsetQuery] = useState("");
  const [winsetCategory, setWinsetCategory] = useState<
    "all" | "featured" | WindowsSettingCategory
  >("all");

  const modId = mod.manifest.id;
  const modEntry = settings.modules[modId];
  const moduleEnabled = modEntry?.enabled ?? mod.manifest.defaultEnabled;
  const config = modEntry?.config ?? {};

  const [clashState, setClashState] = useState<ClashStatePayload | null>(null);
  const [showClashScriptSetup, setShowClashScriptSetup] = useState(false);
  const [showBridgeGuide, setShowBridgeGuide] = useState(false);

  useEffect(() => {
    setShowAddEngine(false);
    setEngPrefix("");
    setEngLabel("");
    setEngUrl("");
    setShowAppPicker(false);
    setAppPickerQuery("");
    setShowAddPreset(false);
    setPresetTitle("");
    setPresetCmd("");
    setPresetShell("powershell");
    setPresetMode("output");
    setConnectorInput("");
    setWinsetQuery("");
    setWinsetCategory("all");
    setShowClashScriptSetup(false);
    setShowBridgeGuide(false);
    if (modId === "mod-clash-rules") {
      invoke<ClashStatePayload>("clash_get_state")
        .then((st) => setClashState(st))
        .catch(() => {});
    } else {
      setClashState(null);
    }
  }, [modId]);

  const bridgeStatus: BridgeStatus | null =
    modId === "bridge-arke"
      ? bridgesStatus?.arke ?? null
      : modId === "bridge-tools3000"
      ? bridgesStatus?.tools3000 ?? null
      : modId === "bridge-argus"
      ? bridgesStatus?.argus ?? null
      : modId === "bridge-tailremote"
      ? bridgesStatus?.tailremote ?? null
      : modId === "bridge-mi-hyperconnect"
      ? bridgesStatus?.miHyperconnect ?? null
      : null;

  const handleActionButton = async (actionId?: string) => {
    if (!actionId || busyAction) return;
    setBusyAction(actionId);
    try {
      if (actionId === "rescan_apps") {
        const list = await invoke<IndexedApp[]>("rescan_apps");
        onShowToast(`应用索引已更新：共 ${list.length} 个开始菜单应用`, "ok");
      } else if (actionId === "rescan_scripts") {
        const list = await onRescanScripts();
        onShowToast(`脚本目录已刷新：发现 ${list.length} 个本地脚本`, "ok");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onShowToast(`执行失败：${msg}`, "warn");
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearCalcHistory = () => {
    try {
      clearCalcHistory();
      onShowToast("已清空本地计算历史", "ok");
    } catch {
      onShowToast("清空计算历史失败", "warn");
    }
  };

  const handleTestBridge = async () => {
    if (busyAction) return;
    setBusyAction("test_bridge");
    try {
      if (modId === "bridge-arke") {
        await invoke("arke_api", { request: { v: 1, cmd: "state" } });
        onShowToast("Arke 连接正常", "ok");
      } else if (modId === "bridge-tools3000") {
        await invoke("tools3000_todo", { args: ["stats"] });
        onShowToast("Tools3000 连接正常", "ok");
      } else if (modId === "bridge-argus") {
        await invoke("argus_mcp_call", {
          toolName: "get_overview",
          arguments: {},
        });
        onShowToast("Argus 连接正常", "ok");
      } else if (modId === "bridge-tailremote") {
        const res = await invoke<{ installed: boolean; running: boolean }>(
          "tailremote_quick_status",
          { full: false }
        );
        onShowToast(
          !res.installed
            ? "未检测到 TailRemote 程序"
            : res.running
            ? "TailRemote 运行中，连接正常"
            : "已检测到 TailRemote（当前未运行）",
          res.installed ? "ok" : "warn"
        );
      } else if (modId === "bridge-mi-hyperconnect") {
        const res = await invoke<{ installed: boolean; running: boolean }>(
          "mi_hyperconnect_quick_status"
        );
        onShowToast(
          !res.installed
            ? "未检测到小米互联轻量版程序"
            : res.running
            ? "小米互联后台服务运行中"
            : "已检测到小米互联轻量版（当前未运行）",
          res.installed ? "ok" : "warn"
        );
      }
      await onRefreshBridges();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onShowToast(`连接测试失败：${msg}`, "warn");
    } finally {
      setBusyAction(null);
    }
  };

  const activeBridgeGuide =
    mod.manifest.group === "bridge" ? BRIDGE_USAGE_GUIDES[modId] ?? null : null;

  useEffect(() => {
    if (!showBridgeGuide) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setShowBridgeGuide(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [showBridgeGuide]);

  const handleRefreshFxClick = async () => {
    if (busyAction) return;
    setBusyAction("refresh_fx");
    try {
      await onRefreshFx();
    } finally {
      setBusyAction(null);
    }
  };

  // Web search unified engines list (built-in & custom are equal and deletable)
  const webEngines: ConfiguredWebEngine[] = useMemo(() => {
    if (modId !== "mod-web-search") return [];
    return getConfiguredEngines(config);
  }, [modId, config]);

  const missingDefaultEngines = useMemo(() => {
    if (modId !== "mod-web-search") return [];
    const ids = new Set(webEngines.map((e) => e.id));
    return DEFAULT_WEB_ENGINES.filter((d) => !ids.has(d.id));
  }, [modId, webEngines]);

  // App launcher shortcuts
  const appShortcuts: AppShortcutEntry[] = useMemo(() => {
    if (modId !== "mod-app-launcher") return [];
    return getConfiguredShortcuts(config);
  }, [modId, config]);

  const missingDefaultShortcuts = useMemo(() => {
    if (modId !== "mod-app-launcher") return [];
    const ids = new Set(appShortcuts.map((s) => s.id));
    return DEFAULT_APP_SHORTCUTS.filter((d) => !ids.has(d.id));
  }, [modId, appShortcuts]);

  // Run module presets
  const runPresets: RunPresetEntry[] = useMemo(() => {
    if (modId !== "mod-run") return [];
    return getConfiguredPresets(config);
  }, [modId, config]);

  const missingDefaultPresets = useMemo(() => {
    if (modId !== "mod-run") return [];
    const ids = new Set(runPresets.map((p) => p.id));
    return DEFAULT_RUN_PRESETS.filter((d) => !ids.has(d.id));
  }, [modId, runPresets]);

  // App picker matched apps
  const appPickerMatches = useMemo(() => {
    if (modId !== "mod-app-launcher" || !showAppPicker) return [];
    const limit = Math.max(apps.length, 200);
    return searchApps(apps, appPickerQuery, { enablePinyin: true, limit }).map(
      (m) => m.app
    );
  }, [modId, showAppPicker, apps, appPickerQuery]);

  const addedShortcutPaths = useMemo(() => {
    const set = new Set<string>();
    const wechat = findWeChatApp(apps);
    for (const sc of appShortcuts) {
      if (sc.appPath.trim()) {
        set.add(normalizePathKey(sc.appPath));
      } else if (sc.id === "mod-app-launcher.wechat" && wechat) {
        set.add(normalizePathKey(wechat.path));
      }
    }
    return set;
  }, [appShortcuts, apps]);

  const handleClashCoreAction = async (mode: "reload" | "restart") => {
    if (busyAction) return;
    setBusyAction(mode === "reload" ? "clash_reload" : "clash_restart");
    try {
      const r = await invoke<{ ok: boolean; message: string }>(
        "clash_reload_core",
        { mode }
      );
      onShowToast(r.message, r.ok ? "ok" : "warn");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onShowToast(msg, "warn");
    } finally {
      setBusyAction(null);
    }
  };

  const renderCommandRow = (cmd: CommandDecl) => {
    const cmdEntry = settings.commands[cmd.id];
    const cmdEnabled = cmdEntry?.enabled ?? cmd.defaultEnabled;
    const hotkey = cmdEntry?.hotkey ?? cmd.defaultHotkey ?? "";
    const alias = cmdEntry?.alias ?? cmd.defaultAlias ?? "";
    const hasAliasSupport =
      cmd.defaultAlias !== undefined || cmdEntry?.alias !== undefined;
    const status = getCommandStatus(settings, modId, cmd.id, conflictIds);
    const chips: Array<{ label: string; kind?: "src" | "confirm" | "conflict" }> = [];
    if (cmd.confirmMessage) {
      chips.push({ label: "确认", kind: "confirm" });
    }

    return (
      <CommandSettingRow
        key={cmd.id}
        commandId={cmd.id}
        iconKey={cmd.icon ?? mod.manifest.icon}
        iconDataUrl={getBridgeIconUrl(modId, bridgesStatus)}
        title={cmd.title}
        subtitle={cmd.subtitle}
        chips={chips}
        enabled={cmdEnabled}
        status={status}
        showAlias={hasAliasSupport}
        alias={alias}
        onCommitAlias={(nextAlias) =>
          void onUpdateCommandState(cmd.id, cmdEnabled, nextAlias)
        }
        hotkeyScope={cmd.hotkeyScope}
        hotkey={hotkey}
        isRecording={recordingTarget === cmd.id}
        onStartRecord={onStartRecord}
        onCancelRecord={onCancelRecord}
        onCommitHotkey={(accel) => onCommitCommandHotkey(cmd.id, accel)}
        onToggleEnabled={() => void onUpdateCommandState(cmd.id, !cmdEnabled)}
      />
    );
  };

  // Web search handlers (built-in & custom engines share identical CRUD lifecycle)
  const handleAddCustomEngine = async () => {
    const p = engPrefix.trim().toLowerCase();
    const l = engLabel.trim();
    const u = engUrl.trim();
    if (!p || !l || !u) {
      onShowToast("请完整填写名称、前缀与搜索 URL 模板", "warn");
      return;
    }
    if (/\s/.test(p)) {
      onShowToast("搜索引擎前缀不能包含空格", "warn");
      return;
    }
    if (!/^https?:\/\//i.test(u)) {
      onShowToast("URL 模板必须以 http:// 或 https:// 开头", "warn");
      return;
    }
    if (!u.includes("{query}")) {
      onShowToast("URL 模板需包含 {query} 占位符", "warn");
      return;
    }
    if (
      webEngines.some((e) => {
        const eff = (settings.commands[e.id]?.alias ?? e.prefix)
          .trim()
          .toLowerCase();
        return eff === p;
      })
    ) {
      onShowToast(`前缀「${p}」已存在`, "warn");
      return;
    }

    const id = `mod-web-search.custom_${p.replace(/[^a-z0-9_-]/g, "") || "eng"}_${Date.now().toString(36)}`;
    const ok = await onUpsertDynamicCommand(id, true, p, "", "global");
    if (!ok) return;
    const nextEngines: ConfiguredWebEngine[] = [
      ...webEngines,
      {
        id,
        prefix: p,
        label: l,
        subtitle: `使用 ${l} 搜索`,
        url: u,
        color: "#38bdf8",
        badgeText: p.slice(0, 2).toUpperCase(),
        enabled: true,
      },
    ];
    await onUpdateModuleConfig("mod-web-search", { engines: nextEngines });
    setEngPrefix("");
    setEngLabel("");
    setEngUrl("");
    setShowAddEngine(false);
    onShowToast(`已添加搜索引擎：${l} (${p})`, "ok");
  };

  const handleDeleteWebEngine = async (eng: ConfiguredWebEngine) => {
    const deleted = await onDeleteDynamicCommand(eng.id);
    if (!deleted) return;
    const nextEngines = webEngines.filter((item) => item.id !== eng.id);
    const patch: Record<string, unknown> = { engines: nextEngines };
    const currentFallback = String(config.fallbackPrefix ?? "g")
      .trim()
      .toLowerCase();
    const removedAlias = (settings.commands[eng.id]?.alias ?? eng.prefix)
      .trim()
      .toLowerCase();
    if (currentFallback === removedAlias || currentFallback === eng.prefix.toLowerCase()) {
      const nextFallback = nextEngines.find((e) => {
        const ce = settings.commands[e.id];
        return ce ? ce.enabled : e.enabled !== false;
      });
      patch.fallbackPrefix = nextFallback
        ? (settings.commands[nextFallback.id]?.alias ?? nextFallback.prefix).trim()
        : "";
    }
    await onUpdateModuleConfig("mod-web-search", patch);
    onShowToast(`已删除搜索引擎：${eng.label}`, "ok");
  };

  const handleRestoreDefaultEngines = async () => {
    const existingIds = new Set(webEngines.map((e) => e.id));
    const toRestore = DEFAULT_WEB_ENGINES.filter((d) => !existingIds.has(d.id));
    if (toRestore.length === 0) return;

    const occupiedHotkeys = new Set<string>();
    const toggleHk = (settings.core.general.toggleHotkey ?? "").trim();
    if (toggleHk) {
      occupiedHotkeys.add(normalizeAccelerator(toggleHk).toLowerCase());
    }
    for (const m of ALL_MODULES) {
      const modEn =
        settings.modules[m.manifest.id]?.enabled ?? m.manifest.defaultEnabled;
      if (!modEn) continue;
      for (const decl of m.manifest.commands) {
        const entry = settings.commands[decl.id];
        const cmdEn = entry?.enabled ?? decl.defaultEnabled;
        if (!cmdEn) continue;
        const hk = (entry?.hotkey ?? decl.defaultHotkey ?? "").trim();
        if (hk) {
          occupiedHotkeys.add(normalizeAccelerator(hk).toLowerCase());
        }
      }
    }
    for (const [cid, entry] of Object.entries(settings.commands)) {
      const parentId = cid.split(".")[0];
      const modEn =
        settings.modules[parentId]?.enabled ?? true;
      if (!modEn || !entry.enabled) continue;
      const hk = (entry.hotkey ?? "").trim();
      if (hk) {
        occupiedHotkeys.add(normalizeAccelerator(hk).toLowerCase());
      }
    }

    const nextEngines = [...toRestore, ...webEngines];
    await onUpdateModuleConfig("mod-web-search", { engines: nextEngines });
    for (const eng of toRestore) {
      const decl = mod.manifest.commands.find((c) => c.id === eng.id);
      const defaultHk = (decl?.defaultHotkey ?? "").trim();
      const normHk = defaultHk ? normalizeAccelerator(defaultHk).toLowerCase() : "";
      const restoredHk = normHk && !occupiedHotkeys.has(normHk) ? defaultHk : "";
      if (restoredHk && normHk) {
        occupiedHotkeys.add(normHk);
      }
      await onUpsertDynamicCommand(eng.id, true, eng.prefix, restoredHk, "global");
    }
    onShowToast(`已恢复 ${toRestore.length} 个默认搜索引擎`, "ok");
  };

  // App launcher handlers
  const handleAddAppShortcut = async (title: string, appPath: string) => {
    const norm = normalizePathKey(appPath);
    if (addedShortcutPaths.has(norm)) {
      onShowToast(`「${title}」已在快捷启动列表中`, "info");
      return;
    }
    const id = `mod-app-launcher.app_${Date.now().toString(36)}_${Math.random()
      .toString(36)
      .slice(2, 5)}`;
    const nextShortcuts: AppShortcutEntry[] = [
      ...appShortcuts,
      { id, title, appPath },
    ];
    await onUpdateModuleConfig("mod-app-launcher", {
      shortcuts: nextShortcuts,
    });
    await onUpsertDynamicCommand(id, true, "", "", "global");
    onShowToast(`已添加快捷启动：${title}`, "ok");
  };

  const handlePickLocalFile = async () => {
    try {
      const picked = await invoke<string | null>("pick_local_file");
      if (!picked || !picked.trim()) return;
      const title = fileBaseTitle(picked.trim());
      await handleAddAppShortcut(title, picked.trim());
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onShowToast(`选择本地文件失败：${msg}`, "warn");
    }
  };

  const handleDeleteAppShortcut = async (sc: AppShortcutEntry) => {
    const deleted = await onDeleteDynamicCommand(sc.id);
    if (!deleted) return;
    const nextShortcuts = appShortcuts.filter((item) => item.id !== sc.id);
    await onUpdateModuleConfig("mod-app-launcher", {
      shortcuts: nextShortcuts,
    });
    onShowToast(`已移除快捷启动：${sc.title}`, "ok");
  };

  const handleRestoreDefaultShortcuts = async () => {
    const existingIds = new Set(appShortcuts.map((s) => s.id));
    const toRestore = DEFAULT_APP_SHORTCUTS.filter((d) => !existingIds.has(d.id));
    if (toRestore.length === 0) return;
    const nextShortcuts = [...toRestore, ...appShortcuts];
    await onUpdateModuleConfig("mod-app-launcher", {
      shortcuts: nextShortcuts,
    });
    for (const sc of toRestore) {
      const defCmd = DEFAULT_SETTINGS.commands[sc.id];
      const ok = await onUpsertDynamicCommand(
        sc.id,
        true,
        defCmd?.alias ?? "",
        defCmd?.hotkey ?? "",
        defCmd?.scope ?? "global"
      );
      if (!ok && defCmd?.hotkey) {
        await onUpsertDynamicCommand(
          sc.id,
          true,
          defCmd.alias ?? "",
          "",
          defCmd.scope ?? "global"
        );
      }
    }
    onShowToast(
      `已恢复默认快捷启动（${toRestore.map((s) => s.title).join("、")}）`,
      "ok"
    );
  };

  // Run preset handlers
  const handleAddRunPreset = async () => {
    const title = presetTitle.trim();
    const command = presetCmd.trim();
    if (!title || !command) {
      onShowToast("请完整填写预设名称与命令内容", "warn");
      return;
    }
    const id = `mod-run.preset_${Date.now().toString(36)}`;
    const nextPresets: RunPresetEntry[] = [
      ...runPresets,
      {
        id,
        title,
        command,
        shell: presetShell,
        mode: presetMode,
      },
    ];
    await onUpdateModuleConfig("mod-run", { presets: nextPresets });
    await onUpsertDynamicCommand(id, true, "", "", "global");
    setPresetTitle("");
    setPresetCmd("");
    setPresetShell("powershell");
    setPresetMode("output");
    setShowAddPreset(false);
    onShowToast(`已新建常用命令预设：${title}`, "ok");
  };

  const handleDeleteRunPreset = async (preset: RunPresetEntry) => {
    const deleted = await onDeleteDynamicCommand(preset.id);
    if (!deleted) return;
    const nextPresets = runPresets.filter((item) => item.id !== preset.id);
    await onUpdateModuleConfig("mod-run", { presets: nextPresets });
    onShowToast(`已删除预设：${preset.title}`, "ok");
  };

  const handleRestoreDefaultPresets = async () => {
    const existingIds = new Set(runPresets.map((p) => p.id));
    const toRestore = DEFAULT_RUN_PRESETS.filter((d) => !existingIds.has(d.id));
    if (toRestore.length === 0) return;
    const nextPresets = [...toRestore, ...runPresets];
    await onUpdateModuleConfig("mod-run", { presets: nextPresets });
    for (const preset of toRestore) {
      const defCmd = DEFAULT_SETTINGS.commands[preset.id];
      await onUpsertDynamicCommand(
        preset.id,
        true,
        defCmd?.alias ?? "",
        defCmd?.hotkey ?? "",
        defCmd?.scope ?? "global"
      );
    }
    onShowToast(`已恢复 ${toRestore.length} 个默认命令预设`, "ok");
  };

  const renderSchemaField = (field: SettingsFieldSchema) => {
    const val = config[field.key] ?? field.defaultValue;

    if (field.type === "path-list") {
      const list = Array.isArray(val)
        ? val.filter((x): x is string => typeof x === "string")
        : [];
      return (
        <PathListControl
          key={field.key}
          field={field}
          paths={list}
          onChange={(nextPaths) =>
            void onUpdateModuleConfig(modId, { [field.key]: nextPaths })
          }
        />
      );
    }

    if (field.type === "toggle") {
      const checked = Boolean(val);
      return (
        <div key={field.key} className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">{field.label}</div>
              {field.description && (
                <div className="row-sub">{field.description}</div>
              )}
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={checked}
            aria-label={field.label}
            className={`switch ${checked ? "on" : ""}`}
            onClick={() =>
              void onUpdateModuleConfig(modId, { [field.key]: !checked })
            }
          />
        </div>
      );
    }

    if (field.type === "select") {
      const strVal = String(val ?? "");
      return (
        <div key={field.key} className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">{field.label}</div>
              {field.description && (
                <div className="row-sub">{field.description}</div>
              )}
            </div>
          </div>
          <KiteSelect
            size="sm"
            value={strVal}
            ariaLabel={field.label}
            style={{
              minWidth: field.key === "fileSearchEngine" ? 196 : 132,
            }}
            options={(field.options ?? []).map((opt) => ({
              value: String(opt.value),
              label: opt.label,
            }))}
            onChange={(raw) => {
              const matchedOpt = field.options?.find(
                (o) => String(o.value) === raw
              );
              const nextVal = matchedOpt ? matchedOpt.value : raw;
              void onUpdateModuleConfig(modId, { [field.key]: nextVal });
            }}
          />
        </div>
      );
    }

    if (field.type === "slider") {
      const num = Number(val ?? field.defaultValue ?? 0);
      return (
        <div key={field.key} className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">{field.label}</div>
              {field.description && (
                <div className="row-sub">{field.description}</div>
              )}
            </div>
          </div>
          <KiteSlider
            value={num}
            min={field.min ?? 0}
            max={field.max ?? 12}
            step={field.step ?? 1}
            ariaLabel={field.label}
            formatValue={(v) => `${v}${field.unit ?? ""}`}
            width={130}
            onChange={(nextVal) =>
              void onUpdateModuleConfig(modId, {
                [field.key]: nextVal,
              })
            }
          />
        </div>
      );
    }

    if (field.type === "number") {
      const num = Number(val ?? field.defaultValue ?? 0);
      return (
        <div key={field.key} className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">{field.label}</div>
              {field.description && (
                <div className="row-sub">{field.description}</div>
              )}
            </div>
          </div>
          <NumberFieldControl
            value={num}
            min={field.min}
            max={field.max}
            step={field.step}
            unit={field.unit}
            onCommit={(next) =>
              void onUpdateModuleConfig(modId, { [field.key]: next })
            }
          />
        </div>
      );
    }

    if (field.type === "text") {
      const strVal = typeof val === "string" ? val : String(val ?? "");
      return (
        <div key={field.key} className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">{field.label}</div>
              {field.description && (
                <div className="row-sub">{field.description}</div>
              )}
            </div>
          </div>
          <TextFieldControl
            value={strVal}
            placeholder={field.placeholder}
            onCommit={(next) =>
              void onUpdateModuleConfig(modId, { [field.key]: next })
            }
          />
        </div>
      );
    }

    if (field.type === "action-button") {
      const isBusy = busyAction === field.actionId;
      return (
        <div key={field.key} className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">{field.label}</div>
              {field.description && (
                <div className="row-sub">{field.description}</div>
              )}
            </div>
          </div>
          <button
            type="button"
            className="ctrl-btn"
            disabled={isBusy}
            onClick={() => void handleActionButton(field.actionId)}
          >
            {isBusy ? "执行中…" : field.label}
          </button>
        </div>
      );
    }

    return null;
  };

  // Web search unified Commands card (built-in & custom engines are equal and deletable)
  const renderWebSearchCommandsCard = () => {
    return (
      <div className={`group-card ${!moduleEnabled ? "dimmed" : ""}`}>
        {webEngines.length === 0 ? (
          <div
            className="card-row"
            style={{
              justifyContent: "center",
              color: "var(--text-3)",
              fontSize: "12px",
              padding: "18px 14px",
            }}
          >
            暂无搜索引擎 · 点击下方添加自定义搜索引擎或恢复默认引擎
          </div>
        ) : (
          webEngines.map((eng) => {
            const cmdId = eng.id;
            const cmdEntry = settings.commands[cmdId];
            const cmdEnabled = cmdEntry?.enabled ?? eng.enabled !== false;
            const alias = cmdEntry?.alias ?? eng.prefix;
            const hotkey = cmdEntry?.hotkey ?? "";
            const status = getCommandStatus(settings, modId, cmdId, conflictIds);
            const isCustom = cmdId.startsWith("mod-web-search.custom_");
            const chips = isCustom
              ? [{ label: "自定义", kind: "src" as const }]
              : [];

            return (
              <CommandSettingRow
                key={cmdId}
                commandId={cmdId}
                fallbackText={alias || eng.badgeText || eng.prefix}
                badgeColor={eng.color || "#38bdf8"}
                title={eng.label}
                subtitle={isCustom ? eng.url : eng.subtitle || eng.url}
                subtitleIsPath={isCustom}
                chips={chips}
                enabled={cmdEnabled}
                status={status}
                showAlias
                alias={alias}
                onCommitAlias={async (nextAlias) => {
                  const trimmed = nextAlias.trim();
                  if (!trimmed) {
                    onShowToast(
                      `搜索引擎前缀不能为空，已保留原前缀「${alias}」`,
                      "warn"
                    );
                    return;
                  }
                  if (/\s/.test(trimmed)) {
                    onShowToast("搜索引擎前缀不能包含空格", "warn");
                    return;
                  }
                  const nextLower = trimmed.toLowerCase();
                  const duplicate = webEngines.find((item) => {
                    if (item.id === cmdId) return false;
                    const eff = (settings.commands[item.id]?.alias ?? item.prefix)
                      .trim()
                      .toLowerCase();
                    return eff === nextLower;
                  });
                  if (duplicate) {
                    onShowToast(
                      `前缀「${trimmed}」与「${duplicate.label}」重名，请换一个`,
                      "warn"
                    );
                    return;
                  }
                  const ok = await onUpsertDynamicCommand(
                    cmdId,
                    cmdEnabled,
                    trimmed,
                    hotkey,
                    "global"
                  );
                  if (!ok) return;
                  const nextEngines = webEngines.map((item) =>
                    item.id === cmdId
                      ? {
                          ...item,
                          prefix: trimmed,
                          badgeText: isCustom
                            ? trimmed.slice(0, 2).toUpperCase()
                            : item.badgeText,
                        }
                      : item
                  );
                  const patch: Record<string, unknown> = {
                    engines: nextEngines,
                  };
                  const currentFallback = String(config.fallbackPrefix ?? "g")
                    .trim()
                    .toLowerCase();
                  if (
                    currentFallback === alias.trim().toLowerCase() ||
                    currentFallback === eng.prefix.toLowerCase()
                  ) {
                    patch.fallbackPrefix = trimmed;
                  }
                  await onUpdateModuleConfig("mod-web-search", patch);
                }}
                hotkeyScope="global"
                hotkey={hotkey}
                isRecording={recordingTarget === cmdId}
                onStartRecord={onStartRecord}
                onCancelRecord={onCancelRecord}
                onCommitHotkey={(accel) =>
                  onUpsertDynamicCommand(
                    cmdId,
                    cmdEnabled,
                    alias,
                    accel,
                    "global"
                  )
                }
                onDelete={() => void handleDeleteWebEngine(eng)}
                onToggleEnabled={async () => {
                  const nextEnabled = !cmdEnabled;
                  const nextEngines = webEngines.map((item) =>
                    item.id === cmdId
                      ? { ...item, enabled: nextEnabled }
                      : item
                  );
                  const patch: Record<string, unknown> = {
                    engines: nextEngines,
                  };
                  if (!nextEnabled) {
                    const currentFallback = String(config.fallbackPrefix ?? "g")
                      .trim()
                      .toLowerCase();
                    const toggledAlias = alias.trim().toLowerCase();
                    if (
                      currentFallback === toggledAlias ||
                      currentFallback === eng.prefix.toLowerCase()
                    ) {
                      const nextFallback = nextEngines.find((e) => {
                        if (e.id === cmdId) return false;
                        const ce = settings.commands[e.id];
                        return ce ? ce.enabled : e.enabled !== false;
                      });
                      patch.fallbackPrefix = nextFallback
                        ? (
                            settings.commands[nextFallback.id]?.alias ??
                            nextFallback.prefix
                          ).trim()
                        : "";
                    }
                  }
                  await onUpdateModuleConfig("mod-web-search", patch);
                  await onUpsertDynamicCommand(
                    cmdId,
                    nextEnabled,
                    alias,
                    hotkey,
                    "global"
                  );
                }}
              />
            );
          })
        )}

        {!showAddEngine ? (
          <div className="inline-add-row">
            <button
              type="button"
              className="inline-add-btn"
              onClick={() => setShowAddEngine(true)}
            >
              + 添加自定义搜索引擎
            </button>
          </div>
        ) : (
          <div className="inline-add-form">
            <div className="inline-form-grid-web">
              <input
                type="text"
                className="ctrl-text"
                value={engLabel}
                placeholder="名称（如 知乎）"
                onChange={(e) => setEngLabel(e.target.value)}
              />
              <input
                type="text"
                className="ctrl-text"
                value={engPrefix}
                placeholder="前缀（如 zh）"
                onChange={(e) => setEngPrefix(e.target.value)}
              />
              <input
                type="text"
                className="ctrl-text"
                value={engUrl}
                placeholder="https://example.com/search?q={query}"
                onChange={(e) => setEngUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleAddCustomEngine();
                  }
                }}
              />
            </div>
            <div className="inline-form-actions">
              <button
                type="button"
                className="ctrl-btn"
                onClick={() => {
                  setShowAddEngine(false);
                  setEngPrefix("");
                  setEngLabel("");
                  setEngUrl("");
                }}
              >
                取消
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() => void handleAddCustomEngine()}
              >
                保存搜索引擎
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  // Web search preferences card
  const renderWebSearchPreferencesCard = () => {
    const fallbackEnabled = config.fallbackEnabled !== false;
    const fallbackPrefix = String(config.fallbackPrefix ?? "g").trim() || "g";

    const options: Array<{ value: string; label: string }> = [];
    const seen = new Set<string>();

    for (const eng of webEngines) {
      const entry = settings.commands[eng.id];
      const enabled = entry?.enabled ?? eng.enabled !== false;
      if (!enabled) continue;
      const prefix = (entry?.alias ?? eng.prefix).trim();
      if (!prefix || seen.has(prefix.toLowerCase())) continue;
      seen.add(prefix.toLowerCase());
      options.push({ value: prefix, label: `${eng.label} (${prefix})` });
    }

    if (
      fallbackPrefix &&
      options.length > 0 &&
      !seen.has(fallbackPrefix.toLowerCase())
    ) {
      options.push({
        value: fallbackPrefix,
        label: `当前配置 (${fallbackPrefix})`,
      });
    }

    return (
      <div className={`group-card ${!moduleEnabled ? "dimmed" : ""}`}>
        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">无命中时默认网页搜索</div>
              <div className="row-sub">
                没找到本地应用或命令时，直接用默认引擎搜索
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={fallbackEnabled}
            aria-label="无命中时启用兜底网页搜索"
            className={`switch ${fallbackEnabled ? "on" : ""}`}
            onClick={() =>
              void onUpdateModuleConfig("mod-web-search", {
                fallbackEnabled: !fallbackEnabled,
              })
            }
          />
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">默认搜索引擎</div>
              <div className="row-sub">
                从已启用的引擎中选一个作为默认网页搜索
              </div>
            </div>
          </div>
          <KiteSelect
            size="sm"
            value={fallbackPrefix}
            disabled={options.length === 0}
            ariaLabel="默认搜索引擎"
            placeholder="无可用搜索引擎"
            style={{ minWidth: 168 }}
            options={options}
            onChange={(val) =>
              void onUpdateModuleConfig("mod-web-search", {
                fallbackPrefix: val,
              })
            }
          />
        </div>
      </div>
    );
  };

  // App launcher unified Commands card
  const renderAppLauncherCommandsCard = () => {
    const wechatApp = findWeChatApp(apps);

    return (
      <div className={`group-card ${!moduleEnabled ? "dimmed" : ""}`}>
        {appShortcuts.length === 0 ? (
          <div
            className="card-row"
            style={{
              justifyContent: "center",
              color: "var(--text-3)",
              fontSize: "12px",
              padding: "18px 14px",
            }}
          >
            暂无应用快捷启动 · 点击下方从本地应用中挑选添加
          </div>
        ) : (
          appShortcuts.map((sc) => {
            const isDefaultWechat = sc.id === "mod-app-launcher.wechat";
            const matchedApp = sc.appPath.trim()
              ? apps.find(
                  (a) =>
                    normalizePathKey(a.path) === normalizePathKey(sc.appPath)
                )
              : isDefaultWechat
              ? wechatApp
              : undefined;

            const cmdEntry = settings.commands[sc.id];
            const cmdEnabled = cmdEntry?.enabled ?? true;
            const defaultAlias = isDefaultWechat ? "wx" : "";
            const defaultHotkey = isDefaultWechat ? "Alt+W" : "";
            const alias = cmdEntry?.alias ?? defaultAlias;
            const hotkey = cmdEntry?.hotkey ?? defaultHotkey;
            const status = getCommandStatus(settings, modId, sc.id, conflictIds);
            const sub =
              sc.appPath.trim() ||
              matchedApp?.path ||
              "自动匹配本机微信 / 企业微信";

            return (
              <CommandSettingRow
                key={sc.id}
                commandId={sc.id}
                iconKey="mod-app-launcher"
                iconDataUrl={matchedApp?.iconDataUrl}
                iconIsMonochrome={matchedApp?.iconIsMonochrome}
                title={sc.title}
                subtitle={sub}
                subtitleIsPath={Boolean(sc.appPath.trim() || matchedApp?.path)}
                enabled={cmdEnabled}
                status={status}
                showAlias
                alias={alias}
                onCommitAlias={(nextAlias) =>
                  void onUpsertDynamicCommand(
                    sc.id,
                    cmdEnabled,
                    nextAlias,
                    hotkey,
                    "global"
                  )
                }
                hotkeyScope="global"
                hotkey={hotkey}
                isRecording={recordingTarget === sc.id}
                onStartRecord={onStartRecord}
                onCancelRecord={onCancelRecord}
                onCommitHotkey={(accel) =>
                  onUpsertDynamicCommand(
                    sc.id,
                    cmdEnabled,
                    alias,
                    accel,
                    "global"
                  )
                }
                onDelete={() => void handleDeleteAppShortcut(sc)}
                onToggleEnabled={() =>
                  void onUpsertDynamicCommand(
                    sc.id,
                    !cmdEnabled,
                    alias,
                    hotkey,
                    "global"
                  )
                }
              />
            );
          })
        )}

        {!showAppPicker ? (
          <div className="inline-add-row">
            <button
              type="button"
              className="inline-add-btn"
              onClick={() => setShowAppPicker(true)}
            >
              + 添加应用快捷启动
            </button>
          </div>
        ) : (
          <div className="inline-add-form">
            <div className="app-picker-head">
              <div className="set-search-box" style={{ flex: 1 }}>
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <circle cx="11" cy="11" r="7" />
                  <path d="M20 20l-3.5-3.5" />
                </svg>
                <input
                  type="text"
                  autoFocus
                  value={appPickerQuery}
                  onChange={(e) => setAppPickerQuery(e.target.value)}
                  placeholder="搜索已扫描应用（支持拼音首字母 / 全拼）…"
                />
                {appPickerQuery && (
                  <button
                    type="button"
                    className="search-clear-btn"
                    onClick={() => setAppPickerQuery("")}
                    aria-label="清空应用搜索"
                  >
                    ×
                  </button>
                )}
              </div>
              <span className="app-picker-count tabular">
                共 {apps.length} 个应用，当前匹配 {appPickerMatches.length} 个
              </span>
            </div>

            <OverlayScrollbar maxHeight={220}>
              <div className="app-picker-list">
                {appPickerMatches.length === 0 ? (
                  <div className="app-picker-empty">
                    未匹配到相关应用 · 可下方手动浏览本地 .exe / .lnk 文件
                  </div>
                ) : (
                  appPickerMatches.map((app) => {
                    const isAdded = addedShortcutPaths.has(
                      normalizePathKey(app.path)
                    );
                    return (
                      <KiteTooltip key={app.id} text={app.path}>
                        <button
                          type="button"
                          disabled={isAdded}
                          className={`app-picker-item ${isAdded ? "added" : ""}`}
                          onClick={() =>
                            void handleAddAppShortcut(app.name, app.path)
                          }
                        >
                          <ModuleIcon
                            iconKey="mod-app-launcher"
                            dataUrl={app.iconDataUrl}
                            iconIsMonochrome={app.iconIsMonochrome}
                            size="sm"
                            tile
                            className="module-icon-tile"
                          />
                          <span className="app-picker-name">{app.name}</span>
                          {isAdded && (
                            <span className="app-picker-tag">已添加</span>
                          )}
                        </button>
                      </KiteTooltip>
                    );
                  })
                )}
              </div>
            </OverlayScrollbar>

            <div className="app-picker-foot">
              <button
                type="button"
                className="ctrl-btn"
                onClick={() => void handlePickLocalFile()}
              >
                浏览本地 .exe / .lnk 文件…
              </button>
              <button
                type="button"
                className="ctrl-btn"
                onClick={() => {
                  setShowAppPicker(false);
                  setAppPickerQuery("");
                }}
              >
                完成
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  // Script commands card with footer actions
  const renderScriptsCard = () => (
    <div className={`group-card ${!moduleEnabled ? "dimmed" : ""}`}>
      {scripts.length === 0 ? (
        <div
          className="card-row"
          style={{
            justifyContent: "center",
            color: "var(--text-3)",
            fontSize: "12px",
            padding: "18px 14px",
          }}
        >
          暂无本地脚本 · 点击下方「打开脚本目录」放入 .ps1 / .bat / .cmd / .py
        </div>
      ) : (
        scripts.map((sc) => (
          <div key={sc.id} className="card-row">
            <div className="row-lead">
              <ModuleIcon
                iconKey="cmd-script"
                size="sm"
                tile
                className="module-icon-tile"
              />
              <div className="row-text">
                <div className="row-title">
                  <span>{sc.title}</span>
                  <span className="src-chip">
                    {SCRIPT_MODE_LABEL[sc.mode] ?? sc.mode}
                  </span>
                  {sc.alias && <span className="src-chip">{sc.alias}</span>}
                </div>
                {sc.description ? (
                  <div className="row-sub">{sc.description}</div>
                ) : (
                  <KiteTooltip text={sc.path}>
                    <div className="row-sub-path">
                      {formatCompactPath(sc.path)}
                    </div>
                  </KiteTooltip>
                )}
              </div>
            </div>
            <span
              style={{
                fontSize: "11px",
                color: "var(--text-3)",
                flexShrink: 0,
              }}
            >
              {sc.ext}
            </span>
          </div>
        ))
      )}

      <div className="card-foot-actions">
        <button
          type="button"
          className="ctrl-btn"
          onClick={() =>
            void invoke("open_scripts_dir").catch((err) =>
              onShowToast(`打开脚本目录失败：${String(err)}`, "warn")
            )
          }
        >
          打开脚本目录
        </button>
        <button
          type="button"
          className="ctrl-btn"
          disabled={busyAction === "rescan_scripts"}
          onClick={() => void handleActionButton("rescan_scripts")}
        >
          {busyAction === "rescan_scripts" ? "扫描中…" : "重新扫描脚本"}
        </button>
      </div>
    </div>
  );

  // Quick-tools custom layout (Top Live FX card + Preferences card + Colloquial Connectors)
  const renderQuickToolsPageBody = () => {
    const enableLiveFxField = mod.manifest.settingsSchema.find(
      (f) => f.key === "enableLiveFx"
    );
    const prefFields = mod.manifest.settingsSchema.filter(
      (f) => f.key !== "enableLiveFx"
    );
    const connectors = getEffectiveConnectors(config);
    const connectorsModified =
      connectors.length !== DEFAULT_COLLOQUIAL_CONNECTORS.length ||
      connectors.some((c, i) => c !== DEFAULT_COLLOQUIAL_CONNECTORS[i]);

    const handleAddConnector = () => {
      const trimmed = connectorInput.trim();
      if (!trimmed) return;
      if (connectors.includes(trimmed)) {
        setConnectorInput("");
        onShowToast(`连接词「${trimmed}」已存在`, "warn");
        return;
      }
      void onUpdateModuleConfig("mod-quick-tools", {
        connectors: [...connectors, trimmed],
      });
      setConnectorInput("");
    };

    const handleRemoveConnector = (word: string) => {
      void onUpdateModuleConfig("mod-quick-tools", {
        connectors: connectors.filter((c) => c !== word),
      });
    };

    return (
      <>
        <div className="group-label">
          <span>输入方式与示例</span>
        </div>
        <div className={`group-card ${!moduleEnabled ? "dimmed" : ""}`}>
          {QUICK_TOOLS_GUIDE_GROUPS.map((group) => (
            <div key={group.id} className="card-row-stack">
              <div className="row-text">
                <div className="row-title">{group.title}</div>
                <div className="row-sub">{group.desc}</div>
              </div>
              <div className="guide-example-pills">
                {group.examples.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    className="guide-example-pill tabular"
                    title="点击复制示例"
                    aria-label={`复制示例：${ex}`}
                    onClick={() => {
                      void invoke("copy_to_clipboard", { text: ex })
                        .then(() =>
                          onShowToast(
                            `已复制示例「${ex}」，可在主搜索框粘贴试试`,
                            "ok"
                          )
                        )
                        .catch(() => onShowToast("复制示例失败", "warn"));
                    }}
                  >
                    {ex}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <div className="guide-tip-foot">
            在主搜索框输入「换算」「汇率」「单位」「色值」「进制」可随时查看并一键填入示例
          </div>
        </div>

        <div className="group-label">
          <span>实时汇率</span>
        </div>
        <div className={`group-card ${!moduleEnabled ? "dimmed" : ""}`}>
          {enableLiveFxField && renderSchemaField(enableLiveFxField)}

          <div className="card-row">
            <div className="row-lead">
              <div className="row-text">
                <div className="row-title">数据来源与状态</div>
                <div className="row-sub">
                  {fxRates
                    ? `更新于 ${formatFxTime(fxRates.updatedAt)}`
                    : "当前使用离线参考汇率"}
                </div>
              </div>
            </div>
            <button
              type="button"
              className="ctrl-btn"
              disabled={busyAction === "refresh_fx"}
              onClick={() => void handleRefreshFxClick()}
            >
              {busyAction === "refresh_fx" ? "刷新中…" : "立即刷新"}
            </button>
          </div>
        </div>

        <div className="group-label">
          <span>偏好设置</span>
        </div>
        <div className={`group-card ${!moduleEnabled ? "dimmed" : ""}`}>
          {prefFields.map(renderSchemaField)}
        </div>

        <div className="group-label">
          <span>口语连接词 ({connectors.length})</span>
          {connectorsModified && (
            <button
              type="button"
              className="group-label-link"
              onClick={() =>
                void onUpdateModuleConfig("mod-quick-tools", {
                  connectors: [...DEFAULT_COLLOQUIAL_CONNECTORS],
                })
              }
            >
              恢复默认
            </button>
          )}
        </div>
        <div className={`group-card ${!moduleEnabled ? "dimmed" : ""}`}>
          <div className="card-row-stack">
            <div className="row-sub">
              输入「100公斤换多少克」「35毫升可以换多少克」等口语换算时识别的连接词；点击词条右侧 × 可删除，也可自行补充
            </div>
            {connectors.length > 0 ? (
              <div className="connector-pills">
                {connectors.map((word) => (
                  <span key={word} className="connector-pill">
                    <span>{word}</span>
                    <button
                      type="button"
                      className="connector-pill-rm"
                      aria-label={`移除连接词 ${word}`}
                      onClick={() => handleRemoveConnector(word)}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            ) : (
              <div className="row-sub">
                已清空全部口语连接词，仅保留空格、=、→、to、in 等基础分隔符
              </div>
            )}
            <div className="path-add-row">
              <input
                type="text"
                className="ctrl-text"
                value={connectorInput}
                placeholder="输入新的连接词，例如：值多少、大约多少…"
                onChange={(e) => setConnectorInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddConnector();
                  }
                }}
              />
              <button
                type="button"
                className="ctrl-btn"
                onClick={handleAddConnector}
              >
                添加
              </button>
            </div>
          </div>
        </div>
      </>
    );
  };

  // Run module unified layout (Commands -> Presets -> Preferences, matching Rule H)
  const renderRunPageBody = () => {
    return (
      <>
        <div className="group-label">
          <span>命令</span>
          <span style={{ fontWeight: 400, color: "var(--text-3)" }}>
            行内点击编辑别名或录制快捷键
          </span>
        </div>
        <div className={`group-card ${!moduleEnabled ? "dimmed" : ""}`}>
          {mod.manifest.commands.map(renderCommandRow)}
        </div>

        <div className="group-label">
          <span>常用命令预设</span>
          {missingDefaultPresets.length > 0 ? (
            <button
              type="button"
              className="group-label-link"
              onClick={() => void handleRestoreDefaultPresets()}
            >
              恢复默认 ({missingDefaultPresets.length})
            </button>
          ) : (
            <span style={{ fontWeight: 400, color: "var(--text-3)" }}>
              {runPresets.length} 个预设
            </span>
          )}
        </div>
        <div className={`group-card ${!moduleEnabled ? "dimmed" : ""}`}>
          {runPresets.length === 0 ? (
            <div
              className="card-row"
              style={{
                justifyContent: "center",
                color: "var(--text-3)",
                fontSize: "12px",
                padding: "18px 14px",
              }}
            >
              暂无常用命令预设 · 点击下方新建高频 Shell 命令
            </div>
          ) : (
            runPresets.map((preset) => {
              const cmdEntry = settings.commands[preset.id];
              const cmdEnabled = cmdEntry?.enabled ?? true;
              const alias = cmdEntry?.alias ?? "";
              const hotkey = cmdEntry?.hotkey ?? "";
              const status = getCommandStatus(
                settings,
                modId,
                preset.id,
                conflictIds
              );
              const chips: Array<{ label: string; kind?: "src" }> = [
                {
                  label: RUN_SHELL_LABEL[preset.shell] ?? preset.shell,
                  kind: "src",
                },
              ];
              if (preset.mode && preset.mode !== "output") {
                chips.push({
                  label: RUN_MODE_LABEL[preset.mode] ?? preset.mode,
                  kind: "src",
                });
              }

              return (
                <CommandSettingRow
                  key={preset.id}
                  commandId={preset.id}
                  iconKey="cmd-run"
                  title={preset.title}
                  subtitle={preset.command}
                  chips={chips}
                  enabled={cmdEnabled}
                  status={status}
                  showAlias
                  alias={alias}
                  onCommitAlias={(nextAlias) =>
                    void onUpsertDynamicCommand(
                      preset.id,
                      cmdEnabled,
                      nextAlias,
                      hotkey,
                      "global"
                    )
                  }
                  hotkeyScope="global"
                  hotkey={hotkey}
                  isRecording={recordingTarget === preset.id}
                  onStartRecord={onStartRecord}
                  onCancelRecord={onCancelRecord}
                  onCommitHotkey={(accel) =>
                    onUpsertDynamicCommand(
                      preset.id,
                      cmdEnabled,
                      alias,
                      accel,
                      "global"
                    )
                  }
                  onDelete={() => void handleDeleteRunPreset(preset)}
                  onToggleEnabled={() =>
                    void onUpsertDynamicCommand(
                      preset.id,
                      !cmdEnabled,
                      alias,
                      hotkey,
                      "global"
                    )
                  }
                />
              );
            })
          )}

          {!showAddPreset ? (
            <div className="inline-add-row">
              <button
                type="button"
                className="inline-add-btn"
                onClick={() => setShowAddPreset(true)}
              >
                + 新建常用命令预设
              </button>
            </div>
          ) : (
            <div className="inline-add-form">
              <div className="inline-form-grid-run">
                <input
                  type="text"
                  className="ctrl-text"
                  value={presetTitle}
                  placeholder="名称（如 刷新 DNS）"
                  onChange={(e) => setPresetTitle(e.target.value)}
                />
                <input
                  type="text"
                  className="ctrl-text"
                  value={presetCmd}
                  placeholder="命令（如 ipconfig /flushdns）"
                  onChange={(e) => setPresetCmd(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleAddRunPreset();
                    }
                  }}
                />
                <KiteSelect
                  size="sm"
                  value={presetShell}
                  ariaLabel="命令执行环境"
                  style={{ width: "100%" }}
                  options={RUN_SHELL_OPTIONS}
                  onChange={(val) =>
                    setPresetShell(val as "powershell" | "cmd" | "wt")
                  }
                />
                <KiteSelect
                  size="sm"
                  value={presetMode}
                  ariaLabel="命令运行方式"
                  style={{ width: "100%" }}
                  options={RUN_MODE_OPTIONS}
                  onChange={(val) =>
                    setPresetMode(val as "output" | "terminal" | "admin")
                  }
                />
              </div>
              <div className="inline-form-actions">
                <button
                  type="button"
                  className="ctrl-btn"
                  onClick={() => {
                    setShowAddPreset(false);
                    setPresetTitle("");
                    setPresetCmd("");
                  }}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => void handleAddRunPreset()}
                >
                  保存
                </button>
              </div>
            </div>
          )}
        </div>

        {mod.manifest.settingsSchema.length > 0 && (
          <>
            <div className="group-label">
              <span>偏好设置</span>
            </div>
            <div className={`group-card ${!moduleEnabled ? "dimmed" : ""}`}>
              {mod.manifest.settingsSchema.map(renderSchemaField)}
            </div>
          </>
        )}
      </>
    );
  };

  const renderWindowsSettingsCard = () => {
    const qLower = winsetQuery.trim().toLowerCase();
    const filteredPages = WINDOWS_SETTING_PAGES.filter((page) => {
      if (winsetCategory === "featured" && !page.featured) return false;
      if (
        winsetCategory !== "all" &&
        winsetCategory !== "featured" &&
        page.category !== winsetCategory
      ) {
        return false;
      }
      if (!qLower) return true;
      const cmdId = winsetCommandId(page.id);
      const alias = (settings.commands[cmdId]?.alias ?? "").toLowerCase();
      return (
        page.title.toLowerCase().includes(qLower) ||
        page.subtitle.toLowerCase().includes(qLower) ||
        page.keywords.some((kw) => kw.toLowerCase().includes(qLower)) ||
        (alias && alias.includes(qLower))
      );
    });

    return (
      <>
        <div className="group-label">
          <span>
            Windows 系统设置 ({filteredPages.length} / {WINDOWS_SETTING_PAGES.length})
          </span>
          <span style={{ fontWeight: 400, color: "var(--text-3)" }}>
            逐项开关、自定义别名或录制全局快捷键
          </span>
        </div>
        <div className={`group-card ${!moduleEnabled ? "dimmed" : ""}`}>
          <div className="winset-filter-bar">
            <div className="set-search-box">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="M20 20l-3.5-3.5" />
              </svg>
              <input
                type="text"
                value={winsetQuery}
                onChange={(e) => setWinsetQuery(e.target.value)}
                placeholder="搜索系统设置名称、英文、拼音或别名…"
              />
              {winsetQuery && (
                <button
                  type="button"
                  className="search-clear-btn"
                  onClick={() => setWinsetQuery("")}
                  aria-label="清空系统设置搜索"
                >
                  ×
                </button>
              )}
            </div>
            <div className="winset-cat-pills" role="tablist" aria-label="系统设置分类筛选">
              {WINDOWS_SETTING_CATEGORIES.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={winsetCategory === cat.id}
                  className={`fpill ${winsetCategory === cat.id ? "active" : ""}`}
                  onClick={() => setWinsetCategory(cat.id)}
                >
                  {cat.label}
                </button>
              ))}
            </div>
          </div>

          {filteredPages.length === 0 ? (
            <div
              className="card-row"
              style={{
                justifyContent: "center",
                color: "var(--text-3)",
                fontSize: "12.5px",
                padding: "20px",
              }}
            >
              当前筛选下暂无系统设置项
            </div>
          ) : (
            filteredPages.map((page) => {
              const cmdId = winsetCommandId(page.id);
              const cmdEntry = settings.commands[cmdId];
              const cmdEnabled = cmdEntry?.enabled ?? true;
              const alias = cmdEntry?.alias ?? "";
              const hotkey = cmdEntry?.hotkey ?? "";
              const status = getCommandStatus(
                settings,
                modId,
                cmdId,
                conflictIds
              );
              return (
                <CommandSettingRow
                  key={cmdId}
                  commandId={cmdId}
                  iconKey={
                    page.isBluetoothPage
                      ? "cmd-bluetooth"
                      : "mod-windows-settings"
                  }
                  title={page.title}
                  subtitle={page.subtitle}
                  enabled={cmdEnabled}
                  status={status}
                  showAlias
                  alias={alias}
                  onCommitAlias={(nextAlias) =>
                    void onUpsertDynamicCommand(
                      cmdId,
                      cmdEnabled,
                      nextAlias,
                      hotkey,
                      "global"
                    )
                  }
                  hotkeyScope="global"
                  hotkey={hotkey}
                  isRecording={recordingTarget === cmdId}
                  onStartRecord={onStartRecord}
                  onCancelRecord={onCancelRecord}
                  onCommitHotkey={(accel) =>
                    onUpsertDynamicCommand(
                      cmdId,
                      cmdEnabled,
                      alias,
                      accel,
                      "global"
                    )
                  }
                  onToggleEnabled={() =>
                    void onUpsertDynamicCommand(
                      cmdId,
                      !cmdEnabled,
                      alias,
                      hotkey,
                      "global"
                    )
                  }
                />
              );
            })
          )}
        </div>
      </>
    );
  };

  const renderBluetoothDevicesCard = () => {
    const defaultMac = normalizeMacCompact(
      typeof config.defaultDeviceAddress === "string"
        ? config.defaultDeviceAddress
        : ""
    );

    const handleRefreshBt = async () => {
      if (busyAction === "refresh_bt") return;
      setBusyAction("refresh_bt");
      try {
        const list = await onRefreshBluetooth();
        onShowToast(`已刷新蓝牙设备列表（共 ${list.length} 台已配对设备）`, "ok");
      } finally {
        setBusyAction(null);
      }
    };

    return (
      <>
        <div className="group-label">
          <span>已配对设备 ({bluetoothDevices.length})</span>
          <button
            type="button"
            className="group-label-link"
            disabled={busyAction === "refresh_bt"}
            onClick={() => void handleRefreshBt()}
          >
            {busyAction === "refresh_bt" ? "刷新中…" : "刷新设备"}
          </button>
        </div>
        <div className={`group-card ${!moduleEnabled ? "dimmed" : ""}`}>
          {bluetoothDevices.length === 0 ? (
            <div
              className="card-row"
              style={{
                justifyContent: "center",
                color: "var(--text-3)",
                fontSize: "12.5px",
                padding: "20px",
              }}
            >
              暂未检测到已配对的蓝牙设备，可点击右上角「刷新设备」重新读取
            </div>
          ) : (
            bluetoothDevices.map((dev) => {
              const cmdId = btDeviceCommandId(dev.address);
              const cmdEntry = settings.commands[cmdId];
              const cmdEnabled = cmdEntry?.enabled ?? true;
              const alias = cmdEntry?.alias ?? "";
              const hotkey = cmdEntry?.hotkey ?? "";
              const status = getCommandStatus(
                settings,
                modId,
                cmdId,
                conflictIds
              );
              const isDefault =
                Boolean(defaultMac) &&
                normalizeMacCompact(dev.address) === defaultMac;
              const chips: Array<{
                label: string;
                kind?: "src" | "confirm" | "conflict";
              }> = [];
              if (isDefault) chips.push({ label: "默认", kind: "src" });
              chips.push({
                label: dev.connected ? "已连接" : "未连接",
                kind: "src",
              });
              const subParts = [dev.address];
              if (
                typeof dev.battery === "number" &&
                dev.battery >= 0 &&
                dev.battery <= 100
              ) {
                subParts.push(`电量 ${dev.battery}%`);
              }

              return (
                <CommandSettingRow
                  key={cmdId}
                  commandId={cmdId}
                  iconKey={
                    dev.category === "headset" || dev.category === "audio"
                      ? "cmd-headset"
                      : "cmd-bluetooth"
                  }
                  title={dev.name}
                  subtitle={subParts.join(" · ")}
                  chips={chips}
                  enabled={cmdEnabled}
                  status={status}
                  showAlias
                  alias={alias}
                  onCommitAlias={(nextAlias) =>
                    void onUpsertDynamicCommand(
                      cmdId,
                      cmdEnabled,
                      nextAlias,
                      hotkey,
                      "global"
                    )
                  }
                  hotkeyScope="global"
                  hotkey={hotkey}
                  isRecording={recordingTarget === cmdId}
                  onStartRecord={onStartRecord}
                  onCancelRecord={onCancelRecord}
                  onCommitHotkey={(accel) =>
                    onUpsertDynamicCommand(
                      cmdId,
                      cmdEnabled,
                      alias,
                      accel,
                      "global"
                    )
                  }
                  onToggleEnabled={() =>
                    void onUpsertDynamicCommand(
                      cmdId,
                      !cmdEnabled,
                      alias,
                      hotkey,
                      "global"
                    )
                  }
                />
              );
            })
          )}
        </div>
      </>
    );
  };

  const renderStandardBody = () => {
    const schemaFields =
      modId === "mod-script-commands"
        ? mod.manifest.settingsSchema.filter(
            (f) => f.actionId !== "rescan_scripts"
          )
        : mod.manifest.settingsSchema;

    const hasPreferences =
      modId === "mod-web-search" ||
      modId === "mod-bluetooth" ||
      modId === "bridge-arke" ||
      modId === "mod-calculator" ||
      modId === "mod-private-vault" ||
      modId === "mod-clash-rules" ||
      schemaFields.length > 0;

    return (
      <>
        <div className="group-label">
          <span>
            {modId === "mod-script-commands"
              ? `已扫描脚本 (${scripts.length})`
              : "命令"}
          </span>
          {modId === "mod-web-search" && missingDefaultEngines.length > 0 ? (
            <button
              type="button"
              className="group-label-link"
              onClick={() => void handleRestoreDefaultEngines()}
            >
              恢复默认引擎 ({missingDefaultEngines.length})
            </button>
          ) : modId === "mod-app-launcher" &&
            missingDefaultShortcuts.length > 0 ? (
            <button
              type="button"
              className="group-label-link"
              onClick={() => void handleRestoreDefaultShortcuts()}
            >
              恢复默认 ({missingDefaultShortcuts.length})
            </button>
          ) : modId === "mod-calculator" ? (
            <span style={{ fontWeight: 400, color: "var(--text-3)" }}>
              点击槽位录制窗内快捷键
            </span>
          ) : modId !== "mod-script-commands" ? (
            <span style={{ fontWeight: 400, color: "var(--text-3)" }}>
              行内点击编辑别名或录制快捷键
            </span>
          ) : null}
        </div>

        {modId === "mod-web-search" ? (
          renderWebSearchCommandsCard()
        ) : modId === "mod-app-launcher" ? (
          renderAppLauncherCommandsCard()
        ) : modId === "mod-script-commands" ? (
          renderScriptsCard()
        ) : (
          <div className={`group-card ${!moduleEnabled ? "dimmed" : ""}`}>
            {mod.manifest.commands.map(renderCommandRow)}
          </div>
        )}

        {modId === "mod-system-actions" && renderWindowsSettingsCard()}
        {modId === "mod-bluetooth" && renderBluetoothDevicesCard()}

        {hasPreferences && (
          <>
            <div className="group-label">
              <span>偏好设置</span>
            </div>

            {modId === "mod-web-search" ? (
              renderWebSearchPreferencesCard()
            ) : (
              <div className={`group-card ${!moduleEnabled ? "dimmed" : ""}`}>
            {modId === "mod-bluetooth" && (
              <div className="card-row">
                <div className="row-lead">
                  <div className="row-text">
                    <div className="row-title">默认操作设备</div>
                    <div className="row-sub">
                      选择后每次输入 bt 该设备会始终排在第 1 位，方便直接回车连接或断开
                    </div>
                  </div>
                </div>
                <KiteSelect
                  size="sm"
                  value={normalizeMacCompact(
                    typeof config.defaultDeviceAddress === "string"
                      ? config.defaultDeviceAddress
                      : ""
                  )}
                  ariaLabel="默认操作设备"
                  style={{ minWidth: 208 }}
                  options={[
                    { value: "", label: "不指定（自动排序）" },
                    ...bluetoothDevices.map((dev) => ({
                      value: normalizeMacCompact(dev.address),
                      label: dev.connected ? `${dev.name}（已连接）` : dev.name,
                    })),
                  ]}
                  onChange={(val) =>
                    void onUpdateModuleConfig("mod-bluetooth", {
                      defaultDeviceAddress: val,
                    })
                  }
                />
              </div>
            )}
            {modId === "bridge-arke" && (
              <div className="card-row">
                <div className="row-lead">
                  <div className="row-text">
                    <div className="row-title">
                      {FILE_SEARCH_ENGINE_FIELD.label}
                    </div>
                    <div className="row-sub">
                      {FILE_SEARCH_ENGINE_FIELD.description}
                    </div>
                  </div>
                </div>
                <KiteSelect
                  size="sm"
                  value={
                    settings.modules["bridge-tools3000"]?.config
                      ?.fileSearchEngine === "arke"
                      ? "arke"
                      : "tools3000"
                  }
                  ariaLabel={FILE_SEARCH_ENGINE_FIELD.label}
                  style={{ minWidth: 196 }}
                  options={(FILE_SEARCH_ENGINE_FIELD.options ?? []).map(
                    (opt) => ({
                      value: String(opt.value),
                      label: opt.label,
                    })
                  )}
                  onChange={(val) =>
                    void onUpdateModuleConfig("bridge-tools3000", {
                      fileSearchEngine: val,
                    })
                  }
                />
              </div>
            )}
            {schemaFields.map(renderSchemaField)}

            {modId === "mod-calculator" && (
              <div className="card-row">
                <div className="row-lead">
                  <div className="row-text">
                    <div className="row-title">计算历史记录</div>
                    <div className="row-sub">
                      清除本地存储的最近计算算式与结果缓存
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="ctrl-btn danger"
                  onClick={handleClearCalcHistory}
                >
                  清空计算历史
                </button>
              </div>
            )}

            {modId === "mod-private-vault" && (
              <div className="card-row">
                <div className="row-lead">
                  <div className="row-text">
                    <div className="row-title">运行日志</div>
                    <div className="row-sub">
                      查看保险库的解锁、锁定与备份操作记录
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="ctrl-btn"
                  onClick={() =>
                    void invoke("vault_open_logs_dir").catch((e) =>
                      onShowToast(`打开日志目录失败：${String(e)}`, "warn")
                    )
                  }
                >
                  打开日志目录
                </button>
              </div>
            )}

            {modId === "mod-clash-rules" && (
              <>
                <div className="card-row">
                  <div className="row-lead">
                    <div className="row-text">
                      <div className="row-title">分流扩展脚本</div>
                      <div className="row-sub">
                        {clashState?.overrideExists && clashState?.overrideHasAnchors
                          ? `已就绪（${clashState.rules.length} 条自定义规则），可查看功能说明或重新配置`
                          : "尚未初始化兼容的分流脚本，点击右侧按钮按需勾选功能并一键生成"}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="ctrl-btn"
                    onClick={() => setShowClashScriptSetup((v) => !v)}
                  >
                    {showClashScriptSetup
                      ? "收起"
                      : clashState?.overrideExists && clashState?.overrideHasAnchors
                      ? "重新配置"
                      : "一键初始化"}
                  </button>
                </div>

                {showClashScriptSetup && (
                  <div className="card-row-stack">
                    <ClashOverrideSetupPanel
                      clashState={clashState}
                      compact
                      onInitialized={(res: ClashInitOverrideResult) => {
                        setClashState(res.state);
                        setShowClashScriptSetup(false);
                        onShowToast(
                          res.needsRestart
                            ? "脚本已生成（请在 Clash 客户端重启生效）"
                            : "分流扩展脚本已就绪",
                          res.needsRestart ? "warn" : "ok"
                        );
                      }}
                      onError={(msg) => onShowToast(msg, "warn")}
                      onCancel={() => setShowClashScriptSetup(false)}
                    />
                  </div>
                )}

                <div className="card-row">
                  <div className="row-lead">
                    <div className="row-text">
                      <div className="row-title">代理生效控制</div>
                      <div className="row-sub">
                        手动刷新分流规则或重启代理让新配置生效
                      </div>
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: "8px" }}>
                    <button
                      type="button"
                      className="ctrl-btn"
                      disabled={busyAction !== null}
                      onClick={() => void handleClashCoreAction("reload")}
                    >
                      {busyAction === "clash_reload" ? "刷新中…" : "刷新规则"}
                    </button>
                    <button
                      type="button"
                      className="ctrl-btn"
                      disabled={busyAction !== null}
                      onClick={() => void handleClashCoreAction("restart")}
                    >
                      {busyAction === "clash_restart" ? "重启中…" : "重启代理"}
                    </button>
                  </div>
                </div>
              </>
            )}
              </div>
            )}
          </>
        )}
      </>
    );
  };

  return (
    <div>
      <div className="mod-hero">
        <ModuleIcon
          iconKey={modId}
          dataUrl={getBridgeIconUrl(modId, bridgesStatus)}
          size="lg"
          tile
          className="module-icon-tile"
        />
        <h2>{mod.manifest.name}</h2>
        <p>{mod.manifest.description}</p>
        {mod.manifest.group === "bridge" && (
          <div className="bridge-hero-actions">
            {bridgeStatus && (
              <KiteTooltip text={bridgeStatus.path || bridgeStatus.detail}>
                <span
                  className={`bridge-pill ${bridgeStatus.found ? "" : "missing"}`}
                >
                  {bridgeStatus.found
                    ? "已连接"
                    : "未安装，可在下方手动指定路径"}
                </span>
              </KiteTooltip>
            )}
            <button
              type="button"
              className="ctrl-btn"
              disabled={busyAction === "test_bridge"}
              onClick={() => void handleTestBridge()}
            >
              {busyAction === "test_bridge" ? "测试中…" : "测试连接"}
            </button>
            {activeBridgeGuide && (
              <button
                type="button"
                className="ctrl-btn"
                onClick={() => setShowBridgeGuide(true)}
              >
                使用说明
              </button>
            )}
          </div>
        )}
      </div>

      {showBridgeGuide && activeBridgeGuide && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bridge-guide-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setShowBridgeGuide(false);
            }
          }}
        >
          <div className="modal-box bridge-guide-modal">
            <div className="bridge-guide-head">
              <div className="bridge-guide-head-lead">
                <ModuleIcon
                  iconKey={modId}
                  dataUrl={getBridgeIconUrl(modId, bridgesStatus)}
                  size="sm"
                  tile
                />
                <h3 id="bridge-guide-title">{mod.manifest.name} 使用说明</h3>
              </div>
              <button
                type="button"
                className="bridge-guide-close"
                aria-label="关闭使用说明"
                onClick={() => setShowBridgeGuide(false)}
              >
                ×
              </button>
            </div>

            <OverlayScrollbar className="bridge-guide-scroll">
              <div className="bridge-guide-body">
                <p className="bridge-guide-summary">{activeBridgeGuide.summary}</p>

                <div className="bridge-guide-section">
                  <div className="bridge-guide-sec-title">可用命令</div>
                  <div className="bridge-guide-list">
                    {activeBridgeGuide.commands.map((cmd) => (
                      <div key={cmd.trigger} className="bridge-guide-item">
                        <div className="bridge-guide-item-head">
                          <code className="bridge-guide-cmd">{cmd.trigger}</code>
                          <span className="bridge-guide-item-title">{cmd.title}</span>
                        </div>
                        <div className="bridge-guide-item-desc">{cmd.detail}</div>
                      </div>
                    ))}
                  </div>
                </div>

                {activeBridgeGuide.integrations.length > 0 && (
                  <div className="bridge-guide-section">
                    <div className="bridge-guide-sec-title">与其他功能的联动</div>
                    <div className="bridge-guide-list">
                      {activeBridgeGuide.integrations.map((it) => (
                        <div key={it.area} className="bridge-guide-item">
                          <div className="bridge-guide-item-title">{it.area}</div>
                          <div className="bridge-guide-item-desc">{it.detail}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {activeBridgeGuide.tips.length > 0 && (
                  <div className="bridge-guide-section">
                    <div className="bridge-guide-sec-title">使用提示</div>
                    <ul className="bridge-guide-tips">
                      {activeBridgeGuide.tips.map((tip, i) => (
                        <li key={i}>{tip}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </OverlayScrollbar>

            <div className="modal-actions bridge-guide-foot">
              <button
                type="button"
                className="btn-primary"
                onClick={() => setShowBridgeGuide(false)}
              >
                我知道了
              </button>
            </div>
          </div>
        </div>
      )}

      {!moduleEnabled && (
        <div className="paused-banner">
          <span>
            此功能已关闭，不会出现在搜索结果中，快捷键也已释放
          </span>
          <button
            type="button"
            onClick={() => void onToggleModule(modId, true)}
          >
            重新启用
          </button>
        </div>
      )}

      {modId === "mod-quick-tools"
        ? renderQuickToolsPageBody()
        : modId === "mod-run"
        ? renderRunPageBody()
        : renderStandardBody()}
    </div>
  );
};
