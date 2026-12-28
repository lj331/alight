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

export function buildQuickDashboardRows(
  deps: QuickDashboardRowDeps
): ResultRowModel[] {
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

  const rows: ResultRowModel[] = [];
  orderedIds.forEach((id, orderIdx) => {
    const modEnabled = settings.modules[id]?.enabled !== false;
    if (!modEnabled) return;
    const score = 2200 - orderIdx * 10;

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
          ? "全局模式"
          : modeRaw === "direct"
          ? "直连模式"
          : "规则模式";
      const activeChannels =
        clashStatus.sysProxyEnabled && clashStatus.tunEnabled
          ? "系统代理 + TUN"
          : clashStatus.tunEnabled
          ? "TUN"
          : "系统代理";

      rows.push({
        id: "dashboard:clash-toggle",
        moduleId: "mod-clash-rules",
        commandId: "mod-clash-rules.toggle",
        title: clashStatus.proxyActive
          ? `代理已开启 · ${activeChannels}`
          : "代理已关闭",
        subtitle: `${clashStatus.clientName || "Clash"} · ${modeLabel}`,
        score,
        icon: "mod-clash-rules",
        tagText: clashStatus.proxyActive ? "已开启" : "已关闭",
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
      const title = isUnlocked
        ? `私密保险库已解锁${driveInfo ? ` · ${driveInfo}` : ""}`
        : vaultStatus.configured
        ? "私密保险库已锁定"
        : "私密保险库未初始化";
      const subtitle = isUnlocked
        ? "回车立即安全锁定"
        : vaultStatus.configured
        ? "回车打开解锁界面"
        : "回车进入保险库初始化";

      rows.push({
        id: "dashboard:private-vault",
        moduleId: "mod-private-vault",
        commandId: isUnlocked
          ? "mod-private-vault.lock"
          : "mod-private-vault.open",
        title,
        subtitle,
        score,
        icon: "mod-private-vault",
        tagText: isUnlocked ? "已解锁" : "已锁定",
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
        rows.push({
          id: "dashboard:tailremote",
          moduleId: "bridge-tailremote",
          commandId: "bridge-tailremote.status",
          title: "TailRemote 未安装",
          subtitle: "请先安装 TailRemote 或在设置中指定路径",
          score,
          icon: "bridge-tailremote",
          iconDataUrl,
          tagText: "未安装",
          badgeColor: "#64748b",
          primaryActionLabel: "打开面板",
          onPrimaryAction: deps.onOpenTailremoteUi,
        });
        return;
      }
      const running = Boolean(tailremoteStatus?.running);
      const sessionMeta =
        running && tailremoteStatus?.sessionCount
          ? ` · ${tailremoteStatus.sessionCount} 个会话`
          : running
          ? " · 等待连接"
          : " · 后台未运行";
      rows.push({
        id: "dashboard:tailremote",
        moduleId: "bridge-tailremote",
        commandId: "bridge-tailremote.status",
        title: running ? `TailRemote 运行中${sessionMeta}` : "TailRemote 已停止",
        subtitle: tailremoteStatus?.isRelayed
          ? "检测到中继线路，建议检查 Clash 直连规则"
          : "回车启停被控端",
        score,
        icon: "bridge-tailremote",
        iconDataUrl,
        tagText: tailremoteStatus?.isRelayed
          ? "中继"
          : running
          ? "运行中"
          : "已停止",
        badgeColor: tailremoteStatus?.isRelayed
          ? "#f59e0b"
          : running
          ? "#22c55e"
          : "#64748b",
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
      rows.push({
        id: "dashboard:mi-hyperconnect",
        moduleId: "bridge-mi-hyperconnect",
        commandId: running
          ? "bridge-mi-hyperconnect.send"
          : "bridge-mi-hyperconnect.status",
        title: running ? "小米互联运行中" : "小米互联已停止",
        subtitle: running
          ? "回车发送文件（自动带入剪贴板）"
          : "回车启动后台服务",
        score,
        icon: "bridge-mi-hyperconnect",
        iconDataUrl,
        tagText: running ? "运行中" : "已停止",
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

  return rows;
}
