import { describe, expect, it, vi } from "vitest";
import {
  buildEmptyDashboardApps,
  sortAndTagPinnedAppRows,
} from "../../modules/app-launcher";
import {
  APP_VERSION,
  CHANGELOG_CATEGORY_META,
  CHANGELOG_ENTRIES,
  PROJECT_GITHUB_URL,
} from "../changelog";
import { evaluateExpression } from "../calculator";
import { buildAppIndex, searchIndexedApps } from "../search";
import { buildFallbackWebSearch, parseWebPrefix } from "../webSearch";
import {
  hasModifier,
  isReservedWindowsHotkey,
  normalizeAccelerator,
  normalizeKeyToken,
} from "../keyboard";
import { ModuleRegistry } from "../registry";
import { hasAsyncBridgeMatch, runSyncPipeline } from "../pipeline";
import { DEFAULT_SETTINGS, getCommandStatus } from "../settingsStore";
import type { AppSettings, ModuleRuntime } from "../types";
import { ALL_MODULES } from "../../modules";
import {
  DEFAULT_COLLOQUIAL_CONNECTORS,
  evaluateQuickTool,
  getEffectiveConnectors,
  QUICK_TOOLS_GUIDE_GROUPS,
} from "../../modules/quick-tools";
import { resolveEffectiveTheme } from "../theme";
import {
  formatCompactPath,
  looksLikeFileOrUrl,
} from "../../components/settings/settingsUtils";
import { arkeBridgeModule } from "../../modules/bridges/arke";
import {
  extractDocHits,
  parseTodoQuickInput,
  tools3000BridgeModule,
} from "../../modules/bridges/tools3000";
import {
  DEFAULT_INPUT_METHOD_LABEL,
  DEFAULT_INPUT_METHOD_OPTIONS,
  FILE_SEARCH_ENGINE_FIELD,
  normalizeDefaultInputMethod,
} from "../../modules/sharedSettings";
import {
  computeBackupIntervalHours,
  formatRecoveryKey48,
  formatVaultCountdown,
  formatVaultUsedSize,
  isAsciiAbsolutePath,
  normalizeVhdxPath,
  privateVaultModule,
} from "../../modules/private-vault";
import { parseQuickRuleInput } from "../../modules/clash-rules";
import {
  argusBridgeModule,
  clearArgusProcCache,
} from "../../modules/bridges/argus";
import type { AppEntry } from "../../types/command";

describe("calculator (zero-dependency recursive-descent parser)", () => {
  it("C-01: evaluates 1280*0.85+32 accurately", () => {
    const res = evaluateExpression("1280*0.85+32");
    expect(res).not.toBeNull();
    expect(res?.status).toBe("ok");
    if (res?.status === "ok") {
      expect(res.rawValue).toBe("1120");
      expect(res.displayValue).toBe("1,120.00");
    }
  });

  it("C-03: evaluates 1280*0.85 to 1088", () => {
    const res = evaluateExpression("1280*0.85");
    expect(res?.status).toBe("ok");
    if (res?.status === "ok") {
      expect(res.rawValue).toBe("1088");
    }
  });

  it("C-04: handles incomplete and divide-by-zero gracefully", () => {
    expect(evaluateExpression("1280*")?.status).toBe("incomplete");
    expect(evaluateExpression("1/0")?.status).toBe("error");
  });

  it("ignores non-math search queries", () => {
    expect(evaluateExpression("wx")).toBeNull();
    expect(evaluateExpression("g 1+1")).toBeNull();
    expect(evaluateExpression("记事本")).toBeNull();
  });

  it("supports percentage literals and preserves modulo", () => {
    const pct = evaluateExpression("1280*85%");
    expect(pct?.status).toBe("ok");
    if (pct?.status === "ok") {
      expect(pct.rawValue).toBe("1088");
    }

    const mod = evaluateExpression("10 % 3");
    expect(mod?.status).toBe("ok");
    if (mod?.status === "ok") {
      expect(mod.rawValue).toBe("1");
    }
  });

  it("handles unary minus, right-assoc power, implicit multiplication, and math functions", () => {
    const negPow = evaluateExpression("-2^2");
    expect(negPow?.status === "ok" ? negPow.rawValue : null).toBe("-4");

    const powNeg = evaluateExpression("2^-3");
    expect(powNeg?.status === "ok" ? powNeg.rawValue : null).toBe("0.125");

    const rightAssoc = evaluateExpression("2^3^2");
    expect(rightAssoc?.status === "ok" ? rightAssoc.rawValue : null).toBe("512");

    const impParen = evaluateExpression("2(3+4)");
    expect(impParen?.status === "ok" ? impParen.rawValue : null).toBe("14");

    const impPi = evaluateExpression("2pi");
    expect(impPi?.status === "ok" ? Number(impPi.rawValue) : 0).toBeCloseTo(2 * Math.PI, 6);

    const sq = evaluateExpression("sqrt(144)");
    expect(sq?.status === "ok" ? sq.rawValue : null).toBe("12");

    const rd = evaluateExpression("round(3.14159, 2)");
    expect(rd?.status === "ok" ? rd.rawValue : null).toBe("3.14");

    const lg = evaluateExpression("log(8, 2)");
    expect(lg?.status === "ok" ? lg.rawValue : null).toBe("3");

    const mn = evaluateExpression("min(9, 2, 7)");
    expect(mn?.status === "ok" ? mn.rawValue : null).toBe("2");

    const mx = evaluateExpression("max(9, 2, 7)");
    expect(mx?.status === "ok" ? mx.rawValue : null).toBe("9");

    const pw = evaluateExpression("pow(2, 10)");
    expect(pw?.status === "ok" ? pw.rawValue : null).toBe("1024");

    expect(evaluateExpression("2++*3")?.status).toBe("error");
    expect(evaluateExpression("(2+3))")?.status).toBe("error");
  });
});

describe("pinyin search index", () => {
  const sampleApps: AppEntry[] = [
    { id: "1", name: "微信 (WeChat)", path: "C:\\wx.lnk", source: "user", iconDataUrl: null },
    { id: "2", name: "记事本", path: "C:\\np.lnk", source: "common", iconDataUrl: null },
    { id: "3", name: "Google Chrome", path: "C:\\gc.lnk", source: "common", iconDataUrl: null },
    { id: "4", name: "Visual Studio Code", path: "C:\\vsc.lnk", source: "common", iconDataUrl: null },
  ];
  const index = buildAppIndex(sampleApps);

  it("A-01: matches 微信 by first letters wx with highlight", () => {
    const hits = searchIndexedApps(index, "wx");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].app.name).toBe("微信 (WeChat)");
    expect(hits[0].highlights).toEqual([{ start: 0, end: 2 }]);
  });

  it("A-02: matches 微信 by full pinyin weixin", () => {
    const hits = searchIndexedApps(index, "weixin");
    expect(hits[0].app.name).toBe("微信 (WeChat)");
  });

  it("A-03: matches Chinese app name 记事本", () => {
    const hits = searchIndexedApps(index, "记事");
    expect(hits[0].app.name).toBe("记事本");
    expect(hits[0].highlights).toEqual([{ start: 0, end: 2 }]);
  });

  it("matches English word initials gc and vsc with accurate highlights", () => {
    const gc = searchIndexedApps(index, "gc");
    expect(gc[0].app.name).toBe("Google Chrome");
    expect(gc[0].highlights).toEqual([
      { start: 0, end: 1 },
      { start: 7, end: 8 },
    ]);

    const vsc = searchIndexedApps(index, "vsc");
    expect(vsc[0].app.name).toBe("Visual Studio Code");
    expect(vsc[0].highlights).toEqual([
      { start: 0, end: 1 },
      { start: 7, end: 8 },
      { start: 14, end: 15 },
    ]);
  });
});

