import React, { useState } from "react";
import type {
  ClashInitOverrideResult,
  ClashOverrideOptions,
  ClashStatePayload,
} from "../core/types";
import { clashInitOverride } from "../core/settingsStore";
import { KiteCheckbox } from "./KiteControls";
import { KiteTooltip } from "./KiteTooltip";
import { formatCompactPath } from "./settings/settingsUtils";

interface ClashOverrideSetupPanelProps {
  clashState: ClashStatePayload | null;
  clientName?: string;
  compact?: boolean;
  onInitialized: (res: ClashInitOverrideResult) => void;
  onError?: (message: string) => void;
  onCancel?: () => void;
}

const DEFAULT_OPTIONS: ClashOverrideOptions = {
  regionGroups: true,
  filterHighRatio: true,
  ratioLimit: 5,
  serviceGroups: true,
  adBlock: false,
  dnsGuard: true,
  sniffer: true,
  overwriteExisting: false,
};

export const ClashOverrideSetupPanel: React.FC<ClashOverrideSetupPanelProps> = ({
  clashState,
  clientName,
  compact = false,
  onInitialized,
  onError,
  onCancel,
}) => {
  const [opts, setOpts] = useState<ClashOverrideOptions>(DEFAULT_OPTIONS);
  const [ratioDraft, setRatioDraft] = useState("5");
  const [busy, setBusy] = useState(false);
  const [localMsg, setLocalMsg] = useState<{ kind: "ok" | "warn" | "error"; text: string } | null>(
    null
  );
  const [needsOverwriteConfirm, setNeedsOverwriteConfirm] = useState(false);

  const hasExistingWithAnchors = Boolean(
    clashState?.overrideExists && clashState?.overrideHasAnchors
  );
  const existingRuleCount = clashState?.rules?.length ?? 0;

  const updateOpt = <K extends keyof ClashOverrideOptions>(
    key: K,
    value: ClashOverrideOptions[K]
  ) => {
    setOpts((prev) => ({ ...prev, [key]: value }));
    setNeedsOverwriteConfirm(false);
    setLocalMsg(null);
  };

  const handleSubmit = async (forceOverwrite = false) => {
    if (busy) return;
    const parsedRatio = parseFloat(ratioDraft);
    const ratioLimit =
      Number.isFinite(parsedRatio) && parsedRatio >= 1 && parsedRatio <= 100
        ? parsedRatio
        : 5;
    setRatioDraft(String(ratioLimit));

    setBusy(true);
    setLocalMsg(null);
    try {
      const res = await clashInitOverride({
        ...opts,
        ratioLimit,
        overwriteExisting: forceOverwrite || Boolean(opts.overwriteExisting),
      });
      setNeedsOverwriteConfirm(false);
      setLocalMsg({
        kind: res.needsRestart ? "warn" : "ok",
        text: res.message,
      });
      onInitialized(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("CONFIRM_OVERWRITE")) {
        const cleanMsg = msg.replace("CONFIRM_OVERWRITE:", "").trim();
        setNeedsOverwriteConfirm(true);
        setLocalMsg({ kind: "warn", text: cleanMsg });
      } else {
        setLocalMsg({ kind: "error", text: msg });
        onError?.(msg);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`co-setup-panel ${compact ? "is-compact" : ""}`}>
      <div className="co-setup-head">
        <div className="co-setup-title">
          {hasExistingWithAnchors ? "重新配置分流扩展脚本" : "初始化 Clash 分流扩展脚本"}
        </div>
        <div className="co-setup-sub">
          {hasExistingWithAnchors
            ? `已检测到现有规则脚本（${existingRuleCount} 条自定义规则），重新生成会完整保留已有规则`
            : `为 ${clientName || "当前 Clash 客户端"} 生成开箱即用的分流脚本，选择你需要的功能后一键启用`}
        </div>
      </div>

      {clashState?.overridePath && (
        <div className="co-path-bar">
          <span className="co-path-label">脚本位置</span>
          <KiteTooltip text={clashState.overridePath}>
            <span className="co-path-val">{formatCompactPath(clashState.overridePath)}</span>
          </KiteTooltip>
        </div>
      )}

      <div className="co-feature-list">
        {/* 必选核心项 */}
        <div className="co-feature-item is-required">
          <div className="co-feature-row">
            <KiteCheckbox
              checked={true}
              disabled={true}
              onChange={() => {}}
              label="自定义分流规则与优先应用"
            />
            <span className="co-req-badge">必选</span>
          </div>
          <div className="co-feature-desc">
            支持在 Alight 中快速新增网站、IP 与程序分流规则，并自动置顶生效（优先级高于订阅自带规则）
          </div>
        </div>

        {/* 可选 1：地区分组 + 倍率过滤 */}
        <div className="co-feature-item">
          <div className="co-feature-row">
            <KiteCheckbox
              checked={opts.regionGroups}
              onChange={(v) => updateOpt("regionGroups", v)}
              label="智能地区分组与延迟测速"
            />
          </div>
          <div className="co-feature-desc">
            自动按地区归类节点（香港、日本、美国、新加坡、台湾、韩国、英国、德国、加拿大等），并为每个地区创建最低延迟自动测速组与手动选择组
          </div>
          {opts.regionGroups && (
            <div className="co-sub-option">
              <KiteCheckbox
                checked={opts.filterHighRatio}
                onChange={(v) => updateOpt("filterHighRatio", v)}
                label="自动过滤高倍率节点"
              />
              <div className="co-ratio-input-wrap">
                <span>超过</span>
                <input
                  type="text"
                  inputMode="decimal"
                  className="co-ratio-input tabular-nums"
                  value={ratioDraft}
                  disabled={!opts.filterHighRatio}
                  onChange={(e) =>
                    setRatioDraft(e.target.value.replace(/[^\d.]/g, ""))
                  }
                  aria-label="节点倍率上限"
                />
                <span>倍排除</span>
              </div>
            </div>
          )}
        </div>

        {/* 可选 2：常用服务分流 */}
        <div className="co-feature-item">
          <div className="co-feature-row">
            <KiteCheckbox
              checked={opts.serviceGroups}
              onChange={(v) => updateOpt("serviceGroups", v)}
              label="常用服务智能分流"
            />
          </div>
          <div className="co-feature-desc">
            自动建立 AI 服务、流媒体、海外常用与游戏平台独立策略组，方便为不同应用分别指定出口线路
          </div>
        </div>

        {/* 可选 3：广告拦截 */}
        <div className="co-feature-item">
          <div className="co-feature-row">
            <KiteCheckbox
              checked={opts.adBlock}
              onChange={(v) => updateOpt("adBlock", v)}
              label="广告域名拦截"
            />
          </div>
          <div className="co-feature-desc">
            自动拦截常见广告与追踪域名，并提供「广告拦截」开关分组便于随时放行
          </div>
        </div>

        {/* 可选 4：DNS 兼容保护 */}
        <div className="co-feature-item">
          <div className="co-feature-row">
            <KiteCheckbox
              checked={opts.dnsGuard}
              onChange={(v) => updateOpt("dnsGuard", v)}
              label="DNS 兼容保护"
            />
          </div>
          <div className="co-feature-desc">
            启用真实域名解析模式并关闭 IPv6，避免部分桌面工具误将代理地址判定为异常网络，同时补全基础 DNS 配置
          </div>
        </div>

        {/* 可选 5：域名嗅探 */}
        <div className="co-feature-item">
          <div className="co-feature-row">
            <KiteCheckbox
              checked={opts.sniffer}
              onChange={(v) => updateOpt("sniffer", v)}
              label="域名嗅探增强"
            />
          </div>
          <div className="co-feature-desc">
            识别流量中的真实访问域名，提升 TUN 模式下网站分流规则的命中准确度
          </div>
        </div>
      </div>

      {localMsg && (
        <div
          className={`sv-banner ${
            localMsg.kind === "ok"
              ? "is-ok"
              : localMsg.kind === "warn"
              ? "is-warn"
              : "is-error"
          }`}
        >
          {localMsg.text}
        </div>
      )}

      <div className="co-setup-actions">
        {onCancel && (
          <button
            type="button"
            className="btn-secondary"
            disabled={busy}
            onClick={onCancel}
          >
            取消
          </button>
        )}
        {needsOverwriteConfirm ? (
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={() => void handleSubmit(true)}
          >
            {busy ? "正在备份并覆盖…" : "备份原文件并覆盖生成"}
          </button>
        ) : (
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={() => void handleSubmit(false)}
          >
            {busy
              ? "正在生成并启用…"
              : hasExistingWithAnchors
              ? "重新生成脚本（保留已有规则）"
              : "一键生成并启用脚本"}
          </button>
        )}
      </div>
    </div>
  );
};
