import { describe, expect, it, vi } from "vitest";
import { BRIDGE_USAGE_GUIDES } from "../../components/settings/bridgeGuides";
import { clearTailremoteStatusCache } from "../../modules/bridges/tailremote";
import { clearArgusProcCache } from "../../modules/bridges/argus";
import { getUpdateSummaryLine, parseReleaseNotes } from "../releaseNotes";
import {
  buildQuickDashboardCards,
  buildQuickDashboardRows,
  normalizeDashboardQuickModules,
} from "../quickDashboard";
import { ModuleRegistry } from "../registry";
import { hasAsyncBridgeMatch, runAsyncBridges, runSyncPipeline } from "../pipeline";
import { DEFAULT_SETTINGS } from "../settingsStore";
import type { AppSettings, ModuleRuntime, VaultProbeResult } from "../types";
import { ALL_MODULES } from "../../modules";

function cloneSettings(): AppSettings {
  return structuredClone(DEFAULT_SETTINGS);
}

function makeRuntime(overrides: Partial<ModuleRuntime> = {}): ModuleRuntime {
  return {
    invokeNative: vi.fn().mockResolvedValue({}),
    copyAndHide: vi.fn().mockResolvedValue(undefined),
    prefillQuery: vi.fn(),
    showLauncher: vi.fn().mockResolvedValue(undefined),
    hideLauncher: vi.fn().mockResolvedValue(undefined),
    openSubView: vi.fn(),
    requestConfirm: vi.fn().mockResolvedValue(true),
    showToast: vi.fn(),
    showHud: vi.fn(),
    log: vi.fn(),
    getApps: () => [],
    getCalcHistory: () => [],
    setCalcHistory: vi.fn(),
    getScripts: () => [],
    getAppUsage: () => ({}),
    getFxRates: () => null,
    getBridgeIcon: () => undefined,
    retryAsync: vi.fn(),
    ...overrides,
  };
}