describe("web search prefix routing", () => {
  it("W-01: routes g tauri v2 to Google", () => {
    const m = parseWebPrefix("g tauri v2");
    expect(m?.engine.prefix).toBe("g");
    expect(m?.url).toBe("https://www.google.com/search?q=tauri%20v2");
  });

  it("W-02: routes b rust to Bilibili", () => {
    const m = parseWebPrefix("b rust");
    expect(m?.engine.prefix).toBe("b");
    expect(m?.url).toBe("https://search.bilibili.com/all?keyword=rust");
  });

  it("W-03: routes gh win-launcher to GitHub", () => {
    const m = parseWebPrefix("gh win-launcher");
    expect(m?.engine.prefix).toBe("gh");
    expect(m?.url).toBe("https://github.com/search?q=win-launcher");
  });

  it("W-04: detects bare prefix for Tab completion", () => {
    const m = parseWebPrefix("g");
    expect(m?.isBarePrefix).toBe(true);
  });

  it("W-05: builds fallback Google search URL", () => {
    const fb = buildFallbackWebSearch("zzzznotfound");
    expect(fb.url).toBe("https://www.google.com/search?q=zzzznotfound");
  });
});

describe("hotkey helpers", () => {
  it("normalizes and detects reserved keys", () => {
    expect(normalizeAccelerator("shift+alt+space")).toBe("Alt+Shift+Space");
    expect(isReservedWindowsHotkey("Alt+Tab")).toBe(true);
    expect(isReservedWindowsHotkey("Win+L")).toBe(true);
    expect(isReservedWindowsHotkey("Alt+Q")).toBe(false);
    expect(hasModifier("Q")).toBe(false);
    expect(hasModifier("Ctrl+Shift")).toBe(false);
    expect(hasModifier("Alt+Q")).toBe(true);
  });

  it("maps punctuation e.code and rejects invalid keys", () => {
    expect(normalizeKeyToken(";", "Semicolon")).toBe(";");
    expect(normalizeKeyToken("/", "Slash")).toBe("/");
    expect(normalizeKeyToken("Dead")).toBeNull();
    expect(normalizeKeyToken("Unidentified")).toBeNull();
  });
});

function createTestRuntime(overrides?: Partial<ModuleRuntime>): ModuleRuntime {
  return {
    invokeNative: vi.fn().mockResolvedValue(undefined),
    copyAndHide: vi.fn(),
    prefillQuery: vi.fn(),
    showLauncher: vi.fn(),
    hideLauncher: vi.fn(),
    openSubView: vi.fn(),
    requestConfirm: vi.fn().mockResolvedValue(true),
    showToast: vi.fn(),
    log: vi.fn(),
    getApps: () => [],
    getCalcHistory: () => [],
    setCalcHistory: vi.fn(),
    getScripts: () => [],
    ...overrides,
  };
}

function cloneDefaultSettings(): AppSettings {
  return JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as AppSettings;
}

describe("quick-tools evaluator", () => {
  it("converts currency 100usd to cny with offline reference label", () => {
    const res = evaluateQuickTool("100usd to cny");
    expect(res).not.toBeNull();
    expect(res?.kind).toBe("currency");
    expect(res?.badgeText).toBe("离线参考汇率");
    expect(res?.rawValue).toBe("725.00");
    expect(res?.primaryText).toContain("CNY");
  });

  it("converts CSS units 16px to rem respecting basePx", () => {
    const res = evaluateQuickTool("16px to rem");
    expect(res?.kind).toBe("unit");
    expect(res?.primaryText).toBe("1 rem");

    const custom = evaluateQuickTool("32px to rem", { basePx: 8 });
    expect(custom?.primaryText).toBe("4 rem");
  });

  it("converts Unix timestamps and supports now", () => {
    const ts = evaluateQuickTool("1700000000");
    expect(ts?.kind).toBe("timestamp");
    expect(ts?.primaryText).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

    const now = evaluateQuickTool("now");
    expect(now?.kind).toBe("timestamp");
    expect(now?.rawValue).toMatch(/^\d{10}$/);
  });

  it("converts #38bdf8 color to hex (default), rgb, and hsl", () => {
    const hexDefault = evaluateQuickTool("#38bdf8");
    expect(hexDefault?.kind).toBe("color");
    expect(hexDefault?.primaryText).toBe("rgb(56, 189, 248)");
    expect(hexDefault?.rawValue).toBe("#38bdf8");
    expect(hexDefault?.secondaryText).toContain("hsl(");

    const rgb = evaluateQuickTool("#38bdf8", { copyColorFormat: "rgb" });
    expect(rgb?.rawValue).toBe("rgb(56, 189, 248)");

    const hsl = evaluateQuickTool("#38bdf8", { copyColorFormat: "hsl" });
    expect(hsl?.rawValue).toMatch(/^hsl\(/);
  });

  it("converts radix 0xff and 0b1010", () => {
    const hex = evaluateQuickTool("0xff");
    expect(hex?.kind).toBe("radix");
    expect(hex?.primaryText).toBe("255");
    expect(hex?.secondaryText).toContain("0b11111111");

    const bin = evaluateQuickTool("0b1010");
    expect(bin?.kind).toBe("radix");
    expect(bin?.primaryText).toBe("10");
    expect(bin?.secondaryText).toContain("0xA");
  });

  it("explicitly skips pure math expressions like 1280 * 0.85", () => {
    expect(evaluateQuickTool("1280 * 0.85")).toBeNull();
    expect(evaluateQuickTool("1280*0.85+32")).toBeNull();
  });
});

describe("ModuleRegistry & command status", () => {
  it("registers all 16 modules and 44 commands", () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    expect(registry.getModules()).toHaveLength(16);
    const totalCmds = registry
      .getModules()
      .reduce((acc, m) => acc + m.manifest.commands.length, 0);
    expect(totalCmds).toBe(44);
  });

  it("pauses child commands when parent module is disabled", () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const settings = cloneDefaultSettings();

    expect(registry.isModuleEnabled(settings, "mod-web-search")).toBe(true);
    expect(
      registry.isCommandEnabled(settings, "mod-web-search", "mod-web-search.google")
    ).toBe(true);
    expect(registry.getEffectiveAlias(settings, "mod-web-search.google")).toBe("g");
    expect(registry.getEffectiveHotkey(settings, "mod-web-search.google")).toBe(
      "Alt+G"
    );
    expect(
      getCommandStatus(settings, "mod-web-search", "mod-web-search.google", [])
    ).toBe("bound");

    // Disable parent module -> child commands pause without erasing stored hotkey
    settings.modules["mod-web-search"].enabled = false;
    expect(registry.isModuleEnabled(settings, "mod-web-search")).toBe(false);
    expect(
      registry.isCommandEnabled(settings, "mod-web-search", "mod-web-search.google")
    ).toBe(false);
    expect(registry.getEffectiveAlias(settings, "mod-web-search.google")).toBe("");
    expect(registry.getEffectiveHotkey(settings, "mod-web-search.google")).toBe("");
    expect(
      getCommandStatus(settings, "mod-web-search", "mod-web-search.google", [])
    ).toBe("paused-mod");
  });
});

