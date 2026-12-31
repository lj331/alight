import type {
  CalcHistoryItem,
  HighlightRange,
  IndexedApp,
  WindowMaterial,
} from "../types/command";

export type MultiMonitorMode = "cursor" | "primary";
export type IdleMemoryMode = "standby" | "zero";
export type DefaultInputMethod = "en" | "zh" | "off";
export type ThemeMode = "system" | "dark" | "light";
export type GlassPreset = "crystal" | "native" | "frosted" | "solid";
export type CommandScope = "global" | "window";

export interface MemoryBreakdown {
  hostWsMb: number;
  webviewWsMb: number;
  totalWsMb: number;
  hostPrivateMb: number;
  webviewPrivateMb: number;
  totalPrivateMb: number;
  webviewProcessCount: number;
}

export interface CoreGeneralSettings {
  launchAtStartup: boolean;
  hideOnBlur: boolean;
  multiMonitorMode: MultiMonitorMode;
  clearQueryOnHide: boolean;
  toggleHotkey: string;
  keepQueryModules: string[];
  idleMemoryMode: IdleMemoryMode;
  idleDestroyMinutes: number;
  defaultInputMethod: DefaultInputMethod;
  onboardingCompleted: boolean;
  showEmptyStateDashboard: boolean;
  dashboardQuickModules: string[];
  dashboardShowApps: boolean;
  dashboardAppLimit: number;
  updateCheckAuto: boolean;
  updateMirrorPrefix: string;
  lastUpdateCheckAt?: number | null;
  dismissedUpdateVersion?: string | null;
}

export interface UpdateCheckResult {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string | null;
  notes: string | null;
  pubDate: string | null;
  error: string | null;
  checkedAt: number;
}

export interface JustUpdatedInfo {
  version: string;
  notes?: string | null;
  pubDate?: string | null;
}

export interface AppUsageEntry {
  lastUsedAt: number;
  count: number;
}

export type AppUsageMap = Record<string, AppUsageEntry>;

export interface FxRatesPayload {
  base: string;
  rates: Record<string, number>;
  source: string;
  updatedAt: number;
}

export interface AppShortcutEntry {
  id: string;
  title: string;
  appPath: string;
}

export interface RunPresetEntry {
  id: string;
  title: string;
  command: string;
  shell: "powershell" | "cmd" | "wt";
  mode: "output" | "terminal" | "admin";
}

export interface CoreAppearanceSettings {
  themeMode: ThemeMode;
  material: WindowMaterial;
  glassOpacity: number;
  accentColor: string;
  showMemoryInFooter: boolean;
  glassPreset: GlassPreset;
  specularRim: boolean;
  keyboardFx: boolean;
  contrastGuard: boolean;
  opticalIconBalance: boolean;
}

export interface CoreBackupSettings {
  autoBackupOnExit: boolean;
  syncDir: string;
  keepSnapshots: number;
  includeSettings: boolean;
  includeScripts: boolean;
  includeUsage: boolean;
  preserveLocalPaths: boolean;
  lastBackupAt?: number | null;
  lastBackupPath?: string | null;
}

export interface SyncFolderSuggestion {
  label: string;
  path: string;
}

export interface BackupSnapshotEntry {
  path: string;
  fileName: string;
  sizeBytes: number;
  modifiedAt: number;
}

export interface KitepackInspectResult {
  path: string;
  format: "alight-backup" | "legacy-settings" | string;
  schemaVersion: number;
  appVersion: string;
  createdAt: string;
  machineName: string;
  hasSettings: boolean;
  hasScripts: boolean;
  hasUsage: boolean;
  moduleCount: number;
  commandCount: number;
  scriptCount: number;
  usageCount: number;
}

export interface KitepackRestoreResult {
  settings: AppSettings;
  conflictIds: string[];
  restoredSettings: boolean;
  restoredScripts: number;
  restoredUsage: boolean;
}

export interface ModuleSettingsEntry {
  enabled: boolean;
  config: Record<string, unknown>;
}

export interface CommandSettingsEntry {
  enabled: boolean;
  alias?: string;
  hotkey: string;
  scope: CommandScope;
}

export interface AppSettings {
  version: number;
  core: {
    general: CoreGeneralSettings;
    appearance: CoreAppearanceSettings;
    backup: CoreBackupSettings;
  };
  modules: Record<string, ModuleSettingsEntry>;
  commands: Record<string, CommandSettingsEntry>;
}

export interface HotkeyMutationResult {
  ok: boolean;
  settings?: AppSettings;
  conflictIds?: string[];
  conflictId?: string;
  conflictAccelerator?: string;
  reason?: "duplicate" | "reserved" | "occupied" | "invalid" | string;
  message?: string;
}