describe("quickDashboard", () => {
  it("normalizes order, deduplicates, and strips unknown module IDs", () => {
    expect(normalizeDashboardQuickModules(undefined)).toEqual(["mod-clash-rules"]);
    expect(
      normalizeDashboardQuickModules([
        "bridge-mi-hyperconnect",
        "unknown-mod",
        "mod-clash-rules",
        "bridge-mi-hyperconnect",
      ])
    ).toEqual(["bridge-mi-hyperconnect", "mod-clash-rules"]);
  });

  it("renders checked and enabled modules in configured order and skips disabled ones", () => {
    const settings = cloneSettings();
    settings.core.general.dashboardQuickModules = [
      "bridge-tailremote",
      "mod-private-vault",
      "mod-clash-rules",
      "bridge-mi-hyperconnect",
    ];
    settings.modules["bridge-tailremote"].enabled = true;
    settings.modules["bridge-mi-hyperconnect"].enabled = false;

    const vaultStatus: VaultProbeResult = {
      vaultRoot: "C:\\vault",
      phase: "ready",
      engineScriptExists: true,
      bootstrapVbsExists: true,
      bootstrapFatal: null,
      configured: true,
      orphanConfig: false,
      repairNeeded: false,
      containerExists: true,
      attached: true,
      letter: "V",
      readable: true,
      unlocked: true,
      locked: false,
      fileUsedMb: 100,
      volumeUsedGb: 1,
      volumeFreeGb: 9,
      sizeLimitGb: 10,
      label: "Vault",
      vhdPath: null,
      engineTaskOk: true,
      pendingJob: false,
      autolockDeadline: null,
      autolockMinutes: 15,
      recoveryKeyFiles: [],
      bekPath: null,
      bekExists: false,
      backupCount: 0,
      backupDir: "",
    };

    const rows = buildQuickDashboardRows({
      settings,
      clashStatus: {
        clientKind: "clash-party",
        clientName: "Clash Party",
        clientRunning: true,
        clientExePath: null,
        coreRunning: true,
        coreVersion: "1.19.0",
        controllerChannel: "pipe",
        sysProxyEnabled: true,
        sysProxyServer: "127.0.0.1:7890",
        tunEnabled: false,
        tunStack: null,
        mixedPort: 7890,
        proxyMode: "rule",
        proxyActive: true,
        rulesSupported: true,
        detectedClients: [],
      },
      vaultStatus,
      tailremoteStatus: {
        installed: true,
        running: true,
        ready: true,
        device: "PC",
        version: "2.5.1",
        url: "https://pc.ts.net:7443",
        directUrl: "",
        directEnabled: false,
        sessions: ["1080p relay:hkg"],
        sessionCount: 1,
        isRelayed: true,
        relayRegions: ["hkg"],
        peers: [],
        hints: [],
        actions: [],
        error: null,
      },
      miStatus: { installed: true, running: true, receiveDir: "D:\\Mi" },
      bridgesStatus: null,
      onToggleClash: vi.fn().mockResolvedValue(undefined),
      onLockVault: vi.fn().mockResolvedValue(undefined),
      onToggleTailremote: vi.fn().mockResolvedValue(undefined),
      onOpenTailremoteUi: vi.fn().mockResolvedValue(undefined),
      onSendMiFile: vi.fn().mockResolvedValue(undefined),
      onToggleMiDaemon: vi.fn().mockResolvedValue(undefined),
      onOpenSubView: vi.fn(),
    });

    expect(rows.map((r) => r.id)).toEqual([
      "dashboard:tailremote",
      "dashboard:private-vault",
      "dashboard:clash-toggle",
    ]);
    expect(rows[0].tagText).toBe("中继");
    expect(rows[1].title).toContain("V:");
    expect(rows[1].primaryActionLabel).toBe("一键锁定");

    const cards = buildQuickDashboardCards({
      settings,
      clashStatus: {
        clientKind: "clash-party",
        clientName: "Clash Party",
        clientRunning: true,
        clientExePath: null,
        coreRunning: true,
        coreVersion: "1.19.0",
        controllerChannel: "pipe",
        sysProxyEnabled: true,
        sysProxyServer: "127.0.0.1:7890",
        tunEnabled: false,
        tunStack: null,
        mixedPort: 7890,
        proxyMode: "rule",
        proxyActive: true,
        rulesSupported: true,
        detectedClients: [],
      },
      vaultStatus,
      tailremoteStatus: {
        installed: true,
        running: true,
        ready: true,
        device: "PC",
        version: "2.5.1",
        url: "https://pc.ts.net:7443",
        directUrl: "",
        directEnabled: false,
        sessions: ["1080p relay:hkg"],
        sessionCount: 1,
        isRelayed: true,
        relayRegions: ["hkg"],
        peers: [],
        hints: [],
        actions: [],
        error: null,
      },
      miStatus: { installed: true, running: true, receiveDir: "D:\\Mi" },
      bridgesStatus: null,
      onToggleClash: vi.fn().mockResolvedValue(undefined),
      onLockVault: vi.fn().mockResolvedValue(undefined),
      onToggleTailremote: vi.fn().mockResolvedValue(undefined),
      onOpenTailremoteUi: vi.fn().mockResolvedValue(undefined),
      onSendMiFile: vi.fn().mockResolvedValue(undefined),
      onToggleMiDaemon: vi.fn().mockResolvedValue(undefined),
      onOpenSubView: vi.fn(),
    });
    expect(cards.map((c) => c.title)).toEqual([
      "TailRemote",
      "私密保险库",
      "Clash 代理",
    ]);
    expect(cards[0].statusTone).toBe("warn");
    expect(cards[2].statusTone).toBe("active");
  });
});

