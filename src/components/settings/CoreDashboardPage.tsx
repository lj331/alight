import React from "react";
import {
  QUICK_DASHBOARD_ITEMS,
  normalizeDashboardQuickModules,
  type QuickDashboardModuleId,
} from "../../core/quickDashboard";
import type { CoreGeneralSettings } from "../../core/types";
import { KiteCheckbox } from "../KiteControls";
import { KiteSelect } from "../KiteSelect";
import { ModuleIcon } from "../ModuleIcon";
import { getBridgeIconUrl } from "./settingsUtils";
import type { SharedPageProps } from "./types";

const APP_LIMIT_OPTIONS = [
  { value: "3", label: "3 条" },
  { value: "5", label: "5 条" },
  { value: "8", label: "8 条" },
];

interface CoreDashboardPageProps extends SharedPageProps {
  onUpdateGeneral: (patch: Partial<CoreGeneralSettings>) => Promise<void>;
}

export const CoreDashboardPage: React.FC<CoreDashboardPageProps> = ({
  settings,
  bridgesStatus,
  onUpdateGeneral,
  onNavigate,
}) => {
  const gen = settings.core.general;
  const showEmptyDashboard = gen.showEmptyStateDashboard !== false;
  const quickModules = normalizeDashboardQuickModules(gen.dashboardQuickModules);
  const showDashboardApps = gen.dashboardShowApps !== false;
  const appLimit =
    typeof gen.dashboardAppLimit === "number" &&
    [3, 5, 8].includes(gen.dashboardAppLimit)
      ? gen.dashboardAppLimit
      : 5;

  const orderedQuickMeta = [
    ...quickModules
      .map((id) => QUICK_DASHBOARD_ITEMS.find((item) => item.id === id))
      .filter((item): item is NonNullable<typeof item> => Boolean(item)),
    ...QUICK_DASHBOARD_ITEMS.filter((item) => !quickModules.includes(item.id)),
  ];

  const toggleQuickModule = (
    id: QuickDashboardModuleId,
    checked: boolean
  ) => {
    const next = checked
      ? quickModules.includes(id)
        ? quickModules
        : [...quickModules, id]
      : quickModules.filter((x) => x !== id);
    void onUpdateGeneral({ dashboardQuickModules: next });
  };

  const moveQuickModule = (id: QuickDashboardModuleId, delta: -1 | 1) => {
    const idx = quickModules.indexOf(id);
    if (idx < 0) return;
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= quickModules.length) return;
    const next = [...quickModules];
    const [moved] = next.splice(idx, 1);
    next.splice(targetIdx, 0, moved);
    void onUpdateGeneral({ dashboardQuickModules: next });
  };

  return (
    <div>
      <h1 className="page-heading">启动面板</h1>
      <p className="page-sub">
        自定义呼出搜索框且未输入文字时展示的置顶快捷控制模块与常用应用
      </p>

      <div className="group-card">
        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">空搜索框显示高频速览</div>
              <div className="row-sub">
                刚呼出且未输入文字时，展示置顶快捷控制模块以及常用应用
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={showEmptyDashboard}
            aria-label="空搜索框显示高频速览"
            className={`switch ${showEmptyDashboard ? "on" : ""}`}
            onClick={() =>
              void onUpdateGeneral({
                showEmptyStateDashboard: !showEmptyDashboard,
              })
            }
          />
        </div>
      </div>

      <div className="group-label">
        <span>置顶快捷控制模块</span>
        <span style={{ fontWeight: 400, color: "var(--text-3)" }}>
          已置顶 {quickModules.length} / {QUICK_DASHBOARD_ITEMS.length}
        </span>
      </div>
      <div className={`group-card ${!showEmptyDashboard ? "dimmed" : ""}`}>
        <div className="card-row-stack">
          <div className="row-text">
            <div className="row-sub">
              勾选并排序要置顶到启动界面顶部的快捷控制模块；未启用的模块不会在后台查询状态
            </div>
          </div>
          <div className="qd-list" role="group" aria-label="启动界面快捷模块管理">
            {orderedQuickMeta.map((item) => {
              const activeIdx = quickModules.indexOf(item.id);
              const checked = activeIdx >= 0;
              const modEnabled = settings.modules[item.id]?.enabled !== false;
              return (
                <div
                  key={item.id}
                  className={`qd-row ${checked ? "is-checked" : ""}`}
                >
                  <div className="qd-main">
                    <ModuleIcon
                      iconKey={item.iconKey}
                      dataUrl={getBridgeIconUrl(item.id, bridgesStatus)}
                      size="sm"
                    />
                    <div className="qd-text">
                      <div className="qd-title-line">
                        <span className="qd-title">{item.name}</span>
                        {!modEnabled && (
                          <button
                            type="button"
                            className="qd-badge-link"
                            onClick={() => onNavigate(item.id)}
                          >
                            模块未启用
                          </button>
                        )}
                      </div>
                      <div className="qd-sub">{item.description}</div>
                    </div>
                  </div>
                  <div className="qd-actions">
                    {checked && (
                      <div className="qd-order-group">
                        <button
                          type="button"
                          className="qd-order-btn"
                          disabled={activeIdx <= 0}
                          aria-label={`上移 ${item.name}`}
                          onClick={() => moveQuickModule(item.id, -1)}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="qd-order-btn"
                          disabled={activeIdx >= quickModules.length - 1}
                          aria-label={`下移 ${item.name}`}
                          onClick={() => moveQuickModule(item.id, 1)}
                        >
                          ↓
                        </button>
                      </div>
                    )}
                    <KiteCheckbox
                      checked={checked}
                      label={checked ? "已置顶" : "置顶"}
                      onChange={(nextChecked) =>
                        toggleQuickModule(item.id, nextChecked)
                      }
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="group-label">
        <span>常用应用速览</span>
      </div>
      <div className={`group-card ${!showEmptyDashboard ? "dimmed" : ""}`}>
        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">显示置顶与常用应用</div>
              <div className="row-sub">
                在置顶快捷控制模块下方展示高频使用和已置顶的应用
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={showDashboardApps}
            aria-label="显示置顶与常用应用"
            className={`switch ${showDashboardApps ? "on" : ""}`}
            onClick={() =>
              void onUpdateGeneral({ dashboardShowApps: !showDashboardApps })
            }
          />
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">应用上限</div>
              <div className="row-sub">
                控制空搜索框下最多展示的常用应用数量
              </div>
            </div>
          </div>
          <KiteSelect
            size="sm"
            value={String(appLimit)}
            options={APP_LIMIT_OPTIONS}
            disabled={!showEmptyDashboard || !showDashboardApps}
            ariaLabel="常用应用显示上限"
            style={{ width: "86px" }}
            onChange={(val) =>
              void onUpdateGeneral({ dashboardAppLimit: Number(val) || 5 })
            }
          />
        </div>
      </div>
    </div>
  );
};
