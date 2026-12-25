import React from "react";
import type {
  CoreGeneralSettings,
  DefaultInputMethod,
  MultiMonitorMode,
} from "../../core/types";
import { ALL_MODULES } from "../../modules";
import { ModuleIcon } from "../ModuleIcon";
import { HotkeyPill } from "./HotkeyPill";
import { getBridgeIconUrl } from "./settingsUtils";
import type { SharedPageProps } from "./types";

const WHITELIST_MODULE_ORDER = [
  "mod-calculator",
  "mod-quick-tools",
  "mod-app-launcher",
  "mod-web-search",
  "mod-run",
  "bridge-arke",
  "bridge-tools3000",
  "bridge-argus",
  "mod-system-actions",
  "mod-private-vault",
  "mod-clash-rules",
  "mod-script-commands",
];

const DEFAULT_KEEP_QUERY_MODULES = ["mod-calculator", "mod-quick-tools"];

interface CoreGeneralPageProps extends SharedPageProps {
  onUpdateGeneral: (patch: Partial<CoreGeneralSettings>) => Promise<void>;
  onToggleStartup: (enabled: boolean) => Promise<void>;
  onCommitToggleHotkey: (accelerator: string) => Promise<boolean>;
}

export const CoreGeneralPage: React.FC<CoreGeneralPageProps> = ({
  settings,
  conflictIds,
  bridgesStatus,
  recordingTarget,
  onStartRecord,
  onCancelRecord,
  onRequestConfirm,
  onUpdateGeneral,
  onToggleStartup,
  onCommitToggleHotkey,
}) => {
  const gen = settings.core.general;
  const toggleHasConflict = conflictIds.includes("core.toggle");
  const keepQueryModules = Array.isArray(gen.keepQueryModules)
    ? gen.keepQueryModules
    : DEFAULT_KEEP_QUERY_MODULES;

  const whitelistModules = WHITELIST_MODULE_ORDER.map((id) =>
    ALL_MODULES.find((m) => m.manifest.id === id)
  ).filter((m): m is NonNullable<typeof m> => Boolean(m));

  const toggleKeepModule = (moduleId: string) => {
    const exists = keepQueryModules.includes(moduleId);
    const next = exists
      ? keepQueryModules.filter((id) => id !== moduleId)
      : [...keepQueryModules, moduleId];
    void onUpdateGeneral({ keepQueryModules: next });
  };

  const handleStartupClick = () => {
    if (!gen.launchAtStartup) {
      onRequestConfirm({
        title: "启用开机自动启动",
        message:
          "开启后，每次登录电脑时 Alight 会自动在右下角托盘就绪。确认开启吗？",
        confirmLabel: "确认开启",
        onConfirm: async () => {
          await onToggleStartup(true);
        },
      });
    } else {
      void onToggleStartup(false);
    }
  };

  const setMonitorMode = (mode: MultiMonitorMode) => {
    if (gen.multiMonitorMode === mode) return;
    void onUpdateGeneral({ multiMonitorMode: mode });
  };

  const defaultIme: DefaultInputMethod =
    gen.defaultInputMethod === "zh" ? "zh" : "en";
  const setDefaultIme = (mode: DefaultInputMethod) => {
    if (defaultIme === mode) return;
    void onUpdateGeneral({ defaultInputMethod: mode });
  };

  return (
    <div>
      <h1 className="page-heading">常规</h1>
      <p className="page-sub">
        控制主启动器的系统启动行为、全局呼出热键与多屏定位策略
      </p>

      <div className="group-card">
        <div className={`card-row ${toggleHasConflict ? "row-conflict" : ""}`}>
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">
                <span>全局呼出 / 隐藏快捷键</span>
                {toggleHasConflict && (
                  <span className="status-chip conflict">被外部占用</span>
                )}
              </div>
              <div className="row-sub">
                按下组合键即可生效；如果已被其他软件占用，会自动保留原快捷键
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
            onCommit={onCommitToggleHotkey}
          />
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">开机自动启动</div>
              <div className="row-sub">
                登录电脑后自动在托盘就绪，开启前会先向你确认
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={gen.launchAtStartup}
            aria-label="开机自动启动"
            className={`switch ${gen.launchAtStartup ? "on" : ""}`}
            onClick={handleStartupClick}
          />
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">失焦自动隐藏</div>
              <div className="row-sub">
                点到其他窗口时自动收起搜索框；设置窗口不会被自动关闭
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={gen.hideOnBlur}
            aria-label="主窗失焦自动隐藏"
            className={`switch ${gen.hideOnBlur ? "on" : ""}`}
            onClick={() =>
              void onUpdateGeneral({ hideOnBlur: !gen.hideOnBlur })
            }
          />
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">多屏呼出位置</div>
              <div className="row-sub">决定主启动器在哪个显示器弹出</div>
            </div>
          </div>
          <div className="seg-group">
            <button
              type="button"
              className={`seg-btn ${gen.multiMonitorMode === "cursor" ? "active" : ""}`}
              onClick={() => setMonitorMode("cursor")}
            >
              跟随鼠标
            </button>
            <button
              type="button"
              className={`seg-btn ${gen.multiMonitorMode === "primary" ? "active" : ""}`}
              onClick={() => setMonitorMode("primary")}
            >
              固定主屏
            </button>
          </div>
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">打开搜索框默认输入法</div>
              <div className="row-sub">
                每次呼出主搜索框时自动切换中英文输入状态（支持微信输入法、微软拼音等）
              </div>
            </div>
          </div>
          <div className="seg-group">
            <button
              type="button"
              className={`seg-btn ${defaultIme === "en" ? "active" : ""}`}
              onClick={() => setDefaultIme("en")}
            >
              英文
            </button>
            <button
              type="button"
              className={`seg-btn ${defaultIme === "zh" ? "active" : ""}`}
              onClick={() => setDefaultIme("zh")}
            >
              中文
            </button>
          </div>
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">空搜索框显示高频速览</div>
              <div className="row-sub">
                刚呼出且未输入文字时，展示 Clash 实时状态开关、已置顶与常用应用
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={gen.showEmptyStateDashboard !== false}
            aria-label="空搜索框显示高频速览"
            className={`switch ${gen.showEmptyStateDashboard !== false ? "on" : ""}`}
            onClick={() =>
              void onUpdateGeneral({
                showEmptyStateDashboard: !(gen.showEmptyStateDashboard !== false),
              })
            }
          />
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">隐藏后自动清空输入</div>
              <div className="row-sub">
                开启后，每次收起或执行完操作再呼出都会清空搜索框；下方勾选的功能除外
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={gen.clearQueryOnHide}
            aria-label="隐藏或执行动作后自动清空输入框"
            className={`switch ${gen.clearQueryOnHide ? "on" : ""}`}
            onClick={() =>
              void onUpdateGeneral({ clearQueryOnHide: !gen.clearQueryOnHide })
            }
          />
        </div>

        <div className="card-row-stack">
          <div className="row-text">
            <div className="row-title">执行后保留输入的功能</div>
            <div className="row-sub">
              选中的功能（默认计算器与快捷换算）执行完下次呼出仍保留上次输入，其余功能自动清空
            </div>
          </div>
          <div className="wl-pills" role="group" aria-label="保留输入框内容白名单">
            {whitelistModules.map((mod) => {
              const modId = mod.manifest.id;
              const active = keepQueryModules.includes(modId);
              return (
                <button
                  key={modId}
                  type="button"
                  aria-pressed={active}
                  className={`wl-pill ${active ? "active" : ""}`}
                  onClick={() => toggleKeepModule(modId)}
                >
                  <ModuleIcon
                    iconKey={mod.manifest.icon}
                    dataUrl={getBridgeIconUrl(modId, bridgesStatus)}
                    size="sm"
                    tile={false}
                  />
                  <span>{mod.manifest.name}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