describe("bridge-tailremote & bridge-mi-hyperconnect", () => {
  it("routes tr async status with DERP relay warning, warm cache sync, and wake/vdisp sync commands", async () => {
    clearTailremoteStatusCache();
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const settings = cloneSettings();
    settings.modules["bridge-tailremote"].enabled = true;

    const invokeNative = vi.fn().mockResolvedValue({
      installed: true,
      running: true,
      ready: true,
      device: "WorkPC",
      version: "2.5.1",
      url: "https://workpc.ts.net:7443",
      directUrl: "",
      directEnabled: false,
      sessions: ["1080p relay:hkg"],
      sessionCount: 1,
      isRelayed: true,
      relayRegions: ["hkg"],
      peers: [
        { name: "HomeMac", meta: "macos, online, direct 8ms", url: "https://homemac.ts.net:7443" },
      ],
      recentPeers: [
        { name: "SleepPC", meta: "windows, last seen", url: "https://sleeppc.ts.net:7443" },
      ],
      hints: [],
      actions: [],
      error: null,
    });
    const runtime = makeRuntime({ invokeNative });

    // Cold cache returns single TailRemote placeholder row flagged for automatic replacement
    const coldSync = runSyncPipeline("tr", registry, settings, runtime);
    const coldTrItems = coldSync.items.filter(
      (r) => r.moduleId === "bridge-tailremote"
    );
    expect(coldTrItems).toHaveLength(1);
    expect(coldTrItems[0].isPlaceholder).toBe(true);

    expect(hasAsyncBridgeMatch("tr", registry, settings, runtime)).toBe(true);
    const rows = await runAsyncBridges(
      "tr",
      registry,
      settings,
      runtime,
      new AbortController().signal
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toContain("HomeMac");
    expect(rows[0].tagText).toBe("中继");
    expect(rows[0].children?.some((r) => r.id === "tailremote:relay-warn")).toBe(true);

    // Warm cache serves tr synchronously and skips redundant async queries
    expect(hasAsyncBridgeMatch("tr", registry, settings, runtime)).toBe(false);
    const warmSync = runSyncPipeline("tr", registry, settings, runtime);
    const warmTrItems = warmSync.items.filter(
      (r) => r.moduleId === "bridge-tailremote"
    );
    expect(warmTrItems).toHaveLength(1);
    expect(warmTrItems[0].title).toContain("HomeMac");
    expect(warmTrItems[0].children?.some((r) => r.id === "tailremote:relay-warn")).toBe(true);

    // Standalone connect alias trc lists online & cached offline peers with Enter/Shift+Enter/Ctrl+Enter split
    const trcSync = runSyncPipeline("trc", registry, settings, runtime);
    const homeRow = trcSync.items.find((r) => r.title.includes("HomeMac"));
    const sleepRow = trcSync.items.find((r) => r.title.includes("SleepPC"));
    expect(homeRow).toBeDefined();
    expect(homeRow?.primaryActionLabel).toBe("内置远控");
    expect(homeRow?.shiftActionLabel).toBe("浏览器打开");
    expect(homeRow?.preferShiftHint).toBe(true);
    expect(homeRow?.secondaryActionLabel).toBe("复制链接");
    expect(sleepRow).toBeDefined();
    expect(sleepRow?.tagText).toBe("离线");
    expect(sleepRow?.primaryActionLabel).toBe("唤醒连接");

    invokeNative.mockClear();
    await homeRow?.onPrimaryAction();
    expect(invokeNative).toHaveBeenCalledWith("open_tailremote_viewer", {
      name: "HomeMac",
      url: "https://homemac.ts.net:7443",
      meta: "macos, online, direct 8ms",
      preferOfflineCheck: false,
    });
    invokeNative.mockClear();
    await homeRow?.onShiftAction?.();
    expect(invokeNative).toHaveBeenCalledWith("open_url", {
      url: "https://homemac.ts.net:7443",
    });
    invokeNative.mockClear();
    await sleepRow?.onPrimaryAction();
    expect(invokeNative).toHaveBeenCalledWith("open_tailremote_viewer", {
      name: "SleepPC",
      url: "https://sleeppc.ts.net:7443",
      meta: "windows, last seen",
      preferOfflineCheck: true,
    });

    // Cache invalidation re-enables async refresh
    clearTailremoteStatusCache();
    expect(hasAsyncBridgeMatch("tr", registry, settings, runtime)).toBe(true);

    const wakeSync = runSyncPipeline("wake home-pc", registry, settings, runtime);
    expect(wakeSync.items.some((r) => r.id === "tailremote:wake:home-pc")).toBe(true);

    const vdispSync = runSyncPipeline("vdisp", registry, settings, runtime);
    expect(vdispSync.items).toHaveLength(1);
    expect(vdispSync.items[0].id).toBe("tailremote:vdisp:add");
    expect(vdispSync.items[0].children?.map((r) => r.id)).toEqual([
      "tailremote:vdisp:remove",
    ]);
  });

  it("collapses mi overview to primary send action with secondary drawer items", async () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const settings = cloneSettings();
    settings.modules["bridge-mi-hyperconnect"].enabled = true;

    const invokeNative = vi.fn().mockResolvedValue({
      installed: true,
      running: true,
      deviceName: "Work-PC",
      receiveDir: "C:\\Users\\Demo\\Downloads",
      error: null,
    });
    const runtime = makeRuntime({ invokeNative });

    const rows = await runAsyncBridges(
      "mi",
      registry,
      settings,
      runtime,
      new AbortController().signal
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe("mi:send-ui");
    expect(rows[0].children?.map((r) => r.id)).toEqual([
      "mi:toggle-daemon",
      "mi:open-receive-dir",
      "mi:open-settings",
    ]);
  });

  it("provides usage guides with commands and integrations for every bridge module", () => {
    const bridgeIds = ALL_MODULES.filter((m) => m.manifest.group === "bridge").map(
      (m) => m.manifest.id
    );
    expect(bridgeIds.length).toBe(5);
    for (const id of bridgeIds) {
      const guide = BRIDGE_USAGE_GUIDES[id];
      expect(guide, `missing guide for ${id}`).toBeDefined();
      expect(guide.summary.length).toBeGreaterThan(0);
      expect(guide.commands.length).toBeGreaterThan(0);
      expect(guide.integrations.length).toBeGreaterThan(0);
    }
  });

  it("enables Shift+Enter send to Mi HyperConnect on Arke and Tools3000 file results", async () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const settings = cloneSettings();
    settings.modules["bridge-arke"].enabled = true;
    settings.modules["bridge-tools3000"].enabled = true;
    settings.modules["bridge-mi-hyperconnect"].enabled = true;
    settings.modules["bridge-tools3000"].config.fileSearchEngine = "tools3000";

    const invokeNative = vi.fn().mockImplementation(async (cmd: string) => {
      if (cmd === "tools3000_file_search") {
        return { results: [{ path: "D:\\Docs\\demo.pdf", name: "demo.pdf", isDirectory: false, size: 123 }] };
      }
      if (cmd === "mi_hyperconnect_send_ui") {
        return { ok: true, fileCount: 1, message: "已带入 1 个项目" };
      }
      return {};
    });
    const runtime = makeRuntime({ invokeNative });

    const rows = await runAsyncBridges(
      "f demo",
      registry,
      settings,
      runtime,
      new AbortController().signal
    );
    expect(rows[0].shiftActionLabel).toBe("小米发送");
    await rows[0].onShiftAction?.();
    expect(invokeNative).toHaveBeenCalledWith("mi_hyperconnect_send_ui", {
      paths: ["D:\\Docs\\demo.pdf"],
    });
  });
});

