import type {
  LauncherModule,
  ModuleContext,
  ResultRowModel,
  ScriptCommandEntry,
  ScriptRunResult,
} from "../../core/types";

async function runScript(
  script: ScriptCommandEntry,
  arg: string,
  ctx: ModuleContext
): Promise<void> {
  if (script.mode === "output") {
    const runId = `script-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    ctx.openSubView({
      view: "script-output",
      title: script.title,
      payload: {
        title: script.title,
        runId,
        streaming: true,
        streamKind: "script",
        scriptPath: script.path,
        scriptArg: arg,
      },
    });
    return;
  }

  await ctx.hideLauncher();
  try {
    const res = await ctx.invokeNative<ScriptRunResult>("run_script_command", {
      path: script.path,
      arg,
      mode: script.mode,
    });
    if (script.mode === "silent") {
      if (res.ok) {
        ctx.showToast(`脚本已执行：${script.title}`);
      } else {
        ctx.showToast(
          `脚本执行失败：${res.stderr || `错误码 ${res.exitCode ?? "未知"}`}`,
          true
        );
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.log("error", `运行脚本失败（${script.title}）：${msg}`);
    ctx.showToast(`运行脚本失败：${msg}`, true);
  }
}

export const scriptCommandsModule: LauncherModule = {
  manifest: {
    id: "mod-script-commands",
    name: "本地脚本",
    description: "自动扫描并一键运行本地 .ps1 / .bat / .cmd / .py 脚本",
    group: "builtin",
    icon: "mod-script-commands",
    accent: "#2dd4bf",
    defaultEnabled: true,
    commands: [],
    settingsSchema: [
      {
        key: "scriptDirs",
        label: "自定义脚本扫描目录",
        description: "除默认脚本目录外，还要扫描哪些文件夹中的本地脚本",
        type: "path-list",
        defaultValue: [],
        placeholder: "输入脚本目录路径，例如 D:\\Scripts",
      },
      {
        key: "rescanScripts",
        label: "重新扫描本地脚本",
        type: "action-button",
        actionId: "rescan_scripts",
      },
    ],
  },

  queryItemsSync(query, ctx) {
    const scripts = ctx.getScripts();
    if (scripts.length === 0) return [];

    const trimmed = query.trim();
    if (!trimmed) return [];

    const lower = trimmed.toLowerCase();
    const spaceIdx = trimmed.indexOf(" ");
    const firstToken =
      spaceIdx >= 0 ? trimmed.slice(0, spaceIdx).toLowerCase() : lower;
    const trailingArg = spaceIdx >= 0 ? trimmed.slice(spaceIdx + 1).trim() : "";

    const rows: ResultRowModel[] = [];

    for (const script of scripts) {
      const aliasLower = (script.alias ?? "").trim().toLowerCase();
      const titleLower = script.title.toLowerCase();
      const descLower = (script.description ?? "").toLowerCase();

      let score = 0;
      let arg = "";

      if (aliasLower && firstToken === aliasLower) {
        score = spaceIdx >= 0 ? 1120 : 1080;
        arg = trailingArg;
      } else if (aliasLower && aliasLower.startsWith(lower)) {
        score = 900;
      } else if (titleLower.includes(lower)) {
        score = titleLower.startsWith(lower) ? 840 : 680;
      } else if (descLower && descLower.includes(lower)) {
        score = 560;
      } else if (lower === "script" || lower === "脚本") {
        score = 500;
      }

      if (score === 0) continue;

      rows.push({
        id: `script:${script.id}`,
        moduleId: "mod-script-commands",
        title: arg ? `${script.title}（参数：${arg}）` : script.title,
        subtitle: script.description
          ? script.ext
            ? `${script.ext.toUpperCase()} · ${script.description}`
            : script.description
          : script.path,
        score,
        icon: "cmd-script",
        tagText: "本地脚本",
        primaryActionLabel: "运行",
        secondaryActionLabel: "打开目录",
        shiftActionLabel: "复制路径",
        onPrimaryAction: () => runScript(script, arg, ctx),
        onSecondaryAction: async () => {
          await ctx.hideLauncher();
          try {
            await ctx.invokeNative("open_in_arke_or_explorer", {
              path: script.path,
              selectFile: true,
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            ctx.log("error", `打开脚本目录失败：${msg}`);
            ctx.showToast(`打开脚本目录失败：${msg}`, true);
          }
        },
        onShiftAction: async () => {
          await ctx.copyAndHide(script.path, "已复制脚本路径");
        },
      });
    }

    return rows;
  },
};
