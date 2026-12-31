import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { installNativeDesktopGuards } from "./core/nativeFeel";

interface OfflineInfo {
  deviceId: string;
  name: string;
  meta: string;
  url: string;
  host: string;
  port: number;
  error: string;
  waking: boolean;
  isDark: boolean;
}

interface WakeProgress {
  deviceId: string;
  phase: "waking" | "probing" | "connected" | "timeout" | "cancelled";
  message: string;
  elapsedSecs: number;
  timeoutSecs: number;
}

installNativeDesktopGuards({ allowEditableContextMenu: false });

const styleEl = document.createElement("style");
styleEl.textContent = `
  :root {
    --bg: #151820;
    --card: #1d2230;
    --border: rgba(255, 255, 255, 0.1);
    --fg: #f1f5f9;
    --muted: rgba(203, 213, 225, 0.72);
    --accent: #38bdf8;
    --accent-fg: #0b1120;
    --btn-bg: rgba(255, 255, 255, 0.08);
    --btn-hover: rgba(255, 255, 255, 0.14);
    --warn: #fbbf24;
  }
  html[data-theme="light"] {
    --bg: #f3f5f9;
    --card: #ffffff;
    --border: rgba(15, 23, 42, 0.1);
    --fg: #0f172a;
    --muted: rgba(51, 65, 85, 0.72);
    --accent: #0284c7;
    --accent-fg: #ffffff;
    --btn-bg: rgba(15, 23, 42, 0.06);
    --btn-hover: rgba(15, 23, 42, 0.11);
    --warn: #b45309;
  }
  body {
    background: var(--bg);
    color: var(--fg);
  }
  .wrap {
    box-sizing: border-box;
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
  }
  .card {
    width: 100%;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 22px 24px;
    box-sizing: border-box;
  }
  .title {
    margin: 0 0 6px;
    font-size: 17px;
    font-weight: 600;
  }
  .addr {
    margin: 0 0 14px;
    font-size: 12.5px;
    color: var(--muted);
    word-break: break-all;
  }
  .status {
    font-size: 13px;
    line-height: 1.5;
    padding: 10px 12px;
    border-radius: 10px;
    background: var(--btn-bg);
    border: 1px solid var(--border);
    margin-bottom: 18px;
  }
  .progress-track {
    height: 4px;
    border-radius: 999px;
    background: var(--border);
    overflow: hidden;
    margin-top: 8px;
  }
  .progress-bar {
    height: 100%;
    width: 0%;
    background: var(--accent);
    transition: width 260ms ease;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    justify-content: flex-end;
  }
  button {
    appearance: none;
    border: 1px solid var(--border);
    background: var(--btn-bg);
    color: var(--fg);
    border-radius: 9px;
    height: 34px;
    padding: 0 14px;
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    transition: background 120ms ease, opacity 120ms ease;
  }
  button:hover:not(:disabled) {
    background: var(--btn-hover);
  }
  button.primary {
    background: var(--accent);
    color: var(--accent-fg);
    border-color: transparent;
    font-weight: 600;
  }
  button.primary:hover:not(:disabled) {
    opacity: 0.9;
    background: var(--accent);
  }
  button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
`;
document.head.appendChild(styleEl);

const params = new URLSearchParams(window.location.search);
const deviceId = params.get("deviceId") || "";