describe("releaseNotes", () => {
  it("strips GitHub verification footer, parses categories, and falls back to changelog", () => {
    const md = [
      "## Alight v0.2.3 — 更新弹窗与检索优化",
      "",
      "### 新增功能",
      "- 支持查看 **新版本** `更新内容`",
      "",
      "### 功能优化",
      "- 查看 [说明](https://example.com) 更顺畅",
      "",
      "### 问题修复",
      "- 修复进程查询范围报错",
      "",
      "### 安装与安全校验说明",
      "- 请核对 SHA256SUMS.txt",
    ].join("\n");

    const parsed = parseReleaseNotes(md, "0.2.3");
    expect(parsed.title).toBe("更新弹窗与检索优化");
    expect(parsed.groups.map((g) => g.category)).toEqual(["feat", "improve", "fix"]);
    expect(parsed.groups[0].items).toEqual(["支持查看 新版本 更新内容"]);
    expect(parsed.groups[1].items).toEqual(["查看 说明 更顺畅"]);
    expect(getUpdateSummaryLine(md, "0.2.3")).toBe("更新弹窗与检索优化");

    const fallback = parseReleaseNotes("   ", "0.2.2");
    expect(fallback.groups.length).toBeGreaterThan(0);
    expect(fallback.title).toContain("双新桥接模块");
  });
});

