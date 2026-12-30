import { describe, expect, it, vi } from "vitest";
import { ModuleRegistry } from "../registry";
import { runSyncPipeline } from "../pipeline";
import { DEFAULT_SETTINGS } from "../settingsStore";
import { buildAppIndex } from "../search";
import type { AppSettings, ModuleRuntime } from "../types";
import { ALL_MODULES } from "../../modules";
import {
  bluetoothModule,
  btDeviceCommandId,
  setBluetoothCacheForTest,
} from "../../modules/bluetooth";
import { recentFilesModule, setRecentFilesCacheForTest } from "../../modules/recent-files";
import { systemActionsModule } from "../../modules/system-actions";
import { WINDOWS_SETTING_PAGES, winsetCommandId } from "../../modules/windows-settings/pages";
import { formatPinnedTagText } from "../../modules/app-launcher";

function makeRuntime(overrides?: Partial<ModuleRuntime>): ModuleRuntime {
  return {
    invokeNative: vi.fn(async () => ({})) as unknown as ModuleRuntime["invokeNative"],
    copyAndHide: vi.fn(),
    prefillQuery: vi.fn(),
    showLauncher: vi.fn(),
    hideLauncher: vi.fn(),
    openSubView: vi.fn(),
    requestConfirm: vi.fn(async () => true),
    showToast: vi.fn(),
    showHud: vi.fn(),
    log: vi.fn(),
    getApps: () =>
      buildAppIndex([
        {
          id: "app:wechat",
          name: "微信",
          path: "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\微信.lnk",
          source: "common",
          iconDataUrl: null,
        },
        {
          id: "app:display-tool",
          name: "显示校准助手",
          path: "C:\\Apps\\DisplayCal.lnk",
          source: "user",
          iconDataUrl: null,
        },
      ]),
    getCalcHistory: () => [],
    setCalcHistory: vi.fn(),
    getScripts: () => [],
    ...overrides,
  };
}

function makeSettings(): AppSettings {
  return structuredClone(DEFAULT_SETTINGS);
}