export interface BridgeStatus {
  found: boolean;
  path: string;
  detail: string;
  iconDataUrl?: string;
}

export interface BridgesStatus {
  arke: BridgeStatus;
  tools3000: BridgeStatus;
  argus: BridgeStatus;
  tailremote: BridgeStatus;
  miHyperconnect: BridgeStatus;
}

export interface TailremotePeer {
  name: string;
  meta: string;
  url: string;
}

export interface TailremoteStatusPayload {
  installed: boolean;
  running: boolean;
  ready: boolean;
  device: string;
  version: string;
  url: string;
  directUrl: string;
  directEnabled: boolean;
  sessions: string[];
  sessionCount: number;
  isRelayed: boolean;
  relayRegions: string[];
  peers: TailremotePeer[];
  recentPeers?: TailremotePeer[];
  hints: string[];
  actions: string[];
  error: string | null;
}

export interface TailremoteActionResult {
  ok: boolean;
  message: string;
  stdout: string;
  stderr: string;
}

export interface MiHyperconnectQuickStatus {
  installed: boolean;
  running: boolean;
  receiveDir: string;
}

export interface MiHyperconnectStatusPayload {
  installed: boolean;
  running: boolean;
  deviceName: string;
  receiveDir: string;
  error: string | null;
}

export interface MiToggleResult {
  ok: boolean;
  running: boolean;
  message: string;
}

export interface MiSendResult {
  ok: boolean;
  fileCount: number;
  message: string;
}

export interface ScriptCommandEntry {
  id: string;
  title: string;
  path: string;
  alias?: string;
  mode: "silent" | "output" | "terminal";
  description?: string;
  ext: string;
}

export interface ScriptRunResult {
  ok: boolean;
  exitCode?: number;
  stdout: string;
  stderr: string;
}

export interface CommandDecl {
  /** 全局唯一 ID，例如 "mod-system-actions.lock" */
  id: string;
  title: string;
  subtitle?: string;
  icon?: string;
  defaultEnabled: boolean;
  /** 可选内联触发别名，例如 "lock" / "f" / "todo" */
  defaultAlias?: string;
  /** 省略表示该命令不支持绑定快捷键 */
  hotkeyScope?: CommandScope;
  /** 空字符串表示默认未绑定（UI 显示“添加快捷键”） */
  defaultHotkey?: string;
  /** 高危操作执行前的二次确认文案 */
  confirmMessage?: string;
  /** 执行后是否推入 Level-2 轻量模块子视图 */
  opensSubView?: boolean;
}

export interface SettingsFieldSchema {
  key: string;
  label: string;
  description?: string;
  type:
    | "toggle"
    | "select"
    | "slider"
    | "number"
    | "text"
    | "path-list"
    | "action-button";
  defaultValue?: unknown;
  options?: Array<{ label: string; value: string | number }>;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  placeholder?: string;
  actionId?: string;
}

export interface ModuleManifest {
  id: string;
  name: string;
  description: string;
  group: "builtin" | "bridge";
  icon: string;
  accent: string;
  defaultEnabled: boolean;
  commands: CommandDecl[];
  settingsSchema: SettingsFieldSchema[];
}

export interface HeroDrawerItem {
  id: string;
  label: string;
  value: string;
  meta?: string;
  swatchColor?: string;
  onSelect: () => void | Promise<void>;
  onSecondarySelect?: () => void | Promise<void>;
}

export interface HeroDrawerSpec {
  title: string;
  emptyText?: string;
  supportsAutoExpand?: boolean;
  canClear?: boolean;
  headerActionLabel?: string;
  onHeaderAction?: () => void | Promise<void>;
  items: HeroDrawerItem[];
}

export interface HeroOutputView {
  moduleId: string;
  kind: "calculator" | "quick-tool";
  status: "ok" | "incomplete" | "error";
  badgeText: string;
  shortBadge?: string;
  expression: string;
  primaryText: string;
  rawValue?: string;
  secondaryText?: string;
  primaryActionLabel?: string;
  secondaryActionLabel?: string;
  drawer?: HeroDrawerSpec;
  onPrimaryAction?: () => void | Promise<void>;
  onSecondaryAction?: () => void | Promise<void>;
}

