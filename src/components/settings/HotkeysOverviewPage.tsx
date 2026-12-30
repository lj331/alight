import React, { useMemo, useState } from "react";
import {
  getCommandStatus,
  type CommandStatus,
} from "../../core/settingsStore";
import type { LauncherModule } from "../../core/types";
import { findWeChatApp, normalizePathKey } from "../../modules/app-launcher";
import {
  btDeviceCommandId,
  normalizeMacCompact,
} from "../../modules/bluetooth";
import {
  WINDOWS_SETTING_PAGES,
  winsetCommandId,
} from "../../modules/windows-settings/pages";
import { ALL_MODULES } from "../../modules";
import { ModuleIcon } from "../ModuleIcon";
import { HotkeyPill } from "./HotkeyPill";
import {
  getBridgeIconUrl,
  getConfiguredEngines,
  getConfiguredPresets,
  getConfiguredShortcuts,
} from "./settingsUtils";
import type { SharedPageProps } from "./types";

type FilterKind = "all" | "bound" | "paused" | "conflict";

interface HotkeysOverviewPageProps extends SharedPageProps {
  onCommitCommandHotkey: (
    commandId: string,
    accelerator: string
  ) => Promise<boolean>;
}

interface CommandRowItem {
  id: string;
  mod: LauncherModule;
  title: string;
  iconKey: string;
  iconDataUrl?: string | null;
  fallbackText?: string;
  badgeColor?: string;
  hotkey: string;
  alias: string;
  enabled: boolean;
  isDynamic: boolean;
  status: CommandStatus;
}

