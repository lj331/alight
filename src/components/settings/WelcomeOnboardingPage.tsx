import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { formatAcceleratorDisplay } from "../../core/keyboard";
import { subscribeSystemTheme } from "../../core/theme";
import type {
  BridgesStatus,
  ClashClientKind,
  ClashInitOverrideResult,
  ClashRuntimeStatus,
  ClashStatePayload,
  CoreAppearanceSettings,
  CoreGeneralSettings,
  DefaultInputMethod,
  ThemeMode,
  VaultJobResult,
  VaultProbeResult,
} from "../../core/types";
import {
  isAsciiAbsolutePath,
  normalizeVhdxPath,
} from "../../modules/private-vault";
import {
  DEFAULT_INPUT_METHOD_LABEL,
  DEFAULT_INPUT_METHOD_OPTIONS,
  normalizeDefaultInputMethod,
} from "../../modules/sharedSettings";
import type { WindowMaterial } from "../../types/command";
import { ClashOverrideSetupPanel } from "../ClashOverrideSetupPanel";
import { KiteCheckbox } from "../KiteControls";
import { KiteSelect, type KiteSelectOption } from "../KiteSelect";
import { ModuleIcon } from "../ModuleIcon";
import { OverlayScrollbar } from "../OverlayScrollbar";
import { HotkeyPill } from "./HotkeyPill";
import type { SharedPageProps } from "./types";

interface WelcomeOnboardingPageProps extends SharedPageProps {
  onUpdateGeneral: (patch: Partial<CoreGeneralSettings>) => Promise<void>;
  onUpdateAppearance: (patch: Partial<CoreAppearanceSettings>) => Promise<void>;
  onToggleModule: (moduleId: string, enabled: boolean) => Promise<void>;
  onUpdateModuleConfig: (
    moduleId: string,
    patch: Record<string, unknown>
  ) => Promise<void>;
  onSetToggleHotkey: (accelerator: string) => Promise<boolean>;
  onFinishOnboarding: (skipped?: boolean) => Promise<void>;
}

