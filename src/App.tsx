import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { relaunch } from "@tauri-apps/plugin-process";
import type {
  AppEntry,
  CalcHistoryItem,
  IndexedApp,
} from "./types/command";
import type {
  AppSettings,
  AppUsageMap,
  BridgesStatus,
  ClashRuntimeStatus,
  ClashToggleResult,
  ConfirmOptions,
  FxRatesPayload,
  MiHyperconnectQuickStatus,
  MiSendResult,
  MiToggleResult,
  ModuleRuntime,
  ResultRowModel,
  ScriptCommandEntry,
  SubViewRequest,
  TailremoteActionResult,
  TailremoteStatusPayload,
  UpdateCheckResult,
  VaultProbeResult,
  ViewStackEntry,
} from "./core/types";
import {
  isImeComposing,
  matchesAccelerator,
  normalizeAccelerator,
} from "./core/keyboard";
import {
  hasAsyncBridgeMatch,
  runAsyncBridges,
  runSyncPipeline,
} from "./core/pipeline";
import {
  buildQuickDashboardCards,
  normalizeDashboardQuickModules,
} from "./core/quickDashboard";
import { ModuleRegistry } from "./core/registry";
import { buildAppIndex } from "./core/search";
import { applyDocumentTheme, subscribeSystemTheme } from "./core/theme";
import {
  DEFAULT_SETTINGS,
  getAppUsage,
  getFxRates,
  getPinnedItems,
  getSettings,
  getUpdateStatus,
  installAppUpdate,
  refreshFxRates,
  showHud as showNativeHud,
  subscribeAppUsageUpdated,
  subscribeFxRatesUpdated,
  subscribePinsUpdated,
  subscribeSettingsUpdated,
  subscribeUpdateAvailable,
  subscribeUpdateProgress,
  togglePinItem,
  updateCoreGeneral,
} from "./core/settingsStore";
import { ALL_MODULES } from "./modules";
import {
  buildEmptyDashboardApps,
  normalizePathKey,
  sortAndTagPinnedAppRows,
} from "./modules/app-launcher";
import { clearArgusProcCache } from "./modules/bridges/argus";
import {
  clearCalcHistory,
  loadCalcHistory,
} from "./modules/calculator";
import { FooterBar } from "./components/FooterBar";
import { HeroCard } from "./components/HeroCard";
import { ModuleSubView } from "./components/ModuleSubView";
import { OverlayScrollbar } from "./components/OverlayScrollbar";
import { QuickDashboardGrid } from "./components/QuickDashboardGrid";
import { ReleaseNotesBody } from "./components/ReleaseNotesBody";
import { ResultList, flattenVisibleRows } from "./components/ResultList";
import { SearchBar } from "./components/SearchBar";

interface ConfirmState {
  options: ConfirmOptions;
  resolve: (ok: boolean) => void;
}

interface BackdropLumaPayload {
  top: number;
  body: number;
  bottom: number;
  overall: number;
  active: boolean;
  elapsedUs?: number;
  snap?: boolean;
  showGen?: number;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function detectQueryScopeColor(rawQuery: string): string | undefined {
  const q = rawQuery.trimStart().toLowerCase();
  if (!q) return undefined;
  if (
    q.startsWith("设置：") ||
    q.startsWith("设置:") ||
    q.startsWith("set:") ||
    q.startsWith("settings:")
  ) {
    return "#60a5fa";
  }
  if (
    q.startsWith("蓝牙：") ||
    q.startsWith("蓝牙:") ||
    q.startsWith("bt:") ||
    q === "蓝牙" ||
    q === "bt" ||
    q === "耳机"
  ) {
    return "#38bdf8";
  }
  if (
    q.startsWith("文件：") ||
    q.startsWith("文件:") ||
    q.startsWith("最近：") ||
    q.startsWith("最近:") ||
    q.startsWith("file:") ||
    q.startsWith("recent:")
  ) {
    return "#34d399";
  }
  if (
    q.startsWith("应用：") ||
    q.startsWith("应用:") ||
    q.startsWith("app:")
  ) {
    return "#ff7348";
  }
  return undefined;
}

export const App: React.FC = () => {
  const registry = useMemo(() => {
    const reg = new ModuleRegistry();
    reg.registerAll(ALL_MODULES);
    return reg;
  }, []);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const memTimerRef = useRef<number | null>(null);
  const focusRafRef = useRef<number | null>(null);
  const lastPrefillAtRef = useRef(0);
  const pendingStartupWarnRef = useRef<string | null>(null);
  const isVisibleRef = useRef(false);
  const activeModuleIdRef = useRef<string>("");
  const syncResultHeroModuleIdRef = useRef<string>("");
  const pendingClearOnHideRef = useRef(false);
  const lastAsyncGroupRef = useRef<string>("");
  const activeAsyncAbortRef = useRef<AbortController | null>(null);
  const asyncItemsQueryRef = useRef<string>("");
  const queryRef = useRef<string>("");
  const actionLockedRef = useRef(false);
  const lastInputEditAtRef = useRef(0);
  const typedSinceShownRef = useRef(false);
  const notifiedTypedRef = useRef(false);
  const docSearchInFlightRef = useRef(false);
  const isComposingRef = useRef(false);
  const [isComposing, setIsComposing] = useState(false);
  isComposingRef.current = isComposing;

  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [indexedApps, setIndexedApps] = useState<IndexedApp[]>([]);
  const [hasAppsLoaded, setHasAppsLoaded] = useState(false);
  const [scripts, setScripts] = useState<ScriptCommandEntry[]>([]);
  const [calcHistory, setCalcHistory] = useState<CalcHistoryItem[]>(() =>
    loadCalcHistory(DEFAULT_SETTINGS)
  );
  const [appUsage, setAppUsage] = useState<AppUsageMap>({});
  const [pinnedIds, setPinnedIds] = useState<string[]>([]);
  const [clashStatus, setClashStatus] = useState<ClashRuntimeStatus | null>(null);
  const [vaultQuickStatus, setVaultQuickStatus] = useState<VaultProbeResult | null>(null);
  const [tailremoteQuickStatus, setTailremoteQuickStatus] =
    useState<TailremoteStatusPayload | null>(null);
  const [miQuickStatus, setMiQuickStatus] =
    useState<MiHyperconnectQuickStatus | null>(null);
  const [fxRates, setFxRates] = useState<FxRatesPayload | null>(null);
  const [bridgesStatus, setBridgesStatus] = useState<BridgesStatus | null>(null);

  const [query, setQuery] = useState("");
  queryRef.current = query;
  const [activeIndex, setActiveIndex] = useState(0);
  const [expandedGroupIds, setExpandedGroupIds] = useState<Set<string>>(() => new Set());
  const [navSource, setNavSource] = useState<"keyboard" | "mouse">("keyboard");
  const [hasMovedList, setHasMovedList] = useState(false);
  const [drawerExpanded, setDrawerExpanded] = useState(false);
  const [drawerActiveIndex, setDrawerActiveIndex] = useState(-1);
  const [autoExpandDrawer, setAutoExpandDrawer] = useState(false);

  const [viewStack, setViewStack] = useState<ViewStackEntry[]>([{ type: "root" }]);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);

  const [asyncItems, setAsyncItems] = useState<ResultRowModel[]>([]);
  const [isAsyncLoading, setIsAsyncLoading] = useState(false);
  const [asyncForceTick, setAsyncForceTick] = useState(0);

  const [memoryMb, setMemoryMb] = useState<number | null>(null);
  const [isVisible, setIsVisible] = useState(false);
  const [shownTick, setShownTick] = useState(0);
  const [toast, setToast] = useState<{ text: string; warn?: boolean } | null>(null);
  const [updateStatus, setUpdateStatus] = useState<UpdateCheckResult | null>(null);
  const [showUpdateNotesModal, setShowUpdateNotesModal] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<{
    downloaded: number;
    total?: number | null;
    stage?: "downloading" | "installing";
  } | null>(null);
  const updateNotesModalRef = useRef(false);
  updateNotesModalRef.current = showUpdateNotesModal;

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const indexedAppsRef = useRef(indexedApps);
  indexedAppsRef.current = indexedApps;
  const scriptsRef = useRef(scripts);
  scriptsRef.current = scripts;
  const calcHistoryRef = useRef(calcHistory);
  calcHistoryRef.current = calcHistory;
  const appUsageRef = useRef(appUsage);
  appUsageRef.current = appUsage;
  const fxRatesRef = useRef(fxRates);
  fxRatesRef.current = fxRates;
  const bridgesStatusRef = useRef(bridgesStatus);
  bridgesStatusRef.current = bridgesStatus;
  const viewStackRef = useRef(viewStack);
  viewStackRef.current = viewStack;
  const confirmRef = useRef(confirmState);
  confirmRef.current = confirmState;

  const showHud = useCallback(
    (message: string, kind: "success" | "info" | "warn" = "success") => {
      void showNativeHud(message, kind);
    },
    []
  );

