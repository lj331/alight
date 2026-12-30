import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { buildAppIndex } from "../../core/search";
import { applyDocumentTheme, subscribeSystemTheme } from "../../core/theme";
import {
  DEFAULT_SETTINGS,
  deleteDynamicCommand,
  getCommandStatus,
  getFxRates,
  getHotkeyConflicts,
  getSettings,
  pauseGlobalHotkeys,
  refreshFxRates,
  setCommandHotkey,
  setLaunchAtStartup,
  setToggleHotkey,
  showHud,
  subscribeFxRatesUpdated,
  subscribeSettingsUpdated,
  toggleModule,
  updateCommandState,
  updateCoreAppearance,
  updateCoreBackup,
  updateCoreGeneral,
  updateModuleConfig,
  upsertDynamicCommand,
} from "../../core/settingsStore";
import type {
  AppSettings,
  BridgesStatus,
  CommandScope,
  CoreAppearanceSettings,
  CoreBackupSettings,
  CoreGeneralSettings,
  FxRatesPayload,
  HotkeyMutationResult,
  LauncherModule,
  ScriptCommandEntry,
} from "../../core/types";
import type { AppEntry, IndexedApp } from "../../types/command";
import { formatAcceleratorDisplay } from "../../core/keyboard";
import {
  btDeviceCommandId,
  type BluetoothDeviceEntry,
} from "../../modules/bluetooth";
import {
  WINDOWS_SETTING_PAGES,
  winsetCommandId,
} from "../../modules/windows-settings/pages";
import { ALL_MODULES } from "../../modules";
import { ModuleIcon } from "../ModuleIcon";
import { OverlayScrollbar } from "../OverlayScrollbar";
import { ConfirmModal } from "./ConfirmModal";
import { CoreAppearancePage } from "./CoreAppearancePage";
import { CoreBackupPage } from "./CoreBackupPage";
import { CoreDashboardPage } from "./CoreDashboardPage";
import { CoreGeneralPage } from "./CoreGeneralPage";
import { DiagnosticsPage } from "./DiagnosticsPage";
import { HotkeysOverviewPage } from "./HotkeysOverviewPage";
import { ModuleDetailPage } from "./ModuleDetailPage";
import { WelcomeOnboardingPage } from "./WelcomeOnboardingPage";
import {
  getBridgeIconUrl,
  getConfiguredEngines,
  getConfiguredPresets,
  getConfiguredShortcuts,
} from "./settingsUtils";
import type {
  ConfirmState,
  CorePageId,
  SettingsPageId,
  ToastState,
} from "./types";

interface CoreNavDef {
  id: CorePageId;
  name: string;
  iconKey: string;
  keywords: string[];
}

const CORE_PAGES: CoreNavDef[] = [
  {
    id: "core:general",
    name: "常规",
    iconKey: "core-general",
    keywords: ["常规", "启动", "开机", "热键", "呼出", "失焦", "多屏", "清空", "白名单", "general"],
  },
  {
    id: "core:dashboard",
    name: "启动面板",
    iconKey: "core-dashboard",
    keywords: ["启动面板", "启动界面", "快捷管理", "空搜索框", "高频速览", "置顶", "常用应用", "clash", "保险库", "tailremote", "小米互联", "dashboard"],
  },
  {
    id: "core:appearance",
    name: "外观",
    iconKey: "core-appearance",
    keywords: ["外观", "材质", "acrylic", "mica", "透明", "毛玻璃", "强调色", "内存", "appearance"],
  },
  {
    id: "core:hotkeys",
    name: "快捷键",
    iconKey: "core-hotkeys",
    keywords: ["快捷键", "热键", "冲突", "绑定", "hotkeys"],
  },
  {
    id: "core:backup",
    name: "备份与迁移",
    iconKey: "core-backup",
    keywords: ["备份", "恢复", "还原", "迁移", "快照", "onedrive", "alightpack", "backup"],
  },
  {
    id: "core:diagnostics",
    name: "诊断与关于",
    iconKey: "core-diagnostics",
    keywords: ["诊断", "关于", "更新日志", "changelog", "日志", "配置", "内存", "待机", "省电", "回收", "释放", "版本", "桥接", "汇率", "diagnostics"],
  },
];

function isValidPageId(tab: string | null | undefined): tab is SettingsPageId {
  if (!tab) return false;
  if (tab === "core:welcome") return true;
  if (CORE_PAGES.some((c) => c.id === tab)) return true;
  return ALL_MODULES.some((m) => m.manifest.id === tab);
}

function getInitialTabFromUrl(): SettingsPageId {
  try {
    const params = new URLSearchParams(window.location.search);
    const tab = params.get("tab")?.trim();
    if (isValidPageId(tab)) {
      return tab;
    }
  } catch {
    // ignore URL parsing errors
  }
  return "core:general";
}

function isHotkeyMutationResult(raw: unknown): raw is HotkeyMutationResult {
  return typeof raw === "object" && raw !== null && "ok" in raw;
}

function isAppSettings(raw: unknown): raw is AppSettings {
  return (
    typeof raw === "object" &&
    raw !== null &&
    "core" in raw &&
    "modules" in raw &&
    "commands" in raw
  );
}

