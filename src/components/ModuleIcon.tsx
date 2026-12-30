import React from "react";
import "./ModuleIcon.css";

export interface ModuleIconProps {
  iconKey?: string;
  dataUrl?: string | null;
  iconIsMonochrome?: boolean;
  fallbackText?: string;
  badgeColor?: string;
  size?: "sm" | "md" | "lg";
  tile?: boolean;
  className?: string;
}

const SIZE_MAP = {
  sm: { box: "w-6 h-6 rounded-md", svg: "w-3.5 h-3.5", img: "w-4 h-4", font: "text-[10px]" },
  md: { box: "w-8 h-8 rounded-lg", svg: "w-4 h-4", img: "w-5 h-5", font: "text-[11px]" },
  lg: { box: "w-10 h-10 rounded-xl", svg: "w-5 h-5", img: "w-6 h-6", font: "text-xs" },
} as const;

const MODULE_ACCENTS: Record<string, string> = {
  "core-general": "#ff7348",
  "core-dashboard": "#38bdf8",
  "core-appearance": "#a78bfa",
  "core-hotkeys": "#fb923c",
  "core-backup": "#38bdf8",
  "core-diagnostics": "#34d399",
  "mod-calculator": "#a78bfa",
  "mod-quick-tools": "#34d399",
  "mod-app-launcher": "#ff7348",
  "mod-web-search": "#60a5fa",
  "mod-run": "#fb923c",
  "cmd-run": "#fb923c",
  "mod-system-actions": "#f59e0b",
  "mod-windows-settings": "#60a5fa",
  "mod-bluetooth": "#38bdf8",
  "mod-recent-files": "#34d399",
  "cmd-bluetooth": "#38bdf8",
  "cmd-headset": "#38bdf8",
  "mod-private-vault": "#38bdf8",
  "mod-clash-rules": "#60a5fa",
  "mod-script-commands": "#2dd4bf",
  "bridge-arke": "#38bdf8",
  "bridge-tools3000": "#fb923c",
  "bridge-argus": "#f472b6",
  "bridge-tailremote": "#38bdf8",
  "bridge-mi-hyperconnect": "#f97316",
  "cmd-network": "#38bdf8",
  "cmd-bolt": "#f59e0b",
  "cmd-display": "#60a5fa",
  "cmd-send": "#f97316",
  "cmd-warning": "#f59e0b",
};

const MODULE_ACCENTS_LIGHT: Record<string, string> = {
  "core-general": "#ea580c",
  "core-dashboard": "#0284c7",
  "core-appearance": "#7c3aed",
  "core-hotkeys": "#d97706",
  "core-backup": "#0284c7",
  "core-diagnostics": "#059669",
  "mod-calculator": "#7c3aed",
  "mod-quick-tools": "#059669",
  "mod-app-launcher": "#ea580c",
  "mod-web-search": "#2563eb",
  "mod-run": "#ea580c",
  "cmd-run": "#ea580c",
  "mod-system-actions": "#d97706",
  "mod-windows-settings": "#2563eb",
  "mod-bluetooth": "#0284c7",
  "mod-recent-files": "#059669",
  "cmd-bluetooth": "#0284c7",
  "cmd-headset": "#0284c7",
  "mod-private-vault": "#0284c7",
  "mod-clash-rules": "#2563eb",
  "mod-script-commands": "#0d9488",
  "bridge-arke": "#0284c7",
  "bridge-tools3000": "#ea580c",
  "bridge-argus": "#db2777",
  "bridge-tailremote": "#0284c7",
  "bridge-mi-hyperconnect": "#ea580c",
  "cmd-network": "#0284c7",
  "cmd-bolt": "#d97706",
  "cmd-display": "#2563eb",
  "cmd-send": "#ea580c",
  "cmd-warning": "#d97706",
};

