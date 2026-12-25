import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import { ErrorBoundary, installGlobalErrorHandlers, logToHost } from "./components/ErrorBoundary";
import { installNativeDesktopGuards } from "./core/nativeFeel";

installGlobalErrorHandlers("main");
installNativeDesktopGuards();
logToHost("info", "main", "main entry mounted");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary target="main">
      <App />
    </ErrorBoundary>
  </StrictMode>
);
