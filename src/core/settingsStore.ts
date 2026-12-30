import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { ALL_MODULES } from "../modules";
import type {
  AppSettings,
  AppUsageMap,
  BackupSnapshotEntry,
  ClashInitOverrideResult,
  ClashOverrideOptions,
  CommandScope,
  CoreAppearanceSettings,
  CoreBackupSettings,
  CoreGeneralSettings,
  FxRatesPayload,
  HotkeyMutationResult,
  JustUpdatedInfo,
  KitepackInspectResult,
  KitepackRestoreResult,
  MemoryBreakdown,
  SyncFolderSuggestion,
  UpdateCheckResult,
} from "./types";

export type CommandStatus =
  | "bound"
  | "empty"
  | "paused-mod"
  | "paused-cmd"
  | "conflict";

/**
 * Mirrors Rust defaults for all 10 modules and commands.
 */
export const DEFAULT_SETTINGS: AppSettings = {
  version: 2,
  core: {
    general: {
      launchAtStartup: false,
      hideOnBlur: true,
      multiMonitorMode: "cursor",
      clearQueryOnHide: false,
      toggleHotkey: "Alt+Space",
      keepQueryModules: ["mod-calculator", "mod-quick-tools"],
      idleMemoryMode: "standby",
      idleDestroyMinutes: 3,
      defaultInputMethod: "en",
      onboardingCompleted: false,
      showEmptyStateDashboard: true,
      dashboardQuickModules: ["mod-clash-rules"],
      dashboardShowApps: true,
      dashboardAppLimit: 5,
      updateCheckAuto: true,
      updateMirrorPrefix: "",
      lastUpdateCheckAt: null,
      dismissedUpdateVersion: null,
    },
    appearance: {
      themeMode: "system",
      material: "acrylic",
      glassOpacity: 0.34,
      accentColor: "#38bdf8",
      showMemoryInFooter: true,
      glassPreset: "native",
      specularRim: true,
      keyboardFx: true,
      contrastGuard: true,
      opticalIconBalance: true,
    },
    backup: {
      autoBackupOnExit: false,
      syncDir: "",
      keepSnapshots: 10,
      includeSettings: true,
      includeScripts: true,
      includeUsage: true,
      preserveLocalPaths: true,
      lastBackupAt: null,
      lastBackupPath: null,
    },
  },
  modules: {
    "mod-app-launcher": {
      enabled: true,
      config: {
        enablePinyin: true,
        openFolderWithArke: true,
        customDirs: [],
        shortcuts: [
          {
            id: "mod-app-launcher.wechat",
            title: "快速启动微信",
            appPath: "",
          },
        ],
      },
    },
    "mod-calculator": {
      enabled: true,
      config: {
        precision: 6,
        thousandsSeparator: true,
        persistHistory: true,
        maxHistory: 30,
      },
    },
    "mod-web-search": {
      enabled: true,
      config: {
        fallbackEnabled: true,
        fallbackPrefix: "g",
        engines: [
          {
            id: "mod-web-search.google",
            prefix: "g",
            label: "Google 搜索",
            subtitle: "输入关键词直接用 Google 搜索",
            url: "https://www.google.com/search?q={query}",
            color: "#4285f4",
            badgeText: "G",
            enabled: true,
          },
          {
            id: "mod-web-search.bilibili",
            prefix: "b",
            label: "哔哩哔哩搜索",
            subtitle: "输入关键词在哔哩哔哩搜索视频",
            url: "https://search.bilibili.com/all?keyword={query}",
            color: "#fb7299",
            badgeText: "B",
            enabled: true,
          },
          {
            id: "mod-web-search.github",
            prefix: "gh",
            label: "GitHub 搜索",
            subtitle: "输入关键词在 GitHub 搜索项目",
            url: "https://github.com/search?q={query}",
            color: "#8b949e",
            badgeText: "GH",
            enabled: true,
          },
        ],
      },
    },
    "mod-quick-tools": {
      enabled: true,
      config: {
        basePx: 16,
        copyColorFormat: "hex",
        enableLiveFx: true,
        defaultTargetCurrency: "CNY",
      },
    },
    "mod-run": {
      enabled: true,
      config: {
        defaultShell: "powershell",
        defaultMode: "output",
        presets: [
          {
            id: "mod-run.preset_flushdns",
            title: "刷新 DNS 缓存",
            command: "ipconfig /flushdns",
            shell: "cmd",
            mode: "output",
          },
          {
            id: "mod-run.preset_ports",
            title: "查看本机监听端口",
            command: "netstat -ano | findstr LISTENING",
            shell: "cmd",
            mode: "output",
          },
        ],
      },
    },
    "mod-system-actions": {
      enabled: true,
      config: {
        confirmDanger: true,
      },
    },
    "mod-bluetooth": {
      enabled: true,
      config: {},
    },
    "mod-recent-files": {
      enabled: true,
      config: {},
    },
    "mod-private-vault": {
      enabled: true,
      config: {
        autoLockEnabled: true,
        autoLockMinutes: 15,
        backupEnabled: false,
        backupIntervalUnit: "days",
        backupIntervalValue: 7,
        backupKeep: 3,
        backupDir: "",
      },
    },
    "mod-clash-rules": {
      enabled: true,
      config: {
        overridePath: "",
        defaultProxy: "DIRECT",
        autoReloadCore: true,
      },
    },
    "mod-script-commands": {
      enabled: true,
      config: {
        scriptDirs: [],
      },
    },
    "bridge-arke": {
      enabled: false,
      config: {
        binaryPath: "",
      },
    },
    "bridge-tools3000": {
      enabled: false,
      config: {
        binaryPath: "",
        fileSearchEngine: "tools3000",
      },
    },
    "bridge-argus": {
      enabled: false,
      config: {
        binaryPath: "",
      },
    },
    "bridge-tailremote": {
      enabled: false,
      config: {
        binaryPath: "",
      },
    },
    "bridge-mi-hyperconnect": {
      enabled: false,
      config: {
        binaryPath: "",
      },
    },
  },
  commands: {
    "mod-app-launcher.wechat": {
      enabled: true,
      alias: "wx",
      hotkey: "Alt+W",
      scope: "global",
    },
    "mod-calculator.copy": {
      enabled: true,
      hotkey: "Enter",
      scope: "window",
    },
    "mod-calculator.backfill": {
      enabled: true,
      hotkey: "Shift+Enter",
      scope: "window",
    },
    "mod-web-search.google": {
      enabled: true,
      alias: "g",
      hotkey: "Alt+G",
      scope: "global",
    },
    "mod-web-search.bilibili": {
      enabled: true,
      alias: "b",
      hotkey: "Alt+B",
      scope: "global",
    },
    "mod-web-search.github": {
      enabled: true,
      alias: "gh",
      hotkey: "",
      scope: "global",
    },
    "mod-run.open": {
      enabled: true,
      alias: ".",
      hotkey: "",
      scope: "global",
    },
    "mod-run.history": {
      enabled: true,
      alias: "",
      hotkey: "",
      scope: "global",
    },
    "mod-run.preset_flushdns": {
      enabled: true,
      alias: "dns",
      hotkey: "",
      scope: "global",
    },
    "mod-run.preset_ports": {
      enabled: true,
      alias: "ports",
      hotkey: "",
      scope: "global",
    },
    "mod-system-actions.lock": {
      enabled: true,
      alias: "lock",
      hotkey: "",
      scope: "global",
    },
    "mod-system-actions.sleep": {
      enabled: true,
      alias: "sleep",
      hotkey: "",
      scope: "global",
    },
    "mod-system-actions.trash": {
      enabled: true,
      alias: "trash",
      hotkey: "",
      scope: "global",
    },
    "mod-system-actions.mute": {
      enabled: true,
      alias: "mute",
      hotkey: "",
      scope: "global",
    },
    "mod-system-actions.logs": {
      enabled: true,
      alias: "logs",
      hotkey: "",
      scope: "global",
    },
    "mod-system-actions.settings_open": {
      enabled: true,
      hotkey: "",
      scope: "global",
    },
    "mod-bluetooth.list": {
      enabled: true,
      alias: "bt",
      hotkey: "",
      scope: "global",
    },
    "mod-recent-files.open": {
      enabled: true,
      hotkey: "",
      scope: "global",
    },
    "mod-clash-rules.toggle": {
      enabled: true,
      alias: "proxy",
      hotkey: "",
      scope: "global",
    },
    "mod-clash-rules.sysproxy": {
      enabled: true,
      alias: "sysproxy",
      hotkey: "",
      scope: "global",
    },
    "mod-clash-rules.tun": {
      enabled: true,
      alias: "tun",
      hotkey: "",
      scope: "global",
    },
    "mod-private-vault.open": {
      enabled: true,
      alias: "pv",
      hotkey: "",
      scope: "global",
    },
    "mod-private-vault.unlock": {
      enabled: true,
      alias: "unlock",
      hotkey: "",
      scope: "global",
    },
    "mod-private-vault.lock": {
      enabled: true,
      alias: "pvlock",
      hotkey: "",
      scope: "global",
    },
    "mod-private-vault.status": {
      enabled: true,
      alias: "vault",
      hotkey: "",
      scope: "global",
    },
    "mod-clash-rules.add": {
      enabled: true,
      alias: "rule",
      hotkey: "",
      scope: "global",
    },
    "mod-clash-rules.manage": {
      enabled: true,
      alias: "clash",
      hotkey: "",
      scope: "global",
    },
    "bridge-arke.search": {
      enabled: true,
      alias: "f",
      hotkey: "",
      scope: "global",
    },
    "bridge-arke.state": {
      enabled: true,
      alias: "arke",
      hotkey: "",
      scope: "global",
    },
    "bridge-tools3000.search": {
      enabled: true,
      alias: "f",
      hotkey: "",
      scope: "global",
    },
    "bridge-tools3000.todo": {
      enabled: true,
      alias: "todo",
      hotkey: "",
      scope: "global",
    },
    "bridge-tools3000.content": {
      enabled: true,
      alias: "doc",
      hotkey: "",
      scope: "global",
    },
    "bridge-argus.overview": {
      enabled: true,
      alias: "sys",
      hotkey: "",
      scope: "global",
    },
    "bridge-argus.process": {
      enabled: true,
      alias: "proc",
      hotkey: "",
      scope: "global",
    },
    "bridge-tailremote.status": {
      enabled: true,
      alias: "tr",
      hotkey: "",
      scope: "global",
    },
    "bridge-tailremote.connect": {
      enabled: true,
      alias: "trc",
      hotkey: "",
      scope: "global",
    },
    "bridge-tailremote.toggle": {
      enabled: true,
      alias: "",
      hotkey: "",
      scope: "global",
    },
    "bridge-tailremote.direct": {
      enabled: true,
      alias: "",
      hotkey: "",
      scope: "global",
    },
    "bridge-tailremote.panel": {
      enabled: true,
      alias: "",
      hotkey: "",
      scope: "global",
    },
    "bridge-tailremote.wake": {
      enabled: true,
      alias: "wake",
      hotkey: "",
      scope: "global",
    },
    "bridge-tailremote.display": {
      enabled: true,
      alias: "vdisp",
      hotkey: "",
      scope: "global",
    },
    "bridge-mi-hyperconnect.status": {
      enabled: true,
      alias: "mi",
      hotkey: "",
      scope: "global",
    },
    "bridge-mi-hyperconnect.send": {
      enabled: true,
      alias: "misend",
      hotkey: "",
      scope: "global",
    },
    "bridge-mi-hyperconnect.toggle": {
      enabled: true,
      alias: "",
      hotkey: "",
      scope: "global",
    },
    "bridge-mi-hyperconnect.receive_dir": {
      enabled: true,
      alias: "",
      hotkey: "",
      scope: "global",
    },
    "bridge-mi-hyperconnect.settings": {
      enabled: true,
      alias: "",
      hotkey: "",
      scope: "global",
    },
  },
};

