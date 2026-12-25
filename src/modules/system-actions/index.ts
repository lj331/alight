import type { LauncherModule, ModuleContext } from "../../core/types";

interface SystemActionDef {
  commandId: string;
  actionKey: "lock" | "sleep" | "trash" | "mute" | "logs";
  title: string;
  subtitle: string;
  icon: string;
  defaultAlias: string;
  keywords: string[];
  confirmMessage?: string;
  hideAfterRun: boolean;
  successToast?: string;
}

const SYSTEM_ACTIONS: SystemActionDef[] = [
  {
    commandId: "mod-system-actions.lock",
    actionKey: "lock",
    title: "锁定屏幕",
    subtitle: "立即锁定电脑屏幕",
    icon: "cmd-lock",
    defaultAlias: "lock",
    keywords: ["锁屏", "suoping", "suodingpingmu", "lock"],
    hideAfterRun: true,
  },
  {
    commandId: "mod-system-actions.sleep",
    actionKey: "sleep",
    title: "睡眠 / 休眠",
    subtitle: "使电脑进入睡眠节能状态",
    icon: "cmd-sleep",
    defaultAlias: "sleep",
    keywords: ["睡眠", "休眠", "shuimian", "xiumian", "sleep"],
    confirmMessage: "确定要让电脑进入睡眠状态吗？",
    hideAfterRun: true,
  },
  {
    commandId: "mod-system-actions.trash",
    actionKey: "trash",
    title: "清空回收站",
    subtitle: "永久删除回收站中的全部文件",
    icon: "cmd-trash",
    defaultAlias: "trash",
    keywords: ["回收站", "清空回收站", "huishouzhan", "trash", "recycle"],
    confirmMessage: "确定要清空回收站吗？此操作不可撤销。",
    hideAfterRun: true,
    successToast: "已清空回收站",
  },
  {
    commandId: "mod-system-actions.mute",
    actionKey: "mute",
    title: "切换系统静音",
    subtitle: "静音或恢复系统主音量",
    icon: "cmd-mute",
    defaultAlias: "mute",
    keywords: ["静音", "jingyin", "mute", "yinliang"],
    hideAfterRun: true,
    successToast: "已切换系统静音状态",
  },
  {
    commandId: "mod-system-actions.logs",
    actionKey: "logs",
    title: "打开日志目录",
    subtitle: "在资源管理器中查看应用运行日志",
    icon: "cmd-logs",
    defaultAlias: "logs",
    keywords: ["日志", "日志目录", "rizhi", "logs", "log"],
    hideAfterRun: true,
  },
];

async function runAction(
  def: SystemActionDef,
  ctx: ModuleContext
): Promise<void> {
  const confirmDanger = ctx.getConfig<boolean>("confirmDanger", true);
  if (def.confirmMessage && confirmDanger !== false) {
    const ok = await ctx.requestConfirm({
      title: def.title,
      message: def.confirmMessage,
      confirmLabel: "确认执行",
      danger: true,
    });
    if (!ok) return;
  }

  if (def.hideAfterRun) {
    await ctx.hideLauncher();
  }
  try {
    await ctx.invokeNative("run_system_action", { actionId: def.actionKey });
    if (def.successToast) {
      ctx.showToast(def.successToast);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.log("error", `执行系统指令失败（${def.actionKey}）：${msg}`);
    ctx.showToast(`执行系统指令失败：${msg}`, true);
  }
}

export const systemActionsModule: LauncherModule = {
  manifest: {
    id: "mod-system-actions",
    name: "系统指令",
    description: "锁屏、休眠、清空回收站、静音切换与打开日志目录",
    group: "builtin",
    icon: "mod-system-actions",
    accent: "#f59e0b",
    defaultEnabled: true,
    commands: SYSTEM_ACTIONS.map((a) => ({
      id: a.commandId,
      title: a.title,
      subtitle: a.subtitle,
      icon: a.icon,
      defaultEnabled: true,
      defaultAlias: a.defaultAlias,
      hotkeyScope: "global",
      defaultHotkey: "",
      confirmMessage: a.confirmMessage,
    })),
    settingsSchema: [
      {
        key: "confirmDanger",
        label: "敏感操作前二次确认",
        description: "执行睡眠/休眠或清空回收站前弹出确认提示",
        type: "toggle",
        defaultValue: true,
      },
    ],
  },

  queryItemsSync(query, ctx) {
    const q = query.trim().toLowerCase();
    if (!q) return [];

    const rows = [];
    for (const def of SYSTEM_ACTIONS) {
      if (!ctx.isCommandEnabled(def.commandId)) continue;
      const alias = ctx
        .getCommandAlias(def.commandId, def.defaultAlias)
        .trim()
        .toLowerCase();
      const titleLower = def.title.toLowerCase();

      let score = 0;
      if (alias && alias === q) {
        score = 1150;
      } else if (alias && alias.startsWith(q)) {
        score = 920;
      } else if (titleLower.includes(q)) {
        score = titleLower.startsWith(q) ? 880 : 720;
      } else if (def.keywords.some((kw) => kw.startsWith(q))) {
        score = 800;
      } else if (def.keywords.some((kw) => kw.includes(q))) {
        score = 640;
      }

      if (score === 0) continue;
      const hotkey = ctx.getHotkey(def.commandId);

      rows.push({
        id: def.commandId,
        moduleId: "mod-system-actions",
        commandId: def.commandId,
        title: def.title,
        subtitle: def.subtitle,
        score,
        icon: def.icon,
        tagText: "系统指令",
        hotkey: hotkey || undefined,
        primaryActionLabel: "执行",
        onPrimaryAction: () => runAction(def, ctx),
      });
    }

    return rows;
  },

  async executeCommand(commandId, _arg, ctx) {
    const def = SYSTEM_ACTIONS.find((a) => a.commandId === commandId);
    if (!def) return;
    await runAction(def, ctx);
  },
};
