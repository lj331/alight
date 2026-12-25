import React, { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
  createBackupSnapshot,
  deleteBackupSnapshot,
  detectSyncFolders,
  exportKitepack,
  inspectKitepack,
  listBackupSnapshots,
  openBackupDir,
  pickLocalFolder,
  pickOpenKitepack,
  pickSaveKitepack,
  restoreKitepack,
} from "../../core/settingsStore";
import type {
  BackupSnapshotEntry,
  CoreBackupSettings,
  KitepackInspectResult,
  SyncFolderSuggestion,
} from "../../core/types";
import { KiteTooltip } from "../KiteTooltip";
import { formatTimestamp } from "./settingsUtils";
import type { SharedPageProps } from "./types";

interface CoreBackupPageProps extends SharedPageProps {
  onUpdateBackup: (patch: Partial<CoreBackupSettings>) => Promise<boolean | void>;
  onBackupRestored: (
    nextSettings: SharedPageProps["settings"],
    conflictIds: string[]
  ) => void;
  onRescanScripts: () => Promise<unknown>;
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const CoreBackupPage: React.FC<CoreBackupPageProps> = ({
  settings,
  onUpdateBackup,
  onBackupRestored,
  onRescanScripts,
  onShowToast,
  onRequestConfirm,
}) => {
  const backup = settings.core.backup;
  const [syncDraft, setSyncDraft] = useState(backup.syncDir);
  const [keepDraft, setKeepDraft] = useState(String(backup.keepSnapshots));
  const [suggestions, setSuggestions] = useState<SyncFolderSuggestion[]>([]);
  const [snapshots, setSnapshots] = useState<BackupSnapshotEntry[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const syncCommittedRef = useRef(backup.syncDir);
  const keepCommittedRef = useRef(backup.keepSnapshots);
  const syncCommitPromiseRef = useRef<Promise<string> | null>(null);
  const keepCommitPromiseRef = useRef<Promise<void> | null>(null);

  useEffect(() => {
    setSyncDraft(backup.syncDir);
    syncCommittedRef.current = backup.syncDir;
  }, [backup.syncDir]);

  useEffect(() => {
    setKeepDraft(String(backup.keepSnapshots));
    keepCommittedRef.current = backup.keepSnapshots;
  }, [backup.keepSnapshots]);

  const loadSnapshots = useCallback(async () => {
    try {
      const list = await listBackupSnapshots();
      setSnapshots(Array.isArray(list) ? list : []);
    } catch {
      setSnapshots([]);
    }
  }, []);

  useEffect(() => {
    detectSyncFolders()
      .then((list) => setSuggestions(Array.isArray(list) ? list : []))
      .catch(() => {});
    void loadSnapshots();
  }, [backup.syncDir, loadSnapshots]);

  const promptRestoreFromPath = useCallback(
    async (filePath: string) => {
      if (!filePath.trim()) return;
      setBusy("inspect");
      let info: KitepackInspectResult;
      try {
        info = await inspectKitepack(filePath);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        onShowToast(`无法读取备份包：${msg}`, "warn");
        setBusy(null);
        return;
      }
      setBusy(null);

      const parts: string[] = [];
      if (info.hasSettings) {
        parts.push(`配置（${info.moduleCount} 模块 / ${info.commandCount} 命令）`);
      }
      if (info.hasScripts) {
        parts.push(`脚本 ${info.scriptCount} 个`);
      }
      if (info.hasUsage) {
        parts.push(`使用频次 ${info.usageCount} 条`);
      }
      const formatLabel =
        info.format === "alight-backup"
          ? ".alightpack"
          : info.format === "kite-backup"
            ? ".kitepack"
            : "旧版配置文件";
      const localTip = backup.preserveLocalPaths
        ? "已开启「保留本机专属路径」，不会覆盖当前设备的桥接路径与同步目录。"
        : "未开启「保留本机专属路径」，将按备份包内路径完整覆盖。";

      onRequestConfirm({
        title: "确认预检并还原备份？",
        message: `格式：${formatLabel} · 版本：${info.appVersion} · 来源：${
          info.machineName
        }\n时间：${info.createdAt}\n内容：${
          parts.join("、") || "无有效数据"
        }\n\n${localTip}\n恢复前会自动保存一份当前配置备份。`,
        confirmLabel: "立即还原",
        onConfirm: async () => {
          setBusy("restore");
          try {
            const res = await restoreKitepack({
              path: info.path,
              preserveLocalPaths: backup.preserveLocalPaths,
              restoreSettings: info.hasSettings,
              restoreScripts: info.hasScripts,
              restoreUsage: info.hasUsage,
            });
            onBackupRestored(res.settings, res.conflictIds);
            if (res.restoredScripts > 0) {
              await onRescanScripts().catch(() => {});
            }
            onShowToast(
              `还原完成：${res.restoredSettings ? "配置已合并" : "跳过配置"}${
                res.restoredScripts > 0 ? ` · 脚本 ${res.restoredScripts} 个` : ""
              }${res.restoredUsage ? " · 使用频次已恢复" : ""}`,
              "ok"
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            onShowToast(`还原备份失败：${msg}`, "warn");
          } finally {
            setBusy(null);
          }
        },
      });
    },
    [
      backup.preserveLocalPaths,
      onBackupRestored,
      onRequestConfirm,
      onRescanScripts,
      onShowToast,
    ]
  );

  // Tauri native drag-and-drop listener for .kitepack / settings.json
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    try {
      const webview = getCurrentWebview();
      webview
        .onDragDropEvent((event) => {
          const type = event.payload.type;
          if (type === "over" || type === "enter") {
            setDragOver(true);
          } else if (type === "leave") {
            setDragOver(false);
          } else if (type === "drop") {
            setDragOver(false);
            const first = event.payload.paths?.[0];
            if (first) {
              const lower = first.toLowerCase();
              if (
                lower.endsWith(".alightpack") ||
                lower.endsWith(".kitepack") ||
                lower.endsWith(".json")
              ) {
                void promptRestoreFromPath(first);
              } else {
                onShowToast(
                  "请拖入 .alightpack（兼容旧 .kitepack）或旧版配置文件",
                  "warn"
                );
              }
            }
          }
        })
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => {});
    } catch {
      // ignore if drag-drop API unavailable in unit test environment
    }
    return () => {
      if (unlisten) unlisten();
    };
  }, [onShowToast, promptRestoreFromPath]);