export function getSettings(): Promise<AppSettings> {
  return invoke<AppSettings>("get_settings");
}

export function getHotkeyConflicts(): Promise<string[]> {
  return invoke<string[]>("get_hotkey_conflicts");
}

export function updateCoreGeneral(
  general: CoreGeneralSettings
): Promise<AppSettings> {
  return invoke<AppSettings>("update_core_general", { general });
}

export function setLaunchAtStartup(enabled: boolean): Promise<AppSettings> {
  return invoke<AppSettings>("set_launch_at_startup", { enabled });
}

export function updateCoreAppearance(
  appearance: CoreAppearanceSettings
): Promise<AppSettings> {
  return invoke<AppSettings>("update_core_appearance", { appearance });
}

export function updateCoreBackup(
  backup: CoreBackupSettings
): Promise<AppSettings> {
  return invoke<AppSettings>("update_core_backup", { backup });
}

export function detectSyncFolders(): Promise<SyncFolderSuggestion[]> {
  return invoke<SyncFolderSuggestion[]>("detect_sync_folders");
}

export function pickLocalFolder(): Promise<string | null> {
  return invoke<string | null>("pick_local_folder");
}

export function pickOpenKitepack(): Promise<string | null> {
  return invoke<string | null>("pick_open_kitepack");
}