const STEP_LABELS = ["外观风格", "呼出快捷键", "常用功能", "准备就绪"];

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string }> = [
  { value: "system", label: "跟随系统" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
];

const MATERIAL_OPTIONS: Array<{ value: WindowMaterial; label: string }> = [
  { value: "acrylic", label: "通透毛玻璃" },
  { value: "mica", label: "云母质感" },
  { value: "solid", label: "纯色" },
];

const ACCENT_SWATCHES = [
  { color: "#38bdf8", label: "天蓝" },
  { color: "#818cf8", label: "靛蓝" },
  { color: "#34d399", label: "翡翠绿" },
  { color: "#f59e0b", label: "琥珀金" },
];

const HOTKEY_PRESETS = [
  { accelerator: "Alt+Space", label: "Alt + Space", tag: "经典" },
  { accelerator: "Ctrl+Space", label: "Ctrl + Space", tag: "常用" },
  { accelerator: "Alt+Q", label: "Alt + Q", tag: "顺手" },
  { accelerator: "Alt+`", label: "Alt + `", tag: "极简" },
];

const CLASH_CLIENT_OPTIONS: KiteSelectOption[] = [
  { value: "auto", label: "自动探测（推荐）" },
  { value: "clash-party", label: "Clash Party" },
  { value: "clash-verge-rev", label: "Clash Verge Rev" },
  { value: "clash-nyanpasu", label: "Clash Nyanpasu" },
  { value: "flclash", label: "FlClash" },
  { value: "generic", label: "其他兼容客户端" },
];

const DRIVE_LETTER_OPTIONS: KiteSelectOption[] = "DEFGHIJKLMNOPQRSTUVWXYZ"
  .split("")
  .map((letter) => ({ value: letter, label: `${letter}:` }));

const FALLBACK_CLASH_NAMES: Array<{
  kind: Exclude<ClashClientKind, "auto" | "generic">;
  name: string;
}> = [
  { kind: "clash-party", name: "Clash Party" },
  { kind: "clash-verge-rev", name: "Clash Verge Rev" },
  { kind: "clash-nyanpasu", name: "Clash Nyanpasu" },
  { kind: "flclash", name: "FlClash" },
];

const OPTIONAL_BRIDGES = [
  {
    id: "bridge-arke",
    key: "arke" as const,
    name: "Arke 文件",
    desc: "快速搜文件并打开所在目录",
  },
  {
    id: "bridge-tools3000",
    key: "tools3000" as const,
    name: "Tools3000",
    desc: "今日待办、搜文件与文档正文检索",
  },
  {
    id: "bridge-argus",
    key: "argus" as const,
    name: "Argus 监控",
    desc: "查看电脑负载与正在运行的程序",
  },
  {
    id: "bridge-tailremote",
    key: "tailremote" as const,
    name: "TailRemote 远控",
    desc: "远程桌面直连、唤醒休眠设备与虚拟显示器",
  },
  {
    id: "bridge-mi-hyperconnect",
    key: "miHyperconnect" as const,
    name: "小米互联",
    desc: "小米设备快速互传文件与后台服务控制",
  },
];

function extractRecoveryKey(res: VaultJobResult): string | null {
  const data = res.data ?? {};
  const candidate =
    (typeof data.recoveryKey === "string" && data.recoveryKey) ||
    (typeof data.key === "string" && data.key) ||
    (typeof data.recoveryPassword === "string" && data.recoveryPassword) ||
    "";
  return candidate.trim() || null;
}

function splitHotkeyParts(accelerator: string): string[] {
  const display = formatAcceleratorDisplay(accelerator || "Alt+Space");
  return display
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
}

export const WelcomeOnboardingPage: React.FC<WelcomeOnboardingPageProps> = ({
  settings,
  conflictIds,
  bridgesStatus: propBridgesStatus,
  recordingTarget,
  onStartRecord,
  onCancelRecord,
  onShowToast,
  onUpdateGeneral,
  onUpdateAppearance,
  onToggleModule,
  onUpdateModuleConfig,
  onSetToggleHotkey,
  onFinishOnboarding,
}) => {
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [step, setStep] = useState(0);
  const [systemDark, setSystemDark] = useState(() =>
    typeof window !== "undefined"
      ? !window.matchMedia?.("(prefers-color-scheme: light)").matches
      : true
  );

  useEffect(() => {
    return subscribeSystemTheme((isDark) => {
      if (mountedRef.current) setSystemDark(isDark);
    });
  }, []);

  const goToStep = useCallback(
    (nextStep: number) => {
      const clamped = Math.max(0, Math.min(STEP_LABELS.length - 1, nextStep));
      onCancelRecord();
      setShowClashScriptPanel(false);
      setVaultExpanded(false);
      setStep(clamped);
    },
    [onCancelRecord]
  );

  const gen = settings.core.general;
  const app = settings.core.appearance;
  const themeMode: ThemeMode =
    app.themeMode === "dark" || app.themeMode === "light" ? app.themeMode : "system";
  const previewIsLight =
    themeMode === "light" || (themeMode === "system" && !systemDark);
  const toggleHasConflict = conflictIds.includes("core.toggle");
  const defaultIme: DefaultInputMethod = normalizeDefaultInputMethod(
    gen.defaultInputMethod
  );

  // --- Clash runtime status & override setup ---
  const [clashStatus, setClashStatus] = useState<ClashRuntimeStatus | null>(null);
  const [clashState, setClashState] = useState<ClashStatePayload | null>(null);
  const [clashLoading, setClashLoading] = useState(true);
  const [showClashScriptPanel, setShowClashScriptPanel] = useState(false);

  const clashEnabled = settings.modules["mod-clash-rules"]?.enabled ?? true;
  const clashClientType = String(
    settings.modules["mod-clash-rules"]?.config?.clientType ?? "auto"
  );

  const probeClash = useCallback(async () => {
    setClashLoading(true);
    try {
      const [statusRes, stateRes] = await Promise.allSettled([
        invoke<ClashRuntimeStatus>("clash_get_runtime_status"),
        invoke<ClashStatePayload>("clash_get_state"),
      ]);
      if (!mountedRef.current) return;
      if (statusRes.status === "fulfilled") setClashStatus(statusRes.value);
      if (stateRes.status === "fulfilled") setClashState(stateRes.value);
    } finally {
      if (mountedRef.current) setClashLoading(false);
    }
  }, []);

  useEffect(() => {
    void probeClash();
  }, [probeClash]);

  const installedClashClients = useMemo(() => {
    if (!clashStatus?.detectedClients) return [];
    return clashStatus.detectedClients.filter((c) => c.installed || c.running);
  }, [clashStatus]);

  const clashOverrideReady = Boolean(
    clashState?.overrideExists && (clashState.overrideHasAnchors ?? true)
  );

  // --- Private Vault ---
  const vaultEnabled = settings.modules["mod-private-vault"]?.enabled ?? true;
  const [vaultProbe, setVaultProbe] = useState<VaultProbeResult | null>(null);
  const [vaultLoading, setVaultLoading] = useState(false);
  const [vaultExpanded, setVaultExpanded] = useState(false);
  const [vaultTab, setVaultTab] = useState<"init" | "attach">("init");
  const [bootstrapPolling, setBootstrapPolling] = useState(false);
  const [vaultBusy, setVaultBusy] = useState(false);
  const [vaultNotice, setVaultNotice] = useState<{
    kind: "ok" | "warn" | "error";
    text: string;
  } | null>(null);

  // Init new virtual disk form
  const [setupVhdPath, setSetupVhdPath] = useState("D:\\Private.vhdx");
  const [setupLetter, setSetupLetter] = useState("V");
  const [setupSizeGb, setSetupSizeGb] = useState("20");
  const [setupLabel, setSetupLabel] = useState("Private");
  const [setupPassword, setSetupPassword] = useState("");
  const [setupConfirmPassword, setSetupConfirmPassword] = useState("");
  const [setupRiskAccepted, setSetupRiskAccepted] = useState(false);
  const [setupRecoveryKey, setSetupRecoveryKey] = useState<string | null>(null);

  // Attach existing virtual disk form
  const [attachVhdPath, setAttachVhdPath] = useState("");
  const [attachLetter, setAttachLetter] = useState("V");
  const [attachLabel, setAttachLabel] = useState("私密空间");
  const [attachSizeGb, setAttachSizeGb] = useState("100");

  const refreshVaultProbe = useCallback(
    async (silent = false) => {
      if (!silent) setVaultLoading(true);
      try {
        const res = await invoke<VaultProbeResult>("vault_probe");
        if (!mountedRef.current) return;
        setVaultProbe(res);
        if (res.engineTaskOk && bootstrapPolling) {
          setBootstrapPolling(false);
          setVaultNotice({
            kind: "ok",
            text: "加密盘后台服务已就绪，可以继续创建或绑定保险库。",
          });
        }
        if (res.bootstrapFatal && bootstrapPolling) {
          setBootstrapPolling(false);
          setVaultNotice({
            kind: "error",
            text: `后台服务初始化失败：${res.bootstrapFatal}`,
          });
        }
      } catch (err) {
        if (!mountedRef.current) return;
        if (!silent) {
          const msg = err instanceof Error ? err.message : String(err);
          setVaultNotice({ kind: "error", text: `检测保险库状态失败：${msg}` });
        }
      } finally {
        if (mountedRef.current && !silent) setVaultLoading(false);
      }
    },
    [bootstrapPolling]
  );

  useEffect(() => {
    if (vaultEnabled) {
      void refreshVaultProbe();
    }
  }, [vaultEnabled]);

  useEffect(() => {
    if (!bootstrapPolling || !vaultEnabled) return;
    const timer = window.setInterval(() => {
      void refreshVaultProbe(true);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [bootstrapPolling, refreshVaultProbe, vaultEnabled]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    listen("launcher://vault-bootstrap-done", () => {
      if (!active) return;
      setBootstrapPolling(false);
      void refreshVaultProbe(true);
    })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      active = false;
      if (unlisten) unlisten();
    };
  }, [refreshVaultProbe]);

  const handleTriggerBootstrap = async () => {
    setVaultNotice(null);
    try {
      await invoke("vault_trigger_bootstrap");
      setBootstrapPolling(true);
      setVaultNotice({
        kind: "ok",
        text: "已发起系统授权确认，请在弹窗中点击“是”，完成后会自动检测就绪状态…",
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setVaultNotice({ kind: "error", text: msg });
    }
  };

  const handlePickInitPath = async () => {
    try {
      const picked = await invoke<string | null>("pick_local_vhdx");
      if (picked && mountedRef.current) {
        setSetupVhdPath(picked);
        setVaultNotice(null);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setVaultNotice({ kind: "error", text: msg });
    }
  };

  const handlePickAttachPath = async () => {
    try {
      const picked = await invoke<string | null>("pick_local_vhdx");
      if (!picked || !mountedRef.current) return;
      setAttachVhdPath(picked);
      setVaultNotice(null);
      try {
        const sizeGb = await invoke<number | null>("vault_inspect_vhdx_size", {
          path: picked,
        });
        if (
          mountedRef.current &&
          typeof sizeGb === "number" &&
          Number.isFinite(sizeGb) &&
          sizeGb > 0
        ) {
          setAttachSizeGb(String(Math.round(sizeGb * 10) / 10));
        }
      } catch {
        // ignore size inspection error
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setVaultNotice({ kind: "error", text: msg });
    }
  };

  const handleCreateVault = async () => {
    const normPath = normalizeVhdxPath(setupVhdPath);
    if (!isAsciiAbsolutePath(normPath) || /\s/.test(normPath)) {
      setVaultNotice({
        kind: "warn",
        text: "保存路径必须为纯英文绝对路径且不含空格，例如 D:\\Private.vhdx",
      });
      return;
    }
    const letter = setupLetter.trim().replace(/[:\\/]/g, "").toUpperCase();
    if (!/^[D-Z]$/.test(letter)) {
      setVaultNotice({ kind: "warn", text: "请选择 D–Z 范围内的盘符。" });
      return;
    }
    const sizeGB = Math.round(Number(setupSizeGb));
    if (!Number.isFinite(sizeGB) || sizeGB < 1) {
      setVaultNotice({ kind: "warn", text: "容量上限需为 ≥ 1 的整数 GB。" });
      return;
    }
    if (setupPassword.length < 4) {
      setVaultNotice({ kind: "warn", text: "解锁密码至少需要 4 个字符。" });
      return;
    }
    if (setupPassword !== setupConfirmPassword) {
      setVaultNotice({ kind: "warn", text: "两次输入的密码不一致。" });
      return;
    }
    if (!setupRiskAccepted) {
      setVaultNotice({ kind: "warn", text: "请先勾选风险知悉确认框。" });
      return;
    }

    setVaultBusy(true);
    setVaultNotice(null);
    try {
      await invoke("vault_sync_engine_settings").catch(() => {});
      const res = await invoke<VaultJobResult>("vault_submit_job", {
        action: "setup",
        params: {
          containerPath: normPath,
          letter,
          label: setupLabel.trim() || "Private",
          sizeGB,
          password: setupPassword,
        },
      });
      if (!mountedRef.current) return;
      setSetupPassword("");
      setSetupConfirmPassword("");
      if (res.status === "OK") {
        const key = extractRecoveryKey(res);
        if (key) setSetupRecoveryKey(key);
        setVaultNotice({
          kind: "ok",
          text:
            res.message || "私密保险库已创建并加密，请务必妥善保存 48 位恢复密钥！",
        });
        onShowToast("私密保险库创建成功", "ok");
        await refreshVaultProbe(true);
      } else {
        setVaultNotice({
          kind: "error",
          text: res.message || `创建失败（${res.status}）`,
        });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setVaultNotice({ kind: "error", text: msg });
    } finally {
      if (mountedRef.current) setVaultBusy(false);
    }
  };

  const handleAttachExisting = async () => {
    const cleanPath = attachVhdPath.trim().replace(/^["']|["']$/g, "");
    if (!isAsciiAbsolutePath(cleanPath) || !/\.vhdx$/i.test(cleanPath)) {
      setVaultNotice({
        kind: "warn",
        text: "请选择纯英文路径的已有 .vhdx 虚拟盘文件。",
      });
      return;
    }
    const letter = attachLetter.trim().replace(/[:\\/]/g, "").toUpperCase();
    if (!/^[D-Z]$/.test(letter)) {
      setVaultNotice({ kind: "warn", text: "请选择 D–Z 范围内的盘符。" });
      return;
    }
    const sizeGb = Number(attachSizeGb);
    if (!Number.isFinite(sizeGb) || sizeGb < 1) {
      setVaultNotice({ kind: "warn", text: "容量上限需为 ≥ 1 的数字 GB。" });
      return;
    }

    setVaultBusy(true);
    setVaultNotice(null);
    try {
      const nextProbe = await invoke<VaultProbeResult>("vault_attach_existing", {
        vhdPath: cleanPath,
        letter,
        label: attachLabel.trim() || "私密空间",
        sizeGb,
      });
      if (!mountedRef.current) return;
      setVaultProbe(nextProbe);
      setVaultNotice({
        kind: "ok",
        text: `已绑定原有虚拟盘：${cleanPath}（${letter}:）`,
      });
      onShowToast("已绑定原有虚拟盘", "ok");
    } catch (err) {
      if (!mountedRef.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setVaultNotice({ kind: "error", text: msg });
    } finally {
      if (mountedRef.current) setVaultBusy(false);
    }
  };

  const handleCopyRecoveryKey = async () => {
    if (!setupRecoveryKey) return;
    try {
      await invoke("copy_to_clipboard", { text: setupRecoveryKey });
      onShowToast("已复制 48 位恢复密钥", "ok");
    } catch {
      onShowToast("复制失败，请手动选中复制", "warn");
    }
  };

  // --- Optional external bridges ---
  const [localBridges, setLocalBridges] = useState<BridgesStatus | null>(
    propBridgesStatus
  );
  useEffect(() => {
    if (propBridgesStatus) {
      setLocalBridges(propBridgesStatus);
      return;
    }
    invoke<BridgesStatus>("detect_bridges_status")
      .then((res) => {
        if (mountedRef.current) setLocalBridges(res);
      })
      .catch(() => {});
  }, [propBridgesStatus]);

  const effectiveBridges = propBridgesStatus ?? localBridges;
  const detectedBridgeCount = useMemo(() => {
    if (!effectiveBridges) return 0;
    return [
      effectiveBridges.arke?.found,
      effectiveBridges.tools3000?.found,
      effectiveBridges.argus?.found,
    ].filter(Boolean).length;
  }, [effectiveBridges]);

  const [bridgesExpanded, setBridgesExpanded] = useState(false);
  const bridgeUserToggledRef = useRef(false);
  useEffect(() => {
    if (!bridgeUserToggledRef.current) {
      setBridgesExpanded(detectedBridgeCount > 0);
    }
  }, [detectedBridgeCount]);

  useEffect(() => {
    if ((!showClashScriptPanel && !vaultExpanded) || recordingTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setShowClashScriptPanel(false);
        setVaultExpanded(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [showClashScriptPanel, vaultExpanded, recordingTarget]);

  const [finishing, setFinishing] = useState(false);
  const handleFinish = async (skipped: boolean) => {
    if (finishing) return;
    setFinishing(true);
    try {
      await onFinishOnboarding(skipped);
    } finally {
      if (mountedRef.current) setFinishing(false);
    }
  };

  const hotkeyParts = useMemo(
    () => splitHotkeyParts(gen.toggleHotkey || "Alt+Space"),
    [gen.toggleHotkey]
  );

  const themeLabel =
    THEME_OPTIONS.find((o) => o.value === themeMode)?.label || "跟随系统";
  const materialLabel =
    MATERIAL_OPTIONS.find((o) => o.value === app.material)?.label || "通透毛玻璃";
  const progressPct = ((step + 1) / STEP_LABELS.length) * 100;

  return (
    <div className="ob-shell">
      <div className="ob-aurora" aria-hidden="true" />

      {/* Top Stepper & Progress */}
      <div className="ob-stepper-wrap">
        <div className="ob-stepper" role="tablist" aria-label="首次使用引导步骤">
          {STEP_LABELS.map((label, idx) => {
            const isActive = idx === step;
            const isDone = idx < step;
            return (
              <button
                key={label}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={`ob-step-pill ${isActive ? "is-active" : ""} ${
                  isDone ? "is-done" : ""
                }`}
                onClick={() => goToStep(idx)}
              >
                <span className="ob-step-num">{isDone ? "✓" : idx + 1}</span>
                <span>{label}</span>
              </button>
            );
          })}
        </div>
        <div className="ob-progress-track" aria-hidden="true">
          <div className="ob-progress-fill" style={{ width: `${progressPct}%` }} />
        </div>
      </div>

      {/* Step Content (keyed for smooth entrance animation) */}
      <div key={step} className="ob-stage">
        {step === 0 && (
          <>
            <div className="ob-hero">
              <div className="ob-hero-icon-wrap">
                <img src="/alight-icon.png" alt="Alight" />
              </div>
              <h1 className="ob-title">欢迎使用 Alight</h1>
              <p className="ob-subtitle">
                挑一个喜欢的视觉风格，接下来只需几秒钟即可完成初始准备
              </p>
            </div>

            {/* Live Interactive Mini Launcher Preview */}
            <div
              className={`ob-preview-backdrop ${previewIsLight ? "is-light" : ""}`}
              aria-hidden="true"
            >
              <div
                className={`ob-preview-win ${previewIsLight ? "is-light" : ""} ${
                  app.material === "mica"
                    ? "is-mica"
                    : app.material === "solid"
                    ? "is-solid"
                    : ""
                }`}
              >
                <div className="ob-preview-search">
                  <span>
                    128 * 24<span className="ob-preview-caret" />
                  </span>
                  <span className="ob-preview-kbd">
                    {formatAcceleratorDisplay(gen.toggleHotkey || "Alt+Space")}
                  </span>
                </div>
                <div className="ob-preview-row">
                  <div className="ob-preview-row-left">
                    <span className="ob-preview-row-title">= 3,072</span>
                    <span className="ob-preview-row-sub">即时计算结果</span>
                  </div>
                  <span className="ob-preview-row-hint">Enter 复制</span>
                </div>
              </div>
            </div>

            <div className="group-card">
              <div className="card-row">
                <div className="row-lead">
                  <div className="row-text">
                    <div className="row-title">外观模式</div>
                  </div>
                </div>
                <div className="seg-group">
                  {THEME_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={`seg-btn ${themeMode === opt.value ? "active" : ""}`}
                      onClick={() => {
                        if (themeMode !== opt.value) {
                          void onUpdateAppearance({ themeMode: opt.value });
                        }
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="card-row">
                <div className="row-lead">
                  <div className="row-text">
                    <div className="row-title">背景材质</div>
                  </div>
                </div>
                <div className="seg-group">
                  {MATERIAL_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={`seg-btn ${app.material === opt.value ? "active" : ""}`}
                      onClick={() => {
                        if (app.material !== opt.value) {
                          void onUpdateAppearance({ material: opt.value });
                        }
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="card-row">
                <div className="row-lead">
                  <div className="row-text">
                    <div className="row-title">强调色</div>
                  </div>
                </div>
                <div className="swatch-row">
                  {ACCENT_SWATCHES.map((s) => (
                    <button
                      key={s.color}
                      type="button"
                      aria-label={`强调色：${s.label}`}
                      title={s.label}
                      className={`swatch ${
                        app.accentColor.toLowerCase() === s.color.toLowerCase()
                          ? "active"
                          : ""
                      }`}
                      style={{ background: s.color }}
                      onClick={() =>
                        void onUpdateAppearance({ accentColor: s.color })
                      }
                    />
                  ))}
                </div>
              </div>
            </div>
          </>
        )}

        {step === 1 && (
          <>
            <div className="ob-hero">
              <h1 className="ob-title">设置呼出主输入窗的快捷键</h1>
              <p className="ob-subtitle">
                随时按下这组快捷键就能瞬间唤出或隐藏搜索框，避开其他软件已占用的组合键
              </p>
            </div>

            <div className="ob-hotkey-stage">
              <div
                className={`ob-keycap-row ${toggleHasConflict ? "is-conflict" : ""}`}
                aria-label="当前呼出快捷键预览"
              >
                {hotkeyParts.map((part, i) => (
                  <React.Fragment key={`${part}-${i}`}>
                    {i > 0 && <span className="ob-keycap-plus">+</span>}
                    <span className="ob-keycap">{part}</span>
                  </React.Fragment>
                ))}
              </div>

              {toggleHasConflict ? (
                <div style={{ fontSize: 12, color: "var(--danger)" }}>
                  这组快捷键已被其他软件占用，请点击下方重新录制或换一组推荐按键
                </div>
              ) : (
                <div style={{ fontSize: 12, color: "var(--text-2)" }}>
                  点击下方按钮，直接按下你想使用的组合键即可立即生效
                </div>
              )}

              <div className="ob-recorder-wrap">
                <HotkeyPill
                  targetId="core:toggle"
                  value={gen.toggleHotkey}
                  status={toggleHasConflict ? "conflict" : "bound"}
                  isRecording={recordingTarget === "core:toggle"}
                  onStartRecord={onStartRecord}
                  onCancelRecord={onCancelRecord}
                  onCommit={onSetToggleHotkey}
                />
              </div>

              <div className="ob-preset-row" aria-label="推荐快捷键预设">
                {HOTKEY_PRESETS.map((preset) => {
                  const isActive =
                    (gen.toggleHotkey || "").toLowerCase() ===
                    preset.accelerator.toLowerCase();
                  return (
                    <button
                      key={preset.accelerator}
                      type="button"
                      className={`ob-preset-chip ${isActive ? "is-active" : ""}`}
                      onClick={() => void onSetToggleHotkey(preset.accelerator)}
                    >
                      <span>{preset.label}</span>
                      <span className="ob-preset-tag">{preset.tag}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="group-card">
              <div className="card-row">
                <div className="row-lead">
                  <div className="row-text">
                    <div className="row-title">打开搜索框默认输入法</div>
                    <div className="row-sub">
                      每次呼出主搜索框时自动切换中英文输入状态，也可选择「关闭」保留输入法原有状态
                    </div>
                  </div>
                </div>
                <div className="seg-group">
                  {DEFAULT_INPUT_METHOD_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={`seg-btn ${defaultIme === opt.value ? "active" : ""}`}
                      onClick={() => {
                        if (defaultIme !== opt.value) {
                          void onUpdateGeneral({
                            defaultInputMethod: opt.value,
                          });
                        }
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </>
        )}

        {step === 2 && (
          <>
            <div className="ob-hero">
              <h1 className="ob-title">按需启用常用功能</h1>
              <p className="ob-subtitle">
                可根据你的日常习惯开启或稍后再配，后续随时能在设置中心调整
              </p>
            </div>

            {/* Clash 代理客户端卡片 */}
            <div className="group-card">
              <div className="card-row">
                <div className="row-lead">
                  <ModuleIcon
                    iconKey="mod-clash-rules"
                    size="sm"
                    tile
                    className="module-icon-tile"
                  />
                  <div className="row-text">
                    <div className="row-title">
                      <span>Clash 代理与规则</span>
                      {!clashLoading && (
                        <span
                          className={`bridge-pill ${
                            installedClashClients.length > 0 ? "" : "missing"
                          }`}
                          style={{ marginTop: 0 }}
                        >
                          {installedClashClients.length > 0
                            ? `已检测到 ${installedClashClients
                                .map((c) => c.name)
                                .join("、")}`
                            : "暂未检测到客户端"}
                        </span>
                      )}
                    </div>
                    <div className="row-sub">
                      一键开关系统代理与 TUN 模式，快速添加分流规则
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={clashEnabled}
                  aria-label="启用 Clash 代理与规则"
                  className={`switch ${clashEnabled ? "on" : ""}`}
                  onClick={() =>
                    void onToggleModule("mod-clash-rules", !clashEnabled)
                  }
                />
              </div>

              {clashEnabled && (
                <>
                  <div className="card-row">
                    <div className="row-lead">
                      <div className="row-text">
                        <div className="row-title">首选客户端</div>
                        <div
                          style={{
                            display: "flex",
                            flexWrap: "wrap",
                            gap: 5,
                            marginTop: 4,
                          }}
                        >
                          {(clashStatus?.detectedClients?.length
                            ? clashStatus.detectedClients
                            : FALLBACK_CLASH_NAMES.map((c) => ({
                                kind: c.kind,
                                name: c.name,
                                installed: false,
                                running: false,
                                exePath: null,
                              }))
                          ).map((client) => (
                            <span
                              key={client.kind}
                              className={
                                client.running || client.installed
                                  ? "bridge-pill"
                                  : "src-chip"
                              }
                              style={{ marginTop: 0 }}
                            >
                              {client.name}
                              {client.running
                                ? " · 运行中"
                                : client.installed
                                ? " · 已安装"
                                : ""}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>
                    <KiteSelect
                      size="sm"
                      value={clashClientType}
                      ariaLabel="首选 Clash 客户端"
                      style={{ minWidth: 164 }}
                      options={CLASH_CLIENT_OPTIONS}
                      onChange={(val) =>
                        void onUpdateModuleConfig("mod-clash-rules", {
                          clientType: val,
                        })
                      }
                    />
                  </div>

                  {clashStatus?.rulesSupported !== false && (
                    <div className="card-row">
                      <div className="row-text">
                        <div className="row-title">
                          <span>分流扩展脚本</span>
                          <span
                            className={`bridge-pill ${
                              clashOverrideReady ? "" : "missing"
                            }`}
                            style={{ marginTop: 0 }}
                          >
                            {clashOverrideReady ? "已就绪" : "待初始化"}
                          </span>
                        </div>
                        <div className="row-sub">
                          {clashOverrideReady
                            ? "已检测到兼容规则脚本，可直接使用规则管理功能"
                            : "初始化后即可按需启用地区测速分组、服务分流与规则置顶"}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="ctrl-btn"
                        onClick={() => setShowClashScriptPanel(true)}
                      >
                        {clashOverrideReady ? "重新配置" : "初始化脚本"}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* 私密保险库卡片 */}
            <div className="group-card">
              <div className="card-row">
                <div className="row-lead">
                  <ModuleIcon
                    iconKey="mod-private-vault"
                    size="sm"
                    tile
                    className="module-icon-tile"
                  />
                  <div className="row-text">
                    <div className="row-title">
                      <span>私密保险库</span>
                      {vaultEnabled && vaultProbe?.configured && (
                        <span className="bridge-pill" style={{ marginTop: 0 }}>
                          已绑定 {vaultProbe.letter || "?"}:
                        </span>
                      )}
                    </div>
                    <div className="row-sub">
                      创建本地加密虚拟盘存放敏感文件，一键解锁或自动隐藏上锁
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={vaultEnabled}
                  aria-label="启用私密保险库"
                  className={`switch ${vaultEnabled ? "on" : ""}`}
                  onClick={() =>
                    void onToggleModule("mod-private-vault", !vaultEnabled)
                  }
                />
              </div>

              {vaultEnabled && (
                <>
                  {vaultLoading && !vaultProbe ? (
                    <div
                      className="card-row"
                      style={{ fontSize: 12, color: "var(--text-3)" }}
                    >
                      正在检测本机保险库状态…
                    </div>
                  ) : vaultProbe?.configured ? (
                    <div
                      className="card-row"
                      style={{ background: "var(--green-soft)", gap: 10 }}
                    >
                      <div className="row-text">
                        <div className="row-title" style={{ color: "var(--green)" }}>
                          已绑定虚拟盘：{vaultProbe.vhdPath || "已配置"}（
                          {vaultProbe.letter || "?"}:）
                        </div>
                        <div className="row-sub">
                          无需重复初始化，随时可在搜索框输入 pv 管理或解锁
                        </div>
                      </div>
                      {!vaultProbe.engineTaskOk && (
                        <button
                          type="button"
                          className="ctrl-btn"
                          disabled={bootstrapPolling}
                          onClick={() => void handleTriggerBootstrap()}
                        >
                          {bootstrapPolling ? "等待授权…" : "启用后台服务"}
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="card-row">
                      <span className="row-sub">
                        可现在创建或绑定已有虚拟盘，也可跳过稍后在搜索框输入 pv 设置
                      </span>
                      <button
                        type="button"
                        className="ctrl-btn"
                        onClick={() => setVaultExpanded(true)}
                      >
                        配置虚拟盘
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </>
        )}

        {step === 3 && (
          <>
            <div className="ob-hero">
              <div className="ob-hero-icon-wrap">
                <img src="/alight-icon.png" alt="Alight" />
              </div>
              <h1 className="ob-title">一切就绪</h1>
              <p className="ob-subtitle">
                随时按下{" "}
                <strong style={{ color: "var(--text)" }}>
                  {formatAcceleratorDisplay(gen.toggleHotkey || "Alt+Space")}
                </strong>{" "}
                呼出 Alight，开始秒开应用、计算换算与管理工作流
              </p>
            </div>

            <div className="ob-summary-grid">
              <div className="ob-summary-card">
                <span className="ob-summary-k">视觉风格</span>
                <span className="ob-summary-v">{themeLabel}</span>
                <span className="ob-summary-sub">{materialLabel}</span>
              </div>
              <div className="ob-summary-card">
                <span className="ob-summary-k">呼出快捷键</span>
                <span className="ob-summary-v">
                  {formatAcceleratorDisplay(gen.toggleHotkey || "Alt+Space")}
                </span>
                <span className="ob-summary-sub">
                  默认输入法：{DEFAULT_INPUT_METHOD_LABEL[defaultIme]}
                </span>
              </div>
              <div className="ob-summary-card">
                <span className="ob-summary-k">已开启能力</span>
                <span className="ob-summary-v">
                  {clashEnabled && vaultEnabled
                    ? "代理 + 保险库"
                    : clashEnabled
                    ? "Clash 代理"
                    : vaultEnabled
                    ? "私密保险库"
                    : "核心启动器"}
                </span>
                <span className="ob-summary-sub">
                  随时可在设置中心增减
                </span>
              </div>
            </div>

            {/* Optional external tools (collapsed if none detected) */}
            <div className="group-card">
              {!bridgesExpanded ? (
                <button
                  type="button"
                  className="card-row"
                  style={{
                    width: "100%",
                    border: "none",
                    background: "transparent",
                    textAlign: "left",
                    cursor: "pointer",
                  }}
                  onClick={() => {
                    bridgeUserToggledRef.current = true;
                    setBridgesExpanded(true);
                  }}
                >
                  <div className="row-lead">
                    <div className="row-text">
                      <div className="row-title">
                        <span>可选外部工具联动（默认关闭）</span>
                        <span className="src-chip">未检测到 · 可按需展开</span>
                      </div>
                      <div className="row-sub">
                        支持联动 Arke 文件、Tools3000 与 Argus 监控
                      </div>
                    </div>
                  </div>
                  <span style={{ fontSize: 11.5, color: "var(--text-3)" }}>
                    展开 ▾
                  </span>
                </button>
              ) : (
                <>
                  <div className="ob-bridge-head">
                    <span>可选外部工具联动（按需启用）</span>
                    <button
                      type="button"
                      className="group-label-link"
                      onClick={() => {
                        bridgeUserToggledRef.current = true;
                        setBridgesExpanded(false);
                      }}
                    >
                      收起 ▴
                    </button>
                  </div>
                  <div className="ob-bridge-grid">
                    {OPTIONAL_BRIDGES.map((item) => {
                      const enabled = settings.modules[item.id]?.enabled ?? false;
                      const st = effectiveBridges?.[item.key];
                      return (
                        <div key={item.id} className="ob-bridge-tile">
                          <div className="ob-bridge-tile-top">
                            <div className="ob-bridge-tile-id">
                              <ModuleIcon
                                iconKey={item.id}
                                dataUrl={st?.iconDataUrl}
                                size="sm"
                                tile
                                className="module-icon-tile"
                              />
                              <span className="ob-bridge-tile-name">
                                {item.name}
                              </span>
                            </div>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={enabled}
                              aria-label={`启用 ${item.name} 集成`}
                              className={`switch ${enabled ? "on" : ""}`}
                              onClick={() =>
                                void onToggleModule(item.id, !enabled)
                              }
                            />
                          </div>
                          <div className="ob-bridge-tile-meta">
                            <span
                              className={`bridge-pill ${
                                st?.found ? "" : "missing"
                              }`}
                              style={{ marginTop: 0 }}
                            >
                              {st?.found ? "已安装" : "未检测到"}
                            </span>
                            <span className="ob-bridge-tile-desc">
                              {item.desc}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </div>

      {/* Bottom Wizard Actions */}
      <div className="ob-footer">
        <button
          type="button"
          className="ctrl-btn"
          disabled={finishing}
          onClick={() => void handleFinish(true)}
        >
          跳过并使用默认配置
        </button>

        <div className="ob-footer-right">
          {step > 0 && (
            <button
              type="button"
              className="ctrl-btn"
              disabled={finishing}
              onClick={() => goToStep(step - 1)}
            >
              上一步
            </button>
          )}
          {step < STEP_LABELS.length - 1 ? (
            <button
              type="button"
              className="btn-primary"
              onClick={() => goToStep(step + 1)}
            >
              下一步
            </button>
          ) : (
            <button
              type="button"
              className="btn-primary"
              disabled={finishing}
              onClick={() => void handleFinish(false)}
            >
              开始使用 Alight
            </button>
          )}
        </div>
      </div>

      {/* Clash Override Script Modal */}
      {showClashScriptPanel && (
        <div
          className="ob-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="配置分流扩展脚本"
          onClick={() => setShowClashScriptPanel(false)}
        >
          <div
            className="ob-modal-box"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="ob-modal-head">
              <span className="ob-modal-title">
                {clashOverrideReady
                  ? "重新配置分流扩展脚本"
                  : "初始化 Clash 分流扩展脚本"}
              </span>
              <button
                type="button"
                className="ob-modal-close"
                aria-label="关闭弹窗"
                onClick={() => setShowClashScriptPanel(false)}
              >
                ×
              </button>
            </div>
            <OverlayScrollbar>
              <div className="ob-modal-body">
                <ClashOverrideSetupPanel
                  clashState={clashState}
                  clientName={clashStatus?.clientName}
                  compact
                  onInitialized={(res: ClashInitOverrideResult) => {
                    setClashState(res.state);
                    setShowClashScriptPanel(false);
                    onShowToast(
                      res.needsRestart
                        ? "脚本已生成（请在 Clash 客户端重启生效）"
                        : "分流扩展脚本已就绪",
                      res.needsRestart ? "warn" : "ok"
                    );
                  }}
                  onError={(msg) => onShowToast(msg, "warn")}
                  onCancel={() => setShowClashScriptPanel(false)}
                />
              </div>
            </OverlayScrollbar>
          </div>
        </div>
      )}

      {/* Private Vault Setup Modal */}
      {vaultExpanded && (
        <div
          className="ob-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="配置私密保险库"
          onClick={() => setVaultExpanded(false)}
        >
          <div
            className="ob-modal-box"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="ob-modal-head">
              <span className="ob-modal-title">配置私密保险库</span>
              <button
                type="button"
                className="ob-modal-close"
                aria-label="关闭弹窗"
                onClick={() => setVaultExpanded(false)}
              >
                ×
              </button>
            </div>
            <OverlayScrollbar>
              <div
                className="ob-modal-body"
                style={{ display: "flex", flexDirection: "column", gap: 10 }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    flexWrap: "wrap",
                  }}
                >
                  <div className="seg-group">
                    <button
                      type="button"
                      className={`seg-btn ${
                        vaultTab === "init" ? "active" : ""
                      }`}
                      onClick={() => {
                        setVaultTab("init");
                        setVaultNotice(null);
                      }}
                    >
                      初始化新虚拟盘
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${
                        vaultTab === "attach" ? "active" : ""
                      }`}
                      onClick={() => {
                        setVaultTab("attach");
                        setVaultNotice(null);
                      }}
                    >
                      加载原有虚拟盘
                    </button>
                  </div>
                  <button
                    type="button"
                    className="group-label-link"
                    onClick={() => setVaultExpanded(false)}
                  >
                    暂不配置
                  </button>
                </div>

                {!vaultProbe?.engineTaskOk && (
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      padding: "8px 10px",
                      borderRadius: 7,
                      background: "var(--amber-soft)",
                      border: "1px solid rgba(245, 158, 11, 0.28)",
                    }}
                  >
                    <div
                      style={{
                        fontSize: 11.5,
                        color: "var(--text)",
                        lineHeight: 1.4,
                      }}
                    >
                      首次使用需授权一次加密盘后台服务，之后解锁与锁定无需反复确认
                    </div>
                    <button
                      type="button"
                      className="btn-primary"
                      style={{ flexShrink: 0, height: 28, padding: "0 11px" }}
                      disabled={bootstrapPolling}
                      onClick={() => void handleTriggerBootstrap()}
                    >
                      {bootstrapPolling
                        ? "等待系统授权…"
                        : "启用后台服务（授权一次）"}
                    </button>
                  </div>
                )}

                {vaultNotice && (
                  <div
                    style={{
                      padding: "7px 10px",
                      borderRadius: 7,
                      fontSize: 11.5,
                      lineHeight: 1.45,
                      background:
                        vaultNotice.kind === "ok"
                          ? "var(--green-soft)"
                          : vaultNotice.kind === "warn"
                          ? "var(--amber-soft)"
                          : "var(--danger-soft)",
                      color:
                        vaultNotice.kind === "ok"
                          ? "var(--green)"
                          : vaultNotice.kind === "warn"
                          ? "var(--amber)"
                          : "var(--danger)",
                      border: "1px solid var(--border)",
                    }}
                  >
                    {vaultNotice.text}
                  </div>
                )}

                {setupRecoveryKey && (
                  <div
                    style={{
                      padding: "9px 11px",
                      borderRadius: 8,
                      background: "var(--green-soft)",
                      border: "1px solid rgba(34, 197, 94, 0.35)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <span
                        style={{
                          fontSize: 12,
                          fontWeight: 600,
                          color: "var(--green)",
                        }}
                      >
                        请立即保存 48 位恢复密钥（仅展示一次）：
                      </span>
                      <button
                        type="button"
                        className="ctrl-btn"
                        style={{ height: 24, fontSize: 11 }}
                        onClick={() => void handleCopyRecoveryKey()}
                      >
                        复制恢复密钥
                      </button>
                    </div>
                    <div
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: 12,
                        color: "var(--text)",
                        userSelect: "text",
                        wordBreak: "break-all",
                      }}
                    >
                      {setupRecoveryKey}
                    </div>
                  </div>
                )}

                {vaultTab === "init" ? (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <span
                        style={{
                          fontSize: 11.5,
                          color: "var(--text-2)",
                          width: 58,
                          flexShrink: 0,
                        }}
                      >
                        保存路径
                      </span>
                      <input
                        type="text"
                        className="ctrl-text"
                        style={{ flex: 1 }}
                        value={setupVhdPath}
                        placeholder="例如 D:\Private.vhdx（纯英文路径）"
                        onChange={(e) => setSetupVhdPath(e.target.value)}
                      />
                      <button
                        type="button"
                        className="ctrl-btn"
                        onClick={() => void handlePickInitPath()}
                      >
                        选择路径
                      </button>
                    </div>

                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "1fr 1fr 1.2fr",
                        gap: 8,
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        <span
                          style={{
                            fontSize: 11.5,
                            color: "var(--text-2)",
                            flexShrink: 0,
                          }}
                        >
                          盘符
                        </span>
                        <KiteSelect
                          size="sm"
                          value={setupLetter}
                          ariaLabel="选择挂载盘符"
                          style={{ flex: 1, minWidth: 70 }}
                          options={DRIVE_LETTER_OPTIONS}
                          onChange={setSetupLetter}
                        />
                      </div>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        <span
                          style={{
                            fontSize: 11.5,
                            color: "var(--text-2)",
                            flexShrink: 0,
                          }}
                        >
                          容量(GB)
                        </span>
                        <input
                          type="text"
                          inputMode="numeric"
                          className="ctrl-number"
                          style={{ flex: 1, width: "100%" }}
                          value={setupSizeGb}
                          onChange={(e) =>
                            setSetupSizeGb(
                              e.target.value.replace(/[^\d]/g, "")
                            )
                          }
                        />
                      </div>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        <span
                          style={{
                            fontSize: 11.5,
                            color: "var(--text-2)",
                            flexShrink: 0,
                          }}
                        >
                          卷标
                        </span>
                        <input
                          type="text"
                          className="ctrl-text"
                          style={{ flex: 1, width: "100%" }}
                          value={setupLabel}
                          onChange={(e) => setSetupLabel(e.target.value)}
                        />
                      </div>
                    </div>

                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "1fr 1fr",
                        gap: 8,
                      }}
                    >
                      <input
                        type="password"
                        className="ctrl-text"
                        style={{ width: "100%" }}
                        value={setupPassword}
                        placeholder="设置解锁密码（至少 4 位）"
                        onChange={(e) => setSetupPassword(e.target.value)}
                      />
                      <input
                        type="password"
                        className="ctrl-text"
                        style={{ width: "100%" }}
                        value={setupConfirmPassword}
                        placeholder="再次确认解锁密码"
                        onChange={(e) =>
                          setSetupConfirmPassword(e.target.value)
                        }
                      />
                    </div>

                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        flexWrap: "wrap",
                      }}
                    >
                      <KiteCheckbox
                        checked={setupRiskAccepted}
                        onChange={setSetupRiskAccepted}
                        label="我已了解：若同时遗忘密码与 48 位恢复密钥，数据将永久无法恢复"
                      />
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={vaultBusy || !vaultProbe?.engineTaskOk}
                        onClick={() => void handleCreateVault()}
                      >
                        {vaultBusy ? "正在创建并加密…" : "创建并加密"}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                      }}
                    >
                      <span
                        style={{
                          fontSize: 11.5,
                          color: "var(--text-2)",
                          width: 58,
                          flexShrink: 0,
                        }}
                      >
                        已有文件
                      </span>
                      <input
                        type="text"
                        className="ctrl-text"
                        style={{ flex: 1 }}
                        value={attachVhdPath}
                        placeholder="选择已有的 .vhdx 虚拟盘文件（纯英文路径）"
                        onChange={(e) => setAttachVhdPath(e.target.value)}
                      />
                      <button
                        type="button"
                        className="ctrl-btn"
                        onClick={() => void handlePickAttachPath()}
                      >
                        选择 .vhdx
                      </button>
                    </div>

                    <div
                      style={{
                        display: "grid",
                        gridTemplateColumns: "1fr 1.2fr 1fr auto",
                        gap: 8,
                        alignItems: "center",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        <span
                          style={{
                            fontSize: 11.5,
                            color: "var(--text-2)",
                            flexShrink: 0,
                          }}
                        >
                          盘符
                        </span>
                        <KiteSelect
                          size="sm"
                          value={attachLetter}
                          ariaLabel="选择绑定盘符"
                          style={{ flex: 1, minWidth: 70 }}
                          options={DRIVE_LETTER_OPTIONS}
                          onChange={setAttachLetter}
                        />
                      </div>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        <span
                          style={{
                            fontSize: 11.5,
                            color: "var(--text-2)",
                            flexShrink: 0,
                          }}
                        >
                          卷标
                        </span>
                        <input
                          type="text"
                          className="ctrl-text"
                          style={{ flex: 1, width: "100%" }}
                          value={attachLabel}
                          onChange={(e) => setAttachLabel(e.target.value)}
                        />
                      </div>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                        }}
                      >
                        <span
                          style={{
                            fontSize: 11.5,
                            color: "var(--text-2)",
                            flexShrink: 0,
                          }}
                        >
                          容量(GB)
                        </span>
                        <input
                          type="text"
                          inputMode="numeric"
                          className="ctrl-number"
                          style={{ flex: 1, width: "100%" }}
                          value={attachSizeGb}
                          onChange={(e) =>
                            setAttachSizeGb(
                              e.target.value.replace(/[^\d.]/g, "")
                            )
                          }
                        />
                      </div>
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={vaultBusy}
                        onClick={() => void handleAttachExisting()}
                      >
                        {vaultBusy ? "绑定中…" : "一键绑定"}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </OverlayScrollbar>
          </div>
        </div>
      )}
    </div>
  );
};