describe("runSyncPipeline zero-debounce ordering", () => {
  it("evaluates calculator before quick-tools and routes fallback when disabled", () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const runtime = createTestRuntime();

    const settings = cloneDefaultSettings();
    const calcRes = runSyncPipeline("1280 * 0.85", registry, settings, runtime);
    expect(calcRes.hero?.moduleId).toBe("mod-calculator");
    expect(calcRes.hero?.rawValue).toBe("1088");
    expect(calcRes.fallback).toBeNull();

    const quickRes = runSyncPipeline("100usd to cny", registry, settings, runtime);
    expect(quickRes.hero?.moduleId).toBe("mod-quick-tools");
    expect(quickRes.hero?.rawValue).toBe("725.00");

    // Disable calculator -> 1280 * 0.85 produces no hero and falls back to web search
    settings.modules["mod-calculator"].enabled = false;
    const fallbackRes = runSyncPipeline(
      "1280 * 0.85",
      registry,
      settings,
      runtime
    );
    expect(fallbackRes.hero).toBeNull();
    expect(fallbackRes.items).toHaveLength(0);
    expect(fallbackRes.fallback?.moduleId).toBe("mod-web-search");
  });

  it("triggers hasAsyncBridgeMatch only for matching bridge commands", () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const runtime = createTestRuntime();
    const settings = cloneDefaultSettings();
    settings.modules["bridge-arke"].enabled = true;
    settings.modules["bridge-tools3000"].enabled = true;
    settings.modules["bridge-argus"].enabled = true;

    expect(hasAsyncBridgeMatch("wx", registry, settings, runtime)).toBe(false);
    expect(hasAsyncBridgeMatch("1280 * 0.85", registry, settings, runtime)).toBe(
      false
    );
    expect(hasAsyncBridgeMatch("f", registry, settings, runtime)).toBe(false);
    expect(hasAsyncBridgeMatch("f 合同", registry, settings, runtime)).toBe(true);
    expect(hasAsyncBridgeMatch("sys", registry, settings, runtime)).toBe(true);
  });
});

describe("Kite v2.1: natural Chinese quick-tools & live FX", () => {
  it("parses colloquial Chinese currencies and leading symbols", () => {
    const c1 = evaluateQuickTool("100美元换人民币");
    expect(c1?.kind).toBe("currency");
    expect(c1?.rawValue).toBe("725.00");
    expect(c1?.badgeText).toBe("离线参考汇率");

    const c2 = evaluateQuickTool("500块是多少日元");
    expect(c2?.kind).toBe("currency");
    expect(c2?.primaryText).toContain("JPY");

    const c3 = evaluateQuickTool("$100");
    expect(c3?.kind).toBe("currency");
    expect(c3?.rawValue).toBe("725.00");
  });

  it("uses live FX rates when provided and enabled, falling back when disabled", () => {
    const fx = {
      base: "USD",
      rates: { USD: 1, CNY: 7.12, JPY: 150 },
      source: "open.er-api",
      updatedAt: 1700000000000,
    };
    const live = evaluateQuickTool(
      "100美元换人民币",
      { enableLiveFx: true },
      fx
    );
    expect(live?.rawValue).toBe("712.00");
    expect(live?.badgeText).toContain("实时汇率 · open.er-api");

    const offline = evaluateQuickTool(
      "100美元换人民币",
      { enableLiveFx: false },
      fx
    );
    expect(offline?.rawValue).toBe("725.00");
    expect(offline?.badgeText).toBe("离线参考汇率");
  });

  it("parses Chinese length, mass, temperature, storage, and timestamp expressions", () => {
    const mass = evaluateQuickTool("10斤等于多少公斤");
    expect(mass?.kind).toBe("unit");
    expect(mass?.rawValue).toBe("5");

    const len = evaluateQuickTool("180厘米转英尺");
    expect(len?.kind).toBe("unit");
    expect(Number(len?.rawValue)).toBeCloseTo(5.9055, 3);

    const temp = evaluateQuickTool("37度转华氏");
    expect(temp?.kind).toBe("unit");
    expect(temp?.rawValue).toBe("98.6");

    // Guard: 100g to kg stays mass, while 100g to mb becomes 1024-base storage
    const grams = evaluateQuickTool("100g to kg");
    expect(grams?.badgeText).toBe("重量换算");
    expect(grams?.rawValue).toBe("0.1");

    const storage = evaluateQuickTool("100g to mb");
    expect(storage?.badgeText).toBe("存储换算");
    expect(storage?.rawValue).toBe("102400");

    const ts = evaluateQuickTool("现在时间戳");
    expect(ts?.kind).toBe("timestamp");
    expect(ts?.rawValue).toMatch(/^\d{10}$/);
  });

  it("returns interactive quick-tools examples for 汇率 / hl", () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const runtime = createTestRuntime();
    const settings = cloneDefaultSettings();

    const res = runSyncPipeline("汇率", registry, settings, runtime);
    expect(res.items.length).toBeGreaterThanOrEqual(6);
    expect(res.items[0].moduleId).toBe("mod-quick-tools");
  });
});

describe("Kite v2.1: mod-run decimal safety & command routing", () => {
  it("never intercepts decimal numbers like .5, .25, or 0.5", () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const runtime = createTestRuntime();
    const settings = cloneDefaultSettings();

    for (const q of [".5", ".25", "0.5"]) {
      const res = runSyncPipeline(q, registry, settings, runtime);
      expect(res.items.some((r) => r.moduleId === "mod-run")).toBe(false);
    }
  });

  it("captures bare . and . <command> in Run mode and supports preset alias", () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const invokeNative = vi.fn().mockResolvedValue({
      ok: true,
      exitCode: 0,
      stdout: "Windows IP Configuration",
      stderr: "",
    });
    const openSubView = vi.fn();
    const runtime = createTestRuntime({ invokeNative, openSubView });
    const settings = cloneDefaultSettings();

    const bare = runSyncPipeline(".", registry, settings, runtime);
    expect(bare.items.some((r) => r.moduleId === "mod-run")).toBe(true);

    const cmd = runSyncPipeline(". ipconfig", registry, settings, runtime);
    const execRow = cmd.items.find((r) => r.id === "run:exec:ipconfig");
    expect(execRow).toBeDefined();
    expect(execRow?.adminActionLabel).toBe("管理员运行");

    const preset = runSyncPipeline("dns", registry, settings, runtime);
    expect(preset.items[0]?.id).toBe("run:preset:mod-run.preset_flushdns");
  });
});

describe("Kite v2.1: app-launcher MRU & runtime action hook", () => {
  it("orders recently launched apps newest-first on empty query and respects empty shortcuts", () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const sampleApps: AppEntry[] = [
      { id: "1", name: "微信 (WeChat)", path: "C:\\Apps\\WeChat.lnk", source: "user", iconDataUrl: null },
      { id: "2", name: "记事本", path: "C:\\Apps\\Notepad.lnk", source: "common", iconDataUrl: null },
      { id: "3", name: "Google Chrome", path: "C:\\Apps\\Chrome.lnk", source: "common", iconDataUrl: null },
    ];
    const indexed = buildAppIndex(sampleApps);
    const now = Date.now();
    const runtime = createTestRuntime({
      getApps: () => indexed,
      getAppUsage: () => ({
        "c:\\apps\\chrome.lnk": { lastUsedAt: now - 120_000, count: 5 },
        "c:\\apps\\notepad.lnk": { lastUsedAt: now - 5_000, count: 2 },
      }),
    });
    const settings = cloneDefaultSettings();
    settings.modules["mod-app-launcher"].config.shortcuts = [];

    const emptyRes = runSyncPipeline("", registry, settings, runtime);
    expect(emptyRes.items[0].title).toBe("记事本");
    expect(emptyRes.items[0].tagText).toBe("刚刚");
    expect(emptyRes.items[1].title).toBe("Google Chrome");
    expect(emptyRes.items[2].title).toBe("微信 (WeChat)");

    // With shortcuts explicitly [], typing wx does NOT inject hardcoded WeChat command row
    const wxRes = runSyncPipeline("wx", registry, settings, runtime);
    expect(wxRes.items[0].commandId).toBeUndefined();
  });

  it("notifies onActionExecuted when hideLauncher or copyAndHide is called", async () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const onActionExecuted = vi.fn();
    const runtime = createTestRuntime({ onActionExecuted });
    const settings = cloneDefaultSettings();
    const ctx = registry.buildContext(settings, "mod-calculator", runtime);

    await ctx.copyAndHide("42");
    await ctx.hideLauncher();
    expect(onActionExecuted).toHaveBeenCalledTimes(2);
    expect(onActionExecuted).toHaveBeenNthCalledWith(1, "mod-calculator");
  });
});

