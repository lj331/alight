import type {
  AppSettings,
  BridgesStatus,
  ClashRuntimeStatus,
  MiHyperconnectQuickStatus,
  ResultRowModel,
  SubViewRequest,
  TailremoteStatusPayload,
  VaultProbeResult,
} from "./types";

export type QuickDashboardModuleId =
  | "mod-clash-rules"
  | "mod-private-vault"
  | "bridge-tailremote"
  | "bridge-mi-hyperconnect";

export interface QuickDashboardItemMeta {
  id: QuickDashboardModuleId;
  name: string;
  description: string;
  iconKey: string;
}

export const QUICK_DASHBOARD_ITEMS: QuickDashboardItemMeta[] = [
  {
    id: "mod-clash-rules",
    name: "Clash 代理总开关",
    description: "回车切换系统代理 / TUN，Ctrl+Enter 打开代理与规则面板",
    iconKey: "mod-clash-rules",
  },
  {
    id: "mod-private-vault",
    name: "私密保险库",
    description: "已解锁时回车一键锁定，未解锁时回车解锁，Ctrl+Enter 打开工作台",
    iconKey: "mod-private-vault",
  },
  {
    id: "bridge-tailremote",
    name: "TailRemote 远控",
    description: "回车一键启停被控端，Ctrl+Enter 打开原生面板扫码",
    iconKey: "bridge-tailremote",
  },
  {
    id: "bridge-mi-hyperconnect",
    name: "小米互联",
    description: "运行中回车发送文件，未运行回车启动服务，Ctrl+Enter 启停服务",
    iconKey: "bridge-mi-hyperconnect",
  },
];

export const DEFAULT_DASHBOARD_QUICK_MODULES: QuickDashboardModuleId[] = [
  "mod-clash-rules",
];

const KNOWN_IDS = new Set<string>(QUICK_DASHBOARD_ITEMS.map((i) => i.id));

export function normalizeDashboardQuickModules(
  raw?: string[] | null
): QuickDashboardModuleId[] {
  if (!Array.isArray(raw)) {
    return [...DEFAULT_DASHBOARD_QUICK_MODULES];
  }
  const out: QuickDashboardModuleId[] = [];
  const seen = new Set<string>();
  for (const id of raw) {
    if (KNOWN_IDS.has(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id as QuickDashboardModuleId);
    }
  }
  return out;
}

export interface QuickDashboardCardModel {
  id: string;
  moduleId: QuickDashboardModuleId;
  commandId: string;
  title: string;
  statusLabel: string;
  statusTone: "active" | "warn" | "idle";
  subtitle: string;
  detailSubtitle: string;
  icon: string;
  iconDataUrl?: string;
  badgeColor: string;
  primaryActionLabel: string;
  secondaryActionLabel?: string;
  onPrimaryAction: () => void | Promise<void>;
  onSecondaryAction?: () => void | Promise<void>;
}

export interface QuickDashboardRowDeps {
  settings: AppSettings;
  clashStatus: ClashRuntimeStatus | null;
  vaultStatus: VaultProbeResult | null;
  tailremoteStatus: TailremoteStatusPayload | null;
  miStatus: MiHyperconnectQuickStatus | null;
  bridgesStatus: BridgesStatus | null;
  onToggleClash: () => Promise<void>;
  onLockVault: () => Promise<void>;
  onToggleTailremote: (start: boolean) => Promise<void>;
  onOpenTailremoteUi: () => Promise<void>;
  onSendMiFile: () => Promise<void>;
  onToggleMiDaemon: (start: boolean) => Promise<void>;
  onOpenSubView: (req: SubViewRequest) => void;
}

