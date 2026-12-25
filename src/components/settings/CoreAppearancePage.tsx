import React from "react";
import type { CoreAppearanceSettings, ThemeMode } from "../../core/types";
import type { WindowMaterial } from "../../types/command";
import { KiteSlider } from "../KiteControls";
import type { SharedPageProps } from "./types";

interface CoreAppearancePageProps extends SharedPageProps {
  onUpdateAppearance: (patch: Partial<CoreAppearanceSettings>) => Promise<void>;
}

const ACCENT_SWATCHES = [
  { color: "#38bdf8", label: "天蓝" },
  { color: "#818cf8", label: "靛蓝" },
  { color: "#34d399", label: "翡翠绿" },
  { color: "#f59e0b", label: "琥珀金" },
];

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string }> = [
  { value: "system", label: "跟随系统" },
  { value: "dark", label: "深色" },
  { value: "light", label: "浅色" },
];

const MATERIAL_OPTIONS: Array<{ value: WindowMaterial; label: string }> = [
  { value: "acrylic", label: "通透毛玻璃" },
  { value: "mica", label: "云母质感" },
  { value: "solid", label: "纯色" },
];

export const CoreAppearancePage: React.FC<CoreAppearancePageProps> = ({
  settings,
  onUpdateAppearance,
}) => {
  const app = settings.core.appearance;
  const themeMode: ThemeMode =
    app.themeMode === "dark" || app.themeMode === "light"
      ? app.themeMode
      : "system";

  return (
    <div>
      <h1 className="page-heading">外观</h1>
      <p className="page-sub">
        所有外观改动会立即同步到主启动器、设置窗口与托盘菜单，无需重启或额外保存
      </p>

      <div className="group-card">
        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">外观模式</div>
              <div className="row-sub">
                跟随系统会自动适配 Windows 的深色与浅色外观
              </div>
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
              <div className="row-title">搜索框背景材质</div>
              <div className="row-sub">
                毛玻璃模糊背后窗口；云母柔和融入桌面壁纸色调；纯色完全不透明
              </div>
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

        {app.material === "acrylic" && (
          <div className="card-row">
            <div className="row-lead">
              <div className="row-text">
                <div className="row-title">毛玻璃深浅度</div>
                <div className="row-sub">
                  推荐 0.34，既通透又能看清文字（仅通透毛玻璃模式下生效）
                </div>
              </div>
            </div>
            <KiteSlider
              value={app.glassOpacity}
              min={0.2}
              max={0.65}
              step={0.02}
              ariaLabel="毛玻璃深浅度"
              formatValue={(v) => v.toFixed(2)}
              width={140}
              onChange={(val) => void onUpdateAppearance({ glassOpacity: val })}
            />
          </div>
        )}

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">强调色</div>
              <div className="row-sub">用于选中指示条、高亮匹配与交互开关</div>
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
                onClick={() => void onUpdateAppearance({ accentColor: s.color })}
              />
            ))}
          </div>
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">底栏显示内存占用</div>
              <div className="row-sub">在搜索框左下角实时显示当前实际内存</div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={app.showMemoryInFooter}
            aria-label="主窗底栏显示内存"
            className={`switch ${app.showMemoryInFooter ? "on" : ""}`}
            onClick={() =>
              void onUpdateAppearance({
                showMemoryInFooter: !app.showMemoryInFooter,
              })
            }
          />
        </div>
      </div>
    </div>
  );
};