describe("Kite v2.1: bridges Arke error handling & Argus 5s cache", () => {
  it("returns actionable index-off row when Arke reports computer index is off", async () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const invokeNative = vi.fn().mockResolvedValue({
      ok: false,
      error: { code: "unavailable", message: "the computer index is off" },
    });
    const runtime = createTestRuntime({
      invokeNative,
      getBridgeIcon: (id) => (id === "bridge-arke" ? "data:image/png;base64,ARKE" : undefined),
    });
    const settings = cloneDefaultSettings();
    settings.modules["bridge-arke"].enabled = true;
    settings.modules["bridge-tools3000"].enabled = true;
    settings.modules["bridge-tools3000"].config.fileSearchEngine = "arke";
    const ctx = registry.buildContext(settings, "bridge-arke", runtime);

    const rows = await arkeBridgeModule.queryItemsAsync!(
      "f 合同",
      new AbortController().signal,
      ctx
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe("arke:error:index-off");
    expect(rows[0].iconDataUrl).toBe("data:image/png;base64,ARKE");
    await rows[0].onPrimaryAction();
    expect(invokeNative).toHaveBeenCalledWith("open_arke_ui", undefined);
  });

  it("caches Argus process list for 5s and invalidates via clearArgusProcCache()", async () => {
    clearArgusProcCache();
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const invokeNative = vi.fn().mockResolvedValue({
      processes: [
        { name: "Code.exe", pid: 1001, cpuPercent: 2.5, memoryMb: 420 },
        { name: "explorer.exe", pid: 2002, cpuPercent: 0.4, memoryMb: 90 },
      ],
    });
    const runtime = createTestRuntime({
      invokeNative,
      getBridgeIcon: () => "data:image/png;base64,ARGUS",
    });
    const settings = cloneDefaultSettings();
    settings.modules["bridge-argus"].enabled = true;
    const ctx = registry.buildContext(settings, "bridge-argus", runtime);

    // Cold cache -> async allowed
    expect(argusBridgeModule.canRunAsync!("proc", ctx)).toBe(true);
    const first = await argusBridgeModule.queryItemsAsync!(
      "proc",
      new AbortController().signal,
      ctx
    );
    expect(first).toHaveLength(2);
    expect(first[0].iconDataUrl).toBe("data:image/png;base64,ARGUS");
    expect(invokeNative).toHaveBeenCalledWith("argus_mcp_call", {
      toolName: "list_processes",
      arguments: { limit: 30, sortBy: "cpu" },
    });

    // Warm cache -> sync filtering at 0ms, canRunAsync false
    expect(argusBridgeModule.canRunAsync!("proc code", ctx)).toBe(false);
    const syncFiltered = argusBridgeModule.queryItemsSync!("proc code", ctx);
    expect(syncFiltered).toHaveLength(1);
    expect(syncFiltered[0].title).toContain("Code.exe");

    // Invalidate -> cold again
    clearArgusProcCache();
    expect(argusBridgeModule.canRunAsync!("proc code", ctx)).toBe(true);
  });

  it("Bug #8: returns actionable index-off row when Arke invokeNative rejects with index-off error", async () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const invokeNative = vi
      .fn()
      .mockRejectedValue(new Error("stderr: the computer index is off"));
    const runtime = createTestRuntime({ invokeNative });
    const settings = cloneDefaultSettings();
    settings.modules["bridge-arke"].enabled = true;
    settings.modules["bridge-tools3000"].enabled = true;
    settings.modules["bridge-tools3000"].config.fileSearchEngine = "arke";
    const ctx = registry.buildContext(settings, "bridge-arke", runtime);

    const rows = await arkeBridgeModule.queryItemsAsync!(
      "f 合同",
      new AbortController().signal,
      ctx
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe("arke:error:index-off");
  });
});

describe("Kite v2.1 review bug fixes", () => {
  it("Bug #1: disabling Google stops g prefix and g fallback even with seeded config.engines entry", () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const runtime = createTestRuntime();
    const settings = cloneDefaultSettings();
    settings.commands["mod-web-search.google"].enabled = false;
    settings.modules["mod-web-search"].config.engines = [
      {
        prefix: "g",
        label: "Google",
        url: "https://www.google.com/search?q={query}",
      },
    ];

    const res = runSyncPipeline("g tauri", registry, settings, runtime);
    expect(res.items.some((r) => r.moduleId === "mod-web-search")).toBe(false);
    expect(res.fallback?.id ?? "").not.toMatch(/^web-fallback:g:/);
  });

  it("Bug #6: clearing mod-run.open alias to empty disables '.' prefix and preset onTabComplete", () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const runtime = createTestRuntime();
    const settings = cloneDefaultSettings();
    settings.commands["mod-run.open"].alias = "";

    expect(
      runSyncPipeline(". ipconfig", registry, settings, runtime).items.some(
        (r) => r.moduleId === "mod-run"
      )
    ).toBe(false);
    expect(
      runSyncPipeline(".", registry, settings, runtime).items.some(
        (r) => r.moduleId === "mod-run"
      )
    ).toBe(false);

    const preset = runSyncPipeline("dns", registry, settings, runtime);
    expect(preset.items[0]?.id).toBe("run:preset:mod-run.preset_flushdns");
    expect(preset.items[0]?.onTabComplete).toBeUndefined();
  });

  it("Bug #10c: normalizes lowercase defaultTargetCurrency before validating currency code", () => {
    const res = evaluateQuickTool("100eur", { defaultTargetCurrency: "usd" });
    expect(res?.kind).toBe("currency");
    expect(res?.primaryText).toContain("USD");

    const trimmed = evaluateQuickTool("100cny", {
      defaultTargetCurrency: " usd ",
    });
    expect(trimmed?.kind).toBe("currency");
    expect(trimmed?.primaryText).toContain("USD");
  });
});

describe("Kite v2.2: design rules v2.0, OutputDrawer & deletable web engines", () => {
  it("resolves dynamic command IDs to parent module in ModuleRegistry", () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    expect(
      registry.findModuleByCommand("mod-app-launcher.app_bandizip")?.manifest.id
    ).toBe("mod-app-launcher");
    expect(
      registry.findModuleByCommand("mod-web-search.custom_zhihu")?.manifest.id
    ).toBe("mod-web-search");
    expect(
      registry.findModuleByCommand("mod-run.preset_custom1")?.manifest.id
    ).toBe("mod-run");
  });

  it("produces shortBadge and drawer items for all quick-tools categories", () => {
    const fx = evaluateQuickTool("100usd");
    expect(fx?.shortBadge).toBe("离线汇率");
    expect(fx?.drawerItems?.length).toBeGreaterThanOrEqual(5);

    const mass = evaluateQuickTool("55磅是多少公斤");
    expect(mass?.shortBadge).toBe("重量换算");
    expect(mass?.drawerItems?.length).toBeGreaterThanOrEqual(4);

    const ts = evaluateQuickTool("1700000000");
    expect(ts?.shortBadge).toBe("时间戳");
    expect(ts?.drawerItems?.length).toBeGreaterThanOrEqual(4);

    const color = evaluateQuickTool("#38bdf8");
    expect(color?.shortBadge).toBe("色值转换");
    expect(color?.drawerItems?.length).toBe(4);
    expect(color?.drawerItems?.[0].swatchColor).toBe("#38bdf8");

    const radix = evaluateQuickTool("0xff");
    expect(radix?.shortBadge).toBe("进制转换");
    expect(radix?.drawerItems?.length).toBe(4);
  });

  it("stops matching deleted built-in web search engine and falls back cleanly", () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const runtime = createTestRuntime();
    const settings = cloneDefaultSettings();
    settings.modules["mod-web-search"].config.engines = [
      {
        id: "mod-web-search.bilibili",
        prefix: "b",
        label: "哔哩哔哩搜索",
        url: "https://search.bilibili.com/all?keyword={query}",
        color: "#fb7299",
        badgeText: "B",
        enabled: true,
      },
    ];
    delete settings.commands["mod-web-search.google"];

    const res = runSyncPipeline("g tauri", registry, settings, runtime);
    expect(res.items.some((r) => r.moduleId === "mod-web-search")).toBe(false);
    expect(res.fallback?.id).toMatch(/^web-fallback:b:/);
  });
});

