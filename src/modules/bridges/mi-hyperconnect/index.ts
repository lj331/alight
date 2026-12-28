import type {
  LauncherModule,
  MiHyperconnectStatusPayload,
  MiSendResult,
  MiToggleResult,
  ModuleContext,
  ResultRowModel,
} from "../../../core/types";
import { createBridgeBinaryPathField } from "../../sharedSettings";

function getAliases(ctx: ModuleContext) {
  const aliasOf = (cmdId: string, fallback: string) =>
    ctx.getCommandAlias(cmdId, fallback).trim().toLowerCase();
  return {
    statusEnabled: ctx.isCommandEnabled("bridge-mi-hyperconnect.status"),
    statusAlias: aliasOf("bridge-mi-hyperconnect.status", "mi"),
    sendEnabled: ctx.isCommandEnabled("bridge-mi-hyperconnect.send"),
    sendAlias: aliasOf("bridge-mi-hyperconnect.send", "misend"),
    toggleEnabled: ctx.isCommandEnabled("bridge-mi-hyperconnect.toggle"),
    toggleAlias: aliasOf("bridge-mi-hyperconnect.toggle", ""),
    dirEnabled: ctx.isCommandEnabled("bridge-mi-hyperconnect.receive_dir"),
    dirAlias: aliasOf("bridge-mi-hyperconnect.receive_dir", ""),
    settingsEnabled: ctx.isCommandEnabled("bridge-mi-hyperconnect.settings"),
    settingsAlias: aliasOf("bridge-mi-hyperconnect.settings", ""),
  };
}

function launchSendUi(
  ctx: ModuleContext,
  paths: string[]
): () => Promise<void> {
  return async () => {
    await ctx.hideLauncher();
    try {
      const res = await ctx.invokeNative<MiSendResult>(
        "mi_hyperconnect_send_ui",
        { paths }
      );
      ctx.showHud(res.message, res.ok ? "success" : "warn");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.log("error", `打开小米互联发送窗失败：${msg}`);
      ctx.showHud(`发送失败：${msg}`, "warn");
    }
  };
}

function toggleDaemon(
  ctx: ModuleContext,
  start: boolean
): () => Promise<void> {
  return async () => {
    await ctx.hideLauncher();
    try {
      const res = await ctx.invokeNative<MiToggleResult>(
        "mi_hyperconnect_toggle_daemon",
        { start }
      );
      ctx.showHud(res.message, res.ok ? "success" : "warn");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.log("error", `切换小米互联服务失败：${msg}`);
      ctx.showHud(`操作失败：${msg}`, "warn");
    }
  };
}

function openReceiveDir(ctx: ModuleContext): () => Promise<void> {
  return async () => {
    await ctx.hideLauncher();
    try {
      await ctx.invokeNative("mi_hyperconnect_open_receive_dir");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.showHud(`打开接收目录失败：${msg}`, "warn");
    }
  };
}

function openMiSettings(ctx: ModuleContext): () => Promise<void> {
  return async () => {
    await ctx.hideLauncher();
    try {
      await ctx.invokeNative("mi_hyperconnect_open_settings");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.showHud(`打开小米互联设置失败：${msg}`, "warn");
    }
  };
}