  const handleExport = async () => {
    setBusy("export");
    try {
      const target = await pickSaveKitepack();
      if (!target) return;
      await exportKitepack(target);
      onShowToast(`已导出备份包：${target}`, "ok");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onShowToast(`导出失败：${msg}`, "warn");
    } finally {
      setBusy(null);
    }
  };

  const handleImport = async () => {
    try {
      const file = await pickOpenKitepack();
      if (!file) return;
      await promptRestoreFromPath(file);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onShowToast(`打开备份包失败：${msg}`, "warn");
    }
  };

  const handlePickSyncDir = async () => {
    try {
      const folder = await pickLocalFolder();
      if (!folder) return;
      setSyncDraft(folder);
      await onUpdateBackup({ syncDir: folder });
      onShowToast(`已设置备份同步目录：${folder}`, "ok");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onShowToast(`选择目录失败：${msg}`, "warn");
    }
  };

  const handleCommitSyncDir = async (): Promise<string> => {
    if (syncCommitPromiseRef.current) {
      return syncCommitPromiseRef.current;
    }
    const trimmed = syncDraft.trim();
    setSyncDraft(trimmed);
    if (trimmed === syncCommittedRef.current) {
      return trimmed;
    }
    const task = onUpdateBackup({ syncDir: trimmed })
      .then((ok) => {
        if (ok !== false) {
          syncCommittedRef.current = trimmed;
          return trimmed;
        }
        return syncCommittedRef.current;
      })
      .catch(() => syncCommittedRef.current)
      .finally(() => {
        syncCommitPromiseRef.current = null;
      });
    syncCommitPromiseRef.current = task;
    return task;
  };

  const handleCommitKeep = async (): Promise<void> => {
    if (keepCommitPromiseRef.current) {
      return keepCommitPromiseRef.current;
    }
    const trimmed = keepDraft.trim();
    if (!trimmed) {
      setKeepDraft(String(keepCommittedRef.current));
      return;
    }
    const parsed = Math.round(Number(trimmed));
    const clamped = Number.isFinite(parsed)
      ? Math.min(50, Math.max(1, parsed))
      : keepCommittedRef.current;
    setKeepDraft(String(clamped));
    if (clamped === keepCommittedRef.current) {
      return;
    }
    const task = onUpdateBackup({ keepSnapshots: clamped })
      .then((ok) => {
        if (ok !== false) {
          keepCommittedRef.current = clamped;
        }
      })
      .catch(() => {})
      .finally(() => {
        keepCommitPromiseRef.current = null;
      });
    keepCommitPromiseRef.current = task;
    return task;
  };