describe("Tools3000 Wave 1 upgrades", () => {
  it("parses snippets[] array from tools3000-cli content --json", () => {
    const hits = extractDocHits({
      results: [
        {
          name: "方案.md",
          path: "D:\\Docs\\方案.md",
          snippets: [
            { lineNumber: 12, lineContent: "这是简介正文" },
            { lineNumber: 40, lineContent: "第二处简介" },
          ],
        },
      ],
    });
    expect(hits.length).toBe(1);
    expect(hits[0].hitCount).toBe(2);
    expect(hits[0].snippet).toContain("L12: 这是简介正文");
    expect(hits[0].snippet).toContain("D:\\Docs");
  });

  it("parses todo inline important (!) and @due markers", () => {
    expect(parseTodoQuickInput("写周报 ! @tomorrow")).toEqual({
      title: "写周报",
      important: true,
      due: "tomorrow",
    });
    expect(parseTodoQuickInput("复核报价 @2026-12-30")).toEqual({
      title: "复核报价",
      important: false,
      due: "2026-12-30",
    });
    expect(parseTodoQuickInput("买牛奶")).toEqual({
      title: "买牛奶",
      important: false,
      due: undefined,
    });
  });

  it("arbitrates shared f alias between Tools3000 and Arke by fileSearchEngine", () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const runtime = createTestRuntime();
    const s1 = cloneDefaultSettings();
    s1.modules["bridge-arke"].enabled = true;
    s1.modules["bridge-tools3000"].enabled = true;
    s1.modules["bridge-tools3000"].config.fileSearchEngine = "tools3000";
    const r1 = runSyncPipeline("f", registry, s1, runtime);
    expect(r1.items.some((x) => x.id === "tools3000:search:hint")).toBe(true);
    expect(r1.items.some((x) => x.id === "arke:hint:search")).toBe(false);

    const s2 = cloneDefaultSettings();
    s2.modules["bridge-arke"].enabled = true;
    s2.modules["bridge-tools3000"].enabled = true;
    s2.modules["bridge-tools3000"].config.fileSearchEngine = "arke";
    const r2 = runSyncPipeline("f", registry, s2, runtime);
    expect(r2.items.some((x) => x.id === "tools3000:search:hint")).toBe(false);
    expect(r2.items.some((x) => x.id === "arke:hint:search")).toBe(true);

    // Distinct aliases allow both engines simultaneously
    const s3 = cloneDefaultSettings();
    s3.modules["bridge-arke"].enabled = true;
    s3.modules["bridge-tools3000"].enabled = true;
    s3.commands["bridge-arke.search"].alias = "af";
    const r3 = runSyncPipeline("af", registry, s3, runtime);
    expect(r3.items.some((x) => x.id === "arke:hint:search")).toBe(true);
  });
});

describe("private-vault helpers & quick routing", () => {
  it("formats 48-digit recovery keys and rejects invalid inputs", () => {
    const raw48 = "123456".repeat(8);
    expect(formatRecoveryKey48(raw48)).toBe(
      "123456-123456-123456-123456-123456-123456-123456-123456"
    );
    expect(formatRecoveryKey48("123456-123456-123456-123456-123456-123456-123456-123456")).toBe(
      "123456-123456-123456-123456-123456-123456-123456-123456"
    );
    expect(formatRecoveryKey48("12345")).toBeNull();
  });

  it("normalizes vhdx path and checks ASCII absolute paths", () => {
    expect(normalizeVhdxPath("F:\\Vault\\Private")).toBe("F:\\Vault\\Private.vhdx");
    expect(normalizeVhdxPath("F:\\Vault\\Private.VHDX")).toBe("F:\\Vault\\Private.VHDX");
    expect(isAsciiAbsolutePath("F:\\Vault\\Private.vhdx")).toBe(true);
    expect(isAsciiAbsolutePath("F:\\私密\\Private.vhdx")).toBe(false);
    expect(isAsciiAbsolutePath("relative\\Private.vhdx")).toBe(false);
  });

  it("computes backup interval hours for days and hours", () => {
    expect(computeBackupIntervalHours("days", 7)).toBe(168);
    expect(computeBackupIntervalHours("hours", 12)).toBe(12);
    expect(computeBackupIntervalHours("hours", 0)).toBe(1);
  });

  it("routes pv, unlock, pvlock and pv subcommands", () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const runtime = createTestRuntime();
    const settings = cloneDefaultSettings();

    const pvRes = runSyncPipeline("pv", registry, settings, runtime);
    expect(pvRes.items.some((x) => x.id === "mod-private-vault.entry.open")).toBe(true);
    expect(pvRes.items.some((x) => x.id === "mod-private-vault.entry.lock")).toBe(true);

    const unlockRes = runSyncPipeline("unlock", registry, settings, runtime);
    expect(unlockRes.items[0]?.id).toBe("mod-private-vault.unlock.direct");

    const lockRes = runSyncPipeline("pvlock", registry, settings, runtime);
    expect(lockRes.items[0]?.id).toBe("mod-private-vault.lock.direct");

    const diagRes = runSyncPipeline("pv diagnose", registry, settings, runtime);
    expect(diagRes.items.some((x) => x.id === "mod-private-vault.entry.diagnose")).toBe(true);
  });
});

