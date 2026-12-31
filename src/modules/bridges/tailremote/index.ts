import type {
  LauncherModule,
  ModuleContext,
  ResultRowModel,
  TailremoteActionResult,
  TailremoteStatusPayload,
} from "../../../core/types";
import { createBridgeBinaryPathField } from "../../sharedSettings";

const STATUS_CACHE_TTL_MS = 15_000;
let cachedStatus: TailremoteStatusPayload | null = null;
let cachedAt = 0;

export function clearTailremoteStatusCache(): void {
  cachedStatus = null;
  cachedAt = 0;
}

function isStatusCacheFresh(): boolean {
  return cachedStatus !== null && Date.now() - cachedAt < STATUS_CACHE_TTL_MS;
}

function getAliases(ctx: ModuleContext) {
  const aliasOf = (cmdId: string, fallback: string) =>
    ctx.getCommandAlias(cmdId, fallback).trim().toLowerCase();
  return {
    statusEnabled: ctx.isCommandEnabled("bridge-tailremote.status"),
    statusAlias: aliasOf("bridge-tailremote.status", "tr"),
    connectEnabled: ctx.isCommandEnabled("bridge-tailremote.connect"),
    connectAlias: aliasOf("bridge-tailremote.connect", "trc"),
    toggleEnabled: ctx.isCommandEnabled("bridge-tailremote.toggle"),
    toggleAlias: aliasOf("bridge-tailremote.toggle", ""),
    directEnabled: ctx.isCommandEnabled("bridge-tailremote.direct"),
    directAlias: aliasOf("bridge-tailremote.direct", ""),
    panelEnabled: ctx.isCommandEnabled("bridge-tailremote.panel"),
    panelAlias: aliasOf("bridge-tailremote.panel", ""),
    wakeEnabled: ctx.isCommandEnabled("bridge-tailremote.wake"),
    wakeAlias: aliasOf("bridge-tailremote.wake", "wake"),
    displayEnabled: ctx.isCommandEnabled("bridge-tailremote.display"),
    displayAlias: aliasOf("bridge-tailremote.display", "vdisp"),
  };
}

function runTailremoteAction(
  ctx: ModuleContext,
  action: string,
  arg?: string
): () => Promise<void> {
  return async () => {
    await ctx.hideLauncher();
    try {
      const res = await ctx.invokeNative<TailremoteActionResult>(
        "tailremote_action",
        { action, arg: arg ?? null }
      );
      if (
        action === "start" ||
        action === "stop" ||
        action === "direct_on" ||
        action === "direct_off" ||
        action === "direct_rotate"
      ) {
        clearTailremoteStatusCache();
      }
      ctx.showHud(res.message, res.ok ? "success" : "warn");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.log("error", `TailRemote 操作失败 (${action})：${msg}`);
      ctx.showHud(`操作失败：${msg}`, "warn");
    }
  };
}

function openTailremotePanel(ctx: ModuleContext): () => Promise<void> {
  return async () => {
    await ctx.hideLauncher();
    try {
      await ctx.invokeNative("open_tailremote_ui");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.log("error", `打开 TailRemote 面板失败：${msg}`);
      ctx.showHud(`打开 TailRemote 失败：${msg}`, "warn");
    }
  };
}