function buildStatusRows(
  status: MiHyperconnectStatusPayload,
  filterKw: string,
  ctx: ModuleContext
): ResultRowModel[] {
  const iconDataUrl = ctx.getBridgeIcon("bridge-mi-hyperconnect");
  if (!status.installed) {
    return [
      {
        id: "mi:not-installed",
        moduleId: "bridge-mi-hyperconnect",
        title: "未检测到小米互联轻量版",
        subtitle: "请在设置 → 小米互联 中指定程序路径或先安装小米互联轻量版",
        score: 1200,
        icon: "cmd-warning",
        iconDataUrl,
        tagText: "互传",
        primaryActionLabel: "重试",
        onPrimaryAction: () => {
          ctx.retryAsync();
        },
      },
    ];
  }

  const kw = filterKw.trim().toLowerCase();
  const candidates: ResultRowModel[] = [];

  if (!kw || "发送 传 文件 send".includes(kw)) {
    candidates.push({
      id: "mi:send-ui",
      moduleId: "bridge-mi-hyperconnect",
      commandId: "bridge-mi-hyperconnect.send",
      title: "发送文件到小米设备",
      subtitle: status.running
        ? "后台运行中 · 自动带入剪贴板文件并打开选设备发送窗"
        : "自动带入剪贴板文件并拉起选设备发送窗",
      score: 1240,
      icon: "bridge-mi-hyperconnect",
      iconDataUrl,
      tagText: "发送",
      primaryActionLabel: "打开发送",
      onPrimaryAction: launchSendUi(ctx, []),
    });
  }

  if (!kw || "启动 停止 服务 后台 daemon start stop".includes(kw)) {
    candidates.push({
      id: "mi:toggle-daemon",
      moduleId: "bridge-mi-hyperconnect",
      commandId: "bridge-mi-hyperconnect.toggle",
      title: status.running
        ? "停止小米互联后台服务"
        : "启动小米互联后台服务",
      subtitle: status.running
        ? `后台运行中${status.deviceName ? ` · ${status.deviceName}` : ""}`
        : "后台未运行，回车静默启动服务",
      score: 1180,
      icon: "bridge-mi-hyperconnect",
      iconDataUrl,
      tagText: status.running ? "运行中" : "已停止",
      badgeColor: status.running ? "#22c55e" : "#64748b",
      primaryActionLabel: status.running ? "停止" : "启动",
      onPrimaryAction: toggleDaemon(ctx, !status.running),
    });
  }

  if (!kw || "接收 目录 文件夹 下载 dir folder".includes(kw)) {
    candidates.push({
      id: "mi:open-receive-dir",
      moduleId: "bridge-mi-hyperconnect",
      commandId: "bridge-mi-hyperconnect.receive_dir",
      title: "打开文件接收目录",
      subtitle: status.receiveDir || "打开小米互联默认接收文件夹",
      score: 1150,
      icon: "cmd-folder",
      iconDataUrl,
      tagText: "目录",
      primaryActionLabel: "打开目录",
      onPrimaryAction: openReceiveDir(ctx),
    });
  }

  if (!kw || "设置 账号 登录 settings".includes(kw)) {
    candidates.push({
      id: "mi:open-settings",
      moduleId: "bridge-mi-hyperconnect",
      commandId: "bridge-mi-hyperconnect.settings",
      title: "打开小米互联设置",
      subtitle: "管理账号登录、接收目录与设备配对",
      score: 1120,
      icon: "bridge-mi-hyperconnect",
      iconDataUrl,
      tagText: "设置",
      primaryActionLabel: "打开",
      onPrimaryAction: openMiSettings(ctx),
    });
  }

  if (candidates.length <= 1) {
    return candidates;
  }

  const [primary, ...rest] = candidates;
  return [
    {
      ...primary,
      children: rest,
      defaultExpanded: Boolean(kw),
    },
  ];
}