describe("clash-rules helpers & quick routing", () => {
  it("normalizes URLs, IPs, CIDRs, and process names", () => {
    expect(parseQuickRuleInput("https://Claude.ai/chat")).toEqual({
      ruleType: "DOMAIN-SUFFIX",
      target: "claude.ai",
      explicitProxy: undefined,
    });
    expect(parseQuickRuleInput("1.1.1.1 DIRECT")).toEqual({
      ruleType: "IP-CIDR",
      target: "1.1.1.1/32",
      explicitProxy: "DIRECT",
    });
    expect(parseQuickRuleInput("Cursor.exe LJ-美国")).toEqual({
      ruleType: "PROCESS-NAME",
      target: "Cursor.exe",
      explicitProxy: "LJ-美国",
    });
    expect(parseQuickRuleInput("C:\\Tools\\App.exe")).toEqual({
      ruleType: "PROCESS-PATH",
      target: "C:\\Tools\\App.exe",
      explicitProxy: undefined,
    });
  });

  it("routes rule and clash commands cleanly", () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const runtime = createTestRuntime();
    const settings = cloneDefaultSettings();

    const manage = runSyncPipeline("clash", registry, settings, runtime);
    expect(manage.items[0]?.id).toBe("mod-clash-rules.manage.open");

    const quick = runSyncPipeline("rule https://openai.com", registry, settings, runtime);
    expect(quick.items.length).toBeGreaterThanOrEqual(3);
    expect(quick.items[0]?.title).toContain("openai.com");

    const direct = runSyncPipeline("rule openai.com LJ-美国", registry, settings, runtime);
    expect(direct.items[0]?.id).toBe("mod-clash-rules.direct.openai.com.LJ-美国");

    const invalid = runSyncPipeline("rule bad,target", registry, settings, runtime);
    expect(invalid.items.every((x) => !x.id.startsWith("mod-clash-rules.direct."))).toBe(true);
    expect(invalid.items[0]?.subtitle).toContain("不能包含逗号");
  });

  it("keeps settingsStore mod-private-vault self-contained without vaultRoot", () => {
    const s = cloneDefaultSettings();
    expect("vaultRoot" in s.modules["mod-private-vault"].config).toBe(false);
    expect(s.modules["mod-clash-rules"].config.defaultProxy).toBe("DIRECT");
  });

  it("keeps settingsStore mod-run default presets aligned with Rust backend", () => {
    const s = cloneDefaultSettings();
    const presets = (s.modules["mod-run"].config.presets ?? []) as Array<{
      id: string;
      title: string;
      shell: string;
    }>;
    const flush = presets.find((p) => p.id === "mod-run.preset_flushdns");
    const ports = presets.find((p) => p.id === "mod-run.preset_ports");
    expect(flush?.shell).toBe("cmd");
    expect(ports?.title).toBe("查看本机监听端口");
  });

  it("defaults idle memory strategy to standby (3 min) and fixes radix drawer title", () => {
    const s = cloneDefaultSettings();
    expect(s.core.general.idleMemoryMode).toBe("standby");
    expect(s.core.general.idleDestroyMinutes).toBe(3);

    const radix = evaluateQuickTool("0xff");
    expect(radix?.drawerTitle).toBe("常用进制对照");
  });

  it("notifies onActionExecuted when buildContext.openSubView is invoked", () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const onActionExecuted = vi.fn();
    const runtime: ModuleRuntime = {
      ...createTestRuntime(),
      onActionExecuted,
    };
    const settings = cloneDefaultSettings();
    const ctx = registry.buildContext(settings, "mod-clash-rules", runtime);
    ctx.openSubView({ view: "clash-rules", title: "Clash 规则管理" });
    expect(onActionExecuted).toHaveBeenCalledTimes(1);
    expect(onActionExecuted).toHaveBeenCalledWith("mod-clash-rules");
    expect(runtime.openSubView).toHaveBeenCalledTimes(1);
  });

  it("formats private vault used size and countdown clearly", () => {
    expect(formatVaultUsedSize(null)).toBe("—");
    expect(formatVaultUsedSize(-10)).toBe("—");
    expect(formatVaultUsedSize(512)).toBe("512 MB");
    expect(formatVaultUsedSize(73412)).toBe("71.7 GB");

    expect(formatVaultCountdown(null, 0, false, true, 15)).toBe(
      "解锁后 15 分钟自动锁定"
    );
    expect(formatVaultCountdown(null, 0, false, false, 15)).toBe("已关闭");
    expect(formatVaultCountdown(null, 0, true, false, 15)).toBe(
      "已关闭（需手动锁定）"
    );

    const base = new Date(2026, 11, 24, 10, 0, 0).getTime();
    const pad = (n: number) => String(n).padStart(2, "0");
    const clock = (ms: number) => {
      const d = new Date(ms);
      return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };

    const in2h15m = base + (2 * 3600 + 15 * 60) * 1000;
    expect(
      formatVaultCountdown(new Date(in2h15m).toISOString(), base, true, true, 180)
    ).toBe(`剩余 2 小时 15 分（${clock(in2h15m)} 锁定）`);

    const in4m20s = base + (4 * 60 + 20) * 1000;
    expect(
      formatVaultCountdown(new Date(in4m20s).toISOString(), base, true, true, 15)
    ).toBe(`剩余 4 分 20 秒（${clock(in4m20s)} 锁定）`);

    const in35s = base + 35 * 1000;
    expect(
      formatVaultCountdown(new Date(in35s).toISOString(), base, true, true, 15)
    ).toBe("剩余 35 秒（即将锁定）");

    const expired = base - 5000;
    expect(
      formatVaultCountdown(new Date(expired).toISOString(), base, true, true, 15)
    ).toBe(`已到自动锁定时间（${clock(expired)}）`);

    const failed = new Date(2026, 11, 24, 10, 41, 52).toISOString();
    expect(
      formatVaultCountdown(
        new Date(expired).toISOString(),
        base,
        true,
        true,
        15,
        failed,
        "后台索引服务正在读取私密盘"
      )
    ).toBe("上次自动锁定未成功（10:41，可能被占用）");
    expect(
      formatVaultCountdown(
        new Date(expired).toISOString(),
        base,
        true,
        true,
        15,
        "not-a-date",
        "被占用"
      )
    ).toBe("上次自动锁定未成功（可能被占用）");
  });

  it("shares identical file search engine & binaryPath definitions across bridge modules", () => {
    const t3kEngine = tools3000BridgeModule.manifest.settingsSchema.find(
      (f) => f.key === "fileSearchEngine"
    );
    expect(t3kEngine).toBe(FILE_SEARCH_ENGINE_FIELD);

    const bridges = [arkeBridgeModule, tools3000BridgeModule, argusBridgeModule];
    const placeholders = bridges.map(
      (m) => m.manifest.settingsSchema.find((f) => f.key === "binaryPath")?.placeholder
    );
    expect(placeholders).toEqual([
      "留空自动查找，或填入完整路径",
      "留空自动查找，或填入完整路径",
      "留空自动查找，或填入完整路径",
    ]);
  });

  it("handles comprehensive colloquial quick-tools, volume↔mass, area, speed, and editable connectors", () => {
    expect(evaluateQuickTool("100美元")?.primaryText).toContain("CNY");
    expect(evaluateQuickTool("100美元多少钱")?.primaryText).toContain("CNY");
    expect(evaluateQuickTool("一美元值多少钱")?.rawValue).toBe("7.25");

    expect(evaluateQuickTool("100公斤换多少克")?.primaryText).toBe("100000 g");
    expect(evaluateQuickTool("2.5磅")?.primaryText).toBe("1.134 kg");
    expect(evaluateQuickTool("35毫升可以换多少克")?.primaryText).toBe("35 g");
    expect(evaluateQuickTool("35毫升可以换多少克？")?.drawerItems?.length).toBe(4);
    expect(evaluateQuickTool("500ml是多少斤")?.primaryText).toBe("1 斤");
    expect(evaluateQuickTool("1.5升转毫升")?.primaryText).toBe("1500 mL");
    expect(evaluateQuickTool("180cm")?.primaryText).toBe("70.8661 in");
    expect(evaluateQuickTool("2.5GB")?.primaryText).toBe("2560 MB");

    expect(evaluateQuickTool("一磅是多少克")?.primaryText).toBe("453.5924 g");
    expect(evaluateQuickTool("半斤等于多少克")?.primaryText).toBe("250 g");
    expect(evaluateQuickTool("10坪是多少平米")?.primaryText).toBe("33.0579 m²");
    expect(evaluateQuickTool("100平方公里换算成公顷")?.primaryText).toBe("10000 公顷");
    expect(evaluateQuickTool("120km/h转mph")?.primaryText).toBe("74.5645 mph");

    // Editable colloquial connectors
    expect(getEffectiveConnectors(undefined).length).toBe(
      DEFAULT_COLLOQUIAL_CONNECTORS.length
    );
    expect(evaluateQuickTool("100美元折算成人民币")).toBeNull();
    expect(
      evaluateQuickTool("100美元折算成人民币", { connectors: ["折算成"] })
        ?.rawValue
    ).toBe("725.00");
    // Explicit empty connectors keeps structural delimiters working without resurrecting defaults
    expect(getEffectiveConnectors({ connectors: [] })).toEqual([]);
    expect(evaluateQuickTool("100公斤换多少克", { connectors: [] })).toBeNull();
    expect(evaluateQuickTool("100kg to g", { connectors: [] })?.primaryText).toBe(
      "100000 g"
    );

    // Negative guards: never hijack app searches or everyday Chinese phrases
    for (const q of ["3d", "5g", "2b", "一下", "十分", "10分", "3年"]) {
      expect(evaluateQuickTool(q)).toBeNull();
    }
  });

  it("compacts file paths/URLs and resolves effective light/dark theme", () => {
    expect(
      looksLikeFileOrUrl(
        "C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Bandizip\\Bandizip.lnk"
      )
    ).toBe(true);
    expect(looksLikeFileOrUrl("https://github.com/search?q=alight")).toBe(true);
    expect(looksLikeFileOrUrl("输入关键词搜索")).toBe(false);

    const compact = formatCompactPath(
      "C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Bandizip\\Bandizip.lnk"
    );
    expect(compact).toBe("C:\\…\\Bandizip\\Bandizip.lnk");
    expect(formatCompactPath("C:\\foo.exe")).toBe("C:\\foo.exe");
    expect(formatCompactPath("https://www.google.com/search?q=a")).toBe(
      "google.com/search?q=a"
    );

    expect(resolveEffectiveTheme("dark", false)).toBe("dark");
    expect(resolveEffectiveTheme("light", true)).toBe("light");
    expect(resolveEffectiveTheme("system", true)).toBe("dark");
    expect(resolveEffectiveTheme("system", false)).toBe("light");
  });

  it("supports bidirectional color & radix parsing, guide keyword hints, and updated vault lock copy", () => {
    const rgb = evaluateQuickTool("rgb(56, 189, 248)");
    expect(rgb?.kind).toBe("color");
    expect(rgb?.primaryText).toBe("#38bdf8");
    expect(rgb?.rawValue).toBe("#38bdf8");
    expect(rgb?.secondaryText).toBe("hsl(198, 93%, 60%)");
    expect(rgb?.drawerItems?.length).toBe(4);

    const rgba = evaluateQuickTool("rgba(56, 189, 248, 0.5)");
    expect(rgba?.kind).toBe("color");
    expect(rgba?.primaryText).toBe("#38bdf8");
    expect(rgba?.secondaryText).toContain("rgba(56, 189, 248, 0.5)");
    expect(rgba?.drawerItems?.find((d) => d.id === "color:rgba")?.value).toBe(
      "rgba(56, 189, 248, 0.5)"
    );

    const hsl = evaluateQuickTool("hsl(198, 93%, 60%)");
    expect(hsl?.kind).toBe("color");
    expect(hsl?.primaryText).toMatch(/^#[0-9a-f]{6}$/);
    expect(hsl?.secondaryText).toMatch(/^rgb\(/);

    const oct = evaluateQuickTool("0o755");
    expect(oct?.kind).toBe("radix");
    expect(oct?.primaryText).toBe("493");
    expect(oct?.secondaryText).toBe("0x1ED");

    const decHexZh = evaluateQuickTool("255 转16进制");
    expect(decHexZh?.kind).toBe("radix");
    expect(decHexZh?.primaryText).toBe("0xFF");

    const decBinZh = evaluateQuickTool("255 转二进制");
    expect(decBinZh?.kind).toBe("radix");
    expect(decBinZh?.primaryText).toBe("0b11111111");

    const decOctZh = evaluateQuickTool("255 转八进制");
    expect(decOctZh?.kind).toBe("radix");
    expect(decOctZh?.primaryText).toBe("0o377");

    expect(evaluateQuickTool("255 to hex")?.primaryText).toBe("0xFF");
    expect(evaluateQuickTool("255 to bin")?.primaryText).toBe("0b11111111");
    expect(evaluateQuickTool("255 to oct")?.primaryText).toBe("0o377");
    expect(evaluateQuickTool("255")).toBeNull();

    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const settings = cloneDefaultSettings();
    const hexApps = buildAppIndex([
      {
        id: "hex-editor",
        name: "Hex Editor",
        path: "C:\\Apps\\HexEditor.lnk",
        source: "common",
        iconDataUrl: null,
      },
    ]);
    const runtime = createTestRuntime({ getApps: () => hexApps });

    expect(runSyncPipeline("单位", registry, settings, runtime).items.length).toBeGreaterThanOrEqual(6);
    expect(runSyncPipeline("色值", registry, settings, runtime).items.length).toBeGreaterThanOrEqual(4);
    expect(runSyncPipeline("进制", registry, settings, runtime).items.length).toBeGreaterThanOrEqual(5);
    expect(runSyncPipeline("换算", registry, settings, runtime).items.length).toBeGreaterThanOrEqual(8);
    expect(runSyncPipeline("汇率", registry, settings, runtime).items.length).toBeGreaterThanOrEqual(6);

    const hexSearch = runSyncPipeline("hex", registry, settings, runtime);
    expect(hexSearch.items[0]?.title).toBe("Hex Editor");

    const forceField = privateVaultModule.manifest.settingsSchema.find(
      (f) => f.key === "autoLockForceOnIdle"
    );
    expect(forceField?.label).toBe("锁定时允许安全断开后台索引占用");
    expect(forceField?.label).not.toContain("自动锁定时");
    expect(forceField?.description).not.toContain("到达自动锁定时间");
  });
});

