import React, { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  APP_VERSION,
  CHANGELOG_CATEGORY_META,
  CHANGELOG_ENTRIES,
  PROJECT_GITHUB_URL,
} from "../../core/changelog";
import {
  checkAppUpdate,
  getUpdateStatus,
  installAppUpdate,
  subscribeUpdateAvailable,
  subscribeUpdateProgress,
  takeJustUpdatedInfo,
  trimMemoryNow,
} from "../../core/settingsStore";
import { getUpdateSummaryLine } from "../../core/releaseNotes";
import { relaunch } from "@tauri-apps/plugin-process";
import type {
  BridgesStatus,
  CoreGeneralSettings,
  IdleMemoryMode,
  MemoryBreakdown,
  UpdateCheckResult,
} from "../../core/types";
import { ModuleIcon } from "../ModuleIcon";
import { KiteTooltip } from "../KiteTooltip";
import { OverlayScrollbar } from "../OverlayScrollbar";
import { ReleaseNotesBody } from "../ReleaseNotesBody";
import { formatCompactPath, formatFxTime } from "./settingsUtils";
import type { SharedPageProps } from "./types";

interface DiagnosticsPageProps extends SharedPageProps {
  onRefreshBridges: () => Promise<BridgesStatus | null>;
  onUpdateGeneral: (patch: Partial<CoreGeneralSettings>) => Promise<void>;
}

const TIMEOUT_OPTIONS = [1, 3, 5, 10, 15, 30];