function renderIconSvg(key: string): React.ReactNode | null {
  switch (key) {
    // Core
    case "core-general":
      return (
        <>
          <circle cx="12" cy="12" r="3" fill="currentColor" fillOpacity="0.16" />
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.42 1.09H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </>
      );
    case "core-dashboard":
      return (
        <>
          <rect x="3.5" y="3.5" width="7.5" height="7.5" rx="2" fill="currentColor" fillOpacity="0.2" />
          <rect x="3.5" y="3.5" width="7.5" height="7.5" rx="2" />
          <rect x="13" y="3.5" width="7.5" height="4.5" rx="1.6" />
          <rect x="13" y="10" width="7.5" height="10.5" rx="2" fill="currentColor" fillOpacity="0.14" />
          <rect x="13" y="10" width="7.5" height="10.5" rx="2" />
          <rect x="3.5" y="13" width="7.5" height="7.5" rx="2" />
        </>
      );
    case "core-appearance":
      return (
        <>
          <path d="M12 3l8 4.5-8 4.5-8-4.5L12 3z" fill="currentColor" fillOpacity="0.16" />
          <path d="M12 3l8 4.5-8 4.5-8-4.5L12 3z" />
          <path d="M4 12l8 4.5 8-4.5" />
          <path d="M4 16.5l8 4.5 8-4.5" />
        </>
      );
    case "core-hotkeys":
      return (
        <>
          <rect x="3" y="5" width="18" height="14" rx="3" fill="currentColor" fillOpacity="0.14" />
          <rect x="3" y="5" width="18" height="14" rx="3" />
          <path d="M7 10h.01M10.5 10h.01M14 10h.01M17 10h.01M8 14.5h8" />
        </>
      );
    case "core-backup":
      return (
        <>
          <path d="M4 16v2.5A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5V16" fill="currentColor" fillOpacity="0.14" />
          <path d="M4 16v2.5A2.5 2.5 0 0 0 6.5 21h11a2.5 2.5 0 0 0 2.5-2.5V16" />
          <path d="M12 3v12" />
          <path d="M8 11l4 4 4-4" />
        </>
      );
    case "core-diagnostics":
      return (
        <>
          <rect x="3" y="4" width="18" height="16" rx="3" fill="currentColor" fillOpacity="0.12" />
          <path d="M4 12h4l2.2-4.5 3.6 9 2.2-4.5H20" />
        </>
      );

    // Modules
    case "mod-calculator":
      return (
        <>
          <rect x="5" y="3" width="14" height="18" rx="2.5" fill="currentColor" fillOpacity="0.12" />
          <rect x="5" y="3" width="14" height="18" rx="2.5" />
          <rect x="8" y="6" width="8" height="3.5" rx="1" fill="currentColor" fillOpacity="0.22" />
          <path d="M8.5 13h.01M12 13h.01M15.5 13h.01M8.5 16.5h.01M12 16.5h.01M15.5 15.5v2" />
        </>
      );
    case "mod-quick-tools":
      return (
        <>
          <path d="M13 2L4.5 13.5H11l-1 8.5 9.5-11.5H13l0-8.5z" fill="currentColor" fillOpacity="0.18" />
          <path d="M13 2L4.5 13.5H11l-1 8.5 9.5-11.5H13l0-8.5z" />
        </>
      );
    case "mod-app-launcher":
      return (
        <>
          <rect x="3.5" y="3.5" width="7" height="7" rx="1.8" fill="currentColor" fillOpacity="0.18" />
          <rect x="3.5" y="3.5" width="7" height="7" rx="1.8" />
          <rect x="13.5" y="3.5" width="7" height="7" rx="1.8" />
          <rect x="3.5" y="13.5" width="7" height="7" rx="1.8" />
          <rect x="13.5" y="13.5" width="7" height="7" rx="1.8" fill="currentColor" fillOpacity="0.12" />
          <rect x="13.5" y="13.5" width="7" height="7" rx="1.8" />
        </>
      );
    case "mod-web-search":
    case "cmd-globe":
      return (
        <>
          <circle cx="12" cy="12" r="9" fill="currentColor" fillOpacity="0.12" />
          <circle cx="12" cy="12" r="9" />
          <path d="M3.6 9h16.8M3.6 15h16.8" />
          <ellipse cx="12" cy="12" rx="4" ry="9" />
        </>
      );
    case "mod-run":
    case "cmd-run":
      return (
        <>
          <rect x="3" y="4" width="18" height="16" rx="3" fill="currentColor" fillOpacity="0.14" />
          <rect x="3" y="4" width="18" height="16" rx="3" />
          <path d="M7.5 9.5L11 12l-3.5 2.5" />
          <path d="M12.5 15h4" />
        </>
      );
    case "mod-system-actions":
      return (
        <>
          <circle cx="12" cy="12.5" r="7.5" fill="currentColor" fillOpacity="0.12" />
          <path d="M12 3v8" />
          <path d="M17.3 6.7a7.5 7.5 0 1 1-10.6 0" />
        </>
      );
    case "mod-windows-settings":
      return (
        <>
          <line x1="4" y1="7" x2="20" y2="7" />
          <circle cx="9" cy="7" r="2" fill="currentColor" fillOpacity="0.22" />
          <circle cx="9" cy="7" r="2" />
          <line x1="4" y1="12" x2="20" y2="12" />
          <circle cx="15" cy="12" r="2" fill="currentColor" fillOpacity="0.22" />
          <circle cx="15" cy="12" r="2" />
          <line x1="4" y1="17" x2="20" y2="17" />
          <circle cx="11" cy="17" r="2" fill="currentColor" fillOpacity="0.22" />
          <circle cx="11" cy="17" r="2" />
        </>
      );
    case "mod-bluetooth":
    case "cmd-bluetooth":
      return (
        <>
          <path
            d="M7 7l10 10-5 4.5V2.5L17 7 7 17"
            fill="currentColor"
            fillOpacity="0.1"
          />
          <path d="M7 7l10 10-5 4.5V2.5L17 7 7 17" />
        </>
      );
    case "cmd-headset":
      return (
        <>
          <path d="M4 13a8 8 0 0 1 16 0" />
          <rect x="3" y="13" width="4" height="7" rx="1.8" fill="currentColor" fillOpacity="0.2" />
          <rect x="3" y="13" width="4" height="7" rx="1.8" />
          <rect x="17" y="13" width="4" height="7" rx="1.8" fill="currentColor" fillOpacity="0.2" />
          <rect x="17" y="13" width="4" height="7" rx="1.8" />
        </>
      );
    case "mod-recent-files":
      return (
        <>
          <path d="M6 3h8l4 4v11.5A2.5 2.5 0 0 1 15.5 21H6A2 2 0 0 1 4 19V5a2 2 0 0 1 2-2z" fill="currentColor" fillOpacity="0.12" />
          <path d="M6 3h8l4 4v11.5A2.5 2.5 0 0 1 15.5 21H6A2 2 0 0 1 4 19V5a2 2 0 0 1 2-2z" />
          <path d="M13 3v5h5" />
          <path d="M11 11.5v3.2l2.2 1.3" />
        </>
      );
    case "mod-private-vault":
      return (
        <>
          <path
            d="M12 2.8L5 5.8v5.5c0 4.6 3 8.8 7 10 4-1.2 7-5.4 7-10V5.8l-7-3z"
            fill="currentColor"
            fillOpacity="0.16"
          />
          <path d="M12 2.8L5 5.8v5.5c0 4.6 3 8.8 7 10 4-1.2 7-5.4 7-10V5.8l-7-3z" />
          <rect x="9.5" y="11" width="5" height="4.2" rx="1" fill="currentColor" fillOpacity="0.22" />
          <rect x="9.5" y="11" width="5" height="4.2" rx="1" />
          <path d="M10.5 11V9.5a1.5 1.5 0 0 1 3 0V11" />
        </>
      );
    case "mod-clash-rules":
      return (
        <>
          <circle cx="5.5" cy="12" r="2.2" fill="currentColor" fillOpacity="0.22" />
          <circle cx="5.5" cy="12" r="2.2" />
          <circle cx="18.5" cy="6.5" r="2.2" fill="currentColor" fillOpacity="0.18" />
          <circle cx="18.5" cy="6.5" r="2.2" />
          <circle cx="18.5" cy="17.5" r="2.2" fill="currentColor" fillOpacity="0.18" />
          <circle cx="18.5" cy="17.5" r="2.2" />
          <path d="M7.7 11.2L16.3 7.3" />
          <path d="M7.7 12.8L16.3 16.7" />
        </>
      );
    case "mod-script-commands":
    case "cmd-script":
      return (
        <>
          <path d="M6 4h9l4 4v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" fill="currentColor" fillOpacity="0.13" />
          <path d="M6 4h9l4 4v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" />
          <path d="M9.5 11.5L7.5 13.5l2 2M14.5 11.5l2 2-2 2M12.5 11l-1 5" />
        </>
      );
    case "bridge-arke":
      return (
        <>
          <path d="M3 7a2 2 0 0 1 2-2h4.2l2 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" fill="currentColor" fillOpacity="0.15" />
          <path d="M3 7a2 2 0 0 1 2-2h4.2l2 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
          <circle cx="13.5" cy="13" r="2.3" />
          <path d="M15.3 14.8l1.7 1.7" />
        </>
      );
    case "bridge-tools3000":
      return (
        <>
          <rect x="4" y="4" width="16" height="16" rx="3" fill="currentColor" fillOpacity="0.14" />
          <rect x="4" y="4" width="16" height="16" rx="3" />
          <path d="M8.5 9.5l1.5 1.5 3-3" />
          <path d="M8.5 15h7" />
          <path d="M15 9.5h1" />
        </>
      );
    case "bridge-argus":
      return (
        <>
          <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z" fill="currentColor" fillOpacity="0.13" />
          <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z" />
          <circle cx="12" cy="12" r="2.8" fill="currentColor" fillOpacity="0.25" />
          <circle cx="12" cy="12" r="2.8" />
        </>
      );
    case "bridge-tailremote":
      return (
        <>
          <rect x="3" y="4.5" width="18" height="12" rx="2.5" fill="currentColor" fillOpacity="0.14" />
          <rect x="3" y="4.5" width="18" height="12" rx="2.5" />
          <path d="M8.5 20h7M12 16.5V20" />
          <path d="M8.5 10.5l2.2 2.2 4.8-4.4" />
        </>
      );
    case "bridge-mi-hyperconnect":
      return (
        <>
          <rect x="3" y="4" width="18" height="16" rx="4" fill="currentColor" fillOpacity="0.14" />
          <rect x="3" y="4" width="18" height="16" rx="4" />
          <path d="M7.5 10h9l-2.5-2.5" />
          <path d="M16.5 14h-9l2.5 2.5" />
        </>
      );
    case "cmd-network":
      return (
        <>
          <circle cx="12" cy="12" r="8.5" fill="currentColor" fillOpacity="0.13" />
          <circle cx="12" cy="12" r="8.5" />
          <path d="M3.8 12h16.4M12 3.5c2.4 2.4 3.6 5.2 3.6 8.5s-1.2 6.1-3.6 8.5c-2.4-2.4-3.6-5.2-3.6-8.5s1.2-6.1 3.6-8.5z" />
        </>
      );
    case "cmd-bolt":
      return (
        <>
          <path d="M13 2.5L5.5 13h5.5l-1 8.5L18.5 11H13V2.5z" fill="currentColor" fillOpacity="0.16" />
          <path d="M13 2.5L5.5 13h5.5l-1 8.5L18.5 11H13V2.5z" />
        </>
      );
    case "cmd-display":
      return (
        <>
          <rect x="3" y="4.5" width="18" height="12" rx="2" fill="currentColor" fillOpacity="0.14" />
          <rect x="3" y="4.5" width="18" height="12" rx="2" />
          <path d="M8 20h8M12 16.5V20" />
        </>
      );
    case "cmd-send":
      return (
        <>
          <path d="M21 3L10 14" />
          <path d="M21 3l-7 18-4-7-7-4 18-7z" fill="currentColor" fillOpacity="0.14" />
          <path d="M21 3l-7 18-4-7-7-4 18-7z" />
        </>
      );

    // Commands / sub-icons
    case "cmd-copy":
      return (
        <>
          <rect x="9" y="9" width="11" height="11" rx="2" fill="currentColor" fillOpacity="0.16" />
          <rect x="9" y="9" width="11" height="11" rx="2" />
          <path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5" />
        </>
      );
    case "cmd-backfill":
      return (
        <>
          <path d="M9 14l-5-5 5-5" />
          <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5v0A5.5 5.5 0 0 1 14.5 20H11" />
        </>
      );
    case "cmd-lock":
      return (
        <>
          <rect x="5" y="11" width="14" height="10" rx="2.5" fill="currentColor" fillOpacity="0.16" />
          <rect x="5" y="11" width="14" height="10" rx="2.5" />
          <path d="M8 11V7.5a4 4 0 0 1 8 0V11" />
          <circle cx="12" cy="16" r="1" />
        </>
      );
    case "cmd-sleep":
      return (
        <>
          <path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z" fill="currentColor" fillOpacity="0.16" />
          <path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z" />
        </>
      );
    case "cmd-trash":
      return (
        <>
          <path d="M5 7h14l-1 12.5a2 2 0 0 1-2 1.8H8a2 2 0 0 1-2-1.8L5 7z" fill="currentColor" fillOpacity="0.14" />
          <path d="M3.5 7h17M9 7V4.5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1V7M5 7l1 12.5a2 2 0 0 0 2 1.8h8a2 2 0 0 0 2-1.8L19 7" />
          <path d="M10 11.5v5M14 11.5v5" />
        </>
      );
    case "cmd-mute":
      return (
        <>
          <path d="M11 5L6.5 9H3v6h3.5L11 19V5z" fill="currentColor" fillOpacity="0.16" />
          <path d="M11 5L6.5 9H3v6h3.5L11 19V5z" />
          <path d="M16 9.5l5 5M21 9.5l-5 5" />
        </>
      );
    case "cmd-logs":
      return (
        <>
          <path d="M6 3h9l4 4v13a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20V4.5A1.5 1.5 0 0 1 6 3z" fill="currentColor" fillOpacity="0.13" />
          <path d="M6 3h9l4 4v13a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20V4.5A1.5 1.5 0 0 1 6 3z" />
          <path d="M8.5 10.5h7M8.5 14h7M8.5 17.5h4.5" />
        </>
      );
    case "cmd-history":
      return (
        <>
          <circle cx="12" cy="12" r="8.5" fill="currentColor" fillOpacity="0.12" />
          <path d="M3.5 12a8.5 8.5 0 1 0 2.5-6" />
          <path d="M3.5 4.5v3.8h3.8" />
          <path d="M12 7.8v4.5l3 1.8" />
        </>
      );
    case "cmd-file":
      return (
        <>
          <path d="M6 3h8l5 5v12a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20V4.5A1.5 1.5 0 0 1 6 3z" fill="currentColor" fillOpacity="0.13" />
          <path d="M6 3h8l5 5v12a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20V4.5A1.5 1.5 0 0 1 6 3z" />
          <path d="M14 3v5h5" />
        </>
      );
    case "cmd-folder":
      return (
        <>
          <path d="M3 6.5a2 2 0 0 1 2-2h4.2l2 2H19a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-11z" fill="currentColor" fillOpacity="0.15" />
          <path d="M3 6.5a2 2 0 0 1 2-2h4.2l2 2H19a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-11z" />
        </>
      );
    case "cmd-todo":
      return (
        <>
          <rect x="4" y="4" width="16" height="16" rx="3.5" fill="currentColor" fillOpacity="0.15" />
          <rect x="4" y="4" width="16" height="16" rx="3.5" />
          <path d="M8.5 12.2l2.3 2.3 4.8-5" />
        </>
      );
    case "cmd-add":
      return (
        <>
          <circle cx="12" cy="12" r="9" fill="currentColor" fillOpacity="0.14" />
          <circle cx="12" cy="12" r="9" />
          <path d="M12 8v8M8 12h8" />
        </>
      );
    case "cmd-doc":
      return (
        <>
          <path d="M6 3h9l4 4v13a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20V4.5A1.5 1.5 0 0 1 6 3z" fill="currentColor" fillOpacity="0.13" />
          <path d="M6 3h9l4 4v13a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20V4.5A1.5 1.5 0 0 1 6 3z" />
          <circle cx="11.5" cy="13" r="2.5" />
          <path d="M13.3 14.8l1.7 1.7" />
        </>
      );
    case "cmd-sys":
      return (
        <>
          <rect x="5" y="5" width="14" height="14" rx="2.5" fill="currentColor" fillOpacity="0.14" />
          <rect x="5" y="5" width="14" height="14" rx="2.5" />
          <rect x="9" y="9" width="6" height="6" rx="1" fill="currentColor" fillOpacity="0.22" />
          <path d="M9 2.5v2.5M15 2.5v2.5M9 19v2.5M15 19v2.5M2.5 9H5M2.5 15H5M19 9h2.5M19 15h2.5" />
        </>
      );
    case "cmd-proc":
      return (
        <>
          <rect x="3" y="4" width="18" height="4.5" rx="1.5" fill="currentColor" fillOpacity="0.16" />
          <rect x="3" y="4" width="18" height="4.5" rx="1.5" />
          <rect x="3" y="10.2" width="18" height="4.5" rx="1.5" />
          <rect x="3" y="16.4" width="18" height="4.5" rx="1.5" fill="currentColor" fillOpacity="0.1" />
          <rect x="3" y="16.4" width="18" height="4.5" rx="1.5" />
        </>
      );
    case "cmd-search":
      return (
        <>
          <circle cx="11" cy="11" r="6.8" fill="currentColor" fillOpacity="0.14" />
          <circle cx="11" cy="11" r="6.8" />
          <path d="M16 16l4.5 4.5" />
        </>
      );
    case "cmd-warning":
      return (
        <>
          <path d="M10.4 4.2L2.8 17.5A1.8 1.8 0 0 0 4.4 20h15.2a1.8 1.8 0 0 0 1.6-2.5L13.6 4.2a1.8 1.8 0 0 0-3.2 0z" fill="currentColor" fillOpacity="0.18" />
          <path d="M10.4 4.2L2.8 17.5A1.8 1.8 0 0 0 4.4 20h15.2a1.8 1.8 0 0 0 1.6-2.5L13.6 4.2a1.8 1.8 0 0 0-3.2 0z" />
          <path d="M12 9.5v4.5M12 16.8h.01" />
        </>
      );
    default:
      return null;
  }
}

