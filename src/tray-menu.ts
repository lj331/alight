import "./tray-menu.css";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { formatAcceleratorDisplay } from "./core/keyboard";
import { installNativeDesktopGuards } from "./core/nativeFeel";

interface TrayMenuInfo {
  version: string;
  toggleHotkey: string;
  memoryMb: number;
  isDark?: boolean;
  themeMode?: string;
  availableUpdateVersion?: string | null;
}

const ICONS = {
  show: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M17.5 14v7M14 17.5h7"/></svg>`,
  hotkeys: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2.5"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 12.5h.01M10 12.5h.01M14 12.5h.01M18 12.5h.01M8 16h8"/></svg>`,
  rescan: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>`,
  logs: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h5"/></svg>`,
  config: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`,
  version: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><circle cx="7" cy="7" r="1.2" fill="currentColor" stroke="none"/></svg>`,
  memory: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="6" width="12" height="12" rx="2"/><rect x="9.5" y="9.5" width="5" height="5" rx="0.8"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/></svg>`,
  diagnostics: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/></svg>`,
  settings: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  quit: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/></svg>`,
};

installNativeDesktopGuards({ allowEditableContextMenu: false });

const root = document.getElementById("tray-root");
if (root) {
  root.innerHTML = `
    <div class="tray-menu" role="menu" aria-label="Alight 托盘菜单">
      <button type="button" class="tray-item" role="menuitem" data-action="show">
        <span class="tray-item-icon">${ICONS.show}</span>
        <span class="tray-item-label">呼出 Alight</span>
        <span class="tray-item-hint" id="tray-hotkey-hint"></span>
      </button>
      <div class="tray-sep" role="separator"></div>
      <button type="button" class="tray-item" role="menuitem" data-action="hotkeys">
        <span class="tray-item-icon">${ICONS.hotkeys}</span>
        <span class="tray-item-label">快捷键总览</span>
      </button>
      <button type="button" class="tray-item" role="menuitem" data-action="rescan">
        <span class="tray-item-icon">${ICONS.rescan}</span>
        <span class="tray-item-label">重新扫描应用</span>
      </button>
      <button type="button" class="tray-item" role="menuitem" data-action="open-logs">
        <span class="tray-item-icon">${ICONS.logs}</span>
        <span class="tray-item-label">打开日志目录</span>
      </button>
      <button type="button" class="tray-item" role="menuitem" data-action="open-config">
        <span class="tray-item-icon">${ICONS.config}</span>
        <span class="tray-item-label">打开配置目录</span>
      </button>
      <div class="tray-sep" role="separator"></div>
      <div class="tray-info" aria-disabled="true">
        <span class="tray-item-icon">${ICONS.version}</span>
        <span class="tray-item-label" id="tray-version-text">版本：0.2.1</span>
      </div>
      <div class="tray-info" aria-disabled="true">
        <span class="tray-item-icon">${ICONS.memory}</span>
        <span class="tray-item-label" id="tray-memory-text">当前内存：-- MB</span>
      </div>
      <button type="button" class="tray-item" role="menuitem" data-action="diagnostics">
        <span class="tray-item-icon">${ICONS.diagnostics}</span>
        <span class="tray-item-label">诊断与关于</span>
        <span class="tray-update-badge" id="tray-update-badge" hidden></span>
      </button>
      <div class="tray-sep" role="separator"></div>
      <button type="button" class="tray-item" role="menuitem" data-action="preferences">
        <span class="tray-item-icon">${ICONS.settings}</span>
        <span class="tray-item-label">偏好设置…</span>
      </button>
      <div class="tray-sep" role="separator"></div>
      <button type="button" class="tray-item is-danger" role="menuitem" data-action="quit">
        <span class="tray-item-icon">${ICONS.quit}</span>
        <span class="tray-item-label">退出 Alight</span>
      </button>
    </div>
  `;

  const hotkeyHintEl = document.getElementById("tray-hotkey-hint");
  const versionTextEl = document.getElementById("tray-version-text");
  const memoryTextEl = document.getElementById("tray-memory-text");
  const updateBadgeEl = document.getElementById("tray-update-badge");
  const items = Array.from(root.querySelectorAll<HTMLButtonElement>(".tray-item"));

  let activeIndex = -1;
  let currentThemeMode = "system";

  const setActive = (nextIndex: number) => {
    items.forEach((btn, idx) => {
      btn.classList.toggle("is-active", idx === nextIndex);
    });
    activeIndex = nextIndex;
  };

  const applyInfo = (info: Partial<TrayMenuInfo> | null | undefined) => {
    if (!info) return;
    if (versionTextEl && typeof info.version === "string" && info.version.trim()) {
      versionTextEl.textContent = `版本：${info.version.trim()}`;
    }
    if (hotkeyHintEl && typeof info.toggleHotkey === "string") {
      hotkeyHintEl.textContent = info.toggleHotkey.trim()
        ? formatAcceleratorDisplay(info.toggleHotkey.trim())
        : "";
    }
    if (memoryTextEl && typeof info.memoryMb === "number" && Number.isFinite(info.memoryMb)) {
      memoryTextEl.textContent = `当前内存：${Math.round(info.memoryMb)} MB`;
    }
    if (updateBadgeEl) {
      const ver =
        typeof info.availableUpdateVersion === "string"
          ? info.availableUpdateVersion.trim()
          : "";
      if (ver) {
        updateBadgeEl.textContent = `新版 v${ver}`;
        updateBadgeEl.hidden = false;
      } else {
        updateBadgeEl.textContent = "";
        updateBadgeEl.hidden = true;
      }
    }
    if (typeof info.themeMode === "string" && info.themeMode.trim()) {
      currentThemeMode = info.themeMode.trim();
    }
    if (typeof info.isDark === "boolean") {
      document.documentElement.dataset.theme = info.isDark ? "dark" : "light";
    }
  };

  const triggerAction = (action: string) => {
    setActive(-1);
    invoke("tray_menu_action", { action }).catch(() => {});
  };

  items.forEach((btn, idx) => {
    btn.addEventListener("mouseenter", () => {
      setActive(idx);
    });
    btn.addEventListener("click", () => {
      const action = btn.dataset.action;
      if (action) triggerAction(action);
    });
  });

  root.addEventListener("mouseleave", () => {
    setActive(-1);
  });

  window.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = activeIndex < 0 ? 0 : (activeIndex + 1) % items.length;
      setActive(next);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      const next = activeIndex < 0 ? items.length - 1 : (activeIndex - 1 + items.length) % items.length;
      setActive(next);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (activeIndex >= 0 && items[activeIndex]) {
        const action = items[activeIndex].dataset.action;
        if (action) triggerAction(action);
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setActive(-1);
      invoke("hide_tray_menu").catch(() => {});
    }
  });

  listen<TrayMenuInfo>("tray://refresh", (event) => {
    applyInfo(event.payload);
    setActive(-1);
  }).catch(() => {});

  listen<{ isDark?: boolean }>("launcher://system-theme-changed", (event) => {
    if (
      currentThemeMode === "system" &&
      typeof event.payload?.isDark === "boolean"
    ) {
      document.documentElement.dataset.theme = event.payload.isDark
        ? "dark"
        : "light";
    }
  }).catch(() => {});

  invoke<TrayMenuInfo>("get_tray_menu_info")
    .then((info) => {
      applyInfo(info);
    })
    .catch(() => {})
    .finally(() => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          invoke("show_tray_menu_ready").catch(() => {});
        });
      });
    });
}
