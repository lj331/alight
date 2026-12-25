import { Component, type ErrorInfo, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";

export function logToHost(level: "info" | "warn" | "error", target: string, message: string) {
  invoke("log_frontend", { level, target, message }).catch(() => {});
}

export function installGlobalErrorHandlers(target: string) {
  window.addEventListener("error", (event) => {
    logToHost("error", target, `${event.message} (${event.filename}:${event.lineno})`);
  });
  window.addEventListener("unhandledrejection", (event) => {
    logToHost("error", target, `Unhandled rejection: ${String(event.reason)}`);
  });
}

interface Props {
  target: string;
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error.message || String(error) };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    logToHost(
      "error",
      this.props.target,
      `React ErrorBoundary: ${error.message}\n${info.componentStack ?? ""}`
    );
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            width: "100%",
            height: "100%",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: "10px",
            padding: "24px",
            background: "#1c2029",
            color: "#f3f6fa",
            fontSize: "13px",
            textAlign: "center",
          }}
        >
          <div style={{ color: "#f87171", fontWeight: 600 }}>界面渲染出现异常</div>
          <div style={{ color: "#a2adbd", maxWidth: "420px", wordBreak: "break-word" }}>
            {this.state.message}
          </div>
          <div style={{ color: "#7b8698", fontSize: "11.5px" }}>
            错误详情已写入日志（托盘右键 → 打开日志目录）
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