export const ModuleIcon: React.FC<ModuleIconProps> = ({
  iconKey,
  dataUrl,
  iconIsMonochrome = false,
  fallbackText,
  badgeColor,
  size = "md",
  tile = true,
  className = "",
}) => {
  const s = SIZE_MAP[size];
  const accent = badgeColor || (iconKey ? MODULE_ACCENTS[iconKey] : undefined) || "#ff7348";
  const lightAccent = !badgeColor && iconKey ? MODULE_ACCENTS_LIGHT[iconKey] : undefined;
  const tileStyle = {
    "--icon-accent": accent,
    ...(lightAccent ? { "--icon-accent-light": lightAccent } : {}),
  } as React.CSSProperties;

  const wrap = (content: React.ReactNode, kind: "svg" | "image" | "text") => {
    if (!tile) {
      return (
        <span
          className={`inline-flex items-center justify-center shrink-0 ${className}`}
          style={tileStyle}
        >
          {content}
        </span>
      );
    }
    return (
      <span
        data-kind={kind}
        className={`kite-icon-tile inline-flex items-center justify-center shrink-0 border ${s.box} ${className}`}
        style={tileStyle}
      >
        {content}
      </span>
    );
  };

  if (dataUrl) {
    return wrap(
      <img
        src={dataUrl}
        alt=""
        draggable={false}
        data-monochrome={iconIsMonochrome ? "true" : undefined}
        className={`${s.img} object-contain select-none`}
      />,
      "image"
    );
  }

  const svgContent = iconKey ? renderIconSvg(iconKey) : null;
  if (svgContent) {
    return wrap(
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={`kite-icon-glyph ${s.svg}`}
        aria-hidden="true"
      >
        {svgContent}
      </svg>,
      "svg"
    );
  }

  const rawText =
    fallbackText?.trim() ||
    (iconKey && /^[A-Za-z0-9]{1,3}$/.test(iconKey.trim()) ? iconKey.trim() : "");

  if (rawText) {
    const label = rawText.slice(0, 3).toUpperCase();
    return wrap(
      <span
        className={`kite-icon-glyph font-semibold tracking-tight leading-none select-none ${s.font}`}
      >
        {label}
      </span>,
      "text"
    );
  }

  // Fallback geometric origami Kite silhouette
  return wrap(
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`kite-icon-glyph ${s.svg}`}
      aria-hidden="true"
    >
      <path d="M12 2.5L19.5 10.5L12 21.5L4.5 10.5L12 2.5Z" fill="currentColor" fillOpacity="0.16" />
      <path d="M12 2.5L19.5 10.5L12 21.5L4.5 10.5L12 2.5Z" />
      <path d="M12 2.5V21.5M4.5 10.5H19.5" strokeOpacity="0.5" />
    </svg>,
    "svg"
  );
};

export default ModuleIcon;