export function pickSaveKitepack(defaultName?: string): Promise<string | null> {
  return invoke<string | null>("pick_save_kitepack", {
    defaultName: defaultName ?? null,
  });
}

export function exportKitepack(targetPath: string): Promise<AppSettings> {
  return invoke<AppSettings>("export_kitepack", { targetPath });
}

export function createBackupSnapshot(): Promise<{
  path: string;
  settings: AppSettings;
}> {
  return invoke<{ path: string; settings: AppSettings }>(
    "create_backup_snapshot"
  );
}

export function listBackupSnapshots(): Promise<BackupSnapshotEntry[]> {
  return invoke<BackupSnapshotEntry[]>("list_backup_snapshots");
}

export function deleteBackupSnapshot(path: string): Promise<void> {
  return invoke<void>("delete_backup_snapshot", { path });
}

export function inspectKitepack(path: string): Promise<KitepackInspectResult> {
  return invoke<KitepackInspectResult>("inspect_kitepack", { path });
}

export function restoreKitepack(params: {
  path: string;
  preserveLocalPaths: boolean;
  restoreSettings: boolean;
  restoreScripts: boolean;
  restoreUsage: boolean;
}): Promise<KitepackRestoreResult> {
  return invoke<KitepackRestoreResult>("restore_kitepack", params);
}