describe("bridge-argus", () => {
  it("uses valid limit for empty proc, fuzzy multi-match with ranking & highlights, and nested sys payload", async () => {
    clearArgusProcCache();
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const settings = cloneSettings();
    settings.modules["bridge-argus"].enabled = true;

    const invokeNative = vi.fn().mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd !== "argus_mcp_call") return {};
      if (args?.toolName === "get_overview") {
        return {
          cpu: { usagePercent: 12.34 },
          memory: { usedMiB: 20480, totalMiB: 65536, usedPercent: 31.25 },
          gpus: [{ usagePercent: 28 }],
          processes: { count: 312 },
        };
      }
      const toolArgs = (args?.arguments ?? {}) as Record<string, unknown>;
      if (toolArgs.nameContains === "alight") {
        return {
          matched: 2,
          shown: 2,
          processes: [
            { pid: 200, name: "alight-cli.exe", description: "Alight CLI", cpuPercent: 0.2, memoryMiB: 12.5 },
            { pid: 100, name: "alight.exe", description: "Alight", cpuPercent: 0.1, memoryMiB: 3.4 },
          ],
        };
      }
      return {
        matched: 312,
        shown: 1,
        processes: [
          { pid: 42, name: "explorer.exe", description: "Windows Explorer", cpuPercent: 1.5, memoryMiB: 85.2 },
        ],
      };
    });
    const runtime = makeRuntime({ invokeNative });

    const emptyProcRows = await runAsyncBridges(
      "proc",
      registry,
      settings,
      runtime,
      new AbortController().signal
    );
    expect(invokeNative).toHaveBeenCalledWith("argus_mcp_call", {
      toolName: "list_processes",
      arguments: { limit: 30, sortBy: "cpu" },
    });
    expect(emptyProcRows[0].title).toBe("explorer.exe (PID 42)");
    expect(emptyProcRows[0].subtitle).toContain("85.2 MB");

    const fuzzyRows = await runAsyncBridges(
      "proc alight",
      registry,
      settings,
      runtime,
      new AbortController().signal
    );
    expect(invokeNative).toHaveBeenCalledWith("argus_mcp_call", {
      toolName: "list_processes",
      arguments: { nameContains: "alight", limit: 50, sortBy: "memory" },
    });
    expect(fuzzyRows.map((r) => r.title)).toEqual([
      "alight.exe (PID 100)",
      "alight-cli.exe (PID 200)",
    ]);
    expect(fuzzyRows[0].highlights).toEqual([{ start: 0, end: 6 }]);

    const sysRows = await runAsyncBridges(
      "sys",
      registry,
      settings,
      runtime,
      new AbortController().signal
    );
    expect(sysRows[0].title).toBe("CPU 12.3% · 内存 20.0 / 64.0 GB · GPU 28% · 进程数 312");
  });
});