const root = document.getElementById("offline-root");
if (root) {
  root.innerHTML = `
    <div class="wrap">
      <div class="card">
        <h1 class="title" id="off-title">主机暂不可达</h1>
        <p class="addr" id="off-addr">正在读取设备信息…</p>
        <div class="status">
          <div id="off-status-text">目标主机可能处于休眠或关机状态，可尝试唤醒并自动连接。</div>
          <div class="progress-track" id="off-progress-track" hidden>
            <div class="progress-bar" id="off-progress-bar"></div>
          </div>
        </div>
        <div class="actions">
          <button type="button" id="btn-close">关闭窗口</button>
          <button type="button" id="btn-retry">立即重试</button>
          <button type="button" id="btn-cancel" hidden>取消等待</button>
          <button type="button" class="primary" id="btn-wake">唤醒并等待上线</button>
        </div>
      </div>
    </div>
  `;

  const titleEl = document.getElementById("off-title");
  const addrEl = document.getElementById("off-addr");
  const statusEl = document.getElementById("off-status-text");
  const trackEl = document.getElementById("off-progress-track");
  const barEl = document.getElementById("off-progress-bar");
  const btnWake = document.getElementById("btn-wake") as HTMLButtonElement | null;
  const btnCancel = document.getElementById("btn-cancel") as HTMLButtonElement | null;
  const btnRetry = document.getElementById("btn-retry") as HTMLButtonElement | null;
  const btnClose = document.getElementById("btn-close") as HTMLButtonElement | null;

  const setWaiting = (waiting: boolean) => {
    if (btnWake) btnWake.hidden = waiting;
    if (btnCancel) btnCancel.hidden = !waiting;
    if (btnRetry) btnRetry.disabled = waiting;
    if (trackEl) trackEl.hidden = !waiting;
  };

  const applyInfo = (info: OfflineInfo | null) => {
    if (!info) return;
    document.documentElement.dataset.theme = info.isDark ? "dark" : "light";
    if (titleEl) titleEl.textContent = `${info.name} 暂未上线`;
    if (addrEl) addrEl.textContent = info.meta ? `${info.meta} · ${info.url}` : info.url;
    if (statusEl && info.error) statusEl.textContent = info.error;
    setWaiting(info.waking);
  };

  btnWake?.addEventListener("click", () => {
    if (!deviceId) return;
    setWaiting(true);
    if (barEl) barEl.style.width = "8%";
    if (statusEl) statusEl.textContent = "正在发送远程唤醒指令…";
    invoke("tailremote_viewer_start_wake", { deviceId }).catch((err) => {
      setWaiting(false);
      if (statusEl) statusEl.textContent = `发送唤醒指令失败：${String(err)}`;
    });
  });

  btnCancel?.addEventListener("click", () => {
    if (!deviceId) return;
    invoke("tailremote_viewer_cancel_wake", { deviceId }).catch(() => {});
    setWaiting(false);
  });

  btnRetry?.addEventListener("click", () => {
    if (!deviceId) return;
    if (statusEl) statusEl.textContent = "正在重新连接…";
    invoke("tailremote_viewer_retry_connect", { deviceId }).catch((err) => {
      if (statusEl) statusEl.textContent = `重连失败：${String(err)}`;
    });
  });

  btnClose?.addEventListener("click", () => {
    if (!deviceId) {
      window.close();
      return;
    }
    invoke("tailremote_viewer_close_offline", { deviceId }).catch(() => {});
  });

  listen<WakeProgress>("tailremote://wake-progress", (event) => {
    const p = event.payload;
    if (!p || p.deviceId !== deviceId) return;
    if (statusEl) statusEl.textContent = p.message;
    if (p.phase === "waking" || p.phase === "probing") {
      setWaiting(true);
      const pct = Math.min(96, Math.max(8, Math.round((p.elapsedSecs / Math.max(1, p.timeoutSecs)) * 100)));
      if (barEl) barEl.style.width = `${pct}%`;
    } else if (p.phase === "connected") {
      if (barEl) barEl.style.width = "100%";
      setWaiting(false);
    } else {
      setWaiting(false);
      if (barEl) barEl.style.width = "0%";
    }
  }).catch(() => {});

  listen<{ isDark?: boolean }>("launcher://system-theme-changed", (event) => {
    if (typeof event.payload?.isDark === "boolean") {
      document.documentElement.dataset.theme = event.payload.isDark
        ? "dark"
        : "light";
    }
  }).catch(() => {});

  if (deviceId) {
    invoke<OfflineInfo | null>("tailremote_viewer_get_offline_info", { deviceId })
      .then(applyInfo)
      .catch(() => {});
  }
}
