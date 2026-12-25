import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  BridgesStatus,
  ClashClientKind,
  ClashRuntimeStatus,
  CoreAppearanceSettings,
  CoreGeneralSettings,
  ThemeMode,
  VaultJobResult,
  VaultProbeResult,
} from "../../core/types";
import {
  isAsciiAbsolutePath,
  normalizeVhdxPath,
} from "../../modules/private-vault";
import type { WindowMaterial } from "../../types/command";
import { KiteCheckbox } from "../KiteControls";
import { KiteSelect, type KiteSelectOption } from "../KiteSelect";
import { ModuleIcon } from "../ModuleIcon";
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

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string }> = [
  { value: "system", label: "跟随系统" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
];

const MATERIAL_OPTIONS: Array<{ value: WindowMaterial; label: string }> = [
  { value: "acrylic", label: "Acrylic" },
  { value: "mica", label: "Mica" },
  { value: "solid", label: "纯色" },
];

const CLASH_CLIENT_OPTIONS: KiteSelectOption[] = [
  { value: "auto", label: "自动探测（推荐）" },
  { value: "clash-party", label: "Clash Party" },
  { value: "clash-verge-rev", label: "Clash Verge Rev" },
  { value: "clash-nyanpasu", label: "Clash Nyanpasu" },
  { value: "flclash", label: "FlClash" },
  { value: "generic", label: "通用控制器" },
];

const DRIVE_LETTER_OPTIONS: KiteSelectOption[] = "DEFGHIJKLMNOPQRSTUVWXYZ"
  .split("")
  .map((letter) => ({ value: letter, label: `${letter}:` }));

const FALLBACK_CLASH_NAMES: Array<{ kind: Exclude<ClashClientKind, "auto" | "generic">; name: string }> = [
  { kind: "clash-party", name: "Clash Party" },
  { kind: "clash-verge-rev", name: "Clash Verge Rev" },
  { kind: "clash-nyanpasu", name: "Clash Nyanpasu" },
  { kind: "flclash", name: "FlClash" },
];

const OPTIONAL_BRIDGES = [
  {
    id: "bridge-arke",
    key: "arke" as const,
    name: "Arke",
    desc: "本地文档与知识检索联动",
  },
  {
    id: "bridge-tools3000",
    key: "tools3000" as const,
    name: "Tools3000",
    desc: "极速文件检索与待办清单联动",
  },
  {
    id: "bridge-argus",
    key: "argus" as const,
    name: "Argus",
    desc: "系统性能监控与进程分析联动",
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

export const WelcomeOnboardingPage: React.FC<WelcomeOnboardingPageProps> = ({
  settings,
  conflictIds,
  bridgesStatus: propBridgesStatus,
  recordingTarget,
  onStartRecord,
  onCancelRecord,
  onShowToast,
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

  const gen = settings.core.general;
  const app = settings.core.appearance;
  const themeMode: ThemeMode =
    app.themeMode === "dark" || app.themeMode === "light" ? app.themeMode : "system";
  const toggleHasConflict = conflictIds.includes("core.toggle");

  // --- Clash runtime status ---
  const [clashStatus, setClashStatus] = useState<ClashRuntimeStatus | null>(null);
  const [clashLoading, setClashLoading] = useState(true);

  const clashEnabled = settings.modules["mod-clash-rules"]?.enabled ?? true;
  const clashClientType = String(
    settings.modules["mod-clash-rules"]?.config?.clientType ?? "auto"
  );

  const probeClash = useCallback(async () => {
    setClashLoading(true);
    try {
      const res = await invoke<ClashRuntimeStatus>("clash_get_runtime_status");
      if (mountedRef.current) setClashStatus(res);
    } catch {
      // ignore detection error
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

  // --- Private Vault ---
  const vaultEnabled = settings.modules["mod-private-vault"]?.enabled ?? true;
  const [vaultProbe, setVaultProbe] = useState<VaultProbeResult | null>(null);
  const [vaultLoading, setVaultLoading] = useState(false);
  const [vaultDeferred, setVaultDeferred] = useState(false);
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
          setVaultNotice({ kind: "ok", text: "提权引擎已就绪，可继续创建或解锁保险库。" });
        }
        if (res.bootstrapFatal && bootstrapPolling) {
          setBootstrapPolling(false);
          setVaultNotice({ kind: "error", text: `提权服务初始化失败：${res.bootstrapFatal}` });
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
        text: "已发起管理员权限确认请求，请在系统弹窗中点击“是”；页面将自动检测就绪状态…",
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
          text: res.message || "私密保险库已创建并加密，请务必妥善保存 48 位恢复密钥！",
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
  const [localBridges, setLocalBridges] = useState<BridgesStatus | null>(propBridgesStatus);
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

  return (
    <div style={{ maxWidth: 700, margin: "0 auto", display: "flex", flexDirection: "column", gap: 12 }}>
      {/* 1. 顶部标题 */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          padding: "2px 2px 4px",
        }}
      >
        <img
          src="/alight-icon.png"
          alt="Alight"
          style={{ width: 38, height: 38, borderRadius: 10, flexShrink: 0 }}
        />
        <div style={{ minWidth: 0 }}>
          <h1 className="page-heading" style={{ marginBottom: 2 }}>
            欢迎使用 Alight
          </h1>
          <p className="page-sub" style={{ marginBottom: 0 }}>
            3 步快速完成常用配置，后续随时可在设置中修改
          </p>
        </div>
      </div>

      {/* 2. 外观与呼出热键 */}
      <div>
        <div className="group-label" style={{ marginTop: 0 }}>
          <span>1. 外观与呼出热键</span>
        </div>
        <div className="group-card">
          <div className="card-row" style={{ minHeight: 42, padding: "7px 14px" }}>
            <div className="row-lead">
              <div className="row-text">
                <div className="row-title">主题模式</div>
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

          <div className="card-row" style={{ minHeight: 42, padding: "7px 14px" }}>
            <div className="row-lead">
              <div className="row-text">
                <div className="row-title">窗口材质</div>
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

          <div
            className={`card-row ${toggleHasConflict ? "row-conflict" : ""}`}
            style={{ minHeight: 42, padding: "7px 14px" }}
          >
            <div className="row-lead">
              <div className="row-text">
                <div className="row-title">
                  <span>全局呼出快捷键</span>
                  {toggleHasConflict && (
                    <span className="status-chip conflict">被外部占用</span>
                  )}
                </div>
              </div>
            </div>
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
        </div>
      </div>

      {/* 3. Clash 代理客户端探测 */}
      <div>
        <div className="group-label" style={{ marginTop: 0 }}>
          <span>2. Clash 代理客户端</span>
          <button
            type="button"
            className="group-label-link"
            disabled={clashLoading}
            onClick={() => void probeClash()}
          >
            {clashLoading ? "探测中…" : "重新探测"}
          </button>
        </div>
        <div className="group-card">
          <div className="card-row" style={{ minHeight: 42, padding: "7px 14px" }}>
            <div className="row-lead">
              <ModuleIcon
                iconKey="mod-clash-rules"
                size="sm"
                tile
                className="module-icon-tile"
              />
              <div className="row-text">
                <div className="row-title">
                  <span>启用 Clash 代理与规则</span>
                  {!clashLoading && (
                    <span
                      className={`bridge-pill ${
                        installedClashClients.length > 0 ? "" : "missing"
                      }`}
                      style={{ marginTop: 0 }}
                    >
                      {installedClashClients.length > 0
                        ? `已检测到 ${installedClashClients.map((c) => c.name).join("、")}`
                        : "暂未检测到客户端"}
                    </span>
                  )}
                </div>
                <div className="row-sub">
                  支持一键切换系统代理 / TUN 模式，以及快捷写入分流规则
                </div>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={clashEnabled}
              aria-label="启用 Clash 代理与规则"
              className={`switch ${clashEnabled ? "on" : ""}`}
              onClick={() => void onToggleModule("mod-clash-rules", !clashEnabled)}
            />
          </div>

          <div className="card-row" style={{ minHeight: 42, padding: "7px 14px" }}>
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
                        client.running || client.installed ? "bridge-pill" : "src-chip"
                      }
                      style={{ marginTop: 0 }}
                    >
                      {client.name}
                      {client.running
                        ? "（运行中）"
                        : client.installed
                        ? "（已安装）"
                        : "（未检测到）"}
                    </span>
                  ))}
                </div>
              </div>
            </div>
            <KiteSelect
              size="sm"
              value={clashClientType}
              ariaLabel="首选 Clash 客户端"
              disabled={!clashEnabled}
              style={{ minWidth: 168 }}
              options={CLASH_CLIENT_OPTIONS}
              onChange={(val) =>
                void onUpdateModuleConfig("mod-clash-rules", { clientType: val })
              }
            />
          </div>
        </div>
      </div>

      {/* 4. 私密保险库（虚拟加密盘） */}
      <div>
        <div className="group-label" style={{ marginTop: 0 }}>
          <span>3. 私密保险库（虚拟加密盘）</span>
          {vaultEnabled && !vaultLoading && (
            <button
              type="button"
              className="group-label-link"
              onClick={() => void refreshVaultProbe()}
            >
              刷新状态
            </button>
          )}
        </div>
        <div className="group-card">
          <div className="card-row" style={{ minHeight: 42, padding: "7px 14px" }}>
            <div className="row-lead">
              <ModuleIcon
                iconKey="mod-private-vault"
                size="sm"
                tile
                className="module-icon-tile"
              />
              <div className="row-text">
                <div className="row-title">
                  <span>启用私密保险库</span>
                  {vaultEnabled && vaultProbe?.configured && (
                    <span className="bridge-pill" style={{ marginTop: 0 }}>
                      已绑定虚拟盘：{vaultProbe.vhdPath || "已配置"}（
                      {vaultProbe.letter || "?"}:）
                    </span>
                  )}
                </div>
                <div className="row-sub">
                  基于本地 BitLocker 虚拟加密盘，一键解锁或闲置自动锁定隐藏敏感文件
                </div>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={vaultEnabled}
              aria-label="启用私密保险库"
              className={`switch ${vaultEnabled ? "on" : ""}`}
              onClick={() => void onToggleModule("mod-private-vault", !vaultEnabled)}
            />
          </div>

          {vaultEnabled && (
            <>
              {vaultLoading && !vaultProbe ? (
                <div className="card-row" style={{ fontSize: 12, color: "var(--text-3)" }}>
                  正在探测本机私密保险库状态…
                </div>
              ) : vaultProbe?.configured ? (
                <div
                  className="card-row"
                  style={{
                    background: "var(--green-soft)",
                    justifyContent: "space-between",
                    gap: 10,
                  }}
                >
                  <div className="row-text">
                    <div className="row-title" style={{ color: "var(--green)" }}>
                      <span>
                        已绑定虚拟盘：{vaultProbe.vhdPath || "已配置"}（
                        {vaultProbe.letter || "?"}:）
                      </span>
                    </div>
                    <div className="row-sub" style={{ color: "var(--text-2)" }}>
                      检测到已有绑定配置，无需重复初始化；随时可在搜索框输入 pv 管理或解锁
                    </div>
                  </div>
                  {!vaultProbe.engineTaskOk && (
                    <button
                      type="button"
                      className="ctrl-btn"
                      disabled={bootstrapPolling}
                      onClick={() => void handleTriggerBootstrap()}
                    >
                      {bootstrapPolling ? "等待授权…" : "启用提权引擎"}
                    </button>
                  )}
                </div>
              ) : vaultDeferred ? (
                <div
                  className="card-row"
                  style={{ justifyContent: "space-between", minHeight: 40 }}
                >
                  <span style={{ fontSize: 12, color: "var(--text-2)" }}>
                    已暂缓配置虚拟盘，后续随时可在主搜索框输入 pv 完成初始化或绑定
                  </span>
                  <button
                    type="button"
                    className="ctrl-btn"
                    onClick={() => setVaultDeferred(false)}
                  >
                    立即配置
                  </button>
                </div>
              ) : (
                <div className="card-row-stack" style={{ gap: 10, padding: "10px 14px" }}>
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
                        className={`seg-btn ${vaultTab === "init" ? "active" : ""}`}
                        onClick={() => {
                          setVaultTab("init");
                          setVaultNotice(null);
                        }}
                      >
                        初始化新虚拟盘
                      </button>
                      <button
                        type="button"
                        className={`seg-btn ${vaultTab === "attach" ? "active" : ""}`}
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
                      onClick={() => setVaultDeferred(true)}
                    >
                      稍后再配置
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
                      <div style={{ fontSize: 11.5, color: "var(--text)", lineHeight: 1.4 }}>
                        需要先启用一次后台提权引擎，日常创建、解锁和自动锁定无需再弹窗确认
                      </div>
                      <button
                        type="button"
                        className="btn-primary"
                        style={{ flexShrink: 0, height: 28, padding: "0 11px" }}
                        disabled={bootstrapPolling}
                        onClick={() => void handleTriggerBootstrap()}
                      >
                        {bootstrapPolling
                          ? "等待管理员确认…"
                          : "启用提权引擎（需管理员确认一次）"}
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
                        <span style={{ fontSize: 12, fontWeight: 600, color: "var(--green)" }}>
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
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span style={{ fontSize: 11.5, color: "var(--text-2)", width: 64, flexShrink: 0 }}>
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
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <span style={{ fontSize: 11.5, color: "var(--text-2)", flexShrink: 0 }}>
                            盘符
                          </span>
                          <KiteSelect
                            size="sm"
                            value={setupLetter}
                            ariaLabel="选择挂载盘符"
                            style={{ flex: 1, minWidth: 74 }}
                            options={DRIVE_LETTER_OPTIONS}
                            onChange={setSetupLetter}
                          />
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <span style={{ fontSize: 11.5, color: "var(--text-2)", flexShrink: 0 }}>
                            容量(GB)
                          </span>
                          <input
                            type="text"
                            inputMode="numeric"
                            className="ctrl-number"
                            style={{ flex: 1, width: "100%" }}
                            value={setupSizeGb}
                            onChange={(e) =>
                              setSetupSizeGb(e.target.value.replace(/[^\d]/g, ""))
                            }
                          />
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <span style={{ fontSize: 11.5, color: "var(--text-2)", flexShrink: 0 }}>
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
                          onChange={(e) => setSetupConfirmPassword(e.target.value)}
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
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span style={{ fontSize: 11.5, color: "var(--text-2)", width: 64, flexShrink: 0 }}>
                          已有文件
                        </span>
                        <input
                          type="text"
                          className="ctrl-text"
                          style={{ flex: 1 }}
                          value={attachVhdPath}
                          placeholder="选择已有的 .vhdx 加密虚拟盘文件（纯英文路径）"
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
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <span style={{ fontSize: 11.5, color: "var(--text-2)", flexShrink: 0 }}>
                            盘符
                          </span>
                          <KiteSelect
                            size="sm"
                            value={attachLetter}
                            ariaLabel="选择绑定盘符"
                            style={{ flex: 1, minWidth: 74 }}
                            options={DRIVE_LETTER_OPTIONS}
                            onChange={setAttachLetter}
                          />
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <span style={{ fontSize: 11.5, color: "var(--text-2)", flexShrink: 0 }}>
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
                        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                          <span style={{ fontSize: 11.5, color: "var(--text-2)", flexShrink: 0 }}>
                            容量(GB)
                          </span>
                          <input
                            type="text"
                            inputMode="numeric"
                            className="ctrl-number"
                            style={{ flex: 1, width: "100%" }}
                            value={attachSizeGb}
                            onChange={(e) =>
                              setAttachSizeGb(e.target.value.replace(/[^\d.]/g, ""))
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
              )}
            </>
          )}
        </div>
      </div>

      {/* 5. 可选外部工具集成（默认关闭） */}
      <div>
        <div className="group-label" style={{ marginTop: 0 }}>
          <span>可选外部工具集成（默认关闭）</span>
          {detectedBridgeCount > 0 ? (
            <span className="bridge-pill" style={{ marginTop: 0 }}>
              检测到本机已安装，可按需开启
            </span>
          ) : (
            <span style={{ fontSize: 11, color: "var(--text-3)", fontWeight: 400 }}>
              未检测到关联软件
            </span>
          )}
        </div>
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
                minHeight: 40,
                padding: "7px 14px",
              }}
              onClick={() => {
                bridgeUserToggledRef.current = true;
                setBridgesExpanded(true);
              }}
            >
              <div className="row-lead">
                <div className="row-text">
                  <div className="row-title">
                    <span>Arke / Tools3000 / Argus 外部工具联动</span>
                    <span className="src-chip">均未检测到 · 默认关闭</span>
                  </div>
                </div>
              </div>
              <span style={{ fontSize: 11.5, color: "var(--text-3)", flexShrink: 0 }}>
                点击展开 ▾
              </span>
            </button>
          ) : (
            <>
              {detectedBridgeCount === 0 && (
                <button
                  type="button"
                  className="card-row"
                  style={{
                    width: "100%",
                    border: "none",
                    borderBottom: "1px solid var(--border)",
                    background: "transparent",
                    textAlign: "left",
                    cursor: "pointer",
                    minHeight: 34,
                    padding: "5px 14px",
                  }}
                  onClick={() => {
                    bridgeUserToggledRef.current = true;
                    setBridgesExpanded(false);
                  }}
                >
                  <div className="row-lead">
                    <span style={{ fontSize: 11.5, color: "var(--text-3)" }}>
                      可选外部工具联动（如后续安装，可在设置中开启）
                    </span>
                  </div>
                  <span style={{ fontSize: 11.5, color: "var(--text-3)", flexShrink: 0 }}>
                    收起 ▴
                  </span>
                </button>
              )}
              {OPTIONAL_BRIDGES.map((item) => {
                const enabled = settings.modules[item.id]?.enabled ?? false;
                const st = effectiveBridges?.[item.key];
                return (
                  <div
                    key={item.id}
                    className="card-row"
                    style={{ minHeight: 42, padding: "7px 14px" }}
                  >
                    <div className="row-lead">
                      <ModuleIcon
                        iconKey={item.id}
                        dataUrl={st?.iconDataUrl}
                        size="sm"
                        tile
                        className="module-icon-tile"
                      />
                      <div className="row-text">
                        <div className="row-title">
                          <span>{item.name}</span>
                          <span
                            className={`bridge-pill ${st?.found ? "" : "missing"}`}
                            style={{ marginTop: 0 }}
                          >
                            {st?.found ? "已安装" : "未检测到"}
                          </span>
                        </div>
                        <div className="row-sub">{item.desc}</div>
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={enabled}
                      aria-label={`启用 ${item.name} 集成`}
                      className={`switch ${enabled ? "on" : ""}`}
                      onClick={() => void onToggleModule(item.id, !enabled)}
                    />
                  </div>
                );
              })}
            </>
          )}
        </div>
      </div>

      {/* 6. 底部双按钮 */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: 10,
          paddingTop: 4,
          paddingBottom: 4,
        }}
      >
        <button
          type="button"
          className="ctrl-btn"
          style={{ height: 34, padding: "0 16px", fontSize: 12.5 }}
          disabled={finishing}
          onClick={() => void handleFinish(true)}
        >
          跳过并使用默认配置
        </button>
        <button
          type="button"
          className="btn-primary"
          style={{ height: 34, padding: "0 18px", fontSize: 12.5 }}
          disabled={finishing}
          onClick={() => void handleFinish(false)}
        >
          完成设置并开始使用
        </button>
      </div>
    </div>
  );
};