export interface ResultRowModel {
  id: string;
  moduleId: string;
  commandId?: string;
  title: string;
  subtitle?: string;
  score: number;
  highlights?: HighlightRange[];
  icon?: string;
  iconDataUrl?: string | null;
  iconIsMonochrome?: boolean;
  badgeText?: string;
  badgeColor?: string;
  tagText?: string;
  hotkey?: string;
  primaryActionLabel?: string;
  secondaryActionLabel?: string;
  shiftActionLabel?: string;
  preferShiftHint?: boolean;
  adminActionLabel?: string;
  onPrimaryAction: () => void | Promise<void>;
  onSecondaryAction?: () => void | Promise<void>;
  onShiftAction?: () => void | Promise<void>;
  onAdminAction?: () => void | Promise<void>;
  onTabComplete?: () => void | Promise<void>;
  /** Nested secondary actions shown inside a collapsible drawer (expanded with → / Tab / click). */
  children?: ResultRowModel[];
  /** Auto-expand nested children (e.g., when a sub-filter keyword is typed). */
  defaultExpanded?: boolean;
  /** Temporary sync loading row replaced automatically once async results for the same module arrive. */
  isPlaceholder?: boolean;
}

export interface ScriptOutputPayload {
  title?: string;
  stdout: string;
  stderr: string;
  exitCode?: number;
  ok: boolean;
  command?: string;
  shell?: string;
  runId?: string;
  streaming?: boolean;
  [key: string]: unknown;
}

export interface VaultJobResult {
  id: string;
  status: string;
  message: string;
  data: Record<string, unknown>;
}

export interface VaultProbeResult {
  vaultRoot: string;
  phase: "uninitialized" | "engine-missing" | "ready" | string;
  engineScriptExists: boolean;
  bootstrapVbsExists: boolean;
  bootstrapFatal: string | null;
  configured: boolean;
  orphanConfig: boolean;
  repairNeeded: boolean;
  containerExists: boolean;
  attached: boolean;
  letter: string | null;
  readable: boolean;
  unlocked: boolean;
  locked: boolean;
  fileUsedMb: number | null;
  volumeUsedGb: number | null;
  volumeFreeGb: number | null;
  sizeLimitGb: number | null;
  label: string | null;
  vhdPath: string | null;
  engineTaskOk: boolean;
  pendingJob: boolean;
  autolockDeadline: string | null;
  autolockMinutes: number | null;
  autolockFailedAt?: string | null;
  autolockFailedReason?: string | null;
  recoveryKeyFiles: string[];
  bekPath: string | null;
  bekExists: boolean;
  backupCount: number;
  backupDir: string;
}

export interface VaultRemovableDrive {
  letter: string;
  label: string;
  sizeGb: number;
  freeGb: number;
}

export interface ClashRuleEntry {
  ruleType: string;
  target: string;
  proxy: string;
  section: "web" | "process" | string;
}

export interface ClashReloadResult {
  ok: boolean;
  mode: string;
  message: string;
}

export interface ClashStatePayload {
  overridePath: string;
  workConfigPath: string;
  overrideExists: boolean;
  overrideHasAnchors?: boolean;
  workConfigExists: boolean;
  pipeName: string | null;
  coreRunning: boolean;
  coreVersion: string | null;
  dnsGuardOk: boolean;
  rules: ClashRuleEntry[];
  proxyGroups: string[];
}

export interface ClashOverrideOptions {
  regionGroups: boolean;
  filterHighRatio: boolean;
  ratioLimit: number;
  serviceGroups: boolean;
  adBlock: boolean;
  dnsGuard: boolean;
  sniffer: boolean;
  overwriteExisting?: boolean;
}

export interface ClashInitOverrideResult {
  ok: boolean;
  overridePath: string;
  registered: boolean;
  reloaded: boolean;
  needsRestart: boolean;
  preservedRuleCount: number;
  message: string;
  state: ClashStatePayload;
}

export type ClashClientKind =
  | "auto"
  | "clash-party"
  | "clash-verge-rev"
  | "clash-nyanpasu"
  | "flclash"
  | "generic";

export type ClashToggleStrategy = "remember" | "sysproxy" | "tun" | "both";

export interface ClashDetectedClient {
  kind: Exclude<ClashClientKind, "auto">;
  name: string;
  installed: boolean;
  running: boolean;
  exePath: string | null;
}

export interface ClashRuntimeStatus {
  clientKind: Exclude<ClashClientKind, "auto"> | "none";
  clientName: string;
  clientRunning: boolean;
  clientExePath: string | null;
  coreRunning: boolean;
  coreVersion: string | null;
  controllerChannel: "pipe" | "http" | "none" | string;
  sysProxyEnabled: boolean;
  sysProxyServer: string | null;
  tunEnabled: boolean;
  tunStack: string | null;
  mixedPort: number | null;
  proxyMode: string;
  proxyActive: boolean;
  rulesSupported: boolean;
  detectedClients: ClashDetectedClient[];
}

export interface ClashToggleResult {
  ok: boolean;
  message: string;
  status: ClashRuntimeStatus;
}

export interface ClashMutationResult {
  ok: boolean;
  rule: ClashRuleEntry;
  workYamlSynced: boolean;
  reloaded: boolean;
  needsManualRestart: boolean;
  message: string;
  state: ClashStatePayload;
}