describe("merged systemActionsModule (system actions + 49 Windows settings)", () => {
  it("exposes all 49 settings under both 设置 and 设置： with no artificial cap", () => {
    const reg = new ModuleRegistry();
    reg.register(systemActionsModule);
    const settings = makeSettings();

    const flatAll = runSyncPipeline("设置：", reg, settings, makeRuntime()).items;
    expect(flatAll).toHaveLength(WINDOWS_SETTING_PAGES.length);
    expect(flatAll.length).toBe(49);

    const foldedAll = runSyncPipeline("设置", reg, settings, makeRuntime()).items;
    expect(foldedAll).toHaveLength(1);
    expect(1 + (foldedAll[0].children?.length ?? 0)).toBe(49);
  });

  it("lists matching settings flat under explicit prefix and respects command/page toggle & alias", async () => {
    const invokeNative = vi.fn(async () => undefined);
    const reg = new ModuleRegistry();
    reg.register(systemActionsModule);
    const settings = makeSettings();
    const runtime = makeRuntime({
      invokeNative: invokeNative as unknown as ModuleRuntime["invokeNative"],
    });

    const rows = runSyncPipeline("设置：显示", reg, settings, runtime).items;
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows[0].title).toBe("显示设置");
    expect(rows[0].children).toBeUndefined();

    // Respects custom per-page alias even when short
    const displayCmdId = winsetCommandId("display");
    settings.commands[displayCmdId] = {
      enabled: true,
      alias: "dp",
      hotkey: "Alt+D",
      scope: "global",
    };
    const byPageAlias = runSyncPipeline("dp", reg, settings, runtime).items;
    expect(byPageAlias).toHaveLength(1);
    expect(byPageAlias[0].title).toBe("显示设置");
    expect(byPageAlias[0].hotkey).toBe("Alt+D");

    // Direct executeCommand for individual Windows setting page works
    await reg.dispatchCommand(displayCmdId, "", settings, runtime);
    expect(invokeNative).toHaveBeenCalledWith("open_ms_settings", {
      uri: "ms-settings:display",
    });

    // Respects per-page disable
    settings.commands[displayCmdId].enabled = false;
    const afterDisable = runSyncPipeline("设置：", reg, settings, runtime).items;
    expect(afterDisable).toHaveLength(WINDOWS_SETTING_PAGES.length - 1);
    expect(afterDisable.some((r) => r.id === "winset:display")).toBe(false);

    // Respects custom prefix alias
    settings.commands["mod-system-actions.settings_open"] = {
      enabled: true,
      alias: "cfg",
      hotkey: "",
      scope: "global",
    };
    const byPrefixAlias = runSyncPipeline("cfg:声音", reg, settings, runtime).items;
    expect(byPrefixAlias.length).toBeGreaterThanOrEqual(1);
    expect(byPrefixAlias[0].title).toBe("声音设置");

    // Respects settings_open disabled state
    settings.commands["mod-system-actions.settings_open"].enabled = false;
    expect(runSyncPipeline("设置：显示", reg, settings, runtime).items).toEqual([]);
  });

  it("prioritizes settings, folds multiple matches, and keeps existing app matches", () => {
    const reg = new ModuleRegistry();
    reg.registerAll(ALL_MODULES);
    const rows = runSyncPipeline("显示", reg, makeSettings(), makeRuntime()).items;
    const winRow = rows.find((r) => r.moduleId === "mod-system-actions");
    const appRow = rows.find((r) => r.moduleId === "mod-app-launcher");
    expect(winRow).toBeDefined();
    expect(appRow).toBeDefined();
    expect(rows[0].moduleId).toBe("mod-system-actions");
    expect(winRow?.children?.length).toBeGreaterThanOrEqual(1);
  });

  it("ignores single ASCII character for Windows settings to avoid polluting app search", () => {
    const reg = new ModuleRegistry();
    reg.register(systemActionsModule);
    const rows = runSyncPipeline("a", reg, makeSettings(), makeRuntime()).items;
    expect(rows.filter((r) => r.id.startsWith("winset:"))).toEqual([]);
  });
});