export const DiagnosticsPage: React.FC<DiagnosticsPageProps> = ({
  settings,
  bridgesStatus,
  fxRates,
  onShowToast,
  onRefreshBridges,
  onUpdateGeneral,
  onRefreshFx,
  onNavigate,
}) => {
  const [memoryMb, setMemoryMb] = useState<number | null>(null);
  const [memBreakdown, setMemBreakdown] = useState<MemoryBreakdown | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [trimming, setTrimming] = useState(false);
  const [refreshingFx, setRefreshingFx] = useState(false);
  const [expandedChangelog, setExpandedChangelog] = useState<number[]>([0]);
  const [updateStatus, setUpdateStatus] = useState<UpdateCheckResult | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<{
    downloaded: number;
    total?: number | null;
    stage?: "downloading" | "installing";
  } | null>(null);
  const [updateNotesModal, setUpdateNotesModal] = useState<{
    mode: "available" | "updated";
    version: string;
    notes?: string | null;
    pubDate?: string | null;
  } | null>(null);
  const [mirrorDraft, setMirrorDraft] = useState(settings.core.general.updateMirrorPrefix || "");

  useEffect(() => {
    setMirrorDraft(settings.core.general.updateMirrorPrefix || "");
  }, [settings.core.general.updateMirrorPrefix]);

  useEffect(() => {
    if (!updateNotesModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setUpdateNotesModal(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [updateNotesModal]);

  useEffect(() => {
    let active = true;
    void getUpdateStatus()
      .then((st) => {
        if (active && st) setUpdateStatus(st);
      })
      .catch(() => {});
    void takeJustUpdatedInfo()
      .then((info) => {
        if (active && info && info.version) {
          setUpdateNotesModal({
            mode: "updated",
            version: info.version,
            notes: info.notes ?? null,
            pubDate: info.pubDate ?? null,
          });
        }
      })
      .catch(() => {});
    const unlisteners: Array<() => void> = [];
    void subscribeUpdateAvailable((res) => {
      if (active) setUpdateStatus(res);
    }).then((u) => {
      if (active) {
        unlisteners.push(u);
      } else {
        u();
      }
    });
    void subscribeUpdateProgress((p) => {
      if (active) setUpdateProgress(p);
    }).then((u) => {
      if (active) {
        unlisteners.push(u);
      } else {
        u();
      }
    });
    return () => {
      active = false;
      unlisteners.forEach((u) => u());
    };
  }, []);

  const handleCheckUpdate = async () => {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    try {
      const res = await checkAppUpdate(false);
      setUpdateStatus(res);
      if (res.error) {
        onShowToast(res.error, "warn");
      } else if (res.hasUpdate && res.latestVersion) {
        onShowToast(`发现新版本 v${res.latestVersion}`, "ok");
      } else {
        onShowToast(`当前已是最新版本 v${APP_VERSION}`, "ok");
      }
    } catch (err) {
      onShowToast(`检查更新失败：${err instanceof Error ? err.message : String(err)}`, "warn");
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (installingUpdate) return;
    setInstallingUpdate(true);
    setUpdateProgress({ downloaded: 0, total: null });
    try {
      await installAppUpdate();
      onShowToast("更新下载完成，正在后台静默升级并重启 Alight…", "ok");
      await relaunch();
    } catch (err) {
      onShowToast(`更新失败：${err instanceof Error ? err.message : String(err)}`, "warn");
    } finally {
      setInstallingUpdate(false);
      setUpdateProgress(null);
    }
  };

  const toggleChangelog = (idx: number) => {
    setExpandedChangelog((prev) =>
      prev.includes(idx) ? prev.filter((item) => item !== idx) : [...prev, idx]
    );
  };

  const idleMode: IdleMemoryMode =
    settings.core.general.idleMemoryMode === "zero" ? "zero" : "standby";
  const idleMinutes =
    typeof settings.core.general.idleDestroyMinutes === "number"
      ? Math.min(60, Math.max(1, settings.core.general.idleDestroyMinutes))
      : 3;

  const loadRuntimeStats = useCallback(async () => {
    setRefreshing(true);
    try {
      const [mem, bd] = await Promise.all([
        invoke<number>("get_memory_mb").catch(() => null),
        invoke<MemoryBreakdown>("get_memory_breakdown").catch(() => null),
        onRefreshBridges().catch(() => null),
      ]);
      setMemoryMb(typeof mem === "number" ? mem : null);
      setMemBreakdown(bd);
    } finally {
      setRefreshing(false);
    }
  }, [onRefreshBridges]);

  useEffect(() => {
    void loadRuntimeStats();
  }, [loadRuntimeStats]);

  const handleTrimMemory = async () => {
    if (trimming) return;
    setTrimming(true);
    try {
      const bd = await trimMemoryNow();
      setMemBreakdown(bd);
      setMemoryMb(bd.totalWsMb);
      onShowToast(
        `已释放闲置内存，当前占用 ${bd.totalWsMb.toFixed(1)} MB`,
        "ok"
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onShowToast(`释放内存失败：${msg}`, "warn");
    } finally {
      setTrimming(false);
    }
  };

  const handleSelectIdleMode = (nextMode: IdleMemoryMode) => {
    if (idleMode === nextMode) return;
    void onUpdateGeneral({
      ...settings.core.general,
      idleMemoryMode: nextMode,
    });
  };

  const handleSelectTimeout = (minutes: number) => {
    if (idleMinutes === minutes) return;
    void onUpdateGeneral({
      ...settings.core.general,
      idleDestroyMinutes: minutes,
    });
  };

  const handleOpenDir = async (cmd: string, label: string) => {
    try {
      await invoke(cmd);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onShowToast(`打开${label}失败：${msg}`, "warn");
    }
  };

  const bridgeCards: Array<{
    key: keyof BridgesStatus;
    iconKey: string;
    name: string;
    fallbackSub: string;
  }> = [
    {
      key: "arke",
      iconKey: "bridge-arke",
      name: "Arke 文件",
      fallbackSub: "快速搜文件并打开所在目录",
    },
    {
      key: "tools3000",
      iconKey: "bridge-tools3000",
      name: "Tools3000",
      fallbackSub: "查看今日待办、搜文件和搜笔记",
    },
    {
      key: "argus",
      iconKey: "bridge-argus",
      name: "Argus 监控",
      fallbackSub: "查看电脑负载与正在运行的程序",
    },
    {
      key: "tailremote",
      iconKey: "bridge-tailremote",
      name: "TailRemote 远控",
      fallbackSub: "查看远控状态、连接在线设备与远程唤醒",
    },
    {
      key: "miHyperconnect",
      iconKey: "bridge-mi-hyperconnect",
      name: "小米互联",
      fallbackSub: "局域网设备互传文件与后台服务控制",
    },
  ];

  const handleRefreshFx = async () => {
    if (refreshingFx) return;
    setRefreshingFx(true);
    try {
      await onRefreshFx();
    } finally {
      setRefreshingFx(false);
    }
  };

  const displayMem = memBreakdown
    ? memBreakdown.totalWsMb.toFixed(1)
    : memoryMb !== null
    ? memoryMb.toFixed(1)
    : "--";

  const handleOpenExternal = async (url: string) => {
    try {
      await invoke("open_url", { url });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onShowToast(`打开链接失败：${msg}`, "warn");
    }
  };

  return (
    <div>
      <h1 className="page-heading">诊断与关于</h1>
      <p className="page-sub">
        Alight v{APP_VERSION} · Windows 轻量命令启动器
      </p>

      <div className="group-label">
        <span>关于与项目主页</span>
      </div>
      <div className="group-card">
        <div className="card-row">
          <div className="row-lead">
            <div className="github-mark-tile" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="17" height="17" fill="currentColor">
                <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2z" />
              </svg>
            </div>
            <div className="row-text">
              <div className="row-title">GitHub 项目主页</div>
              <button
                type="button"
                className="github-url-link"
                onClick={() => void handleOpenExternal(PROJECT_GITHUB_URL)}
              >
                {PROJECT_GITHUB_URL}
              </button>
            </div>
          </div>
          <button
            type="button"
            className="ctrl-btn"
            onClick={() => void handleOpenExternal(PROJECT_GITHUB_URL)}
          >
            打开主页 ↗
          </button>
        </div>
      </div>

      <div className="group-label">
        <span>软件更新</span>
      </div>
      <div className="group-card">
        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">
                {updateStatus?.hasUpdate && updateStatus.latestVersion
                  ? `发现新版本 v${updateStatus.latestVersion}`
                  : `当前版本 v${APP_VERSION}`}
              </div>
              <div className="row-sub">
                {updateStatus?.error
                  ? updateStatus.error
                  : updateStatus?.hasUpdate
                  ? getUpdateSummaryLine(
                      updateStatus.notes,
                      updateStatus.latestVersion ?? undefined
                    )
                  : updateStatus
                  ? "当前已是最新版本"
                  : "自动检测新版本，确认后在后台静默升级并重启"}
              </div>
            </div>
          </div>
          <div className="update-card-actions">
            {updateStatus?.hasUpdate && updateStatus.latestVersion ? (
              <>
                <button
                  type="button"
                  className="ctrl-btn"
                  disabled={installingUpdate}
                  onClick={() =>
                    setUpdateNotesModal({
                      mode: "available",
                      version: updateStatus.latestVersion!,
                      notes: updateStatus.notes,
                      pubDate: updateStatus.pubDate,
                    })
                  }
                >
                  更新内容
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={installingUpdate}
                  onClick={() => void handleInstallUpdate()}
                >
                  {installingUpdate
                    ? updateProgress?.stage === "installing"
                      ? "正在安装并重启…"
                      : updateProgress?.total
                      ? `下载 ${Math.min(100, Math.round((updateProgress.downloaded / updateProgress.total) * 100))}%`
                      : "更新中…"
                    : "静默更新并重启"}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="ctrl-btn"
                disabled={checkingUpdate || installingUpdate}
                onClick={() => void handleCheckUpdate()}
              >
                {checkingUpdate ? "检查中…" : "检查更新"}
              </button>
            )}
          </div>
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">自动检查新版本</div>
              <div className="row-sub">打开软件及在线运行期间定期静默检查，发现新版仅作提醒，由你决定是否更新</div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.core.general.updateCheckAuto !== false}
            aria-label="自动检查新版本"
            className={`switch ${settings.core.general.updateCheckAuto !== false ? "on" : ""}`}
            onClick={() =>
              void onUpdateGeneral({
                ...settings.core.general,
                updateCheckAuto: !(settings.core.general.updateCheckAuto !== false),
              })
            }
          />
        </div>

        <div className="card-row-stack">
          <div className="row-text">
            <div className="row-title">更新下载加速前缀（可选）</div>
            <div className="row-sub">国内网络下载较慢时可填写，例如 https://ghproxy.net/，留空则使用默认线路</div>
          </div>
          <div style={{ display: "flex", gap: "8px", marginTop: "6px" }}>
            <input
              type="text"
              className="ctrl-text"
              style={{ flex: 1 }}
              value={mirrorDraft}
              placeholder="留空使用默认线路"
              onChange={(e) => setMirrorDraft(e.target.value)}
            />
            <button
              type="button"
              className="ctrl-btn"
              onClick={() => {
                void onUpdateGeneral({
                  ...settings.core.general,
                  updateMirrorPrefix: mirrorDraft.trim(),
                });
                onShowToast("已保存镜像设置", "ok");
              }}
            >
              保存
            </button>
          </div>
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">首次使用引导</div>
              <div className="row-sub">随时重新打开外观、Clash、虚拟加密盘与可选集成的快速设置</div>
            </div>
          </div>
          <button
            type="button"
            className="ctrl-btn"
            onClick={() => onNavigate("core:welcome")}
          >
            重新打开引导
          </button>
        </div>
      </div>

      <div className="group-label">
        <span>内存与待机策略</span>
      </div>
      <div className="group-card">
        <div className="mem-stat-bar">
          <div className="row-text">
            <div className="mem-stat-value tabular">当前占用 {displayMem} MB</div>
            <div className="row-sub tabular" style={{ marginTop: "3px" }}>
              {memBreakdown
                ? `主程序 ${memBreakdown.hostWsMb.toFixed(1)} MB · 界面进程 ${memBreakdown.webviewWsMb.toFixed(1)} MB（${memBreakdown.webviewProcessCount} 个，不含共享系统库）`
                : "正在读取实际独占内存…"}
            </div>
          </div>
          <div className="mem-stat-actions">
            <button
              type="button"
              className="ctrl-btn"
              disabled={refreshing}
              onClick={() => void loadRuntimeStats()}
            >
              {refreshing ? "刷新中…" : "刷新"}
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={trimming}
              onClick={() => void handleTrimMemory()}
            >
              {trimming ? "释放中…" : "立即释放内存"}
            </button>
          </div>
        </div>

        <div className="mem-mode-grid" role="radiogroup" aria-label="闲置待机策略">
          <button
            type="button"
            role="radio"
            aria-checked={idleMode === "standby"}
            className={`mem-mode-card ${idleMode === "standby" ? "active" : ""}`}
            onClick={() => handleSelectIdleMode("standby")}
          >
            <div className="mem-mode-head">
              <span className="mem-mode-title">极速热待命</span>
              <span className="mem-mode-badge">推荐 · 瞬时呼出</span>
            </div>
            <div className="mem-mode-desc">
              隐藏后自动休眠界面并释放闲置内存，再次按快捷键立刻弹出
            </div>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={idleMode === "zero"}
            className={`mem-mode-card ${idleMode === "zero" ? "active" : ""}`}
            onClick={() => handleSelectIdleMode("zero")}
          >
            <div className="mem-mode-head">
              <span className="mem-mode-title">省电自动回收</span>
              <span className="mem-mode-badge">闲置约 4 MB</span>
            </div>
            <div className="mem-mode-desc">
              隐藏超过设定时间后自动关闭界面进程，仅留后台热键常驻；再次呼出时自动重建（约 0.3 秒）
            </div>
          </button>
        </div>

        {idleMode === "zero" && (
          <div className="card-row-stack" style={{ borderTop: "1px solid var(--border)" }}>
            <div className="row-text">
              <div className="row-title">闲置自动回收时间</div>
              <div className="row-sub">
                主面板隐藏超过此时长且无后台任务时，自动回收界面进程
              </div>
            </div>
            <div className="seg-group" style={{ alignSelf: "flex-start" }}>
              {TIMEOUT_OPTIONS.map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`seg-btn ${idleMinutes === m ? "active" : ""}`}
                  onClick={() => handleSelectTimeout(m)}
                >
                  {m}分钟
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="group-label">
        <span>汇率与联动软件</span>
      </div>
      <div className="group-card">
        <div className="card-row">
          <div className="row-lead">
            <ModuleIcon
              iconKey="mod-quick-tools"
              size="sm"
              tile
              className="module-icon-tile"
            />
            <div className="row-text">
              <div className="row-title">实时汇率</div>
              <div className="row-sub">
                {fxRates
                  ? `更新于 ${formatFxTime(fxRates.updatedAt)} · 基准币种 ${fxRates.base}`
                  : "当前使用离线参考汇率，可点击右侧按钮更新"}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="ctrl-btn"
            style={{ height: "26px", fontSize: "11.5px", padding: "0 10px" }}
            disabled={refreshingFx}
            onClick={() => void handleRefreshFx()}
          >
            {refreshingFx ? "刷新中…" : "立即刷新"}
          </button>
        </div>

        {bridgeCards.map((item) => {
          const st = bridgesStatus?.[item.key];
          return (
            <div key={item.key} className="card-row">
              <div className="row-lead">
                <ModuleIcon
                  iconKey={item.iconKey}
                  dataUrl={st?.iconDataUrl}
                  size="sm"
                  tile
                  className="module-icon-tile"
                />
                <div className="row-text">
                  <div className="row-title">{item.name}</div>
                  {st?.path ? (
                    <KiteTooltip text={st.path}>
                      <div className="row-sub-path">
                        {formatCompactPath(st.path)}
                      </div>
                    </KiteTooltip>
                  ) : (
                    <div className="row-sub">
                      {st?.detail || item.fallbackSub}
                    </div>
                  )}
                </div>
              </div>
              {st ? (
                <span className={`bridge-pill ${st.found ? "" : "missing"}`}>
                  {st.found ? "已连接" : "未安装"}
                </span>
              ) : (
                <span className="status-chip paused">检测中</span>
              )}
            </div>
          );
        })}
      </div>

      <div className="group-label">
        <span>本地目录</span>
      </div>
      <div className="group-card">
        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">运行日志</div>
              <div className="row-sub">排查启动异常或操作报错时打开查看</div>
            </div>
          </div>
          <button
            type="button"
            className="ctrl-btn"
            onClick={() => void handleOpenDir("open_logs_dir", "日志目录")}
          >
            打开日志目录
          </button>
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">配置文件夹</div>
              <div className="row-sub">保存你的所有偏好设置、别名与快捷键</div>
            </div>
          </div>
          <button
            type="button"
            className="ctrl-btn"
            onClick={() => void handleOpenDir("open_config_dir", "配置目录")}
          >
            打开配置目录
          </button>
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">自定义脚本目录</div>
              <div className="row-sub">
                把常用的批处理或脚本放进来，就能在搜索框直接运行
              </div>
            </div>
          </div>
          <button
            type="button"
            className="ctrl-btn"
            onClick={() => void handleOpenDir("open_scripts_dir", "脚本目录")}
          >
            打开脚本目录
          </button>
        </div>
      </div>

      <div className="group-label">
        <span>更新日志</span>
      </div>
      <div className="group-card">
        {CHANGELOG_ENTRIES.map((entry, idx) => {
          const isOpen = expandedChangelog.includes(idx);
          const isCurrent = entry.version === APP_VERSION;
          return (
            <div
              key={`${entry.date}-${entry.title}`}
              className="changelog-item"
            >
              <button
                type="button"
                className="changelog-head"
                aria-expanded={isOpen}
                onClick={() => toggleChangelog(idx)}
              >
                <span
                  className={`changelog-ver-badge ${isCurrent ? "is-current" : ""}`}
                >
                  {isCurrent ? `v${entry.version}` : entry.version}
                </span>
                <span className="changelog-title">{entry.title}</span>
                <span className="changelog-date tabular">{entry.date}</span>
                <span
                  className={`changelog-chevron ${isOpen ? "is-open" : ""}`}
                  aria-hidden="true"
                >
                  ▾
                </span>
              </button>
              {isOpen && (
                <div className="changelog-groups">
                  {entry.groups.map((group) => {
                    const meta = CHANGELOG_CATEGORY_META[group.category];
                    return (
                      <div key={group.category} className="changelog-group">
                        <span className={`changelog-cat-badge is-${meta.tone}`}>
                          {meta.label}
                        </span>
                        <ul className="changelog-list">
                          {group.items.map((line) => (
                            <li key={line}>{line}</li>
                          ))}
                        </ul>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {updateNotesModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="update-notes-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setUpdateNotesModal(null);
            }
          }}
        >
          <div className="modal-box bridge-guide-modal update-notes-modal">
            <div className="bridge-guide-head">
              <div className="bridge-guide-head-lead">
                {updateNotesModal.mode === "updated" && (
                  <span className="update-success-badge">✓ 更新成功</span>
                )}
                <h3 id="update-notes-modal-title">
                  {updateNotesModal.mode === "updated"
                    ? `已升级至 Alight v${updateNotesModal.version}`
                    : `新版本 v${updateNotesModal.version} 更新内容`}
                </h3>
              </div>
              <button
                type="button"
                className="bridge-guide-close"
                aria-label="关闭更新说明"
                onClick={() => setUpdateNotesModal(null)}
              >
                ×
              </button>
            </div>

            <OverlayScrollbar className="bridge-guide-scroll">
              <div className="bridge-guide-body">
                <ReleaseNotesBody
                  notes={updateNotesModal.notes}
                  fallbackVersion={updateNotesModal.version}
                  pubDate={updateNotesModal.pubDate}
                />
              </div>
            </OverlayScrollbar>

            <div className="modal-actions bridge-guide-foot">
              {updateNotesModal.mode === "available" ? (
                <>
                  <button
                    type="button"
                    className="ctrl-btn"
                    disabled={installingUpdate}
                    onClick={() => setUpdateNotesModal(null)}
                  >
                    稍后再说
                  </button>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={installingUpdate}
                    onClick={() => void handleInstallUpdate()}
                  >
                    {installingUpdate
                      ? updateProgress?.stage === "installing"
                        ? "正在安装并重启…"
                        : updateProgress?.total
                        ? `下载 ${Math.min(100, Math.round((updateProgress.downloaded / updateProgress.total) * 100))}%`
                        : "更新中…"
                      : "静默更新并重启"}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => setUpdateNotesModal(null)}
                >
                  我知道了
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