export type SubViewKind =
  | "tools3000-todo"
  | "script-output"
  | "private-vault"
  | "clash-rules";

export type ViewStackEntry =
  | { type: "root" }
  | {
      type: "subview";
      view: SubViewKind;
      title: string;
      payload?: ScriptOutputPayload | Record<string, unknown>;
    };

export interface SubViewRequest {
  view: SubViewKind;
  title: string;
  payload?: ScriptOutputPayload | Record<string, unknown>;
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
}

export interface ModuleRuntime {
  invokeNative?: <T = unknown>(
    cmd: string,
    args?: Record<string, unknown>
  ) => Promise<T>;
  copyAndHide: (text: string, toastMessage?: string) => void | Promise<void>;
  prefillQuery: (query: string) => void;
  showLauncher?: () => void | Promise<void>;
  hideLauncher: () => void | Promise<void>;
  openSubView: (req: SubViewRequest) => void;
  requestConfirm: (options: ConfirmOptions | string) => Promise<boolean>;
  showToast: (text: string, warn?: boolean, durationMs?: number) => void;
  showHud?: (message: string, kind?: "success" | "info" | "warn") => void;
  log?: (level: "info" | "warn" | "error", message: string) => void;
  getApps: () => IndexedApp[];
  getCalcHistory: () => CalcHistoryItem[];
  setCalcHistory: (items: CalcHistoryItem[]) => void;
  getScripts: () => ScriptCommandEntry[];
  getAppUsage?: () => AppUsageMap;
  getFxRates?: () => FxRatesPayload | null;
  getBridgeIcon?: (moduleId: string) => string | undefined;
  onActionExecuted?: (moduleId: string) => void;
  retryAsync?: () => void;
}

export interface ModuleContext {
  moduleId: string;
  settings: AppSettings;
  getConfig: <T = unknown>(key: string, defaultValue?: T) => T;
  isCommandEnabled: (commandId: string) => boolean;
  getCommandAlias: (commandId: string, defaultAlias?: string) => string;
  getHotkey: (commandId: string) => string;
  invokeNative: <T = unknown>(
    cmd: string,
    args?: Record<string, unknown>
  ) => Promise<T>;
  copyAndHide: (text: string, toastMessage?: string) => void | Promise<void>;
  prefillQuery: (query: string) => void;
  showLauncher: () => void | Promise<void>;
  hideLauncher: () => void | Promise<void>;
  openSubView: (req: SubViewRequest) => void;
  requestConfirm: (options: ConfirmOptions | string) => Promise<boolean>;
  showToast: (text: string, warn?: boolean, durationMs?: number) => void;
  showHud: (message: string, kind?: "success" | "info" | "warn") => void;
  log: (level: "info" | "warn" | "error", message: string) => void;
  getApps: () => IndexedApp[];
  getCalcHistory: () => CalcHistoryItem[];
  setCalcHistory: (items: CalcHistoryItem[]) => void;
  getScripts: () => ScriptCommandEntry[];
  getAppUsage: () => AppUsageMap;
  getFxRates: () => FxRatesPayload | null;
  getBridgeIcon: (moduleId: string) => string | undefined;
  retryAsync: () => void;
}

export interface LauncherModule {
  manifest: ModuleManifest;
  onInit?: (ctx: ModuleContext) => void | Promise<void>;
  onConfigChange?: (cfg: Record<string, unknown>, ctx: ModuleContext) => void;
  /** 1. 严格同步零防抖 Hero 插槽（计算器、快捷换算） */
  evaluateHeroSync?: (query: string, ctx: ModuleContext) => HeroOutputView | null;
  /** 2. 同步检索列表（应用、别名命令、网页前缀、系统指令、本地脚本） */
  queryItemsSync?: (query: string, ctx: ModuleContext) => ResultRowModel[];
  /** 3. 判定当前输入是否应触发异步桥接（避免常规打字误触加载态） */
  canRunAsync?: (query: string, ctx: ModuleContext) => boolean;
  /** 4. 异步检索列表（仅桥接模块按需使用；管线自动防抖与 AbortSignal 取消） */
  queryItemsAsync?: (
    query: string,
    signal: AbortSignal,
    ctx: ModuleContext
  ) => Promise<ResultRowModel[]>;
  /** 5. 无命中时的兜底插槽 */
  queryFallback?: (query: string, ctx: ModuleContext) => ResultRowModel | null;
  /** 6. 执行已声明命令（列表点击 / 别名直达 / 全局热键触发统一入口） */
  executeCommand?: (
    commandId: string,
    arg: string,
    ctx: ModuleContext
  ) => void | Promise<void>;
}