describe("bluetoothModule", () => {
  it("folds multiple paired devices and shows only 已断开 on disconnect", async () => {
    setBluetoothCacheForTest([
      {
        address: "AA:BB:CC:DD:EE:01",
        addressU64: 101,
        name: "Sony WH-1000XM5",
        connected: true,
        isAudio: true,
        category: "headset",
        battery: 85,
      },
      {
        address: "AA:BB:CC:DD:EE:02",
        addressU64: 102,
        name: "AirPods Pro",
        connected: false,
        isAudio: true,
        category: "headset",
        battery: null,
      },
    ]);

    const showHud = vi.fn();
    const invokeNative = vi.fn(async () => ({
      ok: true,
      connected: false,
      message: "已断开 Sony WH-1000XM5",
    }));
    const reg = new ModuleRegistry();
    reg.register(bluetoothModule);
    const runtime = makeRuntime({
      showHud,
      invokeNative: invokeNative as unknown as ModuleRuntime["invokeNative"],
    });

    const rows = runSyncPipeline("蓝牙", reg, makeSettings(), runtime).items;
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe("Sony WH-1000XM5");
    expect(rows[0].subtitle).toBe("已连接 · 电量 85%");
    expect(rows[0].children).toHaveLength(1);

    await rows[0].onPrimaryAction();
    expect(invokeNative).toHaveBeenCalledWith("toggle_bluetooth_device", {
      addressU64: 101,
      name: "Sony WH-1000XM5",
      connect: false,
    });
    expect(showHud).toHaveBeenCalledWith("已断开 Sony WH-1000XM5", "success");
    expect(String(showHud.mock.calls[0]?.[0] ?? "")).not.toContain("手机");
  });

  it("does not trigger async refresh on generic 2-char prefixes and respects alias/enabled", () => {
    setBluetoothCacheForTest([
      {
        address: "AA:BB:CC:DD:EE:01",
        addressU64: 101,
        name: "Sony WH-1000XM5",
        connected: true,
        isAudio: true,
        category: "headset",
        battery: 85,
      },
    ]);
    const reg = new ModuleRegistry();
    reg.register(bluetoothModule);
    const settings = makeSettings();
    const ctx = reg.buildContext(settings, "mod-bluetooth", makeRuntime());

    for (const q of ["bl", "he", "ea", "la", "er"]) {
      expect(bluetoothModule.canRunAsync?.(q, ctx)).toBe(false);
    }
    expect(bluetoothModule.canRunAsync?.("bt", ctx)).toBe(true);
    expect(bluetoothModule.canRunAsync?.("blue", ctx)).toBe(true);
    expect(bluetoothModule.canRunAsync?.("蓝牙", ctx)).toBe(true);
    expect(bluetoothModule.canRunAsync?.("sony", ctx)).toBe(true);

    settings.commands["mod-bluetooth.list"] = {
      enabled: true,
      alias: "ly",
      hotkey: "",
      scope: "global",
    };
    const aliasCtx = reg.buildContext(settings, "mod-bluetooth", makeRuntime());
    expect(bluetoothModule.canRunAsync?.("ly", aliasCtx)).toBe(true);
    expect(runSyncPipeline("ly", reg, settings, makeRuntime()).items).toHaveLength(1);

    settings.commands["mod-bluetooth.list"].enabled = false;
    const disabledCtx = reg.buildContext(settings, "mod-bluetooth", makeRuntime());
    expect(bluetoothModule.canRunAsync?.("bt", disabledCtx)).toBe(false);
    expect(runSyncPipeline("蓝牙", reg, settings, makeRuntime()).items).toEqual([]);
  });

  it("pins configured default device first, supports per-device alias/disable, and toggles directly via hotkey commandId", async () => {
    setBluetoothCacheForTest([
      {
        address: "AA:BB:CC:DD:EE:01",
        addressU64: 101,
        name: "Sony WH-1000XM5",
        connected: true,
        isAudio: true,
        category: "headset",
        battery: 85,
      },
      {
        address: "AA:BB:CC:DD:EE:02",
        addressU64: 102,
        name: "Xiaomi AI Glasses E2D2",
        connected: false,
        isAudio: true,
        category: "headset",
        battery: null,
      },
    ]);

    const reg = new ModuleRegistry();
    reg.register(bluetoothModule);
    const settings = makeSettings();
    settings.modules["mod-bluetooth"].config.defaultDeviceAddress = "aabbccddee02";
    const xiaomiCmdId = btDeviceCommandId("AA:BB:CC:DD:EE:02");
    settings.commands[xiaomiCmdId] = {
      enabled: true,
      alias: "xm",
      hotkey: "Alt+Shift+B",
      scope: "global",
    };

    const showHud = vi.fn();
    const invokeNative = vi.fn(async (cmd: string) => {
      if (cmd === "list_bluetooth_devices") {
        return [
          {
            address: "AA:BB:CC:DD:EE:01",
            addressU64: 101,
            name: "Sony WH-1000XM5",
            connected: true,
            isAudio: true,
            category: "headset",
            battery: 85,
          },
          {
            address: "AA:BB:CC:DD:EE:02",
            addressU64: 102,
            name: "Xiaomi AI Glasses E2D2",
            connected: false,
            isAudio: true,
            category: "headset",
            battery: null,
          },
        ];
      }
      return {
        ok: true,
        connected: true,
        message: "已连接 Xiaomi AI Glasses E2D2",
      };
    });
    const runtime = makeRuntime({
      showHud,
      invokeNative: invokeNative as unknown as ModuleRuntime["invokeNative"],
    });

    // Default device appears first even when disconnected
    const listRows = runSyncPipeline("bt", reg, settings, runtime).items;
    expect(listRows).toHaveLength(1);
    expect(listRows[0].title).toBe("Xiaomi AI Glasses E2D2");
    expect(listRows[0].subtitle).toContain("默认设备");
    expect(listRows[0].hotkey).toBe("Alt+Shift+B");

    // Per-device short alias matches directly
    const aliasRows = runSyncPipeline("xm", reg, settings, runtime).items;
    expect(aliasRows).toHaveLength(1);
    expect(aliasRows[0].title).toBe("Xiaomi AI Glasses E2D2");

    // Hotkey dispatch toggles directly without popping settings
    await reg.dispatchCommand(xiaomiCmdId, "", settings, runtime);
    expect(invokeNative).toHaveBeenCalledWith("toggle_bluetooth_device", {
      addressU64: 102,
      name: "Xiaomi AI Glasses E2D2",
      connect: true,
    });
    expect(showHud).toHaveBeenCalledWith("已连接 Xiaomi AI Glasses E2D2", "success");

    // Disabled device disappears from results
    settings.commands[xiaomiCmdId].enabled = false;
    const afterDisable = runSyncPipeline("bt", reg, settings, runtime).items;
    expect(afterDisable).toHaveLength(1);
    expect(afterDisable[0].title).toBe("Sony WH-1000XM5");
  });
});