describe("versioning & changelog", () => {
  it("updates APP_VERSION to 0.2.4 with categorized plain-Chinese changelog entries", () => {
    expect(APP_VERSION).toBe("0.2.4");
    expect(PROJECT_GITHUB_URL).toBe("https://github.com/lj331/alight");
    expect(CHANGELOG_ENTRIES.length).toBeGreaterThanOrEqual(10);
    expect(CHANGELOG_ENTRIES[0].version).toBe("0.2.4");

    const forbiddenJargon =
      /\b(Tauri|Cloak|BOM|WMI|UAC|IPC|settings\.json|vault\.json)\b|版本规则|双层仓库|二次构建/i;
    for (const entry of CHANGELOG_ENTRIES) {
      expect(entry.date.trim().length).toBeGreaterThan(0);
      expect(entry.title.trim().length).toBeGreaterThan(0);
      expect(entry.groups.length).toBeGreaterThan(0);
      expect(entry.title).not.toMatch(forbiddenJargon);
      for (const group of entry.groups) {
        expect(CHANGELOG_CATEGORY_META[group.category]).toBeDefined();
        expect(group.items.length).toBeGreaterThan(0);
        for (const item of group.items) {
          expect(item.trim().length).toBeGreaterThan(0);
          expect(item).not.toMatch(forbiddenJargon);
        }
      }
    }
  });

  it("supports en, zh, and off options for defaultInputMethod", () => {
    expect(DEFAULT_INPUT_METHOD_OPTIONS.map((o) => o.value)).toEqual([
      "en",
      "zh",
      "off",
    ]);
    expect(DEFAULT_INPUT_METHOD_LABEL).toEqual({
      en: "英文",
      zh: "中文",
      off: "关闭",
    });
    expect(normalizeDefaultInputMethod("en")).toBe("en");
    expect(normalizeDefaultInputMethod("zh")).toBe("zh");
    expect(normalizeDefaultInputMethod("off")).toBe("off");
    expect(normalizeDefaultInputMethod("invalid")).toBe("en");
    expect(normalizeDefaultInputMethod(undefined)).toBe("en");
  });

  it("handles review edge cases for quick-tools radix, color, hl ranking, and guide examples", () => {
    // Do not misparse bare radix category names as decimal-to-hex
    expect(evaluateQuickTool("16进制")).toBeNull();
    expect(evaluateQuickTool("8进制")).toBeNull();
    expect(evaluateQuickTool("2进制")).toBeNull();
    expect(evaluateQuickTool("10进制")).toBeNull();
    expect(evaluateQuickTool("255 转进制")?.primaryText).toBe("0xFF");

    // Color boundaries & rgba alpha preservation
    expect(evaluateQuickTool("rgb(256, 0, 0)")).toBeNull();
    expect(evaluateQuickTool("rgba(0, 0, 0, 1.5)")).toBeNull();
    expect(evaluateQuickTool("rgba(56, 189, 248)")).toBeNull();
    expect(evaluateQuickTool("hsl(360, 100%, 50%)")?.rawValue).toBe("#ff0000");
    expect(evaluateQuickTool("hsl(361, 100%, 50%)")).toBeNull();
    expect(
      evaluateQuickTool("rgba(56, 189, 248, 0.5)", { copyColorFormat: "rgb" })
        ?.rawValue
    ).toBe("rgba(56, 189, 248, 0.5)");

    // Radix boundaries
    expect(evaluateQuickTool("0o888")).toBeNull();
    expect(evaluateQuickTool("0O755")?.primaryText).toBe("493");
    expect(evaluateQuickTool("0xffffffffffffffff")).toBeNull();
    expect(evaluateQuickTool("99999999999999999 转16进制")).toBeNull();
    expect(evaluateQuickTool("-255 转16进制")).toBeNull();

    // Every advertised guide example must parse cleanly
    for (const group of QUICK_TOOLS_GUIDE_GROUPS) {
      for (const example of group.examples) {
        expect(evaluateQuickTool(example)).not.toBeNull();
      }
    }

    // Bare "16进制" triggers radix examples; "hl" stays below matching apps
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const settings = cloneDefaultSettings();
    const hlApps = buildAppIndex([
      {
        id: "hl-tool",
        name: "HL Viewer",
        path: "C:\\Apps\\HLViewer.lnk",
        source: "common",
        iconDataUrl: null,
      },
    ]);
    const runtime = createTestRuntime({ getApps: () => hlApps });

    expect(runSyncPipeline("16进制", registry, settings, runtime).items.length).toBeGreaterThanOrEqual(5);
    expect(runSyncPipeline("hl", registry, settings, runtime).items[0]?.title).toBe("HL Viewer");
  });

  it("covers 0.1.1 regressions: tools3000 space hints, quick-tools precision/units/cn-digits/alpha-hex, calc postfix %, and getCommandStatus defaultHotkey", () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const settings = cloneDefaultSettings();
    settings.modules["bridge-tools3000"].enabled = true;
    const runtime = createTestRuntime();
    const t3kCtx = registry.buildContext(settings, "bridge-tools3000", runtime);
    expect(tools3000BridgeModule.queryItemsSync?.("f ", t3kCtx)[0]?.id).toBe(
      "tools3000:search:hint"
    );
    expect(tools3000BridgeModule.queryItemsSync?.("doc ", t3kCtx)[0]?.id).toBe(
      "tools3000:doc:hint"
    );
    expect(tools3000BridgeModule.queryItemsSync?.("todo ", t3kCtx)[0]?.id).toBe(
      "tools3000:todo:open"
    );

    // 2. Quick-tools: Chinese "米"/"克" must NOT trigger storage conversion
    expect(evaluateQuickTool("100米 转 mb")).toBeNull();
    expect(evaluateQuickTool("100克 转 gb")).toBeNull();
    expect(evaluateQuickTool("100g 转 mb")?.primaryText).toBe("102400 MB");

    // Quick-tools: tiny value adaptive precision
    const krwToUsd = evaluateQuickTool("1 KRW to USD");
    expect(krwToUsd).not.toBeNull();
    expect(krwToUsd?.rawValue).not.toBe("0");
    expect(krwToUsd?.rawValue).not.toBe("0.00");
    expect(Number(krwToUsd?.rawValue)).toBeGreaterThan(0);

    const nmToM = evaluateQuickTool("1nm to m");
    expect(nmToM).not.toBeNull();
    expect(nmToM?.rawValue).not.toBe("0");
    expect(Number(nmToM?.rawValue)).toBeCloseTo(1e-9, 15);

    // Quick-tools: sequential Chinese digits without unit chars
    const seqUsd = evaluateQuickTool("一二三美元");
    expect(seqUsd?.expression).toBe("123 USD → CNY");

    // Quick-tools: rgba alpha preserved in hex mode
    const rgbaHex = evaluateQuickTool("rgba(56, 189, 248, 0.5)", {
      copyColorFormat: "hex",
    });
    expect(rgbaHex?.rawValue).toBe("#38bdf880");

    // 3. Calculator: leading-dot % and parenthesized %, preserving modulo and C-01
    const dotPct = evaluateExpression(".5%");
    expect(dotPct?.status).toBe("ok");
    if (dotPct?.status === "ok") {
      expect(dotPct.rawValue).toBe("0.005");
    }

    const parenPct = evaluateExpression("(1+2)%");
    expect(parenPct?.status).toBe("ok");
    if (parenPct?.status === "ok") {
      expect(parenPct.rawValue).toBe("0.03");
    }

    const modNoSpace = evaluateExpression("10%3");
    expect(modNoSpace?.status).toBe("ok");
    if (modNoSpace?.status === "ok") {
      expect(modNoSpace.rawValue).toBe("1");
    }

    const pctPi = evaluateExpression("100%pi");
    expect(pctPi?.status).toBe("ok");
    if (pctPi?.status === "ok") {
      expect(Number(pctPi.rawValue)).toBeCloseTo(100 % Math.PI, 8);
    }

    const c01 = evaluateExpression("1280*0.85+32");
    expect(c01?.status).toBe("ok");
    if (c01?.status === "ok") {
      expect(c01.displayValue).toBe("1,120.00");
    }

    // 4. getCommandStatus falls back to decl.defaultHotkey when command entry is absent
    const strippedSettings = cloneDefaultSettings();
    delete strippedSettings.commands["mod-web-search.google"];
    expect(
      getCommandStatus(
        strippedSettings,
        "mod-web-search",
        "mod-web-search.google",
        []
      )
    ).toBe("bound");
  });
});

