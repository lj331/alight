import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type {
  AppSettings,
  ClashInitOverrideResult,
  ClashMutationResult,
  ClashReloadResult,
  ClashRuleEntry,
  ClashRuntimeStatus,
  ClashStatePayload,
  ClashToggleResult,
} from "../core/types";
import { isImeComposing } from "../core/keyboard";
import { parseQuickRuleInput } from "../modules/clash-rules";
import { ClashOverrideSetupPanel } from "./ClashOverrideSetupPanel";
import { ModuleIcon } from "./ModuleIcon";
import { OverlayScrollbar } from "./OverlayScrollbar";
import { KiteSelect } from "./KiteSelect";
import { KiteTooltip } from "./KiteTooltip";

interface ClashRulesSubViewProps {
  settings: AppSettings;
  initialTarget?: string;
  isConfirmOpen: boolean;
  onBack: () => void;
  onShowToast: (text: string, warn?: boolean, durationMs?: number) => void;
}

const RULE_TYPE_LABELS: Record<string, string> = {
  "DOMAIN-SUFFIX": "域名后缀",
  DOMAIN: "域名",
  "DOMAIN-KEYWORD": "关键词",
  "IP-CIDR": "IP 段",
  "PROCESS-NAME": "程序",
  "PROCESS-PATH": "程序路径",
};

const RULE_TYPES = [
  "DOMAIN-SUFFIX",
  "DOMAIN",
  "DOMAIN-KEYWORD",
  "IP-CIDR",
  "PROCESS-NAME",
  "PROCESS-PATH",
] as const;

const PROXY_MODES = [
  { value: "rule", label: "规则" },
  { value: "global", label: "全局" },
  { value: "direct", label: "直连" },
] as const;

function formatChannelLabel(channel?: string): string {
  if (channel === "pipe") return "本地通道";
  if (channel === "http") return "HTTP";
  return "未连接";
}