describe("recentFilesModule and app-launcher enhancements", () => {
  it("supports extension filter under 文件： prefix, folds plain matches, and respects toggle/alias", () => {
    setRecentFilesCacheForTest([
      {
        name: "年度总结报告.pdf",
        path: "C:\\Docs\\年度总结报告.pdf",
        folder: false,
        source: "documents",
        modifiedMs: Date.now() - 60_000,
        ext: ".pdf",
      },
      {
        name: "会议纪要报告.pdf",
        path: "C:\\Docs\\会议纪要报告.pdf",
        folder: false,
        source: "desktop",
        modifiedMs: Date.now() - 120_000,
        ext: ".pdf",
      },
      {
        name: "预算表.xlsx",
        path: "C:\\Docs\\预算表.xlsx",
        folder: false,
        source: "downloads",
        modifiedMs: Date.now() - 180_000,
        ext: ".xlsx",
      },
    ]);

    const reg = new ModuleRegistry();
    reg.register(recentFilesModule);
    const settings = makeSettings();

    const prefixed = runSyncPipeline("文件：.pdf", reg, settings, makeRuntime()).items;
    expect(prefixed).toHaveLength(2);
    expect(prefixed.every((r) => r.title.endsWith(".pdf"))).toBe(true);

    const plain = runSyncPipeline("报告", reg, settings, makeRuntime()).items;
    expect(plain).toHaveLength(1);
    expect(plain[0].children).toHaveLength(1);

    settings.commands["mod-recent-files.open"] = {
      enabled: true,
      alias: "rf",
      hotkey: "",
      scope: "global",
    };
    const byAlias = runSyncPipeline("rf:.pdf", reg, settings, makeRuntime()).items;
    expect(byAlias).toHaveLength(2);

    settings.commands["mod-recent-files.open"].enabled = false;
    expect(runSyncPipeline("文件：.pdf", reg, settings, makeRuntime()).items).toEqual([]);
  });

  it("supports 应用： prefix, WeChat forceNew on Shift+Enter, and keeps pinned tag <= 4 chars", async () => {
    expect(formatPinnedTagText({ count: 9, lastUsedAt: Date.now() })).toBe("置顶");

    const invokeNative = vi.fn(async () => undefined);
    const reg = new ModuleRegistry();
    reg.registerAll(ALL_MODULES);
    const rows = runSyncPipeline(
      "应用：微信",
      reg,
      makeSettings(),
      makeRuntime({ invokeNative: invokeNative as unknown as ModuleRuntime["invokeNative"] })
    ).items;
    const wechatRow = rows.find((r) => r.title === "微信");
    expect(wechatRow).toBeDefined();
    expect(wechatRow?.shiftActionLabel).toBe("强制新开");
    await wechatRow?.onShiftAction?.();
    expect(invokeNative).toHaveBeenCalledWith("launch_app", {
      path: wechatRow?.subtitle,
      forceNew: true,
    });
  });
});
