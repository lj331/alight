import type {
  LauncherModule,
  ModuleContext,
  ResultRowModel,
  RunPresetEntry,
  ScriptRunResult,
} from "../../core/types";
import {
  RUN_DEFAULT_MODE_OPTIONS,
  RUN_SHELL_LABEL,
  RUN_SHELL_OPTIONS,
} from "../sharedSettings";

export const RUN_HISTORY_STORAGE_KEY = "kite:run-history";
const LEGACY_RUN_HISTORY_STORAGE_KEY = "lumen:run-history";
const MAX_RUN_HISTORY = 20;

export type RunShell = "powershell" | "cmd" | "wt";
export type RunMode = "output" | "terminal" | "admin";

export interface RunHistoryEntry {
  command: string;
  shell: RunShell;
  lastUsedAt: number;
}

function parseRunHistoryRaw(raw: string): RunHistoryEntry[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];
  const out: RunHistoryEntry[] = [];
  for (const item of parsed) {
    if (typeof item === "string" && item.trim()) {
      out.push({
        command: item.trim(),
        shell: "powershell",
        lastUsedAt: 0,
      });
    } else if (typeof item === "object" && item !== null) {
      const rec = item as Record<string, unknown>;
      if (typeof rec.command === "string" && rec.command.trim()) {
        const shell =
          rec.shell === "cmd" || rec.shell === "wt"
            ? rec.shell
            : "powershell";
        out.push({
          command: rec.command.trim(),
          shell,
          lastUsedAt: typeof rec.lastUsedAt === "number" ? rec.lastUsedAt : 0,
        });
      }
    }
  }
  return out.slice(0, MAX_RUN_HISTORY);
}

export function loadRunHistory(): RunHistoryEntry[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(RUN_HISTORY_STORAGE_KEY);
    if (raw) {
      const parsed = parseRunHistoryRaw(raw);
      if (parsed.length > 0) return parsed;
    }
    const legacyRaw = localStorage.getItem(LEGACY_RUN_HISTORY_STORAGE_KEY);
    if (!legacyRaw) return [];
    const migrated = parseRunHistoryRaw(legacyRaw);
    if (migrated.length > 0) {
      localStorage.setItem(RUN_HISTORY_STORAGE_KEY, JSON.stringify(migrated));
    }
    return migrated;
  } catch {
    return [];
  }
}