export const SettingsApp: React.FC = () => {
  const initialTab = useMemo(() => getInitialTabFromUrl(), []);

  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [conflictIds, setConflictIds] = useState<string[]>([]);
  const [bridgesStatus, setBridgesStatus] = useState<BridgesStatus | null>(null);
  const [scripts, setScripts] = useState<ScriptCommandEntry[]>([]);
  const [apps, setApps] = useState<IndexedApp[]>([]);
  const [bluetoothDevices, setBluetoothDevices] = useState<BluetoothDeviceEntry[]>([]);
  const [fxRates, setFxRates] = useState<FxRatesPayload | null>(null);
  const [ready, setReady] = useState(false);

  const [history, setHistory] = useState<SettingsPageId[]>([initialTab]);
  const [histIdx, setHistIdx] = useState(0);
  const activePage = history[histIdx] ?? "core:general";

  const [sidebarQuery, setSidebarQuery] = useState("");
  const [recordingTarget, setRecordingTarget] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [saveHint, setSaveHint] = useState<{ id: number; text: string } | null>(
    null
  );
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);

  const settingsRef = useRef<AppSettings>(DEFAULT_SETTINGS);
  settingsRef.current = settings;
  const shownOnceRef = useRef(false);
  const appsLoadedRef = useRef(false);
  const btLoadedRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);
  const saveHintTimerRef = useRef<number | null>(null);
  const saveHintDebounceRef = useRef<number | null>(null);
  const mainBodyViewportRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (mainBodyViewportRef.current) {
      mainBodyViewportRef.current.scrollTop = 0;
    }
  }, [activePage]);

  const showSavedHint = useCallback((text = "已保存", debounceMs = 0) => {
    const trigger = () => {
      if (saveHintTimerRef.current !== null) {
        window.clearTimeout(saveHintTimerRef.current);
      }
      setSaveHint({ id: Date.now(), text });
      saveHintTimerRef.current = window.setTimeout(() => {
        setSaveHint(null);
      }, 1750);
    };
    if (saveHintDebounceRef.current !== null) {
      window.clearTimeout(saveHintDebounceRef.current);
      saveHintDebounceRef.current = null;
    }
    if (debounceMs > 0) {
      saveHintDebounceRef.current = window.setTimeout(trigger, debounceMs);
    } else {
      trigger();
    }
  }, []);

  const showToast = useCallback(
    (text: string, kind: "ok" | "warn" | "info" = "info") => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      setSaveHint(null);
      setToast({ id: Date.now(), text, kind });
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
      }, 2800);
    },
    []
  );

  const navStateRef = useRef({ history: [initialTab] as SettingsPageId[], idx: 0 });
  navStateRef.current = { history, idx: histIdx };

  const flushActiveInputBlur = useCallback((): void => {
    const activeEl = document.activeElement;
    if (
      activeEl instanceof HTMLInputElement ||
      activeEl instanceof HTMLTextAreaElement
    ) {
      activeEl.blur();
    }
  }, []);

  const goToPage = useCallback((pageId: SettingsPageId) => {
    flushActiveInputBlur();
    setRecordingTarget(null);
    const { history: curHist, idx: curIdx } = navStateRef.current;
    if (curHist[curIdx] === pageId) return;
    const nextHist = [...curHist.slice(0, curIdx + 1), pageId];
    const nextIdx = nextHist.length - 1;
    navStateRef.current = { history: nextHist, idx: nextIdx };
    setHistory(nextHist);
    setHistIdx(nextIdx);
  }, [flushActiveInputBlur]);

  const goBack = useCallback(() => {
    flushActiveInputBlur();
    setRecordingTarget(null);
    const { idx } = navStateRef.current;
    if (idx > 0) {
      setHistIdx(idx - 1);
    }
  }, [flushActiveInputBlur]);

  const goForward = useCallback(() => {
    flushActiveInputBlur();
    setRecordingTarget(null);
    const { history: curHist, idx } = navStateRef.current;
    if (idx < curHist.length - 1) {
      setHistIdx(idx + 1);
    }
  }, [flushActiveInputBlur]);

  const handleCloseWindow = useCallback(async () => {
    flushActiveInputBlur();
    await Promise.resolve();
    void invoke("set_appearance_live_preview", { enabled: false }).catch(() => {});
    pauseGlobalHotkeys(false).catch(() => {});
    void invoke("close_settings_window").catch(() => {});
  }, [flushActiveInputBlur]);

  const refreshBridges = useCallback(async (): Promise<BridgesStatus | null> => {
    try {
      const status = await invoke<BridgesStatus>("detect_bridges_status");
      setBridgesStatus(status);
      return status;
    } catch {
      return null;
    }
  }, []);

  const refreshBluetoothDevices = useCallback(
    async (force = true): Promise<BluetoothDeviceEntry[]> => {
      try {
        const list = await invoke<BluetoothDeviceEntry[]>(
          "list_bluetooth_devices",
          { refresh: force }
        );
        const safeList = Array.isArray(list) ? list : [];
        setBluetoothDevices(safeList);
        btLoadedRef.current = true;
        return safeList;
      } catch {
        return [];
      }
    },
    []
  );

  const rescanScripts = useCallback(async (): Promise<ScriptCommandEntry[]> => {
    try {
      const list = await invoke<ScriptCommandEntry[]>("scan_script_commands");
      setScripts(Array.isArray(list) ? list : []);
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }, []);

  const applyMutationResponse = useCallback((raw: unknown) => {
    if (isHotkeyMutationResult(raw)) {
      if (raw.settings) {
        setSettings(raw.settings);
      }
      if (Array.isArray(raw.conflictIds)) {
        setConflictIds(raw.conflictIds);
      }
    } else if (isAppSettings(raw)) {
      setSettings(raw);
    }
  }, []);

  useEffect(() => {
    let active = true;

    const safetyTimer = window.setTimeout(() => {
      if (!shownOnceRef.current) {
        shownOnceRef.current = true;
        invoke("show_settings_window").catch(() => {});
      }
    }, 800);

    Promise.all([
      getSettings().catch(() => DEFAULT_SETTINGS),
      getHotkeyConflicts().catch(() => []),
      invoke<ScriptCommandEntry[]>("scan_script_commands").catch(() => []),
      invoke<BridgesStatus>("detect_bridges_status").catch(() => null),
      getFxRates().catch(() => null),
    ])
      .then(([loadedSettings, conflicts, scriptList, bridgeSt, loadedFx]) => {
        if (!active) return;
        setSettings(loadedSettings);
        setConflictIds(Array.isArray(conflicts) ? conflicts : []);
        setScripts(Array.isArray(scriptList) ? scriptList : []);
        if (bridgeSt) setBridgesStatus(bridgeSt);
        setFxRates(loadedFx ?? null);
        setReady(true);
      })
      .finally(() => {
        if (!active) return;
        setReady(true);
      });

    let unlistenUpdated: (() => void) | null = null;
    let unlistenNavigate: (() => void) | null = null;
    let unlistenAppsIndexed: (() => void) | null = null;
    let unlistenFxUpdated: (() => void) | null = null;

    subscribeSettingsUpdated((payload) => {
      if (!active || !payload) return;
      if (payload.settings) {
        setSettings(payload.settings);
      }
      if (Array.isArray(payload.conflictIds)) {
        setConflictIds(payload.conflictIds);
      }
    })
      .then((fn) => {
        if (active) unlistenUpdated = fn;
        else fn();
      })
      .catch(() => {});

    subscribeFxRatesUpdated((rates) => {
      if (!active || !rates) return;
      setFxRates(rates);
    })
      .then((fn) => {
        if (active) unlistenFxUpdated = fn;
        else fn();
      })
      .catch(() => {});

    listen("launcher://apps-indexed", () => {
      if (!active || !appsLoadedRef.current) return;
      invoke<AppEntry[]>("get_apps")
        .then((rawApps) => {
          if (!active) return;
          setApps(Array.isArray(rawApps) ? buildAppIndex(rawApps) : []);
        })
        .catch(() => {});
    })
      .then((fn) => {
        if (active) unlistenAppsIndexed = fn;
        else fn();
      })
      .catch(() => {});

    listen<{ tab?: string }>("launcher://settings-navigate", (event) => {
      if (!active) return;
      const tab = event.payload?.tab?.trim();
      if (isValidPageId(tab)) {
        goToPage(tab);
      }
    })
      .then((fn) => {
        if (active) unlistenNavigate = fn;
        else fn();
      })
      .catch(() => {});

    return () => {
      active = false;
      window.clearTimeout(safetyTimer);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (saveHintTimerRef.current !== null) {
        window.clearTimeout(saveHintTimerRef.current);
      }
      if (saveHintDebounceRef.current !== null) {
        window.clearTimeout(saveHintDebounceRef.current);
      }
      if (unlistenUpdated) unlistenUpdated();
      if (unlistenNavigate) unlistenNavigate();
      if (unlistenAppsIndexed) unlistenAppsIndexed();
      if (unlistenFxUpdated) unlistenFxUpdated();
      pauseGlobalHotkeys(false).catch(() => {});
    };
  }, [goToPage]);

  useEffect(() => {
    if (!ready || shownOnceRef.current) return;
    shownOnceRef.current = true;
    let raf1 = 0;
    let raf2 = 0;
    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        invoke("show_settings_window").catch(() => {});
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [ready]);

  // Lazy-load app list only when visiting pages that actually inspect installed apps
  useEffect(() => {
    if (
      (activePage !== "mod-app-launcher" && activePage !== "core:hotkeys") ||
      appsLoadedRef.current
    ) {
      return;
    }
    let cancelled = false;
    appsLoadedRef.current = true;
    invoke<AppEntry[]>("get_apps")
      .then((rawApps) => {
        if (cancelled) return;
        setApps(Array.isArray(rawApps) ? buildAppIndex(rawApps) : []);
      })
      .catch(() => {
        if (!cancelled) appsLoadedRef.current = false;
      });
    return () => {
      cancelled = true;
    };
  }, [activePage]);

  // Lazy-load paired Bluetooth devices only when visiting Bluetooth or Hotkeys pages
  useEffect(() => {
    if (
      (activePage !== "mod-bluetooth" && activePage !== "core:hotkeys") ||
      btLoadedRef.current
    ) {
      return;
    }
    void refreshBluetoothDevices(true);
  }, [activePage, refreshBluetoothDevices]);

  // Mutation handlers
  const handleUpdateGeneral = useCallback(
    async (patch: Partial<CoreGeneralSettings>) => {
      const nextGeneral: CoreGeneralSettings = {
        ...settingsRef.current.core.general,
        ...patch,
      };
      try {
        const updated = await updateCoreGeneral(nextGeneral);
        setSettings(updated);
        showSavedHint();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(`保存常规设置失败：${msg}`, "warn");
      }
    },
    [showSavedHint, showToast]
  );

  const handleToggleStartup = useCallback(
    async (enabled: boolean) => {
      try {
        const updated = await setLaunchAtStartup(enabled);
        setSettings(updated);
        showToast(
          enabled ? "已开启开机自动启动" : "已取消开机自动启动",
          "ok"
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(`设置开机自启失败：${msg}`, "warn");
      }
    },
    [showToast]
  );

  const handleUpdateAppearance = useCallback(
    async (patch: Partial<CoreAppearanceSettings>) => {
      const nextAppearance: CoreAppearanceSettings = {
        ...settingsRef.current.core.appearance,
        ...patch,
      };
      try {
        const updated = await updateCoreAppearance(nextAppearance);
        setSettings(updated);
        const isSliderPatch =
          "opacity" in patch ||
          "glassOpacity" in patch ||
          "cornerRadius" in patch;
        showSavedHint("已保存", isSliderPatch ? 280 : 0);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(`更新外观失败：${msg}`, "warn");
      }
    },
    [showSavedHint, showToast]
  );

  const handleUpdateBackup = useCallback(
    async (patch: Partial<CoreBackupSettings>): Promise<boolean> => {
      const nextBackup: CoreBackupSettings = {
        ...settingsRef.current.core.backup,
        ...patch,
      };
      try {
        const updated = await updateCoreBackup(nextBackup);
        setSettings(updated);
        showSavedHint();
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(`更新备份设置失败：${msg}`, "warn");
        return false;
      }
    },
    [showSavedHint, showToast]
  );

  const handleBackupRestored = useCallback(
    (nextSettings: AppSettings, nextConflicts: string[]) => {
      setSettings(nextSettings);
      setConflictIds(Array.isArray(nextConflicts) ? nextConflicts : []);
    },
    []
  );

  const handleCommitToggleHotkey = useCallback(
    async (accelerator: string): Promise<boolean> => {
      if (!accelerator.trim()) {
        showToast("全局呼出快捷键不能为空", "warn");
        return false;
      }
      try {
        const res = await setToggleHotkey(accelerator);
        applyMutationResponse(res);
        if (res.ok) {
          showToast(
            `全局呼出热键已生效：${formatAcceleratorDisplay(accelerator)}`,
            "ok"
          );
          return true;
        }
        showToast(
          res.message ?? "快捷键注册失败，已恢复原绑定",
          "warn"
        );
        return false;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(`设置快捷键失败：${msg}`, "warn");
        return false;
      }
    },
    [applyMutationResponse, showToast]
  );

  const handleToggleModule = useCallback(
    async (moduleId: string, enabled: boolean) => {
      try {
        const raw = await toggleModule(moduleId, enabled);
        applyMutationResponse(raw);
        const mod = ALL_MODULES.find((m) => m.manifest.id === moduleId);
        const name = mod?.manifest.name ?? moduleId;
        showToast(
          enabled
            ? `已启用「${name}」`
            : `已停用「${name}」，相关全局热键已释放`,
          "ok"
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(`切换模块状态失败：${msg}`, "warn");
      }
    },
    [applyMutationResponse, showToast]
  );

  const handleUpdateModuleConfig = useCallback(
    async (moduleId: string, patch: Record<string, unknown>) => {
      try {
        const updated = await updateModuleConfig(moduleId, patch);
        setSettings(updated);
        if (moduleId === "mod-private-vault") {
          try {
            await invoke("vault_sync_engine_settings");
          } catch (syncErr) {
            const msg =
              syncErr instanceof Error ? syncErr.message : String(syncErr);
            showToast(`同步保险库引擎设置失败：${msg}`, "warn");
            return;
          }
        }
        const modDef = ALL_MODULES.find((m) => m.manifest.id === moduleId);
        const hasSlider = Object.keys(patch).some(
          (k) =>
            modDef?.manifest.settingsSchema.find((f) => f.key === k)?.type ===
            "slider"
        );
        showSavedHint("已保存", hasSlider ? 280 : 0);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(`保存模块配置失败：${msg}`, "warn");
      }
    },
    [showSavedHint, showToast]
  );

  const handleUpdateCommandState = useCallback(
    async (commandId: string, enabled?: boolean, alias?: string) => {
      try {
        const currentEnabled =
          settingsRef.current.commands[commandId]?.enabled ?? true;
        const raw = await updateCommandState(
          commandId,
          enabled ?? currentEnabled,
          alias
        );
        applyMutationResponse(raw);
        if (alias !== undefined) {
          showToast(
            alias.trim()
              ? `触发别名已更新为「${alias.trim()}」`
              : "已清空触发别名",
            "ok"
          );
        } else {
          showSavedHint();
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(`更新命令状态失败：${msg}`, "warn");
      }
    },
    [applyMutationResponse, showSavedHint, showToast]
  );

  const handleCommitCommandHotkey = useCallback(
    async (commandId: string, accelerator: string): Promise<boolean> => {
      try {
        const res = await setCommandHotkey(commandId, accelerator);
        applyMutationResponse(res);
        if (res.ok) {
          if (accelerator.trim()) {
            showToast(
              `快捷键已即刻生效：${formatAcceleratorDisplay(accelerator)}`,
              "ok"
            );
          } else {
            showToast("已清空快捷键", "ok");
          }
          return true;
        }
        showToast(
          res.message ?? "快捷键注册冲突，已自动回滚",
          "warn"
        );
        return false;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(`设置快捷键失败：${msg}`, "warn");
        return false;
      }
    },
    [applyMutationResponse, showToast]
  );

  const handleUpsertDynamicCommand = useCallback(
    async (
      commandId: string,
      enabled: boolean,
      alias: string,
      hotkey: string,
      scope: CommandScope = "global"
    ): Promise<boolean> => {
      try {
        const prevEntry = settingsRef.current.commands[commandId];
        const res = await upsertDynamicCommand(
          commandId,
          enabled,
          alias,
          hotkey,
          scope
        );
        applyMutationResponse(res);
        if (!res.ok) {
          showToast(res.message ?? "保存命令快捷键失败，已回滚", "warn");
          return false;
        }
        const prevHotkey = (prevEntry?.hotkey ?? "").trim();
        const nextHotkey = hotkey.trim();
        if (nextHotkey !== prevHotkey) {
          showToast(
            nextHotkey
              ? `快捷键已即刻生效：${formatAcceleratorDisplay(nextHotkey)}`
              : "已清空快捷键",
            "ok"
          );
        } else if (prevEntry && alias.trim() !== (prevEntry.alias ?? "").trim()) {
          showToast(
            alias.trim()
              ? `触发别名已更新为「${alias.trim()}」`
              : "已清空触发别名",
            "ok"
          );
        } else {
          showSavedHint();
        }
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(`保存命令失败：${msg}`, "warn");
        return false;
      }
    },
    [applyMutationResponse, showSavedHint, showToast]
  );

  const handleDeleteDynamicCommand = useCallback(
    async (commandId: string): Promise<boolean> => {
      try {
        const raw: unknown = await deleteDynamicCommand(commandId);
        applyMutationResponse(raw);
        if (isHotkeyMutationResult(raw) && !raw.ok) {
          showToast(raw.message ?? "移除命令配置失败", "warn");
          return false;
        }
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(`移除命令配置失败：${msg}`, "warn");
        return false;
      }
    },
    [applyMutationResponse, showToast]
  );

  const handleRefreshFx = useCallback(async (): Promise<void> => {
    try {
      const updated = await refreshFxRates(true);
      setFxRates(updated);
      showToast(`已更新实时汇率（来源：${updated.source}）`, "ok");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`刷新实时汇率失败：${msg}`, "warn");
    }
  }, [showToast]);

  // Sidebar search filtering
  const normalizedSidebarQuery = sidebarQuery.trim().toLowerCase();

  const matchesCorePage = (page: CoreNavDef) => {
    if (!normalizedSidebarQuery) return true;
    return (
      page.name.toLowerCase().includes(normalizedSidebarQuery) ||
      page.keywords.some((k) => k.toLowerCase().includes(normalizedSidebarQuery))
    );
  };

  const matchesModule = (mod: LauncherModule) => {
    if (!normalizedSidebarQuery) return true;
    if (
      mod.manifest.name.toLowerCase().includes(normalizedSidebarQuery) ||
      mod.manifest.description.toLowerCase().includes(normalizedSidebarQuery)
    ) {
      return true;
    }
    for (const cmd of mod.manifest.commands) {
      const alias =
        settings.commands[cmd.id]?.alias ?? cmd.defaultAlias ?? "";
      if (
        cmd.title.toLowerCase().includes(normalizedSidebarQuery) ||
        alias.toLowerCase().includes(normalizedSidebarQuery)
      ) {
        return true;
      }
    }
    for (const [cmdId, cmdEntry] of Object.entries(settings.commands)) {
      if (!cmdId.startsWith(`${mod.manifest.id}.`)) continue;
      if ((cmdEntry.alias ?? "").toLowerCase().includes(normalizedSidebarQuery)) {
        return true;
      }
    }
    if (mod.manifest.id === "mod-script-commands") {
      for (const sc of scripts) {
        if (
          sc.title.toLowerCase().includes(normalizedSidebarQuery) ||
          (sc.alias && sc.alias.toLowerCase().includes(normalizedSidebarQuery))
        ) {
          return true;
        }
      }
    }
    const modConfig = settings.modules[mod.manifest.id]?.config;
    if (mod.manifest.id === "mod-app-launcher") {
      for (const sc of getConfiguredShortcuts(modConfig)) {
        if (sc.title.toLowerCase().includes(normalizedSidebarQuery)) {
          return true;
        }
      }
    } else if (mod.manifest.id === "mod-web-search") {
      for (const eng of getConfiguredEngines(modConfig)) {
        if (
          eng.label.toLowerCase().includes(normalizedSidebarQuery) ||
          eng.prefix.toLowerCase().includes(normalizedSidebarQuery)
        ) {
          return true;
        }
      }
    } else if (mod.manifest.id === "mod-system-actions") {
      for (const page of WINDOWS_SETTING_PAGES) {
        const alias = settings.commands[winsetCommandId(page.id)]?.alias ?? "";
        if (
          page.title.toLowerCase().includes(normalizedSidebarQuery) ||
          page.keywords.some((kw) =>
            kw.toLowerCase().includes(normalizedSidebarQuery)
          ) ||
          (alias && alias.toLowerCase().includes(normalizedSidebarQuery))
        ) {
          return true;
        }
      }
    } else if (mod.manifest.id === "mod-bluetooth") {
      for (const dev of bluetoothDevices) {
        const alias =
          settings.commands[btDeviceCommandId(dev.address)]?.alias ?? "";
        if (
          dev.name.toLowerCase().includes(normalizedSidebarQuery) ||
          (alias && alias.toLowerCase().includes(normalizedSidebarQuery))
        ) {
          return true;
        }
      }
    } else if (mod.manifest.id === "mod-run") {
      for (const preset of getConfiguredPresets(modConfig)) {
        if (
          preset.title.toLowerCase().includes(normalizedSidebarQuery) ||
          preset.command.toLowerCase().includes(normalizedSidebarQuery)
        ) {
          return true;
        }
      }
    }
    return false;
  };

  const filteredCore = CORE_PAGES.filter(matchesCorePage);
  const filteredBuiltins = ALL_MODULES.filter(
    (m) => m.manifest.group === "builtin" && matchesModule(m)
  );
  const filteredBridges = ALL_MODULES.filter(
    (m) => m.manifest.group === "bridge" && matchesModule(m)
  );

  const moduleHasConflict = (mod: LauncherModule) => {
    const modEnabled =
      settings.modules[mod.manifest.id]?.enabled ?? mod.manifest.defaultEnabled;
    if (!modEnabled) return false;
    const prefix = `${mod.manifest.id}.`;
    const ids = new Set<string>(mod.manifest.commands.map((c) => c.id));
    for (const cmdId of Object.keys(settings.commands)) {
      if (cmdId.startsWith(prefix)) ids.add(cmdId);
    }
    for (const cmdId of ids) {
      if (
        getCommandStatus(settings, mod.manifest.id, cmdId, conflictIds) ===
        "conflict"
      ) {
        return true;
      }
    }
    return false;
  };

  const activeModule = ALL_MODULES.find((m) => m.manifest.id === activePage);
  const activeModEnabled = activeModule
    ? settings.modules[activeModule.manifest.id]?.enabled ??
      activeModule.manifest.defaultEnabled
    : false;

  const sharedProps = {
    settings,
    conflictIds,
    bridgesStatus,
    scripts,
    apps,
    bluetoothDevices,
    fxRates,
    recordingTarget,
    onStartRecord: (id: string) => setRecordingTarget(id),
    onCancelRecord: () => setRecordingTarget(null),
    onNavigate: goToPage,
    onShowToast: showToast,
    onRequestConfirm: (opts: ConfirmState) => setConfirmState(opts),
    onUpsertDynamicCommand: handleUpsertDynamicCommand,
    onDeleteDynamicCommand: handleDeleteDynamicCommand,
    onRefreshFx: handleRefreshFx,
    onRefreshBluetooth: () => refreshBluetoothDevices(true),
  };

  const handleFinishOnboarding = useCallback(
    async (skipped = false) => {
      flushActiveInputBlur();
      const nextGeneral: CoreGeneralSettings = {
        ...settingsRef.current.core.general,
        onboardingCompleted: true,
      };
      try {
        const updated = await updateCoreGeneral(nextGeneral);
        setSettings(updated);
      } catch {
        // best effort
      }
      const hk = formatAcceleratorDisplay(
        settingsRef.current.core.general.toggleHotkey || "Alt+Space"
      );
      void showHud(
        skipped
          ? `已使用默认配置，按 ${hk} 随时呼出 Alight`
          : `Alight 配置已就绪，按 ${hk} 随时呼出`,
        "success"
      );
      pauseGlobalHotkeys(false).catch(() => {});
      void invoke("close_settings_window").catch(() => {});
    },
    [flushActiveInputBlur]
  );

  const renderPage = () => {
    if (activeModule) {
      return (
        <ModuleDetailPage
          key={activeModule.manifest.id}
          {...sharedProps}
          mod={activeModule}
          onToggleModule={handleToggleModule}
          onUpdateModuleConfig={handleUpdateModuleConfig}
          onUpdateCommandState={handleUpdateCommandState}
          onCommitCommandHotkey={handleCommitCommandHotkey}
          onRescanScripts={rescanScripts}
          onRefreshBridges={refreshBridges}
        />
      );
    }

    switch (activePage) {
      case "core:welcome":
        return (
          <WelcomeOnboardingPage
            {...sharedProps}
            onUpdateGeneral={handleUpdateGeneral}
            onUpdateAppearance={handleUpdateAppearance}
            onToggleModule={handleToggleModule}
            onUpdateModuleConfig={handleUpdateModuleConfig}
            onSetToggleHotkey={handleCommitToggleHotkey}
            onFinishOnboarding={handleFinishOnboarding}
          />
        );
      case "core:appearance":
        return (
          <CoreAppearancePage
            {...sharedProps}
            onUpdateAppearance={handleUpdateAppearance}
          />
        );
      case "core:hotkeys":
        return (
          <HotkeysOverviewPage
            {...sharedProps}
            onCommitCommandHotkey={handleCommitCommandHotkey}
          />
        );
      case "core:backup":
        return (
          <CoreBackupPage
            {...sharedProps}
            onUpdateBackup={handleUpdateBackup}
            onBackupRestored={handleBackupRestored}
            onRescanScripts={rescanScripts}
          />
        );
      case "core:diagnostics":
        return (
          <DiagnosticsPage
            {...sharedProps}
            onRefreshBridges={refreshBridges}
            onUpdateGeneral={handleUpdateGeneral}
          />
        );
      case "core:dashboard":
        return (
          <CoreDashboardPage
            {...sharedProps}
            onUpdateGeneral={handleUpdateGeneral}
          />
        );
      case "core:general":
      default:
        return (
          <CoreGeneralPage
            {...sharedProps}
            onUpdateGeneral={handleUpdateGeneral}
            onToggleStartup={handleToggleStartup}
            onCommitToggleHotkey={handleCommitToggleHotkey}
          />
        );
    }
  };

  const accent = settings.core.appearance.accentColor || "#38bdf8";
  const themeMode = settings.core.appearance.themeMode;

  useEffect(() => {
    applyDocumentTheme(themeMode);
    if (themeMode !== "system" && themeMode !== undefined) return;
    return subscribeSystemTheme((isDark) => {
      applyDocumentTheme("system", isDark);
    });
  }, [themeMode]);

  const isWelcomePage = activePage === "core:welcome";

  return (
    <div
      className="settings-win"
      style={{ "--accent": accent } as React.CSSProperties}
    >
      {/* Left Sidebar (210px, hidden on single-screen welcome onboarding) */}
      {!isWelcomePage && (
        <aside className="set-sidebar">
          <div className="set-sb-head" data-tauri-drag-region>
            <img src="/alight-icon.png" alt="Alight" className="brand-logo" />
            <span>Alight</span>
          </div>
          <div className="set-sb-search">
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
                value={sidebarQuery}
                onChange={(e) => setSidebarQuery(e.target.value)}
                placeholder="搜索设置或命令…"
              />
              {sidebarQuery && (
                <button
                  type="button"
                  className="search-clear-btn"
                  onClick={() => setSidebarQuery("")}
                  aria-label="清空侧栏搜索"
                >
                  ×
                </button>
              )}
            </div>
          </div>

          <OverlayScrollbar>
            <nav className="set-nav" aria-label="设置导航">
              {filteredCore.map((item) => {
                const showRedDot =
                  item.id === "core:hotkeys" && conflictIds.length > 0;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`nav-item ${
                      activePage === item.id ? "active" : ""
                    }`}
                    onClick={() => goToPage(item.id)}
                  >
                    <ModuleIcon
                      iconKey={item.iconKey}
                      size="sm"
                      tile
                      className="module-icon-tile"
                    />
                    <span className="nav-label">{item.name}</span>
                    {showRedDot && (
                      <span
                        className="nav-conflict-dot"
                        title="存在快捷键冲突"
                      />
                    )}
                  </button>
                );
              })}

              {filteredBuiltins.length > 0 && filteredCore.length > 0 && (
                <div className="nav-divider" />
              )}

              {filteredBuiltins.map((mod) => {
                const enabled =
                  settings.modules[mod.manifest.id]?.enabled ??
                  mod.manifest.defaultEnabled;
                const hasConf = moduleHasConflict(mod);
                return (
                  <button
                    key={mod.manifest.id}
                    type="button"
                    className={`nav-item ${
                      activePage === mod.manifest.id ? "active" : ""
                    } ${!enabled ? "disabled-mod" : ""}`}
                    onClick={() => goToPage(mod.manifest.id)}
                  >
                    <ModuleIcon
                      iconKey={mod.manifest.icon}
                      size="sm"
                      tile
                      className="module-icon-tile"
                    />
                    <span className="nav-label">{mod.manifest.name}</span>
                    {!enabled ? (
                      <span className="nav-state-dot" title="已停用" />
                    ) : hasConf ? (
                      <span className="nav-conflict-dot" title="存在冲突" />
                    ) : null}
                  </button>
                );
              })}

              {filteredBridges.length > 0 && (
                <>
                  {(filteredCore.length > 0 || filteredBuiltins.length > 0) && (
                    <div className="nav-divider" />
                  )}
                  <div
                    style={{
                      padding: "4px 10px 4px",
                      fontSize: "10.5px",
                      fontWeight: 600,
                      color: "var(--text-3)",
                      letterSpacing: "0.02em",
                    }}
                  >
                    可选外部集成（按需启用）
                  </div>
                </>
              )}

              {filteredBridges.map((mod) => {
                const enabled =
                  settings.modules[mod.manifest.id]?.enabled ??
                  mod.manifest.defaultEnabled;
                const hasConf = moduleHasConflict(mod);
                return (
                  <button
                    key={mod.manifest.id}
                    type="button"
                    className={`nav-item ${
                      activePage === mod.manifest.id ? "active" : ""
                    } ${!enabled ? "disabled-mod" : ""}`}
                    onClick={() => goToPage(mod.manifest.id)}
                  >
                    <ModuleIcon
                      iconKey={mod.manifest.icon}
                      dataUrl={getBridgeIconUrl(mod.manifest.id, bridgesStatus)}
                      size="sm"
                      tile
                      className="module-icon-tile"
                    />
                    <span className="nav-label">{mod.manifest.name}</span>
                    {!enabled ? (
                      <span className="nav-state-dot" title="已停用" />
                    ) : hasConf ? (
                      <span className="nav-conflict-dot" title="存在冲突" />
                    ) : null}
                  </button>
                );
              })}

              {filteredCore.length === 0 &&
                filteredBuiltins.length === 0 &&
                filteredBridges.length === 0 && (
                  <div className="nav-search-hit">无匹配设置或命令</div>
                )}
            </nav>
          </OverlayScrollbar>
        </aside>
      )}

      {/* Right Content Pane */}
      <main className="set-main">
        <header className="set-titlebar" data-tauri-drag-region>
          {isWelcomePage ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                paddingLeft: 4,
              }}
              data-tauri-drag-region
            >
              <img src="/alight-icon.png" alt="Alight" className="brand-logo" />
              <span style={{ fontSize: 12.5, fontWeight: 600 }}>Alight</span>
            </div>
          ) : (
            <div className="hist-btns">
              <button
                type="button"
                className="hist-btn"
                disabled={histIdx <= 0}
                onClick={goBack}
                title="后退"
                aria-label="后退"
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path d="M15 18l-6-6 6-6" />
                </svg>
              </button>
              <button
                type="button"
                className="hist-btn"
                disabled={histIdx >= history.length - 1}
                onClick={goForward}
                title="前进"
                aria-label="前进"
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path d="M9 18l6-6-6-6" />
                </svg>
              </button>
            </div>
          )}

          <div className="title-drag-spacer" data-tauri-drag-region>
            {isWelcomePage ? "首次使用快速引导" : "按 Ctrl+, 随时打开设置"}
          </div>

          <div className="title-right">
            {activeModule && (
              <div className="tb-mod-toggle">
                <span>{activeModEnabled ? "已启用" : "已停用"}</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={activeModEnabled}
                  aria-label={`切换「${activeModule.manifest.name}」模块开关`}
                  className={`switch ${activeModEnabled ? "on" : ""}`}
                  onClick={() =>
                    void handleToggleModule(
                      activeModule.manifest.id,
                      !activeModEnabled
                    )
                  }
                />
              </div>
            )}

            <button
              type="button"
              className="win-ctrl"
              title="最小化到任务栏"
              aria-label="最小化"
              onClick={() => void invoke("minimize_settings_window").catch(() => {})}
            >
              —
            </button>
            <button
              type="button"
              className="win-ctrl close"
              title="关闭设置窗口"
              aria-label="关闭"
              onClick={() => void handleCloseWindow()}
            >
              ×
            </button>
          </div>
        </header>

        {isWelcomePage ? (
          <div className="set-body-welcome">{renderPage()}</div>
        ) : (
          <OverlayScrollbar viewportRef={mainBodyViewportRef}>
            <div className="set-body">{renderPage()}</div>
          </OverlayScrollbar>
        )}
      </main>

      <ConfirmModal
        state={confirmState}
        onClose={() => setConfirmState(null)}
      />

      {!toast && saveHint && (
        <div
          key={saveHint.id}
          className="save-hint-pill"
          role="status"
          aria-live="polite"
        >
          <span className="save-hint-check" aria-hidden="true">
            ✓
          </span>
          <span>{saveHint.text}</span>
        </div>
      )}

      {toast && (
        <div
          key={toast.id}
          className={`win-toast ${
            toast.kind === "ok" ? "ok" : toast.kind === "warn" ? "warn" : ""
          }`}
          role="status"
        >
          {toast.text}
        </div>
      )}
    </div>
  );
};