describe("v0.2.0 vertical enhancements: pins, empty dashboard, and clash proxy commands", () => {
  it("prioritizes pinned app rows and tags them clearly", () => {
    const baseRow = (id: string, title: string, path: string, tagText?: string) => ({
      id,
      moduleId: "mod-app-launcher",
      title,
      subtitle: path,
      score: 100,
      icon: "mod-app-launcher",
      tagText,
      primaryActionLabel: "打开",
      onPrimaryAction: () => {},
    });
    const rows = [
      baseRow("app:1", "Alpha", "C:\\Apps\\Alpha.lnk", "刚刚"),
      baseRow("app:2", "Beta", "C:\\Apps\\Beta.lnk", "系统应用"),
      baseRow("app:3", "Gamma", "C:\\Apps\\Gamma.lnk"),
    ];
    const sorted = sortAndTagPinnedAppRows(
      rows,
      ["c:\\apps\\gamma.lnk", "c:\\apps\\beta.lnk"],
      {}
    );
    expect(sorted.map((r) => r.id)).toEqual(["app:2", "app:3", "app:1"]);
    expect(sorted[0].tagText).toContain("置顶");
    expect(sorted[1].tagText).toBe("置顶");
    expect(sorted[2].tagText).toBe("刚刚");
  });

  it("builds empty dashboard apps with pins first then recent usage", () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const settings = cloneDefaultSettings();
    const runtime = createTestRuntime();
    const ctx = registry.buildContext(settings, "mod-app-launcher", runtime);
    const apps = buildAppIndex([
      { id: "a", name: "App A", path: "C:\\Apps\\A.lnk", source: "user", iconDataUrl: null },
      { id: "b", name: "App B", path: "C:\\Apps\\B.lnk", source: "user", iconDataUrl: null },
      { id: "c", name: "App C", path: "C:\\Apps\\C.lnk", source: "user", iconDataUrl: null },
    ]);
    const list = buildEmptyDashboardApps(
      apps,
      { "c:\\apps\\b.lnk": { lastUsedAt: 2000, count: 5 }, "c:\\apps\\a.lnk": { lastUsedAt: 1000, count: 1 } },
      ["c:\\apps\\c.lnk"],
      ctx,
      5
    );
    expect(list.map((x) => x.id)).toEqual(["app:c", "app:b", "app:a"]);
    expect(list[0].tagText).toContain("置顶");
  });

  it("matches clash proxy, sysproxy, and tun quick commands", () => {
    const registry = new ModuleRegistry();
    registry.registerAll(ALL_MODULES);
    const runtime = createTestRuntime();
    const settings = cloneDefaultSettings();

    expect(runSyncPipeline("proxy", registry, settings, runtime).items.some((r) => r.commandId === "mod-clash-rules.toggle")).toBe(true);
    expect(runSyncPipeline("sysproxy", registry, settings, runtime).items.some((r) => r.commandId === "mod-clash-rules.sysproxy")).toBe(true);
    expect(runSyncPipeline("tun", registry, settings, runtime).items.some((r) => r.commandId === "mod-clash-rules.tun")).toBe(true);
  });
});
