import { evaluateExpression } from "../../core/calculator";
import type { AppSettings, LauncherModule, ModuleContext } from "../../core/types";
import type { CalcHistoryItem } from "../../types/command";

export const CALC_HISTORY_STORAGE_KEY = "kite:calc-history";
const LEGACY_CALC_HISTORY_STORAGE_KEY = "win-launcher:calc-history";

function nowTimeLabel(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes()
  ).padStart(2, "0")}`;
}

function recordCalcHistory(
  ctx: ModuleContext,
  expression: string,
  rawValue: string,
  displayValue: string
): void {
  const persistHistory = ctx.getConfig<boolean>("persistHistory", true);
  const maxHistory = clampMaxHistory(ctx.getConfig<number>("maxHistory", 30));
  const item: CalcHistoryItem = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    expression,
    rawValue,
    displayValue,
    time: nowTimeLabel(),
  };
  const current = ctx.getCalcHistory();
  const deduped = current.filter(
    (h) => !(h.expression === item.expression && h.rawValue === item.rawValue)
  );
  const next = [item, ...deduped].slice(0, maxHistory);
  ctx.setCalcHistory(next);
  if (persistHistory) {
    saveCalcHistory(next, ctx.settings);
  }
}

function parseCalcHistoryRaw(raw: string, maxHistory: number): CalcHistoryItem[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];
  const valid = parsed.filter(
    (item): item is CalcHistoryItem =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as CalcHistoryItem).id === "string" &&
      typeof (item as CalcHistoryItem).expression === "string" &&
      typeof (item as CalcHistoryItem).rawValue === "string" &&
      typeof (item as CalcHistoryItem).displayValue === "string"
  );
  return valid.slice(0, maxHistory);
}

function clampMaxHistory(raw: unknown): number {
  return Math.max(5, Math.min(100, Number(raw ?? 30) || 30));
}

export function loadCalcHistory(settings?: AppSettings): CalcHistoryItem[] {
  const modCfg = settings?.modules["mod-calculator"]?.config;
  if (modCfg && modCfg.persistHistory === false) {
    return [];
  }
  const maxHistory = clampMaxHistory(modCfg?.maxHistory);

  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(CALC_HISTORY_STORAGE_KEY);
    if (raw) {
      const parsed = parseCalcHistoryRaw(raw, maxHistory);
      if (parsed.length > 0) return parsed;
    }
    const legacyRaw = localStorage.getItem(LEGACY_CALC_HISTORY_STORAGE_KEY);
    if (!legacyRaw) return [];
    const migrated = parseCalcHistoryRaw(legacyRaw, maxHistory);
    if (migrated.length > 0) {
      localStorage.setItem(CALC_HISTORY_STORAGE_KEY, JSON.stringify(migrated));
    }
    return migrated;
  } catch {
    return [];
  }
}

export function saveCalcHistory(
  items: CalcHistoryItem[],
  settings?: AppSettings
): CalcHistoryItem[] {
  const modCfg = settings?.modules["mod-calculator"]?.config;
  const maxHistory = clampMaxHistory(modCfg?.maxHistory);
  const sliced = items.slice(0, maxHistory);

  if (modCfg && modCfg.persistHistory === false) {
    return sliced;
  }

  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(CALC_HISTORY_STORAGE_KEY, JSON.stringify(sliced));
    }
  } catch {
    // ignore storage quota errors
  }
  return sliced;
}

export function clearCalcHistory(): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(CALC_HISTORY_STORAGE_KEY);
      localStorage.removeItem(LEGACY_CALC_HISTORY_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

export const calculatorModule: LauncherModule = {
  manifest: {
    id: "mod-calculator",
    name: "计算器",
    description: "随打随算的即时计算器，支持百分比、常用数学函数与历史记录",
    group: "builtin",
    icon: "mod-calculator",
    accent: "#a78bfa",
    defaultEnabled: true,
    commands: [
      {
        id: "mod-calculator.copy",
        title: "复制计算结果",
        subtitle: "复制当前算式结果并隐藏主窗口",
        icon: "cmd-copy",
        defaultEnabled: true,
        hotkeyScope: "window",
        defaultHotkey: "Enter",
      },
      {
        id: "mod-calculator.backfill",
        title: "回填结果继续计算",
        subtitle: "将结果填回输入框继续下一步运算",
        icon: "cmd-backfill",
        defaultEnabled: true,
        hotkeyScope: "window",
        defaultHotkey: "Shift+Enter",
      },
    ],
    settingsSchema: [
      {
        key: "precision",
        label: "小数保留位数",
        description: "显示结果时最多保留的小数位数",
        type: "slider",
        defaultValue: 6,
        min: 0,
        max: 12,
        step: 1,
        unit: "位",
      },
      {
        key: "thousandsSeparator",
        label: "启用千分位分隔符",
        type: "toggle",
        defaultValue: true,
      },
      {
        key: "persistHistory",
        label: "保存计算历史记录",
        type: "toggle",
        defaultValue: true,
      },
      {
        key: "maxHistory",
        label: "历史记录保留上限",
        type: "number",
        defaultValue: 30,
        min: 5,
        max: 100,
        step: 5,
        unit: "条",
      },
    ],
  },

  evaluateHeroSync(query, ctx) {
    const precision = ctx.getConfig<number>("precision", 6);
    const thousandsSeparator = ctx.getConfig<boolean>(
      "thousandsSeparator",
      true
    );
    const res = evaluateExpression(query, { precision, thousandsSeparator });
    if (!res) return null;

    const currentHistory = ctx.getCalcHistory();
    const drawer = {
      title: `历史计算记录（最近 ${currentHistory.length} 条）`,
      emptyText: "暂无历史计算记录，复制算式结果后会自动保存在这里",
      supportsAutoExpand: true,
      canClear: currentHistory.length > 0,
      items: currentHistory.map((item) => ({
        id: item.id,
        label: item.expression
          .replace(/\s*\*\s*/g, " × ")
          .replace(/\s*\/\s*/g, " ÷ ")
          .replace(/\s{2,}/g, " ")
          .trim(),
        value: `= ${item.displayValue}`,
        meta: item.time,
        onSelect: () => {
          ctx.prefillQuery(item.expression);
        },
        onSecondarySelect: async () => {
          await ctx.copyAndHide(item.rawValue, `已复制结果：${item.displayValue}`);
        },
      })),
    };

    if (res.status === "incomplete") {
      return {
        moduleId: "mod-calculator",
        kind: "calculator",
        status: "incomplete",
        badgeText: "计算器",
        shortBadge: "计算",
        expression: res.expression,
        primaryText: res.message,
        drawer,
      };
    }

    if (res.status === "error") {
      return {
        moduleId: "mod-calculator",
        kind: "calculator",
        status: "error",
        badgeText: "计算器",
        shortBadge: "计算",
        expression: res.expression,
        primaryText: res.message,
        drawer,
      };
    }

    return {
      moduleId: "mod-calculator",
      kind: "calculator",
      status: "ok",
      badgeText: "计算器",
      shortBadge: "计算",
      expression: res.expression,
      primaryText: res.displayValue,
      rawValue: res.rawValue,
      secondaryText: `${res.expression} =`,
      primaryActionLabel: "复制结果",
      secondaryActionLabel: "回填继续算",
      drawer,
      onPrimaryAction: async () => {
        if (!ctx.isCommandEnabled("mod-calculator.copy")) {
          ctx.showToast("复制计算结果命令已停用", true);
          return;
        }
        recordCalcHistory(ctx, res.expression, res.rawValue, res.displayValue);
        await ctx.copyAndHide(res.rawValue, `已复制结果：${res.displayValue}`);
      },
      onSecondaryAction: () => {
        if (!ctx.isCommandEnabled("mod-calculator.backfill")) {
          ctx.showToast("回填计算命令已停用", true);
          return;
        }
        ctx.prefillQuery(res.rawValue);
      },
    };
  },

  async executeCommand(commandId, arg, ctx) {
    if (commandId === "mod-calculator.copy") {
      if (arg) {
        const evaluated = evaluateExpression(arg, {
          precision: ctx.getConfig<number>("precision", 6),
          thousandsSeparator: ctx.getConfig<boolean>(
            "thousandsSeparator",
            true
          ),
        });
        const expression =
          evaluated?.status === "ok" ? evaluated.expression : arg;
        const rawValue = evaluated?.status === "ok" ? evaluated.rawValue : arg;
        const displayValue =
          evaluated?.status === "ok" ? evaluated.displayValue : arg;
        recordCalcHistory(ctx, expression, rawValue, displayValue);
        await ctx.copyAndHide(rawValue, `已复制结果：${displayValue}`);
      }
      return;
    }
    if (commandId === "mod-calculator.backfill") {
      if (arg) {
        ctx.prefillQuery(arg);
      }
    }
  },
};