export const HotkeysOverviewPage: React.FC<HotkeysOverviewPageProps> = ({
  settings,
  conflictIds,
  bridgesStatus,
  apps,
  bluetoothDevices,
  recordingTarget,
  onStartRecord,
  onCancelRecord,
  onNavigate,
  onCommitCommandHotkey,
  onUpsertDynamicCommand,
}) => {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterKind>("all");

  const allRows = useMemo<CommandRowItem[]>(() => {
    const rows: CommandRowItem[] = [];
    const seenIds = new Set<string>();
    const wechatApp = findWeChatApp(apps);

    for (const mod of ALL_MODULES) {
      const modId = mod.manifest.id;
      const modConfig = settings.modules[modId]?.config ?? {};

      // App launcher shortcuts are governed by config.shortcuts (supports deleting default wechat)
      if (modId === "mod-app-launcher") {
        const shortcuts = getConfiguredShortcuts(modConfig);

        for (const sc of shortcuts) {
          if (seenIds.has(sc.id)) continue;
          seenIds.add(sc.id);
          const isWechat = sc.id === "mod-app-launcher.wechat";
          const entry = settings.commands[sc.id];
          const hotkey = entry?.hotkey ?? (isWechat ? "Alt+W" : "");
          const alias = entry?.alias ?? (isWechat ? "wx" : "");
          const enabled = entry?.enabled ?? true;
          const status = getCommandStatus(settings, modId, sc.id, conflictIds);
          const matchedApp = sc.appPath.trim()
            ? apps.find(
                (a) =>
                  normalizePathKey(a.path) === normalizePathKey(sc.appPath)
              )
            : isWechat
            ? wechatApp
            : undefined;

          rows.push({
            id: sc.id,
            mod,
            title: sc.title,
            iconKey: "mod-app-launcher",
            iconDataUrl: matchedApp?.iconDataUrl,
            hotkey,
            alias,
            enabled,
            isDynamic: true,
            status,
          });
        }
        continue;
      }

      // Web search engines are governed by config.engines (built-in & custom are deletable)
      if (modId === "mod-web-search") {
        const engines = getConfiguredEngines(modConfig);

        for (const eng of engines) {
          if (seenIds.has(eng.id)) continue;
          seenIds.add(eng.id);
          const entry = settings.commands[eng.id];
          const hotkey = entry?.hotkey ?? "";
          const alias = entry?.alias ?? eng.prefix;
          const enabled = entry?.enabled ?? eng.enabled !== false;
          const status = getCommandStatus(settings, modId, eng.id, conflictIds);

          rows.push({
            id: eng.id,
            mod,
            title: eng.label,
            iconKey: mod.manifest.icon,
            fallbackText: alias || eng.badgeText || eng.prefix,
            badgeColor: eng.color || "#38bdf8",
            hotkey,
            alias,
            enabled,
            isDynamic: true,
            status,
          });
        }
        continue;
      }

      // Static manifest commands
      for (const cmd of mod.manifest.commands) {
        if (!cmd.hotkeyScope || seenIds.has(cmd.id)) continue;
        seenIds.add(cmd.id);
        const entry = settings.commands[cmd.id];
        const hotkey = entry?.hotkey ?? cmd.defaultHotkey ?? "";
        const alias = entry?.alias ?? cmd.defaultAlias ?? "";
        const enabled = entry?.enabled ?? cmd.defaultEnabled;
        const status = getCommandStatus(settings, modId, cmd.id, conflictIds);

        rows.push({
          id: cmd.id,
          mod,
          title: cmd.title,
          iconKey: cmd.icon ?? mod.manifest.icon,
          iconDataUrl: getBridgeIconUrl(modId, bridgesStatus),
          hotkey,
          alias,
          enabled,
          isDynamic: false,
          status,
        });
      }

      // Dynamic Windows setting pages configured in mod-system-actions
      if (modId === "mod-system-actions") {
        for (const page of WINDOWS_SETTING_PAGES) {
          const cmdId = winsetCommandId(page.id);
          if (seenIds.has(cmdId)) continue;
          const entry = settings.commands[cmdId];
          if (!entry) continue;
          const hasRelevantState =
            Boolean(entry.hotkey) ||
            entry.enabled === false ||
            conflictIds.includes(cmdId);
          if (!hasRelevantState) continue;
          seenIds.add(cmdId);
          const status = getCommandStatus(settings, modId, cmdId, conflictIds);
          rows.push({
            id: cmdId,
            mod,
            title: page.title,
            iconKey: page.isBluetoothPage
              ? "cmd-bluetooth"
              : "mod-windows-settings",
            hotkey: entry.hotkey ?? "",
            alias: entry.alias ?? "",
            enabled: entry.enabled ?? true,
            isDynamic: true,
            status,
          });
        }
      }

      // Dynamic paired Bluetooth devices configured in mod-bluetooth
      if (modId === "mod-bluetooth") {
        const btByMac = new Map(
          bluetoothDevices.map((d) => [normalizeMacCompact(d.address), d])
        );
        for (const [cmdId, entry] of Object.entries(settings.commands)) {
          if (!cmdId.startsWith("mod-bluetooth.dev_") || seenIds.has(cmdId)) {
            continue;
          }
          const hasRelevantState =
            Boolean(entry.hotkey) ||
            entry.enabled === false ||
            conflictIds.includes(cmdId);
          if (!hasRelevantState) continue;
          seenIds.add(cmdId);
          const mac = normalizeMacCompact(cmdId.slice("mod-bluetooth.dev_".length));
          const matchedDev = btByMac.get(mac);
          const status = getCommandStatus(settings, modId, cmdId, conflictIds);
          rows.push({
            id: cmdId,
            mod,
            title: matchedDev?.name ?? `蓝牙设备 (${mac.toUpperCase()})`,
            iconKey:
              matchedDev &&
              (matchedDev.category === "headset" || matchedDev.category === "audio")
                ? "cmd-headset"
                : "cmd-bluetooth",
            hotkey: entry.hotkey ?? "",
            alias: entry.alias ?? "",
            enabled: entry.enabled ?? true,
            isDynamic: true,
            status,
          });
        }
        // Also ensure btDeviceCommandId keeps symbol live if referenced
        void btDeviceCommandId;
      }

      // Dynamic run presets
      if (modId === "mod-run") {
        const presets = getConfiguredPresets(modConfig);

        for (const preset of presets) {
          if (seenIds.has(preset.id)) continue;
          seenIds.add(preset.id);
          const entry = settings.commands[preset.id];
          const hotkey = entry?.hotkey ?? "";
          const alias = entry?.alias ?? "";
          const enabled = entry?.enabled ?? true;
          const status = getCommandStatus(
            settings,
            modId,
            preset.id,
            conflictIds
          );

          rows.push({
            id: preset.id,
            mod,
            title: preset.title,
            iconKey: "cmd-run",
            hotkey,
            alias,
            enabled,
            isDynamic: true,
            status,
          });
        }
      }
    }

    return rows;
  }, [settings, conflictIds, bridgesStatus, apps, bluetoothDevices]);

  const counts = useMemo(() => {
    return {
      all: allRows.length,
      bound: allRows.filter(
        (r) => r.status === "bound" || r.status === "conflict"
      ).length,
      paused: allRows.filter(
        (r) => r.status === "paused-mod" || r.status === "paused-cmd"
      ).length,
      conflict: allRows.filter((r) => r.status === "conflict").length,
    };
  }, [allRows]);

  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allRows.filter((r) => {
      if (
        filter === "bound" &&
        r.status !== "bound" &&
        r.status !== "conflict"
      ) {
        return false;
      }
      if (
        filter === "paused" &&
        r.status !== "paused-mod" &&
        r.status !== "paused-cmd"
      ) {
        return false;
      }
      if (filter === "conflict" && r.status !== "conflict") {
        return false;
      }
      if (q) {
        const hay = `${r.title} ${r.mod.manifest.name} ${r.alias} ${r.hotkey}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allRows, filter, query]);

  return (
    <div>
      <h1 className="page-heading">快捷键</h1>
      <p className="page-sub">
        统一管理全部命令的快捷键；按下组合键立即生效，关闭对应功能后会自动释放占用
      </p>

      <div className="hk-toolbar">
        <div className="set-search-box">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="M20 20l-3.5-3.5" />
          </svg>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索命令、别名或键位…"
          />
          {query && (
            <button
              type="button"
              className="search-clear-btn"
              onClick={() => setQuery("")}
              aria-label="清空搜索"
            >
              ×
            </button>
          )}
        </div>

        <div className="filter-pills">
          <button
            type="button"
            className={`fpill ${filter === "all" ? "active" : ""}`}
            onClick={() => setFilter("all")}
          >
            全部 <span className="cnt">{counts.all}</span>
          </button>
          <button
            type="button"
            className={`fpill ${filter === "bound" ? "active" : ""}`}
            onClick={() => setFilter("bound")}
          >
            已绑定 <span className="cnt">{counts.bound}</span>
          </button>
          <button
            type="button"
            className={`fpill ${filter === "paused" ? "active" : ""}`}
            onClick={() => setFilter("paused")}
          >
            已暂停 <span className="cnt">{counts.paused}</span>
          </button>
          <button
            type="button"
            className={`fpill ${filter === "conflict" ? "active" : ""} ${
              counts.conflict > 0 ? "has-conflict" : ""
            }`}
            onClick={() => setFilter("conflict")}
          >
            有冲突 <span className="cnt">{counts.conflict}</span>
          </button>
        </div>
      </div>

      <div className="group-card">
        {filteredRows.length === 0 ? (
          <div
            className="card-row"
            style={{
              justifyContent: "center",
              color: "var(--text-3)",
              fontSize: "12.5px",
              padding: "24px",
            }}
          >
            当前筛选下暂无命令
          </div>
        ) : (
          filteredRows.map((row) => {
            const paused =
              row.status === "paused-mod" || row.status === "paused-cmd";
            return (
              <div
                key={row.id}
                className={`card-row ${paused ? "row-paused" : ""} ${
                  row.status === "conflict" ? "row-conflict" : ""
                }`}
              >
                <div className="row-lead">
                  <ModuleIcon
                    iconKey={row.iconKey}
                    dataUrl={row.iconDataUrl}
                    fallbackText={row.fallbackText}
                    badgeColor={row.badgeColor}
                    size="sm"
                    tile
                    className="module-icon-tile"
                  />
                  <div className="row-text">
                    <div className="row-title">
                      <span>{row.title}</span>
                      <span className="src-chip">{row.mod.manifest.name}</span>
                    </div>
                  </div>
                </div>

                {row.status === "paused-mod" && (
                  <span className="status-chip paused">模块已关 · 未占用</span>
                )}
                {row.status === "paused-cmd" && (
                  <span className="status-chip paused">命令已关 · 未占用</span>
                )}
                {row.status === "conflict" && (
                  <span className="status-chip conflict">被外部占用</span>
                )}

                <HotkeyPill
                  targetId={row.id}
                  value={row.hotkey}
                  status={row.status}
                  isPaused={paused}
                  isRecording={recordingTarget === row.id}
                  onStartRecord={onStartRecord}
                  onCancelRecord={onCancelRecord}
                  onCommit={(accel) =>
                    row.isDynamic
                      ? onUpsertDynamicCommand(
                          row.id,
                          row.enabled,
                          row.alias,
                          accel,
                          "global"
                        )
                      : onCommitCommandHotkey(row.id, accel)
                  }
                />

                <button
                  type="button"
                  className="jump-btn"
                  title={`打开「${row.mod.manifest.name}」模块设置`}
                  aria-label={`打开「${row.mod.manifest.name}」模块设置`}
                  onClick={() => onNavigate(row.mod.manifest.id)}
                >
                  ↗
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