export const ClashRulesSubView: React.FC<ClashRulesSubViewProps> = ({
  settings,
  initialTarget,
  isConfirmOpen,
  onBack,
  onShowToast,
}) => {
  const cfg = settings.modules["mod-clash-rules"]?.config ?? {};
  const defaultProxy = String(cfg.defaultProxy || "DIRECT");
  const autoReload = cfg.autoReloadCore !== false;

  const [state, setState] = useState<ClashStatePayload | null>(null);
  const [runtimeStatus, setRuntimeStatus] = useState<ClashRuntimeStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "warn" | "error"; text: string } | null>(null);

  const [ruleType, setRuleType] = useState<string>("DOMAIN-SUFFIX");
  const [target, setTarget] = useState(initialTarget ?? "");
  const [proxy, setProxy] = useState(defaultProxy);

  const [filterText, setFilterText] = useState("");
  const [sectionFilter, setSectionFilter] = useState<"all" | "web" | "process">("all");

  const [showProcPicker, setShowProcPicker] = useState(false);
  const [procList, setProcList] = useState<string[]>([]);
  const [procFilter, setProcFilter] = useState("");
  const [showOverrideSetup, setShowOverrideSetup] = useState(false);

  const mountedRef = useRef(true);
  const bodyViewportRef = useRef<HTMLDivElement | null>(null);
  const reloadTimerRef = useRef<number | null>(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (reloadTimerRef.current !== null) {
        window.clearTimeout(reloadTimerRef.current);
        reloadTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (bodyViewportRef.current) {
      bodyViewportRef.current.scrollTop = 0;
    }
  }, [sectionFilter]);

  const refreshState = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [stateRes, runtimeRes] = await Promise.allSettled([
        invoke<ClashStatePayload>("clash_get_state"),
        invoke<ClashRuntimeStatus>("clash_get_runtime_status"),
      ]);
      if (!mountedRef.current) return;

      if (runtimeRes.status === "fulfilled") {
        setRuntimeStatus(runtimeRes.value);
      }

      if (stateRes.status === "fulfilled") {
        const res = stateRes.value;
        setState(res);
        if (res.proxyGroups.length > 0 && !res.proxyGroups.includes(proxy)) {
          setProxy(res.proxyGroups.includes(defaultProxy) ? defaultProxy : res.proxyGroups[0]);
        }
      } else if (runtimeRes.status === "rejected") {
        setNotice({ kind: "error", text: String(stateRes.reason) });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setNotice({ kind: "error", text: String(err) });
    } finally {
      if (mountedRef.current && !silent) setLoading(false);
    }
  }, [defaultProxy, proxy]);

  const refreshRuntimeStatus = useCallback(async () => {
    try {
      const status = await invoke<ClashRuntimeStatus>("clash_get_runtime_status");
      if (mountedRef.current) {
        setRuntimeStatus(status);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void refreshState();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e) || isConfirmOpen) return;
      if (e.key === "Escape") {
        if (document.querySelector(".kite-select-menu")) return;
        e.preventDefault();
        e.stopPropagation();
        if (showProcPicker) {
          setShowProcPicker(false);
          return;
        }
        onBack();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [isConfirmOpen, onBack, showProcPicker]);

  const handleTargetChange = (val: string) => {
    setTarget(val);
    const parsed = parseQuickRuleInput(val);
    if (!parsed) return;
    if (
      parsed.ruleType === "PROCESS-NAME" ||
      parsed.ruleType === "PROCESS-PATH" ||
      parsed.ruleType === "IP-CIDR"
    ) {
      setRuleType(parsed.ruleType);
    } else if (parsed.ruleType === "DOMAIN-SUFFIX") {
      setRuleType("DOMAIN-SUFFIX");
    }
  };

  const handleAddRule = useCallback(async () => {
    if (!target.trim()) {
      setNotice({ kind: "warn", text: "请输入网址、域名、IP 或程序名称（如 cursor.exe）。" });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await invoke<ClashMutationResult>("clash_add_rule", {
        ruleType,
        target: target.trim(),
        proxy,
        autoReload,
      });
      if (!mountedRef.current) return;
      setState(res.state);
      setTarget("");
      setRuleType("DOMAIN-SUFFIX");
      setNotice({
        kind: res.needsManualRestart ? "warn" : "ok",
        text: res.message,
      });
      onShowToast(
        res.needsManualRestart ? "规则已保存（需重启代理）" : "规则已保存并生效",
        res.needsManualRestart
      );
    } catch (err) {
      if (!mountedRef.current) return;
      setNotice({ kind: "error", text: String(err) });
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [autoReload, onShowToast, proxy, ruleType, target]);

  const handleUpdateProxy = useCallback(
    async (rule: ClashRuleEntry, nextProxy: string) => {
      if (nextProxy === rule.proxy) return;
      setBusy(true);
      setNotice(null);
      try {
        const res = await invoke<ClashMutationResult>("clash_add_rule", {
          ruleType: rule.ruleType,
          target: rule.target,
          proxy: nextProxy,
          autoReload,
        });
        if (!mountedRef.current) return;
        setState(res.state);
        setNotice({
          kind: res.needsManualRestart ? "warn" : "ok",
          text: res.message,
        });
      } catch (err) {
        if (!mountedRef.current) return;
        setNotice({ kind: "error", text: String(err) });
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    },
    [autoReload]
  );

  const handleRemoveRule = useCallback(
    async (rule: ClashRuleEntry) => {
      setBusy(true);
      setNotice(null);
      try {
        const res = await invoke<ClashMutationResult>("clash_remove_rule", {
          ruleType: rule.ruleType,
          target: rule.target,
          autoReload,
        });
        if (!mountedRef.current) return;
        setState(res.state);
        setNotice({
          kind: res.needsManualRestart ? "warn" : "ok",
          text: res.message,
        });
      } catch (err) {
        if (!mountedRef.current) return;
        setNotice({ kind: "error", text: String(err) });
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    },
    [autoReload]
  );

  const runRuntimeControl = useCallback(
    async (
      cmd: string,
      args?: Record<string, unknown>,
      delayedRefresh = false
    ) => {
      if (busy) return;
      setBusy(true);
      setNotice(null);
      try {
        const res = await invoke<ClashToggleResult>(cmd, args);
        if (!mountedRef.current) return;
        if (res?.status) {
          setRuntimeStatus(res.status);
        } else {
          void refreshRuntimeStatus();
        }
        setNotice({ kind: res.ok ? "ok" : "warn", text: res.message });
        onShowToast(res.message, !res.ok);
        if (delayedRefresh) {
          if (reloadTimerRef.current !== null) {
            window.clearTimeout(reloadTimerRef.current);
          }
          reloadTimerRef.current = window.setTimeout(() => {
            reloadTimerRef.current = null;
            void refreshState(true);
          }, 700);
        }
      } catch (err) {
        if (!mountedRef.current) return;
        const msg = err instanceof Error ? err.message : String(err);
        setNotice({ kind: "error", text: msg });
        onShowToast(msg, true);
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    },
    [busy, onShowToast, refreshRuntimeStatus, refreshState]
  );

  const handleToggleProxy = useCallback(() => {
    void runRuntimeControl("clash_toggle_proxy");
  }, [runRuntimeControl]);

  const handleToggleSysProxy = useCallback(() => {
    const nextEnable = !(runtimeStatus?.sysProxyEnabled ?? false);
    void runRuntimeControl("clash_set_sysproxy", { enable: nextEnable });
  }, [runRuntimeControl, runtimeStatus?.sysProxyEnabled]);

  const handleToggleTun = useCallback(() => {
    const nextEnable = !(runtimeStatus?.tunEnabled ?? false);
    void runRuntimeControl("clash_set_tun", { enable: nextEnable });
  }, [runRuntimeControl, runtimeStatus?.tunEnabled]);

  const handleSetMode = useCallback(
    (mode: "rule" | "global" | "direct") => {
      void runRuntimeControl("clash_set_mode", { mode });
    },
    [runRuntimeControl]
  );

  const handleControlClient = useCallback(
    (action: "start" | "stop") => {
      void runRuntimeControl("clash_control_client", { action }, true);
    },
    [runRuntimeControl]
  );

  const handleReload = useCallback(
    async (mode: "reload" | "restart") => {
      setBusy(true);
      setNotice(null);
      try {
        const res = await invoke<ClashReloadResult>("clash_reload_core", { mode });
        if (!mountedRef.current) return;
        setNotice({ kind: res.ok ? "ok" : "warn", text: res.message });
        onShowToast(res.message, !res.ok);
        if (reloadTimerRef.current !== null) {
          window.clearTimeout(reloadTimerRef.current);
        }
        reloadTimerRef.current = window.setTimeout(() => {
          reloadTimerRef.current = null;
          void refreshState(true);
        }, 600);
      } catch (err) {
        if (!mountedRef.current) return;
        setNotice({ kind: "error", text: String(err) });
      } finally {
        if (mountedRef.current) setBusy(false);
      }
    },
    [onShowToast, refreshState]
  );

  const openProcessPicker = useCallback(async () => {
    const nextOpen = !showProcPicker;
    setShowProcPicker(nextOpen);
    if (nextOpen) {
      try {
        const list = await invoke<string[]>("clash_list_processes");
        if (mountedRef.current) setProcList(list);
      } catch {
        // ignore
      }
    }
  }, [showProcPicker]);

  const filteredRules = useMemo(() => {
    const all = state?.rules ?? [];
    const kw = filterText.trim().toLowerCase();
    return all.filter((r) => {
      if (sectionFilter !== "all" && r.section !== sectionFilter) return false;
      if (!kw) return true;
      return (
        r.target.toLowerCase().includes(kw) ||
        r.proxy.toLowerCase().includes(kw) ||
        r.ruleType.toLowerCase().includes(kw)
      );
    });
  }, [filterText, sectionFilter, state?.rules]);

  const filteredProcs = useMemo(() => {
    const kw = procFilter.trim().toLowerCase();
    if (!kw) return procList.slice(0, 60);
    return procList.filter((p) => p.toLowerCase().includes(kw)).slice(0, 60);
  }, [procFilter, procList]);

  const outboundOptions = useMemo(() => {
    const list = [...(state?.proxyGroups ?? [])];
    for (const fallback of ["DIRECT", "REJECT"]) {
      if (!list.includes(fallback)) list.push(fallback);
    }
    return list;
  }, [state?.proxyGroups]);

  const coreOnline = runtimeStatus?.coreRunning ?? state?.coreRunning ?? false;
  const rulesSupported = runtimeStatus ? runtimeStatus.rulesSupported : true;
  const overrideReady = Boolean(
    state?.overrideExists && (state.overrideHasAnchors ?? true)
  );
  const currentMode = (runtimeStatus?.proxyMode || "").toLowerCase();
  const clientDisplayName = runtimeStatus?.clientName || "未检测到 Clash 客户端";

  const handleOverrideInitialized = useCallback(
    (res: ClashInitOverrideResult) => {
      setState(res.state);
      setShowOverrideSetup(false);
      setNotice({
        kind: res.needsRestart ? "warn" : "ok",
        text: res.message,
      });
      onShowToast(
        res.needsRestart ? "脚本已生成（请在客户端重启生效）" : "分流扩展脚本已就绪",
        res.needsRestart
      );
    },
    [onShowToast]
  );

  return (
    <div className="subview-shell">
      <div className="subview-header" data-tauri-drag-region>
        <button
          type="button"
          className="subview-back-btn"
          title="返回主搜索 (Esc / Backspace)"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onBack}
        >
          ←
        </button>
        <ModuleIcon iconKey="mod-clash-rules" size="sm" tile />
        <span className="subview-title">Clash 代理与规则</span>
        <span className={`sv-pill ${coreOnline ? "is-ok" : "is-warn"}`}>
          {coreOnline ? "代理运行中" : "代理未运行"}
        </span>
        {rulesSupported && overrideReady && state?.dnsGuardOk && (
          <span className="sv-pill is-ok">DNS 保护</span>
        )}
        <div className="subview-spacer" />
        {rulesSupported && overrideReady && (
          <button
            type="button"
            className="btn-mini"
            disabled={busy || loading}
            onClick={() => setShowOverrideSetup((v) => !v)}
          >
            {showOverrideSetup ? "收起脚本设置" : "扩展脚本"}
          </button>
        )}
        <button
          type="button"
          className="btn-mini"
          disabled={busy || loading || !rulesSupported || !overrideReady}
          onClick={() => void handleReload("reload")}
        >
          刷新规则
        </button>
        <button
          type="button"
          className="btn-mini"
          disabled={busy || loading}
          onClick={() => void handleReload("restart")}
        >
          重启代理
        </button>
      </div>

      <OverlayScrollbar viewportRef={bodyViewportRef}>
        <div className="sv-body">
          <div className="sv-card" style={{ gap: 8 }}>
            <div className="sv-card-row" style={{ flexWrap: "wrap", gap: 6 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  flexWrap: "wrap",
                  minWidth: 0,
                }}
              >
                <span
                  style={{
                    fontSize: 12.5,
                    fontWeight: 600,
                    color: "var(--text-primary)",
                  }}
                >
                  {clientDisplayName}
                </span>
                <span className={`sv-pill ${coreOnline ? "is-ok" : "is-warn"}`}>
                  {coreOnline
                    ? runtimeStatus?.coreVersion
                      ? `服务在线 · ${runtimeStatus.coreVersion}`
                      : "服务在线"
                    : "服务离线"}
                </span>
                <span className="sv-pill">
                  通道：{formatChannelLabel(runtimeStatus?.controllerChannel)}
                </span>
                {runtimeStatus?.mixedPort ? (
                  <span className="sv-pill tabular-nums">
                    端口 {runtimeStatus.mixedPort}
                  </span>
                ) : null}
              </div>
              <button
                type="button"
                className={`btn-mini ${
                  runtimeStatus?.clientRunning ? "is-danger" : ""
                }`}
                disabled={busy || loading}
                onClick={() =>
                  handleControlClient(
                    runtimeStatus?.clientRunning ? "stop" : "start"
                  )
                }
              >
                {runtimeStatus?.clientRunning ? "退出客户端" : "启动客户端"}
              </button>
            </div>

            <div className="sv-card-row" style={{ flexWrap: "wrap", gap: 6 }}>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  flexWrap: "wrap",
                }}
              >
                <button
                  type="button"
                  className={
                    runtimeStatus?.proxyActive ? "btn-primary" : "btn-secondary"
                  }
                  style={{ height: 30, padding: "0 11px", fontSize: 12 }}
                  disabled={busy || loading}
                  onClick={handleToggleProxy}
                >
                  {runtimeStatus?.proxyActive ? "代理已开启" : "开启代理"}
                </button>
                <button
                  type="button"
                  className={`sv-seg-btn ${
                    runtimeStatus?.sysProxyEnabled ? "is-active" : ""
                  }`}
                  style={{
                    height: 30,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                  }}
                  disabled={busy || loading}
                  onClick={handleToggleSysProxy}
                >
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: "50%",
                      background: runtimeStatus?.sysProxyEnabled
                        ? "var(--status-green)"
                        : "var(--text-muted)",
                    }}
                  />
                  系统代理
                </button>
                <button
                  type="button"
                  className={`sv-seg-btn ${
                    runtimeStatus?.tunEnabled ? "is-active" : ""
                  }`}
                  style={{
                    height: 30,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 5,
                  }}
                  disabled={busy || loading}
                  onClick={handleToggleTun}
                >
                  <span
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: "50%",
                      background: runtimeStatus?.tunEnabled
                        ? "var(--status-green)"
                        : "var(--text-muted)",
                    }}
                  />
                  TUN 模式
                </button>
              </div>

              <div className="sv-seg" role="group" aria-label="代理模式">
                {PROXY_MODES.map((m) => (
                  <button
                    key={m.value}
                    type="button"
                    className={`sv-seg-btn ${
                      currentMode === m.value ? "is-active" : ""
                    }`}
                    style={{ height: 30, padding: "0 10px" }}
                    disabled={busy || loading}
                    onClick={() => handleSetMode(m.value)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {notice && (
            <div
              className={`sv-banner ${
                notice.kind === "ok"
                  ? "is-ok"
                  : notice.kind === "warn"
                  ? "is-warn"
                  : "is-error"
              }`}
            >
              {notice.text}
            </div>
          )}

          {runtimeStatus && !runtimeStatus.rulesSupported && (
            <div className="sv-banner is-info">
              当前客户端（{clientDisplayName}）暂不支持自动写入分流规则，代理总开关、系统代理、TUN 与模式切换均可正常使用。
            </div>
          )}

          {(!runtimeStatus || runtimeStatus.rulesSupported) &&
            state &&
            (!overrideReady || showOverrideSetup) && (
              <ClashOverrideSetupPanel
                clashState={state}
                clientName={clientDisplayName}
                compact
                onInitialized={handleOverrideInitialized}
                onError={(msg) => setNotice({ kind: "error", text: msg })}
                onCancel={overrideReady ? () => setShowOverrideSetup(false) : undefined}
              />
            )}

          {(!runtimeStatus || runtimeStatus.rulesSupported) && overrideReady && (
          <>
          <div className="sv-card sv-stack">
            <div className="sv-input-row">
              <KiteSelect
                value={ruleType}
                options={RULE_TYPES.map((rt) => ({
                  value: rt,
                  label: RULE_TYPE_LABELS[rt] ?? rt,
                }))}
                style={{ flex: "0 0 112px" }}
                ariaLabel="规则类型"
                onChange={(val) => setRuleType(val)}
              />
              <input
                type="text"
                className="sv-input sv-mono"
                style={{ height: 36 }}
                autoFocus
                value={target}
                placeholder="粘贴网址、域名、IP 或程序名（.exe）…"
                onChange={(e) => handleTargetChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !isImeComposing(e)) {
                    if (!state?.overrideExists || busy) return;
                    void handleAddRule();
                  }
                }}
              />
              <button
                type="button"
                className="btn-secondary"
                style={{ height: 36 }}
                onClick={() => void openProcessPicker()}
              >
                选程序
              </button>
            </div>
            <div className="sv-input-row">
              <span className="sv-inline-label">出口线路</span>
              <KiteSelect
                value={proxy}
                options={outboundOptions.map((g) => ({ value: g, label: g }))}
                style={{ flex: "0 0 180px" }}
                ariaLabel="出口线路"
                onChange={(val) => setProxy(val)}
              />
              <div className="subview-spacer" />
              <button
                type="button"
                className="btn-primary"
                style={{ height: 36 }}
                disabled={busy || !state?.overrideExists}
                onClick={() => void handleAddRule()}
              >
                {busy ? "处理中…" : "添加并生效"}
              </button>
            </div>

            {showProcPicker && (
              <div className="sv-card sv-stack" style={{ marginTop: 4 }}>
                <input
                  type="text"
                  className="sv-input"
                  value={procFilter}
                  placeholder="搜索当前运行中的程序…"
                  onChange={(e) => setProcFilter(e.target.value)}
                />
                <OverlayScrollbar maxHeight={110}>
                  <div className="sv-seg">
                    {filteredProcs.map((exe) => (
                      <button
                        key={exe}
                        type="button"
                        className="sv-seg-btn"
                        onClick={() => {
                          setRuleType("PROCESS-NAME");
                          setTarget(exe);
                          setShowProcPicker(false);
                        }}
                      >
                        {exe}
                      </button>
                    ))}
                  </div>
                </OverlayScrollbar>
              </div>
            )}
          </div>

          <div className="sv-input-row">
            <div className="sv-seg">
              <button
                type="button"
                className={`sv-seg-btn ${sectionFilter === "all" ? "is-active" : ""}`}
                onClick={() => setSectionFilter("all")}
              >
                全部 ({state?.rules.length ?? 0})
              </button>
              <button
                type="button"
                className={`sv-seg-btn ${sectionFilter === "web" ? "is-active" : ""}`}
                onClick={() => setSectionFilter("web")}
              >
                网站/IP
              </button>
              <button
                type="button"
                className={`sv-seg-btn ${sectionFilter === "process" ? "is-active" : ""}`}
                onClick={() => setSectionFilter("process")}
              >
                程序
              </button>
            </div>
            <input
              type="text"
              className="sv-input is-compact"
              value={filterText}
              placeholder="搜索已有规则…"
              onChange={(e) => setFilterText(e.target.value)}
            />
          </div>

          <div className="sv-rule-list">
            {filteredRules.length === 0 ? (
              <div className="subview-empty">
                {loading ? "正在读取规则列表…" : "没有匹配的自定义规则"}
              </div>
            ) : (
              filteredRules.map((r) => (
                <div key={`${r.ruleType}-${r.target}`} className="sv-rule-row">
                  <span
                    className={`sv-rule-badge ${
                      r.ruleType.startsWith("PROCESS-") ? "is-proc" : ""
                    }`}
                  >
                    {RULE_TYPE_LABELS[r.ruleType] ?? r.ruleType}
                  </span>
                  <KiteTooltip text={r.target}>
                    <span className="sv-rule-target">{r.target}</span>
                  </KiteTooltip>
                  <KiteSelect
                    size="sm"
                    value={r.proxy}
                    disabled={busy}
                    style={{ width: 128, flex: "0 0 128px" }}
                    ariaLabel={`切换 ${r.target} 的出口线路`}
                    options={(outboundOptions.includes(r.proxy)
                      ? outboundOptions
                      : [...outboundOptions, r.proxy]
                    ).map((g) => ({ value: g, label: g }))}
                    onChange={(nextProxy) => void handleUpdateProxy(r, nextProxy)}
                  />
                  <button
                    type="button"
                    className="btn-mini is-danger"
                    disabled={busy}
                    onClick={() => void handleRemoveRule(r)}
                  >
                    删除
                  </button>
                </div>
              ))
            )}
          </div>
          </>
          )}
        </div>
      </OverlayScrollbar>
    </div>
  );
};