export function openBackupDir(path: string): Promise<void> {
  return invoke<void>("open_backup_dir", { path });
}

export function setToggleHotkey(
  accelerator: string
): Promise<HotkeyMutationResult> {
  return invoke<HotkeyMutationResult>("set_toggle_hotkey", { accelerator });
}

export function toggleModule(
  moduleId: string,
  enabled: boolean
): Promise<AppSettings> {
  return invoke<AppSettings>("toggle_module", { moduleId, enabled });
}

export function updateModuleConfig(
  moduleId: string,
  config: Record<string, unknown>
): Promise<AppSettings> {
  return invoke<AppSettings>("update_module_config", { moduleId, config });
}

export function updateCommandState(
  commandId: string,
  enabled?: boolean,
  alias?: string
): Promise<AppSettings> {
  return invoke<AppSettings>("update_command_state", {
    commandId,
    enabled,
    alias,
  });
}

export function setCommandHotkey(
  commandId: string,
  accelerator: string
): Promise<HotkeyMutationResult> {
  return invoke<HotkeyMutationResult>("set_command_hotkey", {
    commandId,
    accelerator,
  });
}

export function pauseGlobalHotkeys(paused: boolean): Promise<void> {
  return invoke<void>("pause_global_hotkeys", { paused });
}

export function upsertDynamicCommand(
  commandId: string,
  enabled: boolean,
  alias: string,
  hotkey: string,
  scope: CommandScope = "global"
): Promise<HotkeyMutationResult> {
  return invoke<HotkeyMutationResult>("upsert_dynamic_command", {
    commandId,
    enabled,
    alias,
    hotkey,
    scope,
  });
}

export function deleteDynamicCommand(commandId: string): Promise<AppSettings> {
  return invoke<AppSettings>("delete_dynamic_command", { commandId });
}

export function getAppUsage(): Promise<AppUsageMap> {
  return invoke<AppUsageMap>("get_app_usage");
}

export function getPinnedItems(): Promise<string[]> {
  return invoke<string[]>("get_pinned_items");
}

export function togglePinItem(itemId: string): Promise<string[]> {
  return invoke<string[]>("toggle_pin_item", { itemId });
}

