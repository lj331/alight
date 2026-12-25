import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./settings.css";
import { SettingsApp } from "./components/settings/SettingsApp";
import {
  ErrorBoundary,
  installGlobalErrorHandlers,
  logToHost,
} from "./components/ErrorBoundary";
import { installNativeDesktopGuards } from "./core/nativeFeel";

installGlobalErrorHandlers("settings");
installNativeDesktopGuards();
logToHost("info", "settings", "settings entry mounted");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary target="settings">
      <SettingsApp />
    </ErrorBoundary>
  </StrictMode>
);