  const showToast = useCallback(
    (text: string, warn = false, durationMs = 2400) => {
      if (!isVisibleRef.current || actionLockedRef.current) {
        showHud(text, warn ? "warn" : "success");
        return;
      }
      setToast({ text, warn });
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => setToast(null), durationMs);
    },
    [showHud]
  );

  const hideWindow = useCallback(async () => {
    actionLockedRef.current = true;
    setToast(null);
    try {
      await invoke("hide_window");
    } catch {
      actionLockedRef.current = false;
    }
  }, []);

  const refocusInput = useCallback(() => {
    const el = inputRef.current;
    if (el && document.activeElement !== el) {
      el.focus();
    }
  }, []);

  const notifyUserTyped = useCallback(() => {
    typedSinceShownRef.current = true;
    if (!notifiedTypedRef.current) {
      notifiedTypedRef.current = true;
      void invoke("mark_main_typed").catch(() => {});
    }
  }, []);

  const launcherRef = useRef<HTMLDivElement | null>(null);
  const backdropLumaRef = useRef<BackdropLumaPayload>({
    top: 0,
    body: 0,
    bottom: 0,
    overall: 0,
    active: false,
  });
  const bumpTimerRef = useRef<number | null>(null);

  const applyBackdropGuardStyles = useCallback(
    (
      payload: BackdropLumaPayload,
      appearance: AppSettings["core"]["appearance"]
    ) => {
      const el = launcherRef.current;
      if (!el) return;
      const enabled =
        payload.active &&
        appearance.contrastGuard !== false &&
        appearance.material === "acrylic";
      if (!enabled) {
        el.style.setProperty("--bg-guard-top", "0");
        el.style.setProperty("--bg-guard-body", "0");
        el.style.setProperty("--bg-guard-bottom", "0");
        el.style.setProperty("--bg-guard-text", "0");
        el.style.setProperty("--bg-guard-search-extra", "0");
        el.style.setProperty("--bg-guard-footer-extra", "0");
        el.dataset.backdropBright = "off";
        return;
      }
      const gTop = smoothstep(0.30, 0.76, payload.top);
      const gBody = smoothstep(0.30, 0.76, payload.body);
      const gBottom = smoothstep(0.30, 0.76, payload.bottom);
      const gText = Math.max(gTop, gBody, gBottom);
      const searchExtra = Math.max(0, gTop - gBody * 0.65) * 0.56 + gTop * 0.12;
      const footerExtra =
        Math.max(0, gBottom - gBody * 0.65) * 0.52 + gBottom * 0.12;
      el.style.setProperty("--bg-guard-top", gTop.toFixed(3));
      el.style.setProperty("--bg-guard-body", gBody.toFixed(3));
      el.style.setProperty("--bg-guard-bottom", gBottom.toFixed(3));
      el.style.setProperty("--bg-guard-text", gText.toFixed(3));
      el.style.setProperty("--bg-guard-search-extra", searchExtra.toFixed(3));
      el.style.setProperty("--bg-guard-footer-extra", footerExtra.toFixed(3));
      el.dataset.backdropBright = gText >= 0.25 ? "on" : "off";
    },
    []
  );
  const [heldModifier, setHeldModifier] = useState<"ctrl" | "shift" | null>(null);
  const [confirmPulseTick, setConfirmPulseTick] = useState(0);
  const [boundaryBump, setBoundaryBump] = useState<"up" | "down" | null>(null);
  const [isPreviewMode, setIsPreviewMode] = useState(false);
  const isPreviewModeRef = useRef(false);
  isPreviewModeRef.current = isPreviewMode;

  const triggerBoundaryBump = useCallback((dir: "up" | "down") => {
    setBoundaryBump(dir);
    if (bumpTimerRef.current !== null) {
      window.clearTimeout(bumpTimerRef.current);
    }
    bumpTimerRef.current = window.setTimeout(() => {
      setBoundaryBump(null);
      bumpTimerRef.current = null;
    }, 140);
  }, []);

  const handleFocusYChange = useCallback((yPx: number | null, accent?: string) => {
    const el = launcherRef.current;
    if (!el) return;
    if (yPx === null || !Number.isFinite(yPx)) {
      el.dataset.hasFocusAura = "off";
      el.style.removeProperty("--active-hue");
      return;
    }
    el.dataset.hasFocusAura = "on";
    el.style.setProperty("--focus-y", `${yPx.toFixed(1)}px`);
    if (accent) {
      el.style.setProperty("--active-hue", accent);
    } else {
      el.style.removeProperty("--active-hue");
    }
  }, []);

  const handleQueryChange = useCallback((nextValue: string) => {
    notifyUserTyped();
    pendingClearOnHideRef.current = false;
    setQuery(nextValue);
    setActiveIndex(0);
    setDrawerActiveIndex(-1);
    setNavSource("keyboard");
    setHasMovedList(false);
  }, [notifyUserTyped]);

  const prefillQuery = useCallback((nextQuery: string) => {
    pendingClearOnHideRef.current = false;
    lastPrefillAtRef.current = Date.now();
    setViewStack([{ type: "root" }]);
    setQuery(nextQuery);
    setActiveIndex(0);
    setDrawerActiveIndex(-1);
    setNavSource("keyboard");
    setHasMovedList(false);
    setDrawerExpanded(false);
    if (focusRafRef.current !== null) {
      cancelAnimationFrame(focusRafRef.current);
    }
    focusRafRef.current = requestAnimationFrame(() => {
      focusRafRef.current = null;
      const el = inputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextQuery.length, nextQuery.length);
      }
    });
  }, []);

  const copyAndHide = useCallback(
    async (text: string, toastMessage?: string) => {
      try {
        await invoke("copy_to_clipboard", { text });
      } catch {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          showToast("复制失败，请手动选中结果", true);
          return;
        }
      }
      await hideWindow();
      showHud(toastMessage || "已复制到剪贴板", "success");
    },
    [hideWindow, showHud, showToast]
  );

  const hasConfirmOpen = Boolean(confirmState) || showUpdateNotesModal;
  useEffect(() => {
    if (hasConfirmOpen) {
      inputRef.current?.blur();
    }
  }, [hasConfirmOpen]);

  const runProtectedAction = useCallback(
    (moduleId: string | undefined, fn: () => void | Promise<void>) => {
      if (actionLockedRef.current) return;
      setConfirmPulseTick((t) => t + 1);
      if (moduleId) activeModuleIdRef.current = moduleId;
      void Promise.resolve(fn()).catch((err) => {
        showToast(err instanceof Error ? err.message : String(err), true);
      });
    },
    [showToast]
  );

  const openSubView = useCallback((req: SubViewRequest) => {
    setViewStack((prev) => [
      ...prev,
      {
        type: "subview",
        view: req.view,
        title: req.title,
        payload: req.payload,
      },
    ]);
  }, []);

  const popSubView = useCallback(() => {
    if (viewStackRef.current.length === 2) {
      const keep =
        settingsRef.current.core.general.keepQueryModules ?? [
          "mod-calculator",
          "mod-quick-tools",
        ];
      if (keep.includes(syncResultHeroModuleIdRef.current)) {
        pendingClearOnHideRef.current = false;
      }
    }
    setViewStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
    requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
  }, []);

  const resolveConfirm = useCallback((ok: boolean) => {
    const active = confirmRef.current;
    if (!active) return;
    confirmRef.current = null;
    setConfirmState(null);
    active.resolve(ok);
    requestAnimationFrame(() => {
      if (viewStackRef.current.length === 1) {
        inputRef.current?.focus();
      }
    });
  }, []);

  const requestConfirm = useCallback((options: ConfirmOptions | string): Promise<boolean> => {
    if (confirmRef.current) {
      confirmRef.current.resolve(false);
    }
    const normalized: ConfirmOptions =
      typeof options === "string"
        ? { title: "确认操作", message: options, confirmLabel: "确认", danger: true }
        : options;
    return new Promise<boolean>((resolve) => {
      setConfirmState({ options: normalized, resolve });
    });
  }, []);

  const runtime = useMemo<ModuleRuntime>(
    () => ({
      invokeNative: <T = unknown>(cmd: string, args?: Record<string, unknown>) =>
        invoke<T>(cmd, args),
      copyAndHide,
      prefillQuery,
      showLauncher: async () => {
        await invoke("show_main_window").catch(() => {});
      },
      hideLauncher: hideWindow,
      openSubView,
      requestConfirm,
      showToast,
      showHud,
      log: (level, message) => {
        invoke("log_frontend", {
          level,
          target: "launcher",
          message,
        }).catch(() => {});
      },
      getApps: () => indexedAppsRef.current,
      getCalcHistory: () => calcHistoryRef.current,
      setCalcHistory: (items) => {
        calcHistoryRef.current = items;
        setCalcHistory(items);
      },
      getScripts: () => scriptsRef.current,
      getAppUsage: () => appUsageRef.current,
      getFxRates: () => fxRatesRef.current,
      getBridgeIcon: (moduleId: string) => {
        const bs = bridgesStatusRef.current;
        if (moduleId === "bridge-arke") return bs?.arke?.iconDataUrl;
        if (moduleId === "bridge-tools3000") return bs?.tools3000?.iconDataUrl;
        if (moduleId === "bridge-argus") return bs?.argus?.iconDataUrl;
        if (moduleId === "bridge-tailremote") return bs?.tailremote?.iconDataUrl;
        if (moduleId === "bridge-mi-hyperconnect")
          return bs?.miHyperconnect?.iconDataUrl;
        return undefined;
      },
      retryAsync: () => {
        setAsyncForceTick((t) => t + 1);
      },
      onActionExecuted: (moduleId: string) => {
        activeModuleIdRef.current = moduleId;
        const keep =
          settingsRef.current.core.general.keepQueryModules ?? [
            "mod-calculator",
            "mod-quick-tools",
          ];
        pendingClearOnHideRef.current = !keep.includes(moduleId);
      },
    }),
    [copyAndHide, hideWindow, openSubView, prefillQuery, requestConfirm, showHud, showToast]
  );

  const refreshApps = useCallback(async (fromIndexEvent = false) => {
    try {
      const apps = await invoke<AppEntry[]>("get_apps");
      // One-time pinyin index build on load / rescan (never per keystroke)
      setIndexedApps(buildAppIndex(apps));
      if (apps.length > 0 || fromIndexEvent) {
        setHasAppsLoaded(true);
      }
    } catch {
      if (fromIndexEvent) {
        setHasAppsLoaded(true);
      }
    }
  }, []);

  const refreshScripts = useCallback(async () => {
    try {
      const list = await invoke<ScriptCommandEntry[]>("scan_script_commands");
      setScripts(list);
    } catch {
      // ignore
    }
  }, []);

  const refreshClashStatus = useCallback(() => {
    const gen = settingsRef.current.core.general;
    if (gen.showEmptyStateDashboard === false) {
      return;
    }
    const pinnedQuick = new Set(
      normalizeDashboardQuickModules(gen.dashboardQuickModules)
    );
    const mods = settingsRef.current.modules;

    if (
      pinnedQuick.has("mod-clash-rules") &&
      mods["mod-clash-rules"]?.enabled !== false
    ) {
      invoke<ClashRuntimeStatus>("clash_get_runtime_status")
        .then((status) => {
          setClashStatus(status);
        })
        .catch(() => {});
    }

    if (
      pinnedQuick.has("mod-private-vault") &&
      mods["mod-private-vault"]?.enabled !== false
    ) {
      invoke<VaultProbeResult>("vault_probe")
        .then((status) => {
          setVaultQuickStatus(status);
        })
        .catch(() => {});
    }

    if (
      pinnedQuick.has("bridge-tailremote") &&
      mods["bridge-tailremote"]?.enabled === true
    ) {
      invoke<TailremoteStatusPayload>("tailremote_quick_status", { full: false })
        .then((status) => {
          setTailremoteQuickStatus(status);
        })
        .catch(() => {});
    }

    if (
      pinnedQuick.has("bridge-mi-hyperconnect") &&
      mods["bridge-mi-hyperconnect"]?.enabled === true
    ) {
      invoke<MiHyperconnectQuickStatus>("mi_hyperconnect_quick_status")
        .then((status) => {
          setMiQuickStatus(status);
        })
        .catch(() => {});
    }
  }, []);

  const pollMemory = useCallback(async () => {
    try {
      const mb = await invoke<number>("get_memory_mb");
      setMemoryMb(mb);
    } catch {
      // ignore
    }
  }, []);

  const openSettingsWindow = useCallback(() => {
    invoke("open_settings_window", { tab: null }).catch((err) =>
      showToast(String(err), true)
    );
  }, [showToast]);

  // Sync live appearance CSS variables & light/dark theme from settings.core.appearance
  useEffect(() => {
    const { themeMode, material, glassOpacity, accentColor } =
      settings.core.appearance;
    const baseOpacity = typeof glassOpacity === "number" ? glassOpacity : 0.34;
    const effectiveAlpha =
      material === "solid" ? 1 : material === "mica" ? 0 : baseOpacity;

    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--accent", accentColor || "#38bdf8");
    rootStyle.setProperty("--glass-alpha", String(effectiveAlpha));
    applyDocumentTheme(themeMode);
    applyBackdropGuardStyles(backdropLumaRef.current, settings.core.appearance);

    if (themeMode !== "system" && themeMode !== undefined) return;
    return subscribeSystemTheme((isDark) => {
      applyDocumentTheme("system", isDark);
      applyBackdropGuardStyles(backdropLumaRef.current, settingsRef.current.core.appearance);
    });
  }, [settings.core.appearance, applyBackdropGuardStyles]);

  // Track held Ctrl / Shift modifiers for real-time shortcut hint pre-light
  useEffect(() => {
    if (!isVisible) {
      setHeldModifier(null);
      return;
    }
    const onModDown = (e: KeyboardEvent) => {
      if (e.key === "Control") setHeldModifier("ctrl");
      else if (e.key === "Shift") setHeldModifier("shift");
    };
    const onModUp = (e: KeyboardEvent) => {
      if (e.key === "Control" || e.key === "Shift") {
        if (e.ctrlKey) setHeldModifier("ctrl");
        else if (e.shiftKey) setHeldModifier("shift");
        else setHeldModifier(null);
      }
    };
    const onModBlur = () => setHeldModifier(null);
    window.addEventListener("keydown", onModDown, true);
    window.addEventListener("keyup", onModUp, true);
    window.addEventListener("blur", onModBlur);
    return () => {
      window.removeEventListener("keydown", onModDown, true);
      window.removeEventListener("keyup", onModUp, true);
      window.removeEventListener("blur", onModBlur);
      if (bumpTimerRef.current !== null) {
        window.clearTimeout(bumpTimerRef.current);
        bumpTimerRef.current = null;
      }
    };
  }, [isVisible]);

  // Poll memory every 2s only while main window is visible and footer memory is enabled
  useEffect(() => {
    if (!isVisible || !settings.core.appearance.showMemoryInFooter) {
      if (memTimerRef.current !== null) {
        window.clearInterval(memTimerRef.current);
        memTimerRef.current = null;
      }
      return;
    }
    void pollMemory();
    memTimerRef.current = window.setInterval(() => {
      void pollMemory();
    }, 2000);
    return () => {
      if (memTimerRef.current !== null) {
        window.clearInterval(memTimerRef.current);
        memTimerRef.current = null;
      }
    };
  }, [isVisible, pollMemory, settings.core.appearance.showMemoryInFooter]);

  // Initial load & Tauri event subscriptions
  useEffect(() => {
    const settingsInitPromise = getSettings()
      .then((loaded) => {
        settingsRef.current = loaded;
        setSettings(loaded);
        setCalcHistory(loadCalcHistory(loaded));
        return loaded;
      })
      .catch(() => settingsRef.current);

    const modulesInitPromise = settingsInitPromise.then((loadedSettings) => {
      const initTasks: Array<Promise<unknown>> = [];
      for (const mod of registry.getModules()) {
        if (mod.onInit) {
          const ctx = registry.buildContext(loadedSettings, mod.manifest.id, runtime);
          initTasks.push(Promise.resolve(mod.onInit(ctx)).catch(() => {}));
        }
      }
      return Promise.allSettled(initTasks);
    });

    getAppUsage()
      .then((usage) => {
        appUsageRef.current = usage;
        setAppUsage(usage);
      })
      .catch(() => {});

    getPinnedItems()
      .then((pins) => {
        setPinnedIds(pins);
      })
      .catch(() => {});

    refreshClashStatus();

    getFxRates()
      .then((rates) => {
        fxRatesRef.current = rates;
        setFxRates(rates);
      })
      .catch(() => {});

    getUpdateStatus()
      .then((st) => {
        if (st) setUpdateStatus(st);
      })
      .catch(() => {});

    invoke<BridgesStatus>("detect_bridges_status")
      .then((bs) => {
        bridgesStatusRef.current = bs;
        setBridgesStatus(bs);
      })
      .catch(() => {});

    const fxRefreshTimer = window.setTimeout(() => {
      if (
        settingsRef.current.modules["mod-quick-tools"]?.config?.enableLiveFx !==
        false
      ) {
        void refreshFxRates(false).catch(() => {});
      }
    }, 2500);

    const appsInitPromise = refreshApps(false);
    const scriptsInitPromise = refreshScripts();
    void pollMemory();

    invoke<boolean>("is_main_visible")
      .then((vis) => {
        isVisibleRef.current = vis;
        setIsVisible(vis);
        if (vis) {
          if (viewStackRef.current.length === 1 && !confirmRef.current) {
            inputRef.current?.focus();
          }
          if (pendingStartupWarnRef.current) {
            showToast(pendingStartupWarnRef.current, true, 5500);
            pendingStartupWarnRef.current = null;
          }
        }
      })
      .catch(() => {});

    invoke<string | null>("get_startup_warning")
      .then((warn) => {
        if (!warn) return;
        if (isVisibleRef.current) {
          showToast(warn, true, 5500);
        } else {
          pendingStartupWarnRef.current = warn;
        }
      })
      .catch(() => {});

    const handleMainShown = () => {
      const alreadyInteracted =
        typedSinceShownRef.current || isComposingRef.current;
      actionLockedRef.current = false;
      if (!alreadyInteracted) {
        typedSinceShownRef.current = false;
        notifiedTypedRef.current = false;
      }
      isVisibleRef.current = true;
      setIsVisible(true);
      setShownTick((t) => t + 1);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (launcherRef.current) {
            delete launcherRef.current.dataset.lumaSnap;
          }
        });
      });
      if (pendingStartupWarnRef.current) {
        showToast(pendingStartupWarnRef.current, true, 5500);
        pendingStartupWarnRef.current = null;
      }
      void pollMemory();
      void refreshScripts();
      if (
        queryRef.current.trim() &&
        hasAsyncBridgeMatch(
          queryRef.current,
          registry,
          settingsRef.current,
          runtime
        )
      ) {
        setAsyncForceTick((t) => t + 1);
      }
      if (viewStackRef.current.length === 1) {
        // Focus immediately on the same tick so the first keystroke is never dropped
        inputRef.current?.focus();
        if (
          queryRef.current.length > 0 &&
          !typedSinceShownRef.current &&
          !isComposingRef.current &&
          Date.now() - lastPrefillAtRef.current > 250
        ) {
          inputRef.current?.select();
        }
        if (focusRafRef.current !== null) {
          cancelAnimationFrame(focusRafRef.current);
        }
        focusRafRef.current = requestAnimationFrame(() => {
          focusRafRef.current = null;
          if (!isVisibleRef.current || viewStackRef.current.length !== 1) return;
          if (document.activeElement !== inputRef.current) {
            inputRef.current?.focus();
          }
          if (
            queryRef.current.length > 0 &&
            !typedSinceShownRef.current &&
            !isComposingRef.current &&
            Date.now() - lastPrefillAtRef.current > 250
          ) {
            inputRef.current?.select();
          }
        });
      }
    };

    const handleWindowFocus = () => {
      if (viewStackRef.current.length === 1 && !confirmRef.current) {
        if (document.activeElement !== inputRef.current) {
          inputRef.current?.focus();
        }
      }
    };
    window.addEventListener("focus", handleWindowFocus);

    const unlistenPromises = [
      subscribeAppUsageUpdated((usage) => {
        appUsageRef.current = usage;
        setAppUsage(usage);
      }),
      subscribePinsUpdated((pins) => {
        setPinnedIds(pins);
      }),
      subscribeFxRatesUpdated((rates) => {
        fxRatesRef.current = rates;
        setFxRates(rates);
      }),
      subscribeUpdateAvailable((res) => {
        setUpdateStatus(res);
      }),
      subscribeUpdateProgress((p) => {
        setUpdateProgress(p);
      }),
      subscribeSettingsUpdated(({ settings: nextSettings }) => {
        settingsRef.current = nextSettings;
        setSettings(nextSettings);
        const modCfg = nextSettings.modules["mod-calculator"]?.config;
        const maxHistory = Math.max(
          1,
          Math.min(100, Number(modCfg?.maxHistory ?? 30) || 30)
        );
        if (modCfg?.persistHistory === false) {
          clearCalcHistory();
        }
        setCalcHistory((prev) => prev.slice(0, maxHistory));
        void refreshScripts();
      }),
      listen<{ count?: number; manual?: boolean }>(
        "launcher://apps-indexed",
        (event) => {
          void refreshApps(true);
          if (event.payload?.manual) {
            const count = event.payload.count ?? 0;
            showToast(`已刷新应用索引（共 ${count} 个应用）`);
          }
        }
      ),
      listen("launcher://shown", handleMainShown),
      listen("launcher://main-shown", handleMainShown),
      listen("launcher://hidden", () => {
        actionLockedRef.current = false;
        isVisibleRef.current = false;
        setIsVisible(false);
        setIsComposing(false);
        typedSinceShownRef.current = false;
        notifiedTypedRef.current = false;
        setToast(null);
        activeAsyncAbortRef.current?.abort();
        activeAsyncAbortRef.current = null;
        if (docSearchInFlightRef.current) {
          docSearchInFlightRef.current = false;
          void invoke("cancel_tools3000_search").catch(() => {});
        }
        clearArgusProcCache();
        setAsyncItems([]);
        setIsAsyncLoading(false);
        lastAsyncGroupRef.current = "";
        asyncItemsQueryRef.current = "";
        if (confirmRef.current) {
          confirmRef.current.resolve(false);
          confirmRef.current = null;
          setConfirmState(null);
        }
        const effectiveModId =
          activeModuleIdRef.current || syncResultHeroModuleIdRef.current;
        const keep =
          settingsRef.current.core.general.keepQueryModules ?? [
            "mod-calculator",
            "mod-quick-tools",
          ];
        if (
          pendingClearOnHideRef.current ||
          (settingsRef.current.core.general.clearQueryOnHide &&
            !keep.includes(effectiveModId))
        ) {
          setQuery("");
          setActiveIndex(0);
          setDrawerActiveIndex(-1);
          setHasMovedList(false);
          setDrawerExpanded(false);
          setAsyncItems([]);
          setIsAsyncLoading(false);
          lastAsyncGroupRef.current = "";
          setViewStack([{ type: "root" }]);
        }
        pendingClearOnHideRef.current = false;
      }),
      listen<string>("launcher://prefill", (event) => {
        prefillQuery(event.payload ?? "");
      }),
      listen<{ active?: boolean }>("launcher://preview-mode", (event) => {
        const active = Boolean(event.payload?.active);
        isPreviewModeRef.current = active;
        setIsPreviewMode(active);
      }),
      listen<BackdropLumaPayload>("launcher://backdrop-luma", (event) => {
        const p = event.payload;
        if (!p) return;
        receivedRealLuma = true;
        const el = launcherRef.current;
        if (p.snap && el) {
          el.dataset.lumaSnap = "on";
        }
        backdropLumaRef.current = p;
        applyBackdropGuardStyles(p, settingsRef.current.core.appearance);
        if (p.showGen && p.showGen > 0) {
          const gen = p.showGen;
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              requestAnimationFrame(() => {
                void invoke("confirm_main_backdrop_painted", {
                  showGen: gen,
                }).catch(() => {});
              });
            });
          });
        } else if (p.snap && el) {
          requestAnimationFrame(() => {
            if (launcherRef.current) {
              delete launcherRef.current.dataset.lumaSnap;
            }
          });
        }
      }),
      listen<{ commandId?: string }>(
        "launcher://command-triggered",
        (event) => {
          const commandId = event.payload?.commandId;
          if (!commandId) return;
          void registry
            .dispatchCommand(commandId, "", settingsRef.current, runtime)
            .catch((err) => runtime.log?.("error", String(err)));
        }
      ),
    ];

    let disposed = false;
    let readyCalled = false;
    let receivedRealLuma = false;
    const markMainWindowReady = () => {
      if (disposed || readyCalled) return;
      readyCalled = true;
      window.clearTimeout(readyTimeout);
      void invoke("main_window_ready").catch(() => {});
    };
    const readyTimeout = window.setTimeout(markMainWindowReady, 1800);

    Promise.allSettled([
      Promise.allSettled(unlistenPromises),
      settingsInitPromise,
      appsInitPromise,
      scriptsInitPromise,
      modulesInitPromise,
    ]).finally(() => {
      if (disposed || readyCalled) return;
      const appAppearance = settingsRef.current.core.appearance;
      const isLightTheme = document.documentElement.dataset.theme === "light";
      const shouldPrewarmBrightGuard =
        !receivedRealLuma &&
        !isLightTheme &&
        appAppearance.material === "acrylic" &&
        appAppearance.contrastGuard !== false &&
        Boolean(launcherRef.current);

      if (shouldPrewarmBrightGuard && launcherRef.current) {
        const el = launcherRef.current;
        el.dataset.lumaSnap = "on";
        applyBackdropGuardStyles(
          { top: 0.95, body: 0.95, bottom: 0.95, overall: 0.95, active: true },
          appAppearance
        );
        // Wait 2x rAF so Blink actually paints and submits a bright-guard frame
        // (compiling text-shadow & scrim GPU shaders) before restoring baseline.
        requestAnimationFrame(() => {
          if (disposed) return;
          requestAnimationFrame(() => {
            if (disposed) return;
            if (!receivedRealLuma) {
              applyBackdropGuardStyles(
                backdropLumaRef.current,
                settingsRef.current.core.appearance
              );
            }
            requestAnimationFrame(() => {
              if (disposed) return;
              requestAnimationFrame(() => {
                if (disposed) return;
                if (!receivedRealLuma && launcherRef.current) {
                  delete launcherRef.current.dataset.lumaSnap;
                }
                markMainWindowReady();
              });
            });
          });
        });
      } else {
        requestAnimationFrame(() => {
          if (disposed) return;
          requestAnimationFrame(() => {
            if (disposed) return;
            markMainWindowReady();
          });
        });
      }
    });

    return () => {
      disposed = true;
      window.clearTimeout(readyTimeout);
      window.removeEventListener("focus", handleWindowFocus);
      window.clearTimeout(fxRefreshTimer);
      for (const p of unlistenPromises) {
        p.then((fn) => fn()).catch(() => {});
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (focusRafRef.current !== null) {
        cancelAnimationFrame(focusRafRef.current);
      }
    };
  }, [applyBackdropGuardStyles, pollMemory, prefillQuery, refreshApps, refreshClashStatus, refreshScripts, registry, runtime, showToast]);

  // Zero-blocking Clash status refresh whenever main window becomes visible in root view
  useEffect(() => {
    if (!isVisible || viewStack[viewStack.length - 1]?.type !== "root") {
      return;
    }
    refreshClashStatus();
  }, [isVisible, shownTick, viewStack, refreshClashStatus]);

  // Strictly synchronous zero-debounce pipeline (ADR locked)
  const syncResult = useMemo(
    () => runSyncPipeline(query, registry, settings, runtime),
    [
      query,
      registry,
      settings,
      runtime,
      indexedApps,
      scripts,
      calcHistory,
      appUsage,
      fxRates,
      bridgesStatus,
      asyncForceTick,
    ]
  );

  // Track active module for keepQueryModules on hide
  useEffect(() => {
    syncResultHeroModuleIdRef.current = syncResult.hero?.moduleId ?? "";
    if (syncResult.hero) {
      activeModuleIdRef.current = syncResult.hero.moduleId;
    } else {
      activeModuleIdRef.current = "";
    }
  }, [query, syncResult.hero]);

  // Auto-expand / collapse hero drawer cleanly
  useEffect(() => {
    if (syncResult.hero?.kind === "calculator") {
      if (syncResult.hero.status === "ok" && autoExpandDrawer) {
        setDrawerExpanded(true);
      }
    } else {
      setDrawerExpanded(false);
      setDrawerActiveIndex(-1);
    }
  }, [autoExpandDrawer, query, syncResult.hero?.kind, syncResult.hero?.status]);

  const procAlias = registry
    .getEffectiveAlias(settings, "bridge-argus.process", "proc")
    .trim()
    .toLowerCase();
  const qStartLower = query.trimStart().toLowerCase();
  const isArgusProcQuery =
    Boolean(procAlias) &&
    registry.isModuleEnabled(settings, "bridge-argus") &&
    registry.isCommandEnabled(settings, "bridge-argus", "bridge-argus.process") &&
    (qStartLower === procAlias || qStartLower.startsWith(`${procAlias} `));

  const docAlias = registry
    .getEffectiveAlias(settings, "bridge-tools3000.content", "doc")
    .trim()
    .toLowerCase();
  const isDocSearchQuery =
    Boolean(docAlias) &&
    registry.isModuleEnabled(settings, "bridge-tools3000") &&
    registry.isCommandEnabled(settings, "bridge-tools3000", "bridge-tools3000.content") &&
    qStartLower.startsWith(`${docAlias} `) &&
    query.trimStart().slice(docAlias.length + 1).trim().length > 0;

  // Debounced (180ms, 350ms for doc content search) + AbortController async bridge pipeline
  // Note: sync pipeline (calculator, quick-tools, apps) stays strictly zero-debounce;
  // only async bridge requests pause during IME composition so pinyin never stutters.
  useEffect(() => {
    if (!isVisible) {
      activeAsyncAbortRef.current?.abort();
      activeAsyncAbortRef.current = null;
      if (docSearchInFlightRef.current) {
        docSearchInFlightRef.current = false;
        void invoke("cancel_tools3000_search").catch(() => {});
      }
      setIsAsyncLoading(false);
      return;
    }
    if (isComposing) {
      if (activeAsyncAbortRef.current === null) {
        setIsAsyncLoading(false);
      }
      return;
    }
    const trimmedStart = query.trimStart();
    const asyncGroup = trimmedStart.split(/\s+/)[0]?.toLowerCase() ?? "";

    if (!hasAsyncBridgeMatch(query, registry, settings, runtime)) {
      activeAsyncAbortRef.current?.abort();
      activeAsyncAbortRef.current = null;
      if (docSearchInFlightRef.current) {
        docSearchInFlightRef.current = false;
        void invoke("cancel_tools3000_search").catch(() => {});
      }
      setIsAsyncLoading(false);
      if (
        !trimmedStart ||
        !isArgusProcQuery ||
        asyncGroup !== lastAsyncGroupRef.current
      ) {
        lastAsyncGroupRef.current = "";
        asyncItemsQueryRef.current = "";
        setAsyncItems([]);
      }
      return;
    }

    if (asyncGroup !== lastAsyncGroupRef.current) {
      asyncItemsQueryRef.current = "";
      setAsyncItems([]);
    }
    lastAsyncGroupRef.current = asyncGroup;

    const controller = new AbortController();
    activeAsyncAbortRef.current = controller;
    setIsAsyncLoading(true);
    const debounceMs = isDocSearchQuery ? 350 : 180;

    const timer = window.setTimeout(() => {
      if (isDocSearchQuery) {
        docSearchInFlightRef.current = true;
      }
      void runAsyncBridges(query, registry, settings, runtime, controller.signal)
        .then((rows) => {
          if (controller.signal.aborted) return;
          asyncItemsQueryRef.current = query;
          setAsyncItems(rows);
        })
        .finally(() => {
          if (isDocSearchQuery) {
            docSearchInFlightRef.current = false;
          }
          if (activeAsyncAbortRef.current === controller) {
            activeAsyncAbortRef.current = null;
          }
          if (!controller.signal.aborted) {
            setIsAsyncLoading(false);
          }
        });
    }, debounceMs);

    return () => {
      controller.abort();
      if (activeAsyncAbortRef.current === controller) {
        activeAsyncAbortRef.current = null;
      }
      if (isDocSearchQuery && docSearchInFlightRef.current) {
        docSearchInFlightRef.current = false;
        void invoke("cancel_tools3000_search").catch(() => {});
      }
      window.clearTimeout(timer);
    };
  }, [docAlias, isArgusProcQuery, isComposing, isDocSearchQuery, isVisible, query, registry, settings, runtime, bridgesStatus, asyncForceTick]);

  const mergedItems = useMemo(() => {
    const effectiveAsyncItems =
      isArgusProcQuery && asyncItemsQueryRef.current !== query
        ? asyncItems.filter((item) => item.moduleId !== "bridge-argus")
        : asyncItems;
    const combined: ResultRowModel[] =
      effectiveAsyncItems.length === 0 ? [...syncResult.items] : [];
    if (effectiveAsyncItems.length > 0) {
      const asyncModuleIds = new Set(effectiveAsyncItems.map((item) => item.moduleId));
      const seen = new Set<string>();
      for (const item of effectiveAsyncItems) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        combined.push(item);
      }
      for (const item of syncResult.items) {
        if (item.isPlaceholder || asyncModuleIds.has(item.moduleId)) continue;
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        combined.push(item);
      }
      combined.sort((a, b) => b.score - a.score);
    }
    return sortAndTagPinnedAppRows(combined, pinnedIds, appUsage);
  }, [
    appUsage,
    asyncItems,
    isArgusProcQuery,
    pinnedIds,
    query,
    syncResult.items,
  ]);

  const currentView = viewStack[viewStack.length - 1] ?? { type: "root" as const };
  const isEmptyRootQuery = query.trim() === "" && currentView.type === "root";
  const showEmptyDashboard =
    settings.core.general.showEmptyStateDashboard !== false;

  const quickDashboardCards = useMemo(() => {
    if (!isEmptyRootQuery || !showEmptyDashboard) {
      return [];
    }

    return buildQuickDashboardCards({
      settings,
      clashStatus,
      vaultStatus: vaultQuickStatus,
      tailremoteStatus: tailremoteQuickStatus,
      miStatus: miQuickStatus,
      bridgesStatus,
      onToggleClash: async () => {
        await hideWindow();
        try {
          const res = await invoke<ClashToggleResult>("clash_toggle_proxy");
          if (res?.status) {
            setClashStatus(res.status);
          }
          showHud(res.message, res.ok ? "success" : "warn");
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          showHud(`切换代理失败：${msg}`, "warn");
        }
      },
      onLockVault: async () => {
        await hideWindow();
        try {
          await invoke("vault_submit_job", {
            action: "lock",
            payload: {},
          });
          showHud("已发送私密保险库锁定指令", "success");
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          showHud(`锁定保险库失败：${msg}`, "warn");
        }
      },
      onToggleTailremote: async (start) => {
        await hideWindow();
        try {
          const res = await invoke<TailremoteActionResult>("tailremote_action", {
            action: start ? "start" : "stop",
            arg: null,
          });
          showHud(res.message, res.ok ? "success" : "warn");
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          showHud(`切换 TailRemote 失败：${msg}`, "warn");
        }
      },
      onOpenTailremoteUi: async () => {
        await hideWindow();
        try {
          await invoke("open_tailremote_ui");
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          showHud(`打开 TailRemote 失败：${msg}`, "warn");
        }
      },
      onSendMiFile: async () => {
        await hideWindow();
        try {
          const res = await invoke<MiSendResult>("mi_hyperconnect_send_ui", {
            paths: [],
          });
          showHud(res.message, res.ok ? "success" : "warn");
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          showHud(`打开小米互联发送窗失败：${msg}`, "warn");
        }
      },
      onToggleMiDaemon: async (start) => {
        await hideWindow();
        try {
          const res = await invoke<MiToggleResult>(
            "mi_hyperconnect_toggle_daemon",
            { start }
          );
          setMiQuickStatus((prev) =>
            prev ? { ...prev, running: res.running } : prev
          );
          showHud(res.message, res.ok ? "success" : "warn");
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          showHud(`切换小米互联服务失败：${msg}`, "warn");
        }
      },
      onOpenSubView: openSubView,
    });
  }, [
    bridgesStatus,
    clashStatus,
    hideWindow,
    isEmptyRootQuery,
    miQuickStatus,
    openSubView,
    settings,
    showEmptyDashboard,
    showHud,
    tailremoteQuickStatus,
    vaultQuickStatus,
  ]);

  const emptyDashboardAppItems = useMemo(() => {
    if (!isEmptyRootQuery || !showEmptyDashboard) {
      return [];
    }

    const showApps = settings.core.general.dashboardShowApps !== false;
    const rawLimit = settings.core.general.dashboardAppLimit;
    const appLimit =
      typeof rawLimit === "number" && Number.isFinite(rawLimit)
        ? Math.min(8, Math.max(1, Math.round(rawLimit)))
        : 5;

    if (showApps && registry.isModuleEnabled(settings, "mod-app-launcher")) {
      const appCtx = registry.buildContext(
        settings,
        "mod-app-launcher",
        runtime
      );
      return buildEmptyDashboardApps(
        indexedApps,
        appUsage,
        pinnedIds,
        appCtx,
        appLimit
      );
    }

    return [];
  }, [
    appUsage,
    indexedApps,
    isEmptyRootQuery,
    pinnedIds,
    registry,
    runtime,
    settings,
    showEmptyDashboard,
  ]);

  const displayItems = useMemo(() => {
    if (isEmptyRootQuery) {
      return showEmptyDashboard ? emptyDashboardAppItems : [];
    }
    if (
      !syncResult.hero &&
      mergedItems.length === 0 &&
      !isAsyncLoading &&
      query.trim().length > 0 &&
      syncResult.fallback
    ) {
      return [syncResult.fallback];
    }
    return mergedItems;
  }, [
    emptyDashboardAppItems,
    isAsyncLoading,
    isEmptyRootQuery,
    mergedItems,
    query,
    showEmptyDashboard,
    syncResult.fallback,
    syncResult.hero,
  ]);

  useEffect(() => {
    const autoExpanded = new Set<string>();
    for (const row of displayItems) {
      if (row.defaultExpanded && row.children && row.children.length > 0) {
        autoExpanded.add(row.id);
      }
    }
    setExpandedGroupIds(autoExpanded);
  }, [query, isVisible]);

  useEffect(() => {
    if (asyncItems.length === 0) return;
    const toExpand = asyncItems
      .filter((row) => row.defaultExpanded && row.children && row.children.length > 0)
      .map((row) => row.id);
    if (toExpand.length === 0) return;
    setExpandedGroupIds((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const id of toExpand) {
        if (!next.has(id)) {
          next.add(id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [asyncItems]);

  const toggleGroup = useCallback((groupId: string) => {
    setExpandedGroupIds((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  }, []);

  const visibleEntries = useMemo(
    () => flattenVisibleRows(displayItems, expandedGroupIds),
    [displayItems, expandedGroupIds]
  );

  const toggleHotkey = settings.core.general.toggleHotkey || "Alt+Space";
  const copyHotkey = registry.isCommandEnabled(
    settings,
    "mod-calculator",
    "mod-calculator.copy"
  )
    ? settings.commands["mod-calculator.copy"]?.hotkey || ""
    : "";
  const backfillHotkey = registry.isCommandEnabled(
    settings,
    "mod-calculator",
    "mod-calculator.backfill"
  )
    ? settings.commands["mod-calculator.backfill"]?.hotkey || ""
    : "";

  const heroExists = Boolean(syncResult.hero && syncResult.hero.status === "ok");
  const heroDrawer = syncResult.hero?.drawer;
  const heroDrawerItems = heroDrawer?.items ?? [];
  const heroDrawerCanNavigate =
    Boolean(heroDrawer) && visibleEntries.length === 0;
  const effectiveDrawerActiveIndex =
    drawerExpanded && heroDrawerItems.length > 0 && drawerActiveIndex >= 0
      ? Math.min(drawerActiveIndex, heroDrawerItems.length - 1)
      : -1;
  const quickCardCount = isEmptyRootQuery ? quickDashboardCards.length : 0;
  const totalFocusable = quickCardCount + visibleEntries.length;
  const heroOwnsEnter =
    heroExists && !hasMovedList && effectiveDrawerActiveIndex < 0;
  const effectiveFocusIndex =
    totalFocusable === 0
      ? -1
      : Math.min(Math.max(0, activeIndex), totalFocusable - 1);
  const activeCardIndex =
    !heroOwnsEnter && effectiveFocusIndex >= 0 && effectiveFocusIndex < quickCardCount
      ? effectiveFocusIndex
      : -1;
  const activeCard =
    activeCardIndex >= 0 ? quickDashboardCards[activeCardIndex] : undefined;
  const effectiveActiveIndex =
    effectiveFocusIndex >= quickCardCount
      ? effectiveFocusIndex - quickCardCount
      : -1;

  useEffect(() => {
    if (
      currentView.type !== "root" ||
      heroOwnsEnter ||
      totalFocusable === 0 ||
      effectiveFocusIndex < 0
    ) {
      handleFocusYChange(null);
    }
  }, [
    currentView.type,
    effectiveFocusIndex,
    handleFocusYChange,
    heroOwnsEnter,
    totalFocusable,
  ]);

  const footerHint = useMemo(() => {
    if (currentView.type !== "root" || heroOwnsEnter) {
      return undefined;
    }
    if (activeCard) {
      const parts: string[] = [];
      if (quickCardCount > 1) parts.push("←→ 切换卡片");
      parts.push(`Enter ${activeCard.primaryActionLabel}`);
      if (activeCard.secondaryActionLabel) {
        parts.push(`Ctrl+Enter ${activeCard.secondaryActionLabel}`);
      }
      if (visibleEntries.length > 0) parts.push("↓ 常用应用");
      return parts.join(" · ");
    }
    if (effectiveActiveIndex < 0) return undefined;
    const entry = visibleEntries[effectiveActiveIndex];
    if (!entry) return undefined;
    const hasChildren = Boolean(entry.item.children && entry.item.children.length > 0);
    if (entry.isChild || (hasChildren && expandedGroupIds.has(entry.item.id))) {
      return "↑↓ 选择 · Enter 执行 · ← 收起 · Esc 收起";
    }
    if (hasChildren) {
      return "↑↓ 选择 · Enter 执行 · → / Tab 展开 · Esc 隐藏";
    }
    return undefined;
  }, [
    activeCard,
    currentView.type,
    effectiveActiveIndex,
    expandedGroupIds,
    heroOwnsEnter,
    quickCardCount,
    visibleEntries,
  ]);

  // Window-wide capture-phase keyboard hierarchy
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        viewStackRef.current.length === 1 &&
        !confirmRef.current &&
        !updateNotesModalRef.current &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey
      ) {
        if (
          e.key.length === 1 ||
          e.key === "Process" ||
          e.key === "Dead" ||
          e.keyCode === 229
        ) {
          notifyUserTyped();
          if (
            (e.key === "Process" || e.key === "Dead" || e.keyCode === 229) &&
            document.activeElement !== inputRef.current
          ) {
            inputRef.current?.focus();
          }
        } else if (
          e.key === "ArrowLeft" ||
          e.key === "ArrowRight" ||
          e.key === "Home" ||
          e.key === "End" ||
          e.key === "Backspace"
        ) {
          typedSinceShownRef.current = true;
        }
      }
      if (isImeComposing(e)) return;

      // Ctrl+, opens Settings window from anywhere
      if (
        e.ctrlKey &&
        !e.altKey &&
        !e.shiftKey &&
        !e.metaKey &&
        (e.key === "," || e.code === "Comma")
      ) {
        e.preventDefault();
        e.stopPropagation();
        openSettingsWindow();
        return;
      }

      if (e.key === "Escape") {
        if (updateNotesModalRef.current) {
          e.preventDefault();
          e.stopPropagation();
          setShowUpdateNotesModal(false);
          requestAnimationFrame(() => {
            if (viewStackRef.current.length === 1) {
              inputRef.current?.focus();
            }
          });
          return;
        }
        if (confirmRef.current) {
          e.preventDefault();
          e.stopPropagation();
          resolveConfirm(false);
          return;
        }
        if (viewStackRef.current.length > 1) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (
          drawerExpanded &&
          (!autoExpandDrawer || effectiveDrawerActiveIndex >= 0)
        ) {
          setDrawerExpanded(false);
          setDrawerActiveIndex(-1);
          return;
        }
        if (expandedGroupIds.size > 0) {
          const curEntry =
            effectiveActiveIndex >= 0 ? visibleEntries[effectiveActiveIndex] : undefined;
          if (curEntry?.isChild && curEntry.parentId) {
            const parentIdx = displayItems.findIndex((r) => r.id === curEntry.parentId);
            if (parentIdx >= 0) {
              setActiveIndex(quickCardCount + parentIdx);
            }
          }
          setExpandedGroupIds(new Set());
          return;
        }
        if (isPreviewModeRef.current) {
          if (queryRef.current.length > 0) {
            handleQueryChange("");
          }
          return;
        }
        void hideWindow();
        return;
      }

      // Update notes modal intercepts all other keys while visible
      if (updateNotesModalRef.current) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      // Confirm modal intercepts all keys while visible
      if (confirmRef.current) {
        e.preventDefault();
        e.stopPropagation();
        if (
          (e.key === "Enter" || e.code === "NumpadEnter") &&
          !e.shiftKey &&
          !e.ctrlKey &&
          !e.altKey
        ) {
          resolveConfirm(true);
        }
        return;
      }

      // Let Level-2 SubView handle its own navigation keys, except universal Backspace-to-back
      if (currentView.type !== "root") {
        if (
          e.key === "Backspace" &&
          !e.ctrlKey &&
          !e.altKey &&
          !e.metaKey &&
          !e.shiftKey &&
          !e.repeat
        ) {
          if (document.querySelector(".kite-select-menu")) {
            return;
          }
          const activeEl = document.activeElement as HTMLElement | null;
          const isTextInput =
            activeEl instanceof HTMLTextAreaElement ||
            Boolean(activeEl?.isContentEditable) ||
            (activeEl instanceof HTMLInputElement &&
              !["checkbox", "radio", "button", "submit", "range", "file"].includes(
                activeEl.type
              ));
          if (!isTextInput) {
            e.preventDefault();
            e.stopPropagation();
            popSubView();
            return;
          }
          if (
            activeEl instanceof HTMLInputElement &&
            activeEl.value.length === 0 &&
            Date.now() - lastInputEditAtRef.current > 400
          ) {
            e.preventDefault();
            e.stopPropagation();
            popSubView();
            return;
          }
          if (activeEl instanceof HTMLInputElement && activeEl.value.length > 0) {
            lastInputEditAtRef.current = Date.now();
          }
        }
        return;
      }

      // Ctrl+R refreshes Argus process snapshot when querying Argus proc
      if (
        e.ctrlKey &&
        !e.altKey &&
        !e.shiftKey &&
        !e.metaKey &&
        (e.key.toLowerCase() === "r" || e.code === "KeyR")
      ) {
        const procAlias = registry
          .getEffectiveAlias(settings, "bridge-argus.process", "proc")
          .trim()
          .toLowerCase();
        const qLower = query.trimStart().toLowerCase();
        if (
          procAlias &&
          (qLower === procAlias || qLower.startsWith(`${procAlias} `))
        ) {
          e.preventDefault();
          e.stopPropagation();
          clearArgusProcCache();
          setAsyncForceTick((t) => t + 1);
          showToast("已刷新 Argus 进程快照");
          return;
        }
      }

      if (e.key === "ArrowDown") {
        if (heroDrawerCanNavigate) {
          e.preventDefault();
          refocusInput();
          if (!drawerExpanded) {
            setDrawerExpanded(true);
            setDrawerActiveIndex(heroDrawerItems.length > 0 ? 0 : -1);
          } else if (heroDrawerItems.length > 0) {
            setDrawerActiveIndex((prev) =>
              prev < 0 ? 0 : (prev + 1) % heroDrawerItems.length
            );
          }
          return;
        }
        if (totalFocusable > 0) {
          e.preventDefault();
          refocusInput();
          setNavSource("keyboard");
          if (heroOwnsEnter) {
            setHasMovedList(true);
            setActiveIndex(0);
          } else if (activeCardIndex >= 0) {
            setHasMovedList(true);
            if (activeCardIndex + 4 < quickCardCount) {
              setActiveIndex(activeCardIndex + 4);
            } else if (visibleEntries.length > 0) {
              setActiveIndex(quickCardCount);
            } else {
              triggerBoundaryBump("down");
            }
          } else if (totalFocusable === 1 || effectiveFocusIndex >= totalFocusable - 1) {
            setHasMovedList(true);
            if (totalFocusable === 1) {
              triggerBoundaryBump("down");
            } else {
              triggerBoundaryBump("down");
              setActiveIndex(0);
            }
          } else {
            setHasMovedList(true);
            setActiveIndex(effectiveFocusIndex + 1);
          }
        }
        return;
      }

      if (e.key === "ArrowUp") {
        if (heroDrawerCanNavigate && drawerExpanded) {
          e.preventDefault();
          refocusInput();
          if (effectiveDrawerActiveIndex <= 0) {
            setDrawerActiveIndex(-1);
            if (!autoExpandDrawer) {
              setDrawerExpanded(false);
            }
          } else {
            setDrawerActiveIndex((prev) => Math.max(0, prev - 1));
          }
          return;
        }
        if (heroExists && hasMovedList && effectiveFocusIndex === 0) {
          e.preventDefault();
          refocusInput();
          setHasMovedList(false);
          setActiveIndex(0);
          return;
        }
        if (totalFocusable > 0) {
          e.preventDefault();
          refocusInput();
          setNavSource("keyboard");
          setHasMovedList(true);
          if (activeCardIndex >= 0) {
            if (activeCardIndex - 4 >= 0) {
              setActiveIndex(activeCardIndex - 4);
            } else if (visibleEntries.length > 0) {
              triggerBoundaryBump("up");
              setActiveIndex(totalFocusable - 1);
            } else {
              triggerBoundaryBump("up");
            }
          } else if (effectiveFocusIndex === quickCardCount && quickCardCount > 0) {
            setActiveIndex(0);
          } else if (totalFocusable === 1 || effectiveFocusIndex <= 0) {
            triggerBoundaryBump("up");
            setActiveIndex(totalFocusable - 1);
          } else {
            setActiveIndex(effectiveFocusIndex - 1);
          }
        }
        return;
      }

      // Horizontal keyboard navigation on Quick Dashboard cards
      if (
        activeCardIndex >= 0 &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.shiftKey &&
        !e.metaKey
      ) {
        if (e.key === "ArrowRight") {
          e.preventDefault();
          setNavSource("keyboard");
          setActiveIndex((activeCardIndex + 1) % quickCardCount);
          return;
        }
        if (e.key === "ArrowLeft") {
          e.preventDefault();
          setNavSource("keyboard");
          setActiveIndex((activeCardIndex - 1 + quickCardCount) % quickCardCount);
          return;
        }
      }

      const selectedEntry =
        effectiveActiveIndex >= 0 ? visibleEntries[effectiveActiveIndex] : undefined;
      const selected = selectedEntry?.item;

      if (
        e.key === "ArrowRight" &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.shiftKey &&
        !e.metaKey &&
        !heroOwnsEnter &&
        selected?.children &&
        selected.children.length > 0
      ) {
        const el = inputRef.current;
        const atEnd =
          !el ||
          (el.selectionStart === el.selectionEnd &&
            (el.selectionStart ?? el.value.length) >= el.value.length);
        if (atEnd) {
          e.preventDefault();
          if (!expandedGroupIds.has(selected.id)) {
            toggleGroup(selected.id);
          } else {
            setNavSource("keyboard");
            setActiveIndex(quickCardCount + effectiveActiveIndex + 1);
          }
          return;
        }
      }

      if (
        e.key === "ArrowLeft" &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.shiftKey &&
        !e.metaKey &&
        !heroOwnsEnter &&
        selectedEntry
      ) {
        const el = inputRef.current;
        const atEnd =
          !el ||
          (el.selectionStart === el.selectionEnd &&
            (el.selectionStart ?? el.value.length) >= el.value.length);
        if (atEnd) {
          if (selectedEntry.isChild && selectedEntry.parentId) {
            e.preventDefault();
            const parentIdx = visibleEntries.findIndex(
              (entry) => entry.item.id === selectedEntry.parentId
            );
            toggleGroup(selectedEntry.parentId);
            if (parentIdx >= 0) setActiveIndex(quickCardCount + parentIdx);
            return;
          }
          if (
            selected?.children &&
            selected.children.length > 0 &&
            expandedGroupIds.has(selected.id)
          ) {
            e.preventDefault();
            toggleGroup(selected.id);
            return;
          }
        }
      }

      if (e.key === "Tab") {
        e.preventDefault();
        refocusInput();
        const candidate = (!heroOwnsEnter ? selected : undefined) ?? visibleEntries[0]?.item;
        if (!candidate) return;
        if (candidate.children && candidate.children.length > 0) {
          setConfirmPulseTick((t) => t + 1);
          toggleGroup(candidate.id);
          return;
        }
        if (typeof candidate.onTabComplete === "function") {
          void candidate.onTabComplete();
          return;
        }
        if (candidate.primaryActionLabel === "补全前缀") {
          void candidate.onPrimaryAction();
          return;
        }
        if (candidate.moduleId !== "mod-web-search") {
          handleQueryChange(candidate.title);
        }
        return;
      }

      // Hero primary & secondary actions checked BEFORE row-level Ctrl+Enter / Shift+Enter
      if (heroOwnsEnter && syncResult.hero?.status === "ok") {
        if (syncResult.hero.kind === "calculator") {
          if (
            copyHotkey &&
            syncResult.hero.onPrimaryAction &&
            matchesAccelerator(e, copyHotkey)
          ) {
            e.preventDefault();
            runProtectedAction(syncResult.hero.moduleId, syncResult.hero.onPrimaryAction);
            return;
          }
          if (
            backfillHotkey &&
            syncResult.hero.onSecondaryAction &&
            matchesAccelerator(e, backfillHotkey)
          ) {
            e.preventDefault();
            runProtectedAction(syncResult.hero.moduleId, syncResult.hero.onSecondaryAction);
            return;
          }
        } else if (
          (!drawerExpanded || effectiveDrawerActiveIndex < 0) &&
          (e.key === "Enter" || e.code === "NumpadEnter") &&
          !e.ctrlKey &&
          !e.altKey &&
          !e.metaKey
        ) {
          if (e.shiftKey) {
            if (syncResult.hero.onSecondaryAction) {
              e.preventDefault();
              runProtectedAction(
                syncResult.hero.moduleId,
                syncResult.hero.onSecondaryAction
              );
              return;
            }
          } else if (syncResult.hero.onPrimaryAction) {
            e.preventDefault();
            runProtectedAction(
              syncResult.hero.moduleId,
              syncResult.hero.onPrimaryAction
            );
            return;
          }
        }
      }

      // Alt+P: toggle pin on the currently selected app row
      if (
        e.altKey &&
        !e.ctrlKey &&
        !e.shiftKey &&
        !e.metaKey &&
        (e.code === "KeyP" || e.key.toLowerCase() === "p")
      ) {
        if (actionLockedRef.current) {
          e.preventDefault();
          return;
        }
        if (
          !heroOwnsEnter &&
          selected &&
          selected.id.startsWith("app:") &&
          selected.subtitle
        ) {
          e.preventDefault();
          e.stopPropagation();
          const itemKey = normalizePathKey(selected.subtitle);
          if (itemKey) {
            void togglePinItem(itemKey)
              .then((nextPins) => {
                setPinnedIds(nextPins);
                const isPinned = nextPins.some(
                  (p) => normalizePathKey(p) === itemKey
                );
                showHud(isPinned ? "已置顶" : "已取消置顶", "success");
              })
              .catch((err) => {
                showToast(
                  err instanceof Error ? err.message : String(err),
                  true
                );
              });
          }
          return;
        }
      }

      // Ctrl+Shift+Enter: run selected row as administrator
      if (
        e.ctrlKey &&
        e.shiftKey &&
        !e.altKey &&
        !e.metaKey &&
        (e.key === "Enter" || e.code === "NumpadEnter")
      ) {
        if (!heroOwnsEnter && selected?.onAdminAction) {
          e.preventDefault();
          runProtectedAction(selected.moduleId, selected.onAdminAction);
        }
        return;
      }

      // Shift+Enter: drawer secondary action or row copy/shift action
      if (
        e.shiftKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        (e.key === "Enter" || e.code === "NumpadEnter")
      ) {
        if (actionLockedRef.current) {
          e.preventDefault();
          return;
        }
        if (drawerExpanded && effectiveDrawerActiveIndex >= 0) {
          const dItem = heroDrawerItems[effectiveDrawerActiveIndex];
          if (dItem?.onSecondarySelect) {
            e.preventDefault();
            runProtectedAction(syncResult.hero?.moduleId, dItem.onSecondarySelect);
            return;
          }
        }
        if (activeCard?.onSecondaryAction) {
          e.preventDefault();
          runProtectedAction(activeCard.moduleId, activeCard.onSecondaryAction);
          return;
        }
        if (!heroOwnsEnter && selected?.onShiftAction) {
          e.preventDefault();
          runProtectedAction(selected.moduleId, selected.onShiftAction);
          return;
        }
        if (!heroOwnsEnter && selected?.onSecondaryAction) {
          e.preventDefault();
          runProtectedAction(selected.moduleId, selected.onSecondaryAction);
          return;
        }
      }

      // Ctrl+Enter: selected row secondary action (e.g., Arke open folder)
      if (
        e.ctrlKey &&
        !e.shiftKey &&
        !e.altKey &&
        (e.key === "Enter" || e.code === "NumpadEnter")
      ) {
        if (actionLockedRef.current) {
          e.preventDefault();
          return;
        }
        if (activeCard?.onSecondaryAction) {
          e.preventDefault();
          runProtectedAction(activeCard.moduleId, activeCard.onSecondaryAction);
          return;
        }
        if (!heroOwnsEnter && selected?.onSecondaryAction) {
          e.preventDefault();
          runProtectedAction(selected.moduleId, selected.onSecondaryAction);
          return;
        }
      }

      if (
        (e.key === "Enter" || e.code === "NumpadEnter") &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        const focusedEl = document.activeElement as HTMLElement | null;
        if (focusedEl && focusedEl.classList.contains("hotkey-trigger")) {
          return;
        }
        if (actionLockedRef.current) {
          e.preventDefault();
          return;
        }
        if (drawerExpanded && effectiveDrawerActiveIndex >= 0) {
          const dItem = heroDrawerItems[effectiveDrawerActiveIndex];
          if (dItem) {
            e.preventDefault();
            runProtectedAction(syncResult.hero?.moduleId, dItem.onSelect);
            return;
          }
        }
        if (
          heroOwnsEnter &&
          syncResult.hero?.status === "ok" &&
          syncResult.hero.onPrimaryAction
        ) {
          const allowPlainEnter =
            syncResult.hero.kind !== "calculator" ||
            normalizeAccelerator(copyHotkey).toLowerCase() === "enter";
          if (allowPlainEnter) {
            e.preventDefault();
            runProtectedAction(syncResult.hero.moduleId, syncResult.hero.onPrimaryAction);
          }
          return;
        }
        if (activeCard) {
          e.preventDefault();
          runProtectedAction(activeCard.moduleId, activeCard.onPrimaryAction);
          return;
        }
        if (selected) {
          e.preventDefault();
          runProtectedAction(selected.moduleId, selected.onPrimaryAction);
          return;
        }
      }

      // Auto-refocus SearchBar input if focus drifted onto another element
      if (
        document.activeElement !== inputRef.current &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey
      ) {
        const el = inputRef.current;
        if (e.key.length === 1) {
          e.preventDefault();
          const cur = queryRef.current;
          const start = el?.selectionStart ?? cur.length;
          const end = el?.selectionEnd ?? start;
          const nextVal = cur.slice(0, start) + e.key + cur.slice(end);
          el?.focus();
          handleQueryChange(nextVal);
          requestAnimationFrame(() => {
            const nextPos = start + e.key.length;
            inputRef.current?.setSelectionRange(nextPos, nextPos);
          });
        } else if (e.key === "Backspace") {
          e.preventDefault();
          const cur = queryRef.current;
          el?.focus();
          if (cur.length > 0) {
            const start = el?.selectionStart ?? cur.length;
            const end = el?.selectionEnd ?? start;
            const nextVal =
              end > start
                ? cur.slice(0, start) + cur.slice(end)
                : cur.slice(0, Math.max(0, start - 1)) + cur.slice(start);
            const nextPos = end > start ? start : Math.max(0, start - 1);
            handleQueryChange(nextVal);
            requestAnimationFrame(() => {
              inputRef.current?.setSelectionRange(nextPos, nextPos);
            });
          }
        } else if (e.key === "Dead") {
          el?.focus();
        }
      }
    };

    const onEscapeBubble = (e: KeyboardEvent) => {
      if (isImeComposing(e) || confirmRef.current || updateNotesModalRef.current) return;
      if (e.key === "Escape" && !e.defaultPrevented && viewStackRef.current.length > 1) {
        e.preventDefault();
        popSubView();
      }
    };

    const onInputTrack = () => {
      lastInputEditAtRef.current = Date.now();
    };
    window.addEventListener("input", onInputTrack, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keydown", onEscapeBubble, false);
    return () => {
      window.removeEventListener("input", onInputTrack, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keydown", onEscapeBubble, false);
    };
  }, [
    activeCard,
    activeCardIndex,
    autoExpandDrawer,
    backfillHotkey,
    copyHotkey,
    currentView.type,
    displayItems,
    drawerExpanded,
    effectiveActiveIndex,
    effectiveDrawerActiveIndex,
    effectiveFocusIndex,
    expandedGroupIds,
    handleQueryChange,
    hasMovedList,
    heroDrawerCanNavigate,
    heroDrawerItems,
    heroExists,
    heroOwnsEnter,
    hideWindow,
    notifyUserTyped,
    openSettingsWindow,
    popSubView,
    query,
    quickCardCount,
    refocusInput,
    registry,
    resolveConfirm,
    runProtectedAction,
    settings,
    showHud,
    toggleGroup,
    totalFocusable,
    triggerBoundaryBump,
    visibleEntries,
    showToast,
    syncResult.hero,
  ]);

  const handleLauncherMouseDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (viewStackRef.current.length > 1) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.tagName === "OPTION" ||
        target.closest("[data-kite-select]") ||
        target.closest("[data-tauri-drag-region]") ||
        target.closest(".overlay-thumb") ||
        target.closest(".script-pre")
      ) {
        return;
      }
      e.preventDefault();
      inputRef.current?.focus();
    },
    []
  );

  const isSolid = settings.core.appearance.material === "solid";
  const isMica = settings.core.appearance.material === "mica";
  const glassPreset = settings.core.appearance.glassPreset || "native";
  const specularRimOn = settings.core.appearance.specularRim !== false;
  const keyboardFxOn = settings.core.appearance.keyboardFx !== false;
  const contrastGuardOn = settings.core.appearance.contrastGuard !== false;
  const opticalIconOn = settings.core.appearance.opticalIconBalance !== false;
  const scopeColor = useMemo(() => detectQueryScopeColor(query), [query]);
  const showUpdateBanner = Boolean(
    currentView.type === "root" &&
      updateStatus?.hasUpdate &&
      updateStatus.latestVersion &&
      updateStatus.latestVersion !== settings.core.general.dismissedUpdateVersion
  );

  const handleBannerInstallUpdate = useCallback(async () => {
    if (installingUpdate) return;
    setInstallingUpdate(true);
    setUpdateProgress({ downloaded: 0, total: null });
    try {
      await installAppUpdate();
      showHud("更新已安装，正在重启 Alight…", "success");
      await relaunch();
    } catch (err) {
      showToast(
        `更新失败：${err instanceof Error ? err.message : String(err)}`,
        true,
        4200
      );
    } finally {
      setInstallingUpdate(false);
      setUpdateProgress(null);
    }
  }, [installingUpdate, showHud, showToast]);

  const handleBannerDismissUpdate = useCallback(async () => {
    const ver = updateStatus?.latestVersion;
    if (!ver) return;
    try {
      const next = await updateCoreGeneral({
        ...settingsRef.current.core.general,
        dismissedUpdateVersion: ver,
      });
      settingsRef.current = next;
      setSettings(next);
    } catch {
      // ignore persistence error
    }
  }, [updateStatus?.latestVersion]);

  const handleBannerViewUpdate = useCallback(() => {
    setShowUpdateNotesModal(true);
  }, []);

  const closeUpdateNotesModal = useCallback(() => {
    setShowUpdateNotesModal(false);
    requestAnimationFrame(() => {
      if (viewStackRef.current.length === 1) {
        inputRef.current?.focus();
      }
    });
  }, []);

  return (
    <div
      ref={launcherRef}
      className={`launcher ${isSolid ? "is-solid" : isMica ? "is-mica" : ""} ${!isVisible ? "is-hidden" : ""}`}
      data-preset={isSolid ? "solid" : glassPreset}
      data-rim={specularRimOn ? "on" : "off"}
      data-kbd-fx={keyboardFxOn ? "on" : "off"}
      data-contrast-guard={contrastGuardOn ? "on" : "off"}
      data-optical-icon={opticalIconOn ? "on" : "off"}
      data-mod-held={heldModifier ?? undefined}
      data-preview={isPreviewMode ? "on" : undefined}
      onMouseDown={handleLauncherMouseDown}
    >
      <div className="launcher-glass-sheen" aria-hidden="true" />
      <div className="launcher-kbd-rim-aura" aria-hidden="true" />
      {currentView.type === "subview" ? (
        <ModuleSubView
          entry={currentView}
          settings={settings}
          isConfirmOpen={Boolean(confirmState)}
          shownTick={shownTick}
          onBack={popSubView}
          onShowToast={showToast}
          onRequestConfirm={requestConfirm}
        />
      ) : (
        <>
          <SearchBar
            inputRef={inputRef}
            value={query}
            toggleHotkey={toggleHotkey}
            scopeColor={scopeColor}
            disableDrag={isPreviewMode}
            onChange={handleQueryChange}
            onCompositionStart={() => {
              notifyUserTyped();
              setIsComposing(true);
            }}
            onCompositionEnd={() => {
              setIsComposing(false);
            }}
          />

          <OverlayScrollbar>
            <div className="launcher-body">
              {syncResult.hero && (
                <HeroCard
                  hero={syncResult.hero}
                  copyHotkey={copyHotkey}
                  backfillHotkey={backfillHotkey}
                  expanded={drawerExpanded}
                  drawerActiveIndex={effectiveDrawerActiveIndex}
                  autoExpand={autoExpandDrawer}
                  onToggleExpand={() => {
                    setDrawerExpanded((prev) => {
                      const next = !prev;
                      if (!next) setDrawerActiveIndex(-1);
                      return next;
                    });
                    refocusInput();
                  }}
                  onToggleAutoExpand={() => {
                    setAutoExpandDrawer((prev) => !prev);
                    refocusInput();
                  }}
                  onClearHistory={() => {
                    calcHistoryRef.current = [];
                    setCalcHistory([]);
                    clearCalcHistory();
                    setDrawerActiveIndex(-1);
                    refocusInput();
                  }}
                  onHoverDrawerIndex={(idx) => {
                    setDrawerActiveIndex(idx);
                  }}
                  onSelectDrawerIndex={(idx) => {
                    const item = heroDrawerItems[idx];
                    if (item) {
                      runProtectedAction(syncResult.hero?.moduleId, item.onSelect);
                    }
                    refocusInput();
                  }}
                  onExecuteHero={() => {
                    if (syncResult.hero?.onPrimaryAction) {
                      runProtectedAction(
                        syncResult.hero.moduleId,
                        syncResult.hero.onPrimaryAction
                      );
                    }
                  }}
                  onRefocusInput={refocusInput}
                />
              )}

              {isAsyncLoading && (
                <div className="async-status-row" aria-live="polite">
                  <span className="async-status-pill">
                    <span className="async-dot" aria-hidden="true" />
                    <span>
                      {isDocSearchQuery ? "正在检索本地文档正文…" : "正在查询…"}
                    </span>
                  </span>
                </div>
              )}

              {quickCardCount > 0 && (
                <QuickDashboardGrid
                  cards={quickDashboardCards}
                  activeCardIndex={activeCardIndex}
                  shouldScrollActive={navSource === "keyboard"}
                  isKeyboardNav={navSource === "keyboard"}
                  shownTick={shownTick}
                  keyboardFx={keyboardFxOn}
                  confirmPulseTick={confirmPulseTick}
                  onFocusYChange={handleFocusYChange}
                  onHoverCard={(idx) => {
                    setNavSource("mouse");
                    setActiveIndex(idx);
                    if (!heroExists) {
                      setHasMovedList(true);
                    }
                  }}
                  onExecuteCard={(card) => {
                    runProtectedAction(card.moduleId, card.onPrimaryAction);
                  }}
                />
              )}

              <ResultList
                items={displayItems}
                activeIndex={heroOwnsEnter ? -1 : effectiveActiveIndex}
                shouldScrollActive={navSource === "keyboard"}
                isKeyboardNav={navSource === "keyboard"}
                hasQuickGridAbove={quickCardCount > 0}
                shownTick={shownTick}
                hasAppsLoaded={hasAppsLoaded}
                query={query}
                isAsyncLoading={isAsyncLoading}
                hideEmptyState={
                  Boolean(syncResult.hero) ||
                  quickCardCount > 0 ||
                  (isEmptyRootQuery && !showEmptyDashboard)
                }
                expandedGroupIds={expandedGroupIds}
                keyboardFx={keyboardFxOn}
                confirmPulseTick={confirmPulseTick}
                boundaryBump={boundaryBump}
                onFocusYChange={handleFocusYChange}
                onToggleGroup={toggleGroup}
                onHoverIndex={(idx) => {
                  setNavSource("mouse");
                  setActiveIndex(quickCardCount + idx);
                  if (!heroExists) {
                    setHasMovedList(true);
                  }
                }}
                onExecuteItem={(item) => {
                  runProtectedAction(item.moduleId, item.onPrimaryAction);
                }}
              />
            </div>
          </OverlayScrollbar>
        </>
      )}

      {showUpdateBanner && updateStatus?.latestVersion && (
        <div
          className="update-banner"
          role="status"
          aria-live="polite"
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <span className="update-banner-dot" aria-hidden="true" />
          <span className="update-banner-text tabular-nums">
            {installingUpdate
              ? updateProgress?.stage === "installing"
                ? `正在后台静默升级至 v${updateStatus.latestVersion} 并重启…`
                : updateProgress?.total
                ? `正在下载 v${updateStatus.latestVersion}（${Math.min(
                    100,
                    Math.round((updateProgress.downloaded / updateProgress.total) * 100)
                  )}%）`
                : `正在下载并升级 v${updateStatus.latestVersion}…`
              : `发现新版本 v${updateStatus.latestVersion}`}
          </span>
          <div className="update-banner-actions">
            <button
              type="button"
              className="update-banner-btn is-primary"
              disabled={installingUpdate}
              onClick={() => void handleBannerInstallUpdate()}
            >
              {installingUpdate ? "更新中…" : "立即更新"}
            </button>
            <button
              type="button"
              className="update-banner-btn"
              disabled={installingUpdate}
              onClick={handleBannerViewUpdate}
            >
              查看详情
            </button>
            <button
              type="button"
              className="update-banner-btn is-muted"
              disabled={installingUpdate}
              onClick={() => void handleBannerDismissUpdate()}
            >
              暂不更新
            </button>
          </div>
        </div>
      )}

      <FooterBar
        memoryMb={memoryMb}
        showMemoryInFooter={settings.core.appearance.showMemoryInFooter}
        hintText={footerHint}
        onOpenSettings={openSettingsWindow}
      />

      {showUpdateNotesModal && updateStatus?.hasUpdate && updateStatus.latestVersion && (
        <div
          className="confirm-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="launcher-update-notes-title"
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.target === e.currentTarget) {
              closeUpdateNotesModal();
            }
          }}
        >
          <div
            className="update-notes-dialog"
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            <div className="update-notes-head">
              <div className="update-notes-head-lead">
                <span className="update-banner-dot" aria-hidden="true" />
                <h3 id="launcher-update-notes-title">
                  发现新版本 v{updateStatus.latestVersion}
                </h3>
              </div>
              <button
                type="button"
                className="update-notes-close"
                aria-label="关闭更新说明"
                onClick={closeUpdateNotesModal}
              >
                ×
              </button>
            </div>

            <OverlayScrollbar className="update-notes-scroll" maxHeight={260}>
              <div className="update-notes-content">
                <ReleaseNotesBody
                  notes={updateStatus.notes}
                  fallbackVersion={updateStatus.latestVersion}
                  pubDate={updateStatus.pubDate}
                />
              </div>
            </OverlayScrollbar>

            <div className="update-notes-foot">
              <button
                type="button"
                className="update-banner-btn is-muted"
                disabled={installingUpdate}
                onClick={() => {
                  setShowUpdateNotesModal(false);
                  void handleBannerDismissUpdate();
                }}
              >
                暂不更新
              </button>
              <div className="update-notes-foot-right">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={installingUpdate}
                  onClick={closeUpdateNotesModal}
                >
                  关闭 (Esc)
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={installingUpdate}
                  onClick={() => void handleBannerInstallUpdate()}
                >
                  {installingUpdate
                    ? updateProgress?.stage === "installing"
                      ? "正在安装并重启…"
                      : updateProgress?.total
                      ? `下载 ${Math.min(
                          100,
                          Math.round(
                            (updateProgress.downloaded / updateProgress.total) * 100
                          )
                        )}%`
                      : "更新中…"
                    : "立即更新并重启"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {confirmState && (
        <div
          className="confirm-backdrop"
          role="dialog"
          aria-modal="true"
          onMouseDown={(e) => {
            e.preventDefault();
            if (e.target === e.currentTarget) {
              resolveConfirm(false);
            }
          }}
        >
          <div
            className="confirm-dialog"
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            <div className="confirm-title">{confirmState.options.title}</div>
            <div className="confirm-msg">{confirmState.options.message}</div>
            <div className="confirm-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => resolveConfirm(false)}
              >
                取消 (Esc)
              </button>
              <button
                type="button"
                className={confirmState.options.danger ? "btn-danger" : "btn-primary"}
                onClick={() => resolveConfirm(true)}
              >
                {confirmState.options.confirmLabel || "确认"} (Enter)
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className={`toast ${toast.warn ? "is-warn" : ""}`} role="status">
          {toast.text}
        </div>
      )}
    </div>
  );
};

export default App;