  const handleCreateSnapshot = async () => {
    const effectiveSyncDir = await handleCommitSyncDir();
    await handleCommitKeep();
    if (!effectiveSyncDir) {
      onShowToast("请先选择或填入同步盘备份目录", "warn");
      return;
    }
    setBusy("snapshot");
    try {
      const res = await createBackupSnapshot();
      onShowToast(`已创建快照：${res.path.split(/[\\/]/).pop()}`, "ok");
      await loadSnapshots();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onShowToast(`创建快照失败：${msg}`, "warn");
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteSnapshot = (snap: BackupSnapshotEntry) => {
    onRequestConfirm({
      title: "删除快照",
      message: `确定永久删除快照「${snap.fileName}」吗？`,
      confirmLabel: "删除",
      danger: true,
      onConfirm: async () => {
        try {
          await deleteBackupSnapshot(snap.path);
          onShowToast(`已删除快照：${snap.fileName}`, "ok");
          await loadSnapshots();
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          onShowToast(`删除失败：${msg}`, "warn");
        }
      },
    });
  };

  const handleOpenSyncDir = async () => {
    if (!backup.syncDir.trim()) return;
    try {
      await openBackupDir(backup.syncDir.trim());
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onShowToast(`打开目录失败：${msg}`, "warn");
    }
  };

  const selectedCount =
    (backup.includeSettings ? 1 : 0) +
    (backup.includeScripts ? 1 : 0) +
    (backup.includeUsage ? 1 : 0);

  return (
    <div>
      <h1 className="page-heading">备份与迁移</h1>
      <p className="page-sub">
        导出本地备份包或自动存到同步盘，换电脑时一键迁移，无需注册账号
      </p>

      {/* Card 1: Scope */}
      <div className="group-label">
        <span>备份包含内容</span>
        <span style={{ fontWeight: 400, color: "var(--text-3)" }}>
          已选 {selectedCount} / 3 项
        </span>
      </div>
      <div className="group-card">
        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">基础设置、模块配置与快捷键</div>
              <div className="row-sub">
                恢复旧备份时会智能保留新版新增的设置项
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={backup.includeSettings}
            className={`switch ${backup.includeSettings ? "on" : ""}`}
            onClick={() =>
              void onUpdateBackup({ includeSettings: !backup.includeSettings })
            }
          />
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">自定义脚本</div>
              <div className="row-sub">
                一起打包你在脚本目录里添加的常用脚本
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={backup.includeScripts}
            className={`switch ${backup.includeScripts ? "on" : ""}`}
            onClick={() =>
              void onUpdateBackup({ includeScripts: !backup.includeScripts })
            }
          />
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">应用常用度排序</div>
              <div className="row-sub">
                保存每个应用的打开次数与最近时间，迁移后排序依然顺手
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={backup.includeUsage}
            className={`switch ${backup.includeUsage ? "on" : ""}`}
            onClick={() =>
              void onUpdateBackup({ includeUsage: !backup.includeUsage })
            }
          />
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">恢复时保留本机路径</div>
              <div className="row-sub">
                避免不同电脑盘符不一致，保留本机的联动软件与同步盘目录
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={backup.preserveLocalPaths}
            className={`switch ${backup.preserveLocalPaths ? "on" : ""}`}
            onClick={() =>
              void onUpdateBackup({
                preserveLocalPaths: !backup.preserveLocalPaths,
              })
            }
          />
        </div>
      </div>

      {/* Card 2: Local .kitepack */}
      <div className="group-label">
        <span>本地备份包</span>
        <span style={{ fontWeight: 400, color: "var(--text-3)" }}>
          上次备份：{formatTimestamp(backup.lastBackupAt, "尚未备份")}
        </span>
      </div>
      <div className="group-card">
        <div className={`backup-dropzone ${dragOver ? "is-over" : ""}`}>
          <div className="backup-drop-text">
            <div className="row-title">导出或拖入备份文件</div>
            <div className="row-sub">
              将 .alightpack（兼容旧 .kitepack）备份包直接拖到这里就能预览内容，确认后再恢复，恢复前会自动留一份旧配置
            </div>
          </div>
          <div className="backup-drop-actions">
            <button
              type="button"
              className="btn-primary"
              disabled={busy !== null || selectedCount === 0}
              onClick={() => void handleExport()}
            >
              {busy === "export" ? "导出中…" : "导出备份包"}
            </button>
            <button
              type="button"
              className="ctrl-btn"
              disabled={busy !== null}
              onClick={() => void handleImport()}
            >
              {busy === "inspect" ? "预检中…" : "导入并还原…"}
            </button>
          </div>
        </div>
      </div>

      {/* Card 3: Sync Dir & Rolling Snapshots */}
      <div className="group-label">
        <span>同步盘目录与自动快照</span>
        <span style={{ fontWeight: 400, color: "var(--text-3)" }}>
          滚动保留最近 {backup.keepSnapshots} 份
        </span>
      </div>
      <div className="group-card">
        <div className="card-row-stack">
          <div className="row-text">
            <div className="row-title">快照存放目录</div>
            <div className="row-sub">
              可指向 OneDrive / Google Drive 或任意本地文件夹
            </div>
          </div>
          <div className="path-add-row">
            <input
              type="text"
              className="ctrl-text"
              value={syncDraft}
              placeholder="例如 C:\Users\你\OneDrive\AlightBackups"
              onChange={(e) => setSyncDraft(e.target.value)}
              onBlur={() => void handleCommitSyncDir()}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleCommitSyncDir();
                }
              }}
            />
            <button
              type="button"
              className="ctrl-btn"
              onClick={() => void handlePickSyncDir()}
            >
              选择目录…
            </button>
            <button
              type="button"
              className="ctrl-btn"
              disabled={!backup.syncDir.trim()}
              onClick={() => void handleOpenSyncDir()}
            >
              打开目录
            </button>
          </div>
          {suggestions.length > 0 && (
            <div className="backup-detect-row">
              <span className="backup-detect-label">自动探测：</span>
              {suggestions.map((sg) => (
                <KiteTooltip key={sg.path} text={sg.path}>
                  <button
                    type="button"
                    className="fpill"
                    onClick={() => {
                      setSyncDraft(sg.path);
                      void onUpdateBackup({ syncDir: sg.path });
                      onShowToast(`已填入 ${sg.label} 备份目录`, "ok");
                    }}
                  >
                    {sg.label}
                  </button>
                </KiteTooltip>
              ))}
            </div>
          )}
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">退出 Alight 时自动创建快照</div>
              <div className="row-sub">
                仅在已配置同步盘目录时生效，失败不阻塞退出
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={backup.autoBackupOnExit}
            className={`switch ${backup.autoBackupOnExit ? "on" : ""}`}
            onClick={() =>
              void onUpdateBackup({
                autoBackupOnExit: !backup.autoBackupOnExit,
              })
            }
          />
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">快照保留份数</div>
              <div className="row-sub">超出后自动滚动清理最旧快照（1–50）</div>
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <input
              type="text"
              inputMode="numeric"
              className="ctrl-number"
              value={keepDraft}
              onChange={(e) => setKeepDraft(e.target.value.replace(/[^\d]/g, ""))}
              onBlur={() => void handleCommitKeep()}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleCommitKeep();
                }
              }}
            />
            <span style={{ fontSize: "12px", color: "var(--text-2)" }}>份</span>
            <button
              type="button"
              className="btn-primary"
              disabled={busy !== null || !syncDraft.trim()}
              onClick={() => void handleCreateSnapshot()}
            >
              {busy === "snapshot" ? "备份中…" : "立即备份"}
            </button>
          </div>
        </div>

        {snapshots.length > 0 && (
          <div className="card-row-stack">
            <div className="row-title" style={{ fontSize: "12px" }}>
              最近快照（{snapshots.length}）
            </div>
            <div className="path-list-items">
              {snapshots.slice(0, 8).map((snap) => (
                <div key={snap.path} className="snapshot-row">
                  <div className="snapshot-meta">
                    <KiteTooltip text={snap.path}>
                      <span className="snapshot-name">
                        {snap.fileName}
                      </span>
                    </KiteTooltip>
                    <span className="snapshot-sub tabular">
                      {formatTimestamp(snap.modifiedAt, "尚未备份")} ·{" "}
                      {formatSize(snap.sizeBytes)}
                    </span>
                  </div>
                  <div className="snapshot-actions">
                    <button
                      type="button"
                      className="ctrl-btn"
                      style={{ height: "24px", fontSize: "11px", padding: "0 9px" }}
                      disabled={busy !== null}
                      onClick={() => void promptRestoreFromPath(snap.path)}
                    >
                      预检还原
                    </button>
                    <button
                      type="button"
                      className="row-del-btn"
                      disabled={busy !== null}
                      onClick={() => handleDeleteSnapshot(snap)}
                    >
                      删除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
