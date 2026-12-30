import React, { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  CoreAppearanceSettings,
  GlassPreset,
  ThemeMode,
} from "../../core/types";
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

const GLASS_PRESETS: Array<{
  id: GlassPreset;
  label: string;
  desc: string;
  patch: Partial<CoreAppearanceSettings>;
}> = [
  {
    id: "crystal",
    label: "晶透玻璃",
    desc: "清透高反光",
    patch: {
      glassPreset: "crystal",
      material: "acrylic",
      glassOpacity: 0.20,
      specularRim: true,
    },
  },
  {
    id: "native",
    label: "原生灵动",
    desc: "云母柔和透色",
    patch: {
      glassPreset: "native",
      material: "mica",
      glassOpacity: 0.36,
      specularRim: true,
    },
  },
  {
    id: "frosted",
    label: "柔雾磨砂",
    desc: "厚重磨砂护眼",
    patch: {
      glassPreset: "frosted",
      material: "acrylic",
      glassOpacity: 0.56,
      specularRim: true,
    },
  },
  {
    id: "solid",
    label: "极简纯色",
    desc: "完全不透明",
    patch: {
      glassPreset: "solid",
      material: "solid",
    },
  },
];

export const CoreAppearancePage: React.FC<CoreAppearancePageProps> = ({
  settings,
  onUpdateAppearance,
}) => {
  const [livePreview, setLivePreview] = useState(true);

  useEffect(() => {
    let active = true;
    void invoke<boolean>("set_appearance_live_preview", { enabled: true })
      .then((res) => {
        if (active) setLivePreview(Boolean(res));
      })
      .catch(() => {
        if (active) setLivePreview(false);
      });

    const unlistenPromise = listen<{ active?: boolean }>(
      "launcher://preview-mode",
      (event) => {
        if (active) setLivePreview(Boolean(event.payload?.active));
      }
    );

    return () => {
      active = false;
      void unlistenPromise.then((fn) => fn()).catch(() => {});
      void invoke("set_appearance_live_preview", { enabled: false }).catch(() => {});
    };
  }, []);

  const toggleLivePreview = () => {
    const next = !livePreview;
    setLivePreview(next);
    void invoke<boolean>("set_appearance_live_preview", { enabled: next })
      .then((res) => setLivePreview(Boolean(res)))
      .catch(() => setLivePreview(false));
  };

  const app = settings.core.appearance;
  const themeMode: ThemeMode =
    app.themeMode === "dark" || app.themeMode === "light"
      ? app.themeMode
      : "system";
  const activePreset: GlassPreset =
    app.material === "solid"
      ? "solid"
      : app.material === "mica"
      ? "native"
      : app.glassPreset === "crystal" || app.glassPreset === "frosted"
      ? app.glassPreset
      : app.glassOpacity <= 0.32
      ? "crystal"
      : "frosted";
  const specularRim = app.specularRim !== false;
  const keyboardFx = app.keyboardFx !== false;
  const contrastGuard = app.contrastGuard !== false;
  const opticalIconBalance = app.opticalIconBalance !== false;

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
              <div className="row-title">桌面实时预览主窗</div>
              <div className="row-sub">
                在设置窗旁捆绑浮现真实主搜索框，拖动设置窗时自动跟随并在边缘自动让位，切换页面或关闭设置后自动收起
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={livePreview}
            aria-label="桌面实时预览主窗"
            className={`switch ${livePreview ? "on" : ""}`}
            onClick={toggleLivePreview}
          />
        </div>
      </div>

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

        <div className="card-row card-row-col">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">玻璃视觉预设</div>
              <div className="row-sub">
                一键切换主搜索框的通透度、材质与边缘光泽，四档效果已明显拉开层次
              </div>
            </div>
          </div>
          <div className="appearance-preset-grid" role="radiogroup" aria-label="玻璃视觉预设">
            {GLASS_PRESETS.map((preset) => {
              const isSelected = activePreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  className={`appearance-preset-card ${isSelected ? "active" : ""}`}
                  data-preset={preset.id}
                  onClick={() => void onUpdateAppearance(preset.patch)}
                >
                  <span className="appearance-preset-preview" aria-hidden="true">
                    <span className="preset-preview-win">
                      <span className="preset-preview-bar" />
                      <span className="preset-preview-row is-active" />
                      <span className="preset-preview-row" />
                    </span>
                  </span>
                  <span className="appearance-preset-name">{preset.label}</span>
                  <span className="appearance-preset-desc">{preset.desc}</span>
                </button>
              );
            })}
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
                    const patch: Partial<CoreAppearanceSettings> = {
                      material: opt.value,
                    };
                    if (opt.value === "solid") {
                      patch.glassPreset = "solid";
                    } else if (opt.value === "mica") {
                      patch.glassPreset = "native";
                    } else if (
                      opt.value === "acrylic" &&
                      (app.glassPreset === "solid" || app.glassPreset === "native")
                    ) {
                      patch.glassPreset = app.glassOpacity <= 0.32 ? "crystal" : "frosted";
                    }
                    void onUpdateAppearance(patch);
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
                  0.20 晶透高通透 / 0.56 柔雾磨砂（仅通透毛玻璃模式下生效）
                </div>
              </div>
            </div>
            <KiteSlider
              value={app.glassOpacity}
              min={0.18}
              max={0.68}
              step={0.02}
              ariaLabel="毛玻璃深浅度"
              formatValue={(v) => v.toFixed(2)}
              width={140}
              onChange={(val) =>
                void onUpdateAppearance({
                  glassOpacity: val,
                  glassPreset: val <= 0.36 ? "crystal" : "frosted",
                })
              }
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
      </div>

      <div className="group-card">
        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">玻璃斜切高光与光泽</div>
              <div className="row-sub">
                为窗口边缘添加非均匀玻璃高光与柔和斜向光泽
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={specularRim}
            aria-label="玻璃斜切高光与光泽"
            className={`switch ${specularRim ? "on" : ""}`}
            onClick={() => void onUpdateAppearance({ specularRim: !specularRim })}
          />
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">键盘焦点滑块与反馈</div>
              <div className="row-sub">
                上下键平滑跟随焦点条、按住修饰键高亮对应提示及边界微弹
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={keyboardFx}
            aria-label="键盘焦点滑块与反馈"
            className={`switch ${keyboardFx ? "on" : ""}`}
            onClick={() => void onUpdateAppearance({ keyboardFx: !keyboardFx })}
          />
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">亮底环境自动护底</div>
              <div className="row-sub">
                深色通透模式覆盖浅色窗口时轻度增强文字对比度，保留预设通透层次
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={contrastGuard}
            aria-label="亮底环境自动护底"
            className={`switch ${contrastGuard ? "on" : ""}`}
            onClick={() =>
              void onUpdateAppearance({ contrastGuard: !contrastGuard })
            }
          />
        </div>

        <div className="card-row">
          <div className="row-lead">
            <div className="row-text">
              <div className="row-title">图标视觉大小均衡</div>
              <div className="row-sub">
                自动平衡不同应用图标的留白占比，并在浅色模式下反白纯白单色图标
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={opticalIconBalance}
            aria-label="图标视觉大小均衡"
            className={`switch ${opticalIconBalance ? "on" : ""}`}
            onClick={() =>
              void onUpdateAppearance({
                opticalIconBalance: !opticalIconBalance,
              })
            }
          />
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