export const miHyperconnectBridgeModule: LauncherModule = {
  manifest: {
    id: "bridge-mi-hyperconnect",
    name: "小米互联",
    description: "按需调用小米互联轻量版一键发送文件、管理后台服务与打开接收目录",
    group: "bridge",
    icon: "bridge-mi-hyperconnect",
    accent: "#f97316",
    defaultEnabled: false,
    commands: [
      {
        id: "bridge-mi-hyperconnect.status",
        title: "小米互联总览",
        subtitle: "输入 mi 优先打开发送窗口，按 → 或 Tab 展开启停服务与目录操作",
        icon: "bridge-mi-hyperconnect",
        defaultEnabled: true,
        defaultAlias: "mi",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
      {
        id: "bridge-mi-hyperconnect.send",
        title: "小米互联发送文件",
        subtitle: "输入 misend 拉起选设备发送窗，自动带入剪贴板复制的文件",
        icon: "cmd-send",
        defaultEnabled: true,
        defaultAlias: "misend",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
      {
        id: "bridge-mi-hyperconnect.toggle",
        title: "启停小米互联后台服务",
        subtitle: "一键启动或停止后台服务，支持绑定全局快捷键",
        icon: "bridge-mi-hyperconnect",
        defaultEnabled: true,
        defaultAlias: "",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
      {
        id: "bridge-mi-hyperconnect.receive_dir",
        title: "打开小米互联接收目录",
        subtitle: "优先使用 Arke 打开默认接收文件夹，支持绑定全局快捷键",
        icon: "cmd-folder",
        defaultEnabled: true,
        defaultAlias: "",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
      {
        id: "bridge-mi-hyperconnect.settings",
        title: "打开小米互联设置",
        subtitle: "打开账号登录、接收目录与设备配对界面",
        icon: "bridge-mi-hyperconnect",
        defaultEnabled: true,
        defaultAlias: "",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
    ],
    settingsSchema: [createBridgeBinaryPathField("小米互联轻量版")],
  },

  queryItemsSync(query, ctx) {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const lower = trimmed.toLowerCase();
    const a = getAliases(ctx);
    const iconDataUrl = ctx.getBridgeIcon("bridge-mi-hyperconnect");
    const rows: ResultRowModel[] = [];

    if (
      a.sendEnabled &&
      a.sendAlias &&
      (lower === a.sendAlias || lower.startsWith(`${a.sendAlias} `))
    ) {
      const argPath =
        lower === a.sendAlias
          ? ""
          : trimmed.slice(a.sendAlias.length + 1).trim().replace(/^"+|"+$/g, "");
      rows.push({
        id: "mi:quick-send",
        moduleId: "bridge-mi-hyperconnect",
        commandId: "bridge-mi-hyperconnect.send",
        title: argPath
          ? `发送「${argPath.split(/[\\/]/).pop() || argPath}」到小米设备`
          : "发送文件到小米设备",
        subtitle: argPath
          ? argPath
          : "自动检测剪贴板中的文件并拉起选设备发送窗口",
        score: 1260,
        icon: "bridge-mi-hyperconnect",
        iconDataUrl,
        tagText: "发送",
        primaryActionLabel: "发送",
        onPrimaryAction: launchSendUi(ctx, argPath ? [argPath] : []),
      });
    }

    if (a.toggleEnabled && a.toggleAlias && lower === a.toggleAlias) {
      rows.push({
        id: "mi:cmd-toggle",
        moduleId: "bridge-mi-hyperconnect",
        commandId: "bridge-mi-hyperconnect.toggle",
        title: "切换小米互联后台服务",
        subtitle: "一键启动或停止后台服务",
        score: 1240,
        icon: "bridge-mi-hyperconnect",
        iconDataUrl,
        tagText: "服务",
        primaryActionLabel: "切换",
        onPrimaryAction: async () => {
          await ctx.hideLauncher();
          try {
            const st = await ctx.invokeNative<MiHyperconnectStatusPayload>(
              "mi_hyperconnect_status"
            );
            const res = await ctx.invokeNative<MiToggleResult>(
              "mi_hyperconnect_toggle_daemon",
              { start: !st.running }
            );
            ctx.showHud(res.message, res.ok ? "success" : "warn");
          } catch (err) {
            ctx.showHud(
              `操作失败：${err instanceof Error ? err.message : String(err)}`,
              "warn"
            );
          }
        },
      });
    }

    if (a.dirEnabled && a.dirAlias && lower === a.dirAlias) {
      rows.push({
        id: "mi:cmd-dir",
        moduleId: "bridge-mi-hyperconnect",
        commandId: "bridge-mi-hyperconnect.receive_dir",
        title: "打开小米互联接收目录",
        subtitle: "打开默认文件接收文件夹",
        score: 1230,
        icon: "cmd-folder",
        iconDataUrl,
        tagText: "目录",
        primaryActionLabel: "打开目录",
        onPrimaryAction: openReceiveDir(ctx),
      });
    }

    if (a.settingsEnabled && a.settingsAlias && lower === a.settingsAlias) {
      rows.push({
        id: "mi:cmd-settings",
        moduleId: "bridge-mi-hyperconnect",
        commandId: "bridge-mi-hyperconnect.settings",
        title: "打开小米互联设置",
        subtitle: "管理账号登录、接收目录与设备配对",
        score: 1220,
        icon: "bridge-mi-hyperconnect",
        iconDataUrl,
        tagText: "设置",
        primaryActionLabel: "打开",
        onPrimaryAction: openMiSettings(ctx),
      });
    }

    return rows;
  },

  canRunAsync(query, ctx) {
    const trimmed = query.trimStart();
    if (!trimmed) return false;
    const lower = trimmed.toLowerCase();
    const { statusEnabled, statusAlias } = getAliases(ctx);
    return (
      statusEnabled &&
      Boolean(statusAlias) &&
      (lower === statusAlias || lower.startsWith(`${statusAlias} `))
    );
  },

  async queryItemsAsync(query, signal, ctx) {
    if (signal.aborted) return [];
    const trimmed = query.trimStart();
    const lower = trimmed.toLowerCase();
    const { statusEnabled, statusAlias } = getAliases(ctx);
    if (!statusEnabled || !statusAlias) return [];
    if (lower !== statusAlias && !lower.startsWith(`${statusAlias} `)) {
      return [];
    }

    const filterKw =
      lower === statusAlias ? "" : trimmed.slice(statusAlias.length + 1).trim();

    try {
      const status = await ctx.invokeNative<MiHyperconnectStatusPayload>(
        "mi_hyperconnect_status"
      );
      if (signal.aborted) return [];
      return buildStatusRows(status, filterKw, ctx);
    } catch (err) {
      if (signal.aborted) return [];
      const msg = err instanceof Error ? err.message : String(err);
      ctx.log("error", `查询小米互联状态失败：${msg}`);
      return [
        {
          id: "mi:error",
          moduleId: "bridge-mi-hyperconnect",
          title: "小米互联查询失败",
          subtitle: msg,
          score: 1100,
          icon: "cmd-warning",
          iconDataUrl: ctx.getBridgeIcon("bridge-mi-hyperconnect"),
          tagText: "互传",
          primaryActionLabel: "重试",
          onPrimaryAction: () => {
            ctx.retryAsync();
          },
        },
      ];
    }
  },

  executeCommand(commandId, arg, ctx) {
    if (commandId === "bridge-mi-hyperconnect.status") {
      const alias = ctx.getCommandAlias("bridge-mi-hyperconnect.status", "mi");
      ctx.prefillQuery(arg ? `${alias} ${arg}` : alias);
      return;
    }
    if (commandId === "bridge-mi-hyperconnect.send") {
      const trimmed = arg.trim().replace(/^"+|"+$/g, "");
      void launchSendUi(ctx, trimmed ? [trimmed] : [])();
      return;
    }
    if (commandId === "bridge-mi-hyperconnect.receive_dir") {
      void openReceiveDir(ctx)();
      return;
    }
    if (commandId === "bridge-mi-hyperconnect.settings") {
      void openMiSettings(ctx)();
    }
  },
};