export function recordRunHistory(command: string, shell: RunShell): void {
  const clean = command.trim();
  if (!clean) return;
  try {
    if (typeof localStorage === "undefined") return;
    const prev = loadRunHistory();
    const filtered = prev.filter(
      (item) => item.command.toLowerCase() !== clean.toLowerCase()
    );
    const next: RunHistoryEntry[] = [
      { command: clean, shell, lastUsedAt: Date.now() },
      ...filtered,
    ].slice(0, MAX_RUN_HISTORY);
    localStorage.setItem(RUN_HISTORY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

function getConfiguredPresets(ctx: ModuleContext): RunPresetEntry[] {
  const raw = ctx.getConfig<unknown>("presets", []);
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is RunPresetEntry =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as RunPresetEntry).id === "string" &&
      typeof (item as RunPresetEntry).title === "string" &&
      typeof (item as RunPresetEntry).command === "string"
  );
}

async function executeShellCommand(
  command: string,
  shell: RunShell,
  mode: RunMode,
  title: string,
  ctx: ModuleContext
): Promise<void> {
  const clean = command.trim();
  if (!clean) return;
  recordRunHistory(clean, shell);

  if (mode === "output") {
    const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    ctx.openSubView({
      view: "script-output",
      title,
      payload: {
        title,
        runId,
        streaming: true,
        stdout: "",
        stderr: "",
        ok: true,
        command: clean,
        shell,
      },
    });
    return;
  }

  await ctx.hideLauncher();
  try {
    await ctx.invokeNative<ScriptRunResult>("run_shell_command", {
      command: clean,
      shell,
      mode,
    });
    if (mode === "admin") {
      ctx.showToast(`已请求管理员权限运行：${clean}`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.log("error", `命令执行失败：${msg}`);
    ctx.showToast(`命令执行失败：${msg}`, true);
  }
}

function buildPresetRow(
  preset: RunPresetEntry,
  score: number,
  aliasPrefix: string,
  hotkey: string,
  ctx: ModuleContext
): ResultRowModel {
  const shell: RunShell =
    preset.shell === "cmd" || preset.shell === "wt"
      ? preset.shell
      : "powershell";
  const mode: RunMode =
    preset.mode === "terminal" || preset.mode === "admin"
      ? preset.mode
      : "output";

  return {
    id: `run:preset:${preset.id}`,
    moduleId: "mod-run",
    commandId: preset.id,
    title: preset.title,
    subtitle: `${RUN_SHELL_LABEL[shell]} · ${preset.command}`,
    score,
    icon: "cmd-run",
    tagText: "命令预设",
    hotkey: hotkey || undefined,
    primaryActionLabel: mode === "output" ? "内嵌输出" : "独立终端",
    shiftActionLabel: "独立终端",
    adminActionLabel: "管理员运行",
    onPrimaryAction: () =>
      executeShellCommand(preset.command, shell, mode, preset.title, ctx),
    onShiftAction: () =>
      executeShellCommand(preset.command, shell, "terminal", preset.title, ctx),
    onAdminAction: () =>
      executeShellCommand(preset.command, shell, "admin", preset.title, ctx),
    onTabComplete: aliasPrefix
      ? () => {
          ctx.prefillQuery(`${aliasPrefix} ${preset.command}`);
        }
      : undefined,
  };
}

export const runModule: LauncherModule = {
  manifest: {
    id: "mod-run",
    name: "命令行",
    description: "快速运行系统命令，支持常用预设、历史记录与管理员权限执行",
    group: "builtin",
    icon: "mod-run",
    accent: "#38bdf8",
    defaultEnabled: true,
    commands: [
      {
        id: "mod-run.open",
        title: "打开命令行",
        subtitle: "输入点号前缀（.）直接运行系统命令",
        icon: "cmd-run",
        defaultEnabled: true,
        defaultAlias: ".",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
      {
        id: "mod-run.history",
        title: "查看命令历史",
        subtitle: "浏览并快速复用最近执行的命令",
        icon: "cmd-history",
        defaultEnabled: true,
        defaultAlias: "",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
    ],
    settingsSchema: [
      {
        key: "defaultShell",
        label: "默认运行环境",
        description: "直接输入命令执行时默认使用的终端",
        type: "select",
        defaultValue: "powershell",
        options: RUN_SHELL_OPTIONS,
      },
      {
        key: "defaultMode",
        label: "默认执行模式",
        description: "直接按 Enter 时的默认执行方式",
        type: "select",
        defaultValue: "output",
        options: RUN_DEFAULT_MODE_OPTIONS,
      },
    ],
  },

  queryItemsSync(query, ctx) {
    const openEnabled = ctx.isCommandEnabled("mod-run.open");
    const effectiveAlias = openEnabled
      ? ctx.getCommandAlias("mod-run.open", ".").trim()
      : "";

    const defaultShellRaw = ctx.getConfig<string>("defaultShell", "powershell");
    const defaultShell: RunShell =
      defaultShellRaw === "cmd" || defaultShellRaw === "wt"
        ? defaultShellRaw
        : "powershell";
    const defaultModeRaw = ctx.getConfig<string>("defaultMode", "output");
    const defaultMode: RunMode =
      defaultModeRaw === "terminal" ? "terminal" : "output";

    const presets = getConfiguredPresets(ctx);
    const trimmedStart = query.trimStart();
    const trimmed = query.trim();
    if (!trimmed) return [];

    // Strict decimal safety: NEVER intercept ".5", ".25", "0.5", etc.
    const isRunPrefix =
      openEnabled &&
      Boolean(effectiveAlias) &&
      !/^\.\d/.test(trimmed) &&
      (trimmed === effectiveAlias ||
        trimmedStart.startsWith(`${effectiveAlias} `));

    if (isRunPrefix) {
      const trailingCmd =
        trimmed === effectiveAlias
          ? ""
          : trimmedStart.slice(effectiveAlias.length + 1).trim();

      const rows: ResultRowModel[] = [];

      if (trailingCmd) {
        rows.push({
          id: `run:exec:${trailingCmd}`,
          moduleId: "mod-run",
          commandId: "mod-run.open",
          title: `运行命令：${trailingCmd}`,
          subtitle: `${RUN_SHELL_LABEL[defaultShell]} · ${
            defaultMode === "output" ? "内嵌输出" : "独立终端"
          }`,
          score: 1250,
          icon: "mod-run",
          tagText: "命令行",
          primaryActionLabel:
            defaultMode === "output" ? "内嵌输出" : "独立终端",
          shiftActionLabel: "独立终端",
          adminActionLabel: "管理员运行",
          onPrimaryAction: () =>
            executeShellCommand(
              trailingCmd,
              defaultShell,
              defaultMode,
              trailingCmd,
              ctx
            ),
          onShiftAction: () =>
            executeShellCommand(
              trailingCmd,
              defaultShell,
              "terminal",
              trailingCmd,
              ctx
            ),
          onAdminAction: () =>
            executeShellCommand(
              trailingCmd,
              defaultShell,
              "admin",
              trailingCmd,
              ctx
            ),
        });
      }

      const filterLower = trailingCmd.toLowerCase();

      presets.forEach((preset, idx) => {
        if (!ctx.isCommandEnabled(preset.id)) return;
        if (
          filterLower &&
          !preset.title.toLowerCase().includes(filterLower) &&
          !preset.command.toLowerCase().includes(filterLower)
        ) {
          return;
        }
        const hotkey = ctx.getHotkey(preset.id);
        rows.push(
          buildPresetRow(
            preset,
            1150 - idx,
            effectiveAlias,
            hotkey,
            ctx
          )
        );
      });

      const history = loadRunHistory();
      history.forEach((h, idx) => {
        if (
          filterLower &&
          !h.command.toLowerCase().includes(filterLower)
        ) {
          return;
        }
        if (
          trailingCmd &&
          h.command.toLowerCase() === trailingCmd.toLowerCase()
        ) {
          return;
        }
        rows.push({
          id: `run:history:${h.command}:${idx}`,
          moduleId: "mod-run",
          commandId: "mod-run.history",
          title: h.command,
          subtitle: `最近运行 · ${RUN_SHELL_LABEL[h.shell]}`,
          score: 1050 - idx,
          icon: "cmd-history",
          tagText: "命令历史",
          primaryActionLabel:
            defaultMode === "output" ? "内嵌输出" : "独立终端",
          shiftActionLabel: "独立终端",
          adminActionLabel: "管理员运行",
          onPrimaryAction: () =>
            executeShellCommand(
              h.command,
              h.shell,
              defaultMode,
              h.command,
              ctx
            ),
          onShiftAction: () =>
            executeShellCommand(
              h.command,
              h.shell,
              "terminal",
              h.command,
              ctx
            ),
          onAdminAction: () =>
            executeShellCommand(
              h.command,
              h.shell,
              "admin",
              h.command,
              ctx
            ),
          onTabComplete: effectiveAlias
            ? () => {
                ctx.prefillQuery(`${effectiveAlias} ${h.command}`);
              }
            : undefined,
        });
      });

      if (rows.length === 0) {
        rows.push({
          id: "run:hint:empty",
          moduleId: "mod-run",
          commandId: "mod-run.open",
          title: `命令行 · 输入要执行的命令`,
          subtitle: `例如「${effectiveAlias} ipconfig」或「${effectiveAlias} ping 1.1.1.1」`,
          score: 1100,
          icon: "mod-run",
          tagText: "命令行",
          primaryActionLabel: "补全前缀",
          onPrimaryAction: () => {
            ctx.prefillQuery(`${effectiveAlias} `);
          },
        });
      }

      return rows;
    }

    // Direct keyword / preset alias search from main search bar
    const qLower = trimmed.toLowerCase();
    const matchedRows: ResultRowModel[] = [];

    for (const preset of presets) {
      if (!ctx.isCommandEnabled(preset.id)) continue;
      const presetAlias = ctx.getCommandAlias(preset.id, "").trim();
      const aliasLower = presetAlias.toLowerCase();
      const titleLower = preset.title.toLowerCase();
      const cmdLower = preset.command.toLowerCase();

      let score = 0;
      if (aliasLower && aliasLower === qLower) {
        score = 1150;
      } else if (aliasLower && aliasLower.startsWith(qLower)) {
        score = 920;
      } else if (titleLower.includes(qLower)) {
        score = titleLower.startsWith(qLower) ? 860 : 720;
      } else if (cmdLower.includes(qLower)) {
        score = 620;
      }

      if (score === 0) continue;
      const hotkey = ctx.getHotkey(preset.id);
      matchedRows.push(
        buildPresetRow(preset, score, effectiveAlias, hotkey, ctx)
      );
    }

    return matchedRows;
  },

  async executeCommand(commandId, arg, ctx) {
    const alias = ctx.getCommandAlias("mod-run.open", ".").trim() || ".";
    if (commandId === "mod-run.open") {
      await ctx.showLauncher();
      ctx.prefillQuery(arg.trim() ? `${alias} ${arg.trim()}` : `${alias} `);
      return;
    }
    if (commandId === "mod-run.history") {
      await ctx.showLauncher();
      ctx.prefillQuery(`${alias} `);
      return;
    }

    const presets = getConfiguredPresets(ctx);
    const preset = presets.find((p) => p.id === commandId);
    if (preset) {
      const shell: RunShell =
        preset.shell === "cmd" || preset.shell === "wt"
          ? preset.shell
          : "powershell";
      const mode: RunMode =
        preset.mode === "terminal" || preset.mode === "admin"
          ? preset.mode
          : "output";
      await executeShellCommand(
        preset.command,
        shell,
        mode,
        preset.title,
        ctx
      );
    }
  },
};