export function buildQuickDashboardCards(
  deps: QuickDashboardRowDeps
): QuickDashboardCardModel[] {
  const {
    settings,
    clashStatus,
    vaultStatus,
    tailremoteStatus,
    miStatus,
    bridgesStatus,
  } = deps;
  const orderedIds = normalizeDashboardQuickModules(
    settings.core.general.dashboardQuickModules
  );

  const cards: QuickDashboardCardModel[] = [];
  orderedIds.forEach((id) => {
    const modEnabled = settings.modules[id]?.enabled !== false;
    if (!modEnabled) return;

    if (id === "mod-clash-rules") {
      if (
        !clashStatus ||
        (clashStatus.clientKind === "none" &&
          !clashStatus.coreRunning &&
          !clashStatus.sysProxyEnabled &&
          !clashStatus.tunEnabled)
      ) {
        return;
      }
      const modeRaw = (clashStatus.proxyMode || "").trim().toLowerCase();
      const modeLabel =
        modeRaw === "global"
          ? "全局"
          : modeRaw === "direct"
          ? "直连"
          : "规则";
      const activeChannels =
        clashStatus.sysProxyEnabled && clashStatus.tunEnabled
          ? "系统 + TUN"
          : clashStatus.tunEnabled
          ? "TUN"
          : "系统代理";

      cards.push({
        id: "dashboard:clash-toggle",
        moduleId: "mod-clash-rules",
        commandId: "mod-clash-rules.toggle",
        title: "Clash 代理",
        statusLabel: clashStatus.proxyActive ? "已开启" : "已关闭",
        statusTone: clashStatus.proxyActive ? "active" : "idle",
        subtitle: clashStatus.proxyActive
          ? `${modeLabel} · ${activeChannels}`
          : `${clashStatus.clientName || "Clash"} · 回车开启`,
        detailSubtitle: clashStatus.proxyActive
          ? `${clashStatus.clientName || "Clash"} · ${modeLabel}模式 · ${activeChannels}通道`
          : `${clashStatus.clientName || "Clash"} · 当前未启用代理 · 回车一键开启`,
        icon: "mod-clash-rules",
        badgeColor: clashStatus.proxyActive ? "#22c55e" : "#64748b",
        primaryActionLabel: clashStatus.proxyActive ? "关闭代理" : "开启代理",
        secondaryActionLabel: "打开面板",
        onPrimaryAction: deps.onToggleClash,
        onSecondaryAction: () => {
          deps.onOpenSubView({
            view: "clash-rules",
            title: "Clash 代理与规则",
          });
        },
      });
      return;
    }

    if (id === "mod-private-vault") {
      if (!vaultStatus) return;
      const isUnlocked = Boolean(vaultStatus.attached && vaultStatus.unlocked);
      const driveInfo = vaultStatus.letter ? `${vaultStatus.letter}:` : "";
      const subtitle = isUnlocked
        ? driveInfo
          ? `${driveInfo} 盘已挂载 · 回车锁定`
          : "回车安全锁定"
        : vaultStatus.configured
        ? "回车打开解锁界面"
        : "回车进入初始化";

      cards.push({
        id: "dashboard:private-vault",
        moduleId: "mod-private-vault",
        commandId: isUnlocked
          ? "mod-private-vault.lock"
          : "mod-private-vault.open",
        title: "私密保险库",
        statusLabel: isUnlocked
          ? "已解锁"
          : vaultStatus.configured
          ? "已锁定"
          : "未初始化",
        statusTone: isUnlocked ? "warn" : "idle",
        subtitle,
        detailSubtitle: isUnlocked
          ? `BitLocker 加密卷 · ${driveInfo ? `${driveInfo} 盘已挂载` : "已挂载"} · 回车一键锁定`
          : vaultStatus.configured
          ? "BitLocker 加密卷 · 当前已安全锁定 · 回车解锁"
          : "BitLocker 加密卷 · 尚未完成初始化 · 回车设置",
        icon: "mod-private-vault",
        badgeColor: isUnlocked ? "#f59e0b" : "#64748b",
        primaryActionLabel: isUnlocked
          ? "一键锁定"
          : vaultStatus.configured
          ? "去解锁"
          : "去设置",
        secondaryActionLabel: "工作台",
        onPrimaryAction: isUnlocked
          ? deps.onLockVault
          : () => {
              deps.onOpenSubView({
                view: "private-vault",
                title: "私密保险库",
              });
            },
        onSecondaryAction: () => {
          deps.onOpenSubView({
            view: "private-vault",
            title: "私密保险库",
          });
        },
      });
      return;
    }

    if (id === "bridge-tailremote") {
      const iconDataUrl = bridgesStatus?.tailremote?.iconDataUrl;
      if (tailremoteStatus && !tailremoteStatus.installed) {
        cards.push({
          id: "dashboard:tailremote",
          moduleId: "bridge-tailremote",
          commandId: "bridge-tailremote.status",
          title: "TailRemote",
          statusLabel: "未安装",
          statusTone: "idle",
          subtitle: "点击打开面板查看路径",
          detailSubtitle: "远程桌面控制 · 点击打开面板查看安装路径",
          icon: "bridge-tailremote",
          iconDataUrl,
          badgeColor: "#64748b",
          primaryActionLabel: "打开面板",
          onPrimaryAction: deps.onOpenTailremoteUi,
        });
        return;
      }
      const running = Boolean(tailremoteStatus?.running);
      const isRelayed = Boolean(tailremoteStatus?.isRelayed);
      const sessionMeta =
        running && tailremoteStatus?.sessionCount
          ? `${tailremoteStatus.sessionCount} 个会话`
          : running
          ? "等待连接"
          : "后台未运行";

      cards.push({
        id: "dashboard:tailremote",
        moduleId: "bridge-tailremote",
        commandId: "bridge-tailremote.status",
        title: "TailRemote",
        statusLabel: isRelayed ? "中继" : running ? "运行中" : "已停止",
        statusTone: isRelayed ? "warn" : running ? "active" : "idle",
        subtitle: isRelayed ? "建议检查 Clash 直连" : sessionMeta,
        detailSubtitle: `远程桌面控制 · ${
          isRelayed ? "当前走中继线路，建议检查 Clash 直连" : sessionMeta
        }`,
        icon: "bridge-tailremote",
        iconDataUrl,
        badgeColor: isRelayed ? "#f59e0b" : running ? "#22c55e" : "#64748b",
        primaryActionLabel: running ? "停止" : "启动",
        secondaryActionLabel: "扫码面板",
        onPrimaryAction: () => deps.onToggleTailremote(!running),
        onSecondaryAction: deps.onOpenTailremoteUi,
      });
      return;
    }

    if (id === "bridge-mi-hyperconnect") {
      const iconDataUrl = bridgesStatus?.miHyperconnect?.iconDataUrl;
      if (miStatus && !miStatus.installed) {
        return;
      }
      const running = Boolean(miStatus?.running);
      cards.push({
        id: "dashboard:mi-hyperconnect",
        moduleId: "bridge-mi-hyperconnect",
        commandId: running
          ? "bridge-mi-hyperconnect.send"
          : "bridge-mi-hyperconnect.status",
        title: "小米互联",
        statusLabel: running ? "运行中" : "已停止",
        statusTone: running ? "active" : "idle",
        subtitle: running ? "回车发送剪贴板文件" : "回车启动后台服务",
        detailSubtitle: `局域网极速快传 · ${
          running ? "服务运行中 · 回车发送剪贴板文件" : "后台服务未运行 · 回车启动"
        }`,
        icon: "bridge-mi-hyperconnect",
        iconDataUrl,
        badgeColor: running ? "#22c55e" : "#64748b",
        primaryActionLabel: running ? "发送文件" : "启动服务",
        secondaryActionLabel: running ? "停止服务" : "启动服务",
        onPrimaryAction: running
          ? deps.onSendMiFile
          : () => deps.onToggleMiDaemon(true),
        onSecondaryAction: () => deps.onToggleMiDaemon(!running),
      });
    }
  });

  return cards;
}

export function buildQuickDashboardRows(
  deps: QuickDashboardRowDeps
): ResultRowModel[] {
  return buildQuickDashboardCards(deps).map((card, idx) => ({
    id: card.id,
    moduleId: card.moduleId,
    commandId: card.commandId,
    title:
      card.moduleId === "mod-private-vault" && card.statusTone === "warn"
        ? `${card.title}${card.subtitle.includes(":") ? ` · ${card.subtitle.split(" ")[0]}` : ""} · ${card.statusLabel}`
        : `${card.title} · ${card.statusLabel}`,
    subtitle: card.subtitle,
    score: 2200 - idx * 10,
    icon: card.icon,
    iconDataUrl: card.iconDataUrl,
    tagText: card.statusLabel,
    badgeColor: card.badgeColor,
    primaryActionLabel: card.primaryActionLabel,
    secondaryActionLabel: card.secondaryActionLabel,
    onPrimaryAction: card.onPrimaryAction,
    onSecondaryAction: card.onSecondaryAction,
  }));
}