function buildPeerRows(
  status: TailremoteStatusPayload,
  filterKw: string,
  ctx: ModuleContext
): ResultRowModel[] {
  const iconDataUrl = ctx.getBridgeIcon("bridge-tailremote");
  const kw = filterKw.trim().toLowerCase();
  const filteredPeers = kw
    ? status.peers.filter(
        (p) =>
          p.name.toLowerCase().includes(kw) ||
          p.meta.toLowerCase().includes(kw) ||
          p.url.toLowerCase().includes(kw)
      )
    : status.peers;

  const onlineRows: ResultRowModel[] = filteredPeers.map((peer, idx) => ({
    id: `tailremote:peer:${peer.url}:${idx}`,
    moduleId: "bridge-tailremote",
    commandId: "bridge-tailremote.connect",
    title: `连接到 ${peer.name}`,
    subtitle: peer.meta ? `${peer.meta} · ${peer.url}` : peer.url,
    score: 1300 - idx,
    icon: "bridge-tailremote",
    iconDataUrl,
    tagText: status.isRelayed ? "中继" : "设备",
    badgeColor: status.isRelayed ? "#f59e0b" : "#22c55e",
    primaryActionLabel: "内置远控",
    shiftActionLabel: "浏览器打开",
    preferShiftHint: true,
    secondaryActionLabel: "复制链接",
    onPrimaryAction: async () => {
      await ctx.hideLauncher();
      try {
        await ctx.invokeNative("open_tailremote_viewer", {
          name: peer.name,
          url: peer.url,
          meta: peer.meta,
          preferOfflineCheck: false,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.showHud(`打开内置远控窗口失败：${msg}`, "warn");
      }
    },
    onShiftAction: async () => {
      await ctx.hideLauncher();
      try {
        await ctx.invokeNative("open_url", { url: peer.url });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.showHud(`打开远程链接失败：${msg}`, "warn");
      }
    },
    onSecondaryAction: async () => {
      await ctx.copyAndHide(peer.url, `已复制 ${peer.name} 远控链接`);
    },
  }));

  const recentPeers = status.recentPeers ?? [];
  const filteredRecent = kw
    ? recentPeers.filter(
        (p) =>
          p.name.toLowerCase().includes(kw) ||
          p.meta.toLowerCase().includes(kw) ||
          p.url.toLowerCase().includes(kw)
      )
    : recentPeers;

  const offlineRows: ResultRowModel[] = filteredRecent.map((peer, idx) => ({
    id: `tailremote:recent-peer:${peer.url}:${idx}`,
    moduleId: "bridge-tailremote",
    commandId: "bridge-tailremote.connect",
    title: `连接 / 唤醒 ${peer.name}`,
    subtitle: peer.meta ? `${peer.meta} · ${peer.url}` : peer.url,
    score: 1240 - idx,
    icon: "bridge-tailremote",
    iconDataUrl,
    tagText: "离线",
    badgeColor: "#64748b",
    primaryActionLabel: "唤醒连接",
    shiftActionLabel: "浏览器打开",
    preferShiftHint: true,
    secondaryActionLabel: "复制链接",
    onPrimaryAction: async () => {
      await ctx.hideLauncher();
      try {
        await ctx.invokeNative("open_tailremote_viewer", {
          name: peer.name,
          url: peer.url,
          meta: peer.meta,
          preferOfflineCheck: true,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.showHud(`打开远控窗口失败：${msg}`, "warn");
      }
    },
    onShiftAction: async () => {
      await ctx.hideLauncher();
      try {
        await ctx.invokeNative("open_url", { url: peer.url });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.showHud(`打开远程链接失败：${msg}`, "warn");
      }
    },
    onSecondaryAction: async () => {
      await ctx.copyAndHide(peer.url, `已复制 ${peer.name} 远控链接`);
    },
  }));

  return [...onlineRows, ...offlineRows];
}

function buildStatusRows(
  status: TailremoteStatusPayload,
  filterKw: string,
  ctx: ModuleContext
): ResultRowModel[] {
  const iconDataUrl = ctx.getBridgeIcon("bridge-tailremote");

  if (!status.installed) {
    return [
      {
        id: "tailremote:not-installed",
        moduleId: "bridge-tailremote",
        title: "未检测到 TailRemote",
        subtitle: "请在设置 → TailRemote 远控 中指定程序路径或先安装 TailRemote",
        score: 1200,
        icon: "cmd-warning",
        iconDataUrl,
        tagText: "远控",
        primaryActionLabel: "重试",
        onPrimaryAction: () => {
          clearTailremoteStatusCache();
          ctx.retryAsync();
        },
      },
    ];
  }

  const kw = filterKw.trim().toLowerCase();
  const candidates: ResultRowModel[] = [];

  // Online Tailnet peers first so Enter immediately connects to the primary peer
  candidates.push(...buildPeerRows(status, kw, ctx));

  if (status.isRelayed && (!kw || "中继 规则 clash relay".includes(kw))) {
    const regions = status.relayRegions.length
      ? `（${status.relayRegions.join(", ")}）`
      : "";
    candidates.push({
      id: "tailremote:relay-warn",
      moduleId: "bridge-tailremote",
      commandId: "bridge-tailremote.status",
      title: `当前远控正走中继线路${regions}，延迟可能偏高`,
      subtitle: "如已开启 Clash 代理，回车打开分流规则面板检查直连绕过设置",
      score: 1220,
      icon: "cmd-warning",
      iconDataUrl,
      tagText: "中继",
      badgeColor: "#f59e0b",
      primaryActionLabel: "打开规则",
      secondaryActionLabel: "打开面板",
      onPrimaryAction: () => {
        ctx.openSubView({
          view: "clash-rules",
          title: "Clash 代理与规则",
        });
      },
      onSecondaryAction: openTailremotePanel(ctx),
    });
  }

  if (
    status.running &&
    status.url &&
    (!kw || "本机 链接 复制 url copy".includes(kw))
  ) {
    candidates.push({
      id: "tailremote:host-url",
      moduleId: "bridge-tailremote",
      commandId: "bridge-tailremote.status",
      title: `本机远控已就绪${status.device ? ` · ${status.device}` : ""}`,
      subtitle: status.url,
      score: 1180,
      icon: "bridge-tailremote",
      iconDataUrl,
      tagText: "就绪",
      badgeColor: "#22c55e",
      primaryActionLabel: "复制链接",
      secondaryActionLabel: "扫码面板",
      onPrimaryAction: async () => {
        await ctx.copyAndHide(status.url, "已复制本机远控链接");
      },
      onSecondaryAction: openTailremotePanel(ctx),
    });
  }

  if (!kw || "启动 停止 开关 被控端 start stop".includes(kw)) {
    candidates.push({
      id: "tailremote:toggle-host",
      moduleId: "bridge-tailremote",
      commandId: "bridge-tailremote.toggle",
      title: status.running ? "停止 TailRemote 被控端" : "启动 TailRemote 被控端",
      subtitle: status.running
        ? `运行中${status.sessionCount > 0 ? ` · ${status.sessionCount} 个活跃会话` : " · 无活跃会话"}`
        : "后台未运行，回车静默启动被控端",
      score: 1160,
      icon: "bridge-tailremote",
      iconDataUrl,
      tagText: status.running ? "运行中" : "已停止",
      badgeColor: status.running ? "#22c55e" : "#64748b",
      primaryActionLabel: status.running ? "停止" : "启动",
      secondaryActionLabel: "打开面板",
      onPrimaryAction: runTailremoteAction(
        ctx,
        status.running ? "stop" : "start"
      ),
      onSecondaryAction: openTailremotePanel(ctx),
    });
  }

  if (status.running && (!kw || "直连 局域网 direct lan".includes(kw))) {
    candidates.push({
      id: "tailremote:toggle-direct",
      moduleId: "bridge-tailremote",
      commandId: "bridge-tailremote.direct",
      title: status.directEnabled
        ? "关闭局域网直连模式"
        : "开启局域网直连模式",
      subtitle: status.directEnabled
        ? status.directUrl || "局域网 / VPN 直连监听已开启"
        : "不依赖 Tailscale，在同一局域网或 VPN 下直接连接",
      score: 1140,
      icon: "cmd-network",
      iconDataUrl,
      tagText: status.directEnabled ? "已开启" : "已关闭",
      badgeColor: status.directEnabled ? "#38bdf8" : "#64748b",
      primaryActionLabel: status.directEnabled ? "关闭" : "开启",
      onPrimaryAction: runTailremoteAction(
        ctx,
        status.directEnabled ? "direct_off" : "direct_on"
      ),
    });
  }

  if (!kw || "二维码 扫码 面板 设置 qr ui".includes(kw)) {
    candidates.push({
      id: "tailremote:open-ui",
      moduleId: "bridge-tailremote",
      commandId: "bridge-tailremote.panel",
      title: "打开 TailRemote 原生面板",
      subtitle: "查看连接二维码、权限与远程解锁设置",
      score: 1120,
      icon: "bridge-tailremote",
      iconDataUrl,
      tagText: "面板",
      primaryActionLabel: "打开",
      onPrimaryAction: openTailremotePanel(ctx),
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

function matchesPrefix(lower: string, alias: string): boolean {
  return Boolean(alias) && (lower === alias || lower.startsWith(`${alias} `));
}

export const tailremoteBridgeModule: LauncherModule = {
  manifest: {
    id: "bridge-tailremote",
    name: "TailRemote 远控",
    description: "按需调用 TailRemote 查看远控状态、一键连入在线设备、启停服务、远程唤醒与管理虚拟显示器",
    group: "bridge",
    icon: "bridge-tailremote",
    accent: "#38bdf8",
    defaultEnabled: false,
    commands: [
      {
        id: "bridge-tailremote.status",
        title: "TailRemote 远控总览",
        subtitle: "输入 tr 优先显示首项操作，按 → 或 Tab 展开全部状态与控制项",
        icon: "bridge-tailremote",
        defaultEnabled: true,
        defaultAlias: "tr",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
      {
        id: "bridge-tailremote.connect",
        title: "TailRemote 连接在线设备",
        subtitle: "单独快速列出并连入在线设备，可独立绑定别名或全局快捷键",
        icon: "bridge-tailremote",
        defaultEnabled: true,
        defaultAlias: "trc",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
      {
        id: "bridge-tailremote.toggle",
        title: "启停 TailRemote 被控端",
        subtitle: "一键启动或停止后台被控端，支持绑定全局快捷键",
        icon: "bridge-tailremote",
        defaultEnabled: true,
        defaultAlias: "",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
      {
        id: "bridge-tailremote.direct",
        title: "开关 TailRemote 局域网直连",
        subtitle: "切换局域网 / VPN 直连监听开关，支持绑定全局快捷键",
        icon: "cmd-network",
        defaultEnabled: true,
        defaultAlias: "",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
      {
        id: "bridge-tailremote.panel",
        title: "打开 TailRemote 原生面板",
        subtitle: "打开连接二维码、权限与远程解锁设置界面",
        icon: "bridge-tailremote",
        defaultEnabled: true,
        defaultAlias: "",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
      {
        id: "bridge-tailremote.wake",
        title: "TailRemote 远程唤醒",
        subtitle: "输入 wake 设备名或 MAC 地址，唤醒休眠主机",
        icon: "cmd-bolt",
        defaultEnabled: true,
        defaultAlias: "wake",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
      {
        id: "bridge-tailremote.display",
        title: "TailRemote 虚拟显示器",
        subtitle: "输入 vdisp 一键创建或移除 Windows 虚拟显示器",
        icon: "cmd-display",
        defaultEnabled: true,
        defaultAlias: "vdisp",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
    ],
    settingsSchema: [
      createBridgeBinaryPathField("TailRemote"),
      {
        key: "viewerEscapeKey",
        label: "远控窗口逃生快捷键",
        description: "在内置远控窗口捕获系统快捷键期间，快速连按两次即可将键盘控制权交回本机",
        type: "select",
        defaultValue: "double_rctrl",
        options: [
          { label: "双击右 Ctrl（默认）", value: "double_rctrl" },
          { label: "双击右 Alt", value: "double_ralt" },
        ],
      },
    ],
  },

  queryItemsSync(query, ctx) {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const lower = trimmed.toLowerCase();
    const a = getAliases(ctx);
    const iconDataUrl = ctx.getBridgeIcon("bridge-tailremote");
    const rows: ResultRowModel[] = [];

    if (a.statusEnabled && matchesPrefix(lower, a.statusAlias)) {
      const filterKw =
        lower === a.statusAlias
          ? ""
          : trimmed.slice(a.statusAlias.length + 1).trim();
      if (cachedStatus) {
        rows.push(...buildStatusRows(cachedStatus, filterKw, ctx));
      } else {
        rows.push({
          id: "tailremote:sync-loading",
          moduleId: "bridge-tailremote",
          commandId: "bridge-tailremote.status",
          title: "正在读取 TailRemote 在线设备与状态…",
          subtitle: "加载完成后自动更新；回车可先打开 TailRemote 原生面板",
          score: 1200,
          icon: "bridge-tailremote",
          iconDataUrl,
          tagText: "远控",
          primaryActionLabel: "打开面板",
          isPlaceholder: true,
          onPrimaryAction: openTailremotePanel(ctx),
        });
      }
    }

    if (a.connectEnabled && matchesPrefix(lower, a.connectAlias)) {
      const filterKw =
        lower === a.connectAlias
          ? ""
          : trimmed.slice(a.connectAlias.length + 1).trim();
      if (cachedStatus) {
        const peerRows = buildPeerRows(cachedStatus, filterKw, ctx);
        if (peerRows.length > 0) {
          rows.push(...peerRows);
        } else {
          rows.push({
            id: "tailremote:no-peers",
            moduleId: "bridge-tailremote",
            commandId: "bridge-tailremote.connect",
            title: "暂无可连接的在线 TailRemote 设备",
            subtitle: "确认对方主机已开启 TailRemote 且处于在线状态",
            score: 1200,
            icon: "bridge-tailremote",
            iconDataUrl,
            tagText: "设备",
            primaryActionLabel: "刷新",
            onPrimaryAction: () => {
              clearTailremoteStatusCache();
              ctx.retryAsync();
            },
          });
        }
      } else {
        rows.push({
          id: "tailremote:connect-loading",
          moduleId: "bridge-tailremote",
          commandId: "bridge-tailremote.connect",
          title: "正在获取在线 TailRemote 设备…",
          subtitle: "加载完成后自动显示可连接设备",
          score: 1200,
          icon: "bridge-tailremote",
          iconDataUrl,
          tagText: "设备",
          primaryActionLabel: "打开面板",
          isPlaceholder: true,
          onPrimaryAction: openTailremotePanel(ctx),
        });
      }
    }

    if (a.toggleEnabled && a.toggleAlias && lower === a.toggleAlias) {
      const running = cachedStatus?.running ?? false;
      rows.push({
        id: "tailremote:cmd-toggle",
        moduleId: "bridge-tailremote",
        commandId: "bridge-tailremote.toggle",
        title: cachedStatus
          ? running
            ? "停止 TailRemote 被控端"
            : "启动 TailRemote 被控端"
          : "切换 TailRemote 被控端状态",
        subtitle: "一键启停后台远控服务",
        score: 1260,
        icon: "bridge-tailremote",
        iconDataUrl,
        tagText: "远控",
        primaryActionLabel: "执行",
        onPrimaryAction: async () => {
          await ctx.hideLauncher();
          try {
            const res = await ctx.invokeNative<TailremoteActionResult>(
              "tailremote_action",
              { action: running ? "stop" : "start", arg: null }
            );
            clearTailremoteStatusCache();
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

    if (a.directEnabled && a.directAlias && lower === a.directAlias) {
      const directOn = cachedStatus?.directEnabled ?? false;
      rows.push({
        id: "tailremote:cmd-direct",
        moduleId: "bridge-tailremote",
        commandId: "bridge-tailremote.direct",
        title: directOn ? "关闭局域网直连模式" : "开启局域网直连模式",
        subtitle: "切换局域网 / VPN 直连监听",
        score: 1250,
        icon: "cmd-network",
        iconDataUrl,
        tagText: "直连",
        primaryActionLabel: directOn ? "关闭" : "开启",
        onPrimaryAction: runTailremoteAction(
          ctx,
          directOn ? "direct_off" : "direct_on"
        ),
      });
    }

    if (a.panelEnabled && a.panelAlias && lower === a.panelAlias) {
      rows.push({
        id: "tailremote:cmd-panel",
        moduleId: "bridge-tailremote",
        commandId: "bridge-tailremote.panel",
        title: "打开 TailRemote 原生面板",
        subtitle: "查看连接二维码、权限与远程解锁设置",
        score: 1240,
        icon: "bridge-tailremote",
        iconDataUrl,
        tagText: "面板",
        primaryActionLabel: "打开",
        onPrimaryAction: openTailremotePanel(ctx),
      });
    }

    if (a.wakeEnabled && a.wakeAlias) {
      if (lower === a.wakeAlias) {
        rows.push({
          id: "tailremote:wake:hint",
          moduleId: "bridge-tailremote",
          commandId: "bridge-tailremote.wake",
          title: "远程唤醒设备 · 输入设备名或 MAC",
          subtitle: `继续输入「${a.wakeAlias} 设备名」或「${a.wakeAlias} AA:BB:CC:DD:EE:FF」`,
          score: 1200,
          icon: "bridge-tailremote",
          iconDataUrl,
          tagText: "唤醒",
          primaryActionLabel: "补全前缀",
          onPrimaryAction: () => {
            ctx.prefillQuery(`${a.wakeAlias} `);
          },
        });
      } else if (lower.startsWith(`${a.wakeAlias} `)) {
        const target = trimmed.slice(a.wakeAlias.length + 1).trim();
        if (target) {
          rows.push({
            id: `tailremote:wake:${target}`,
            moduleId: "bridge-tailremote",
            commandId: "bridge-tailremote.wake",
            title: `唤醒 ${target}`,
            subtitle: "通过局域网或 Tailnet 在线节点发送唤醒数据包",
            score: 1260,
            icon: "bridge-tailremote",
            iconDataUrl,
            tagText: "唤醒",
            primaryActionLabel: "唤醒",
            onPrimaryAction: runTailremoteAction(ctx, "wake", target),
          });
        }
      }
    }

    if (a.displayEnabled && a.displayAlias && lower === a.displayAlias) {
      rows.push({
        id: "tailremote:vdisp:add",
        moduleId: "bridge-tailremote",
        commandId: "bridge-tailremote.display",
        title: "创建虚拟显示器",
        subtitle: "为无显示器主机或远程分辨率适配添加虚拟屏幕",
        score: 1250,
        icon: "bridge-tailremote",
        iconDataUrl,
        tagText: "屏幕",
        primaryActionLabel: "创建",
        onPrimaryAction: runTailremoteAction(ctx, "display_add"),
        children: [
          {
            id: "tailremote:vdisp:remove",
            moduleId: "bridge-tailremote",
            commandId: "bridge-tailremote.display",
            title: "移除虚拟显示器",
            subtitle: "关闭并移除当前的 TailRemote 虚拟屏幕",
            score: 1240,
            icon: "bridge-tailremote",
            iconDataUrl,
            tagText: "屏幕",
            primaryActionLabel: "移除",
            onPrimaryAction: runTailremoteAction(ctx, "display_remove"),
          },
        ],
      });
    }

    return rows;
  },

  canRunAsync(query, ctx) {
    const trimmed = query.trimStart();
    if (!trimmed) return false;
    const lower = trimmed.toLowerCase();
    const a = getAliases(ctx);
    const wantsStatus = a.statusEnabled && matchesPrefix(lower, a.statusAlias);
    const wantsConnect = a.connectEnabled && matchesPrefix(lower, a.connectAlias);
    if (!wantsStatus && !wantsConnect) return false;
    return !isStatusCacheFresh();
  },

  async queryItemsAsync(query, signal, ctx) {
    if (signal.aborted) return [];
    const trimmed = query.trimStart();
    const lower = trimmed.toLowerCase();
    const a = getAliases(ctx);
    const wantsStatus = a.statusEnabled && matchesPrefix(lower, a.statusAlias);
    const wantsConnect = a.connectEnabled && matchesPrefix(lower, a.connectAlias);
    if (!wantsStatus && !wantsConnect) return [];

    try {
      const status = await ctx.invokeNative<TailremoteStatusPayload>(
        "tailremote_quick_status",
        { full: true }
      );
      if (signal.aborted) return [];
      cachedStatus = status;
      cachedAt = Date.now();
      if (wantsConnect) {
        const filterKw =
          lower === a.connectAlias
            ? ""
            : trimmed.slice(a.connectAlias.length + 1).trim();
        return buildPeerRows(status, filterKw, ctx);
      }
      const filterKw =
        lower === a.statusAlias
          ? ""
          : trimmed.slice(a.statusAlias.length + 1).trim();
      return buildStatusRows(status, filterKw, ctx);
    } catch (err) {
      if (signal.aborted) return [];
      const msg = err instanceof Error ? err.message : String(err);
      ctx.log("error", `查询 TailRemote 状态失败：${msg}`);
      return [
        {
          id: "tailremote:error",
          moduleId: "bridge-tailremote",
          title: "TailRemote 查询失败",
          subtitle: msg,
          score: 1100,
          icon: "cmd-warning",
          iconDataUrl: ctx.getBridgeIcon("bridge-tailremote"),
          tagText: "远控",
          primaryActionLabel: "重试",
          onPrimaryAction: () => {
            clearTailremoteStatusCache();
            ctx.retryAsync();
          },
        },
      ];
    }
  },

  executeCommand(commandId, arg, ctx) {
    if (commandId === "bridge-tailremote.status") {
      const alias = ctx.getCommandAlias("bridge-tailremote.status", "tr");
      ctx.prefillQuery(arg ? `${alias} ${arg}` : alias);
      return;
    }
    if (commandId === "bridge-tailremote.connect") {
      const alias = ctx.getCommandAlias("bridge-tailremote.connect", "trc");
      ctx.prefillQuery(arg ? `${alias} ${arg}` : alias);
      return;
    }
    if (commandId === "bridge-tailremote.panel") {
      void openTailremotePanel(ctx)();
      return;
    }
    if (commandId === "bridge-tailremote.wake") {
      const alias = ctx.getCommandAlias("bridge-tailremote.wake", "wake");
      if (arg.trim()) {
        void runTailremoteAction(ctx, "wake", arg.trim())();
      } else {
        ctx.prefillQuery(`${alias} `);
      }
      return;
    }
    if (commandId === "bridge-tailremote.display") {
      const alias = ctx.getCommandAlias("bridge-tailremote.display", "vdisp");
      ctx.prefillQuery(alias);
    }
  },
};