export function subscribePinsUpdated(
  cb: (pins: string[]) => void
): Promise<UnlistenFn> {
  return listen<string[]>("launcher://pins-updated", (event) => {
    cb(event.payload);
  });
}

export function checkAppUpdate(silent = false): Promise<UpdateCheckResult> {
  return invoke<UpdateCheckResult>("check_app_update", { silent });
}

export function getUpdateStatus(): Promise<UpdateCheckResult | null> {
  return invoke<UpdateCheckResult | null>("get_update_status");
}

export function takeJustUpdatedInfo(): Promise<JustUpdatedInfo | null> {
  return invoke<JustUpdatedInfo | null>("take_just_updated_info");
}

export function installAppUpdate(): Promise<void> {
  return invoke<void>("install_app_update");
}

export function clashInitOverride(
  options: ClashOverrideOptions
): Promise<ClashInitOverrideResult> {
  return invoke<ClashInitOverrideResult>("clash_init_override", { options });
}

export function subscribeUpdateAvailable(
  cb: (res: UpdateCheckResult) => void
): Promise<UnlistenFn> {
  return listen<UpdateCheckResult>("launcher://update-available", (event) => {
    cb(event.payload);
  });
}

export function subscribeUpdateProgress(
  cb: (progress: {
    downloaded: number;
    total?: number | null;
    stage?: "downloading" | "installing";
  }) => void
): Promise<UnlistenFn> {
  return listen<{
    downloaded: number;
    total?: number | null;
    stage?: "downloading" | "installing";
  }>("launcher://update-progress", (event) => {
    cb(event.payload);
  });
}

export function getFxRates(): Promise<FxRatesPayload | null> {
  return invoke<FxRatesPayload | null>("get_fx_rates");
}

export function refreshFxRates(force = false): Promise<FxRatesPayload> {
  return invoke<FxRatesPayload>("refresh_fx_rates", { force });
}

export function subscribeAppUsageUpdated(
  cb: (usage: AppUsageMap) => void
): Promise<UnlistenFn> {
  return listen<AppUsageMap>("launcher://usage-updated", (event) => {
    cb(event.payload);
  });
}

export function subscribeFxRatesUpdated(
  cb: (rates: FxRatesPayload) => void
): Promise<UnlistenFn> {
  return listen<FxRatesPayload>("launcher://fx-rates-updated", (event) => {
    cb(event.payload);
  });
}

export function subscribeSettingsUpdated(
  cb: (payload: { settings: AppSettings; conflictIds: string[] }) => void
): Promise<UnlistenFn> {
  return listen<{ settings: AppSettings; conflictIds: string[] }>(
    "launcher://settings-updated",
    (event) => {
      cb(event.payload);
    }
  );
}

export function trimMemoryNow(): Promise<MemoryBreakdown> {
  return invoke<MemoryBreakdown>("trim_memory_now");
}

export function showHud(
  message: string,
  kind: "success" | "info" | "warn" = "success"
): Promise<void> {
  return invoke<void>("show_hud", { message, kind }).catch(() => {});
}

export function getCommandStatus(
  settings: AppSettings,
  moduleId: string,
  commandId: string,
  conflictIds: string[] = [],
  defaultHotkey?: string
): CommandStatus {
  const modDef = ALL_MODULES.find((m) => m.manifest.id === moduleId);
  const cmdDecl = modDef?.manifest.commands.find((c) => c.id === commandId);
  const modEntry = settings.modules[moduleId];
  const modEnabled =
    modEntry !== undefined
      ? modEntry.enabled
      : (modDef?.manifest.defaultEnabled ?? true);
  if (!modEnabled) {
    return "paused-mod";
  }
  const cmdEntry = settings.commands[commandId];
  const cmdEnabled =
    cmdEntry !== undefined
      ? cmdEntry.enabled
      : (cmdDecl?.defaultEnabled ?? true);
  if (!cmdEnabled) {
    return "paused-cmd";
  }
  if (conflictIds.includes(commandId)) {
    return "conflict";
  }
  const effectiveHotkey =
    cmdEntry !== undefined
      ? (cmdEntry.hotkey ?? "")
      : (defaultHotkey ?? cmdDecl?.defaultHotkey ?? "");
  if (effectiveHotkey.trim() !== "") {
    return "bound";
  }
  return "empty";
}
