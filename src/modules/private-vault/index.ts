import type {
  LauncherModule,
  ModuleContext,
  ResultRowModel,
  VaultJobResult,
} from "../../core/types";

export type VaultTabId =
  | "status"
  | "unlock"
  | "manage"
  | "recovery"
  | "diagnose"
  | "setup";

export type VaultManageSection =
  | "change-password"
  | "resize"
  | "backup"
  | "add"
  | "remove";

export interface VaultInitialPayload {
  initialTab?: VaultTabId;
  manageSection?: VaultManageSection;
  recoveryMode?: "password" | "recovery";
}

export function formatRecoveryKey48(raw: string): string | null {
  const digits = raw.replace(/[\s-]/g, "");
  if (!/^\d{48}$/.test(digits)) {
    return null;
  }
  const chunks: string[] = [];
  for (let i = 0; i < 48; i += 6) {
    chunks.push(digits.slice(i, i + 6));
  }
  return chunks.join("-");
}

export function normalizeVhdxPath(raw: string): string {
  const trimmed = raw.trim().replace(/^["']|["']$/g, "");
  if (!trimmed) return "";
  if (/\.vhdx$/i.test(trimmed)) return trimmed;
  return `${trimmed}.vhdx`;
}

export function isAsciiAbsolutePath(raw: string): boolean {
  const trimmed = raw.trim();
  if (!/^[A-Za-z]:[\\/]/.test(trimmed)) return false;
  return /^[\x20-\x7E]+$/.test(trimmed);
}

export function computeBackupIntervalHours(
  unit: string,
  value: number
): number {
  const safeVal = Math.max(1, Math.round(Number(value) || 1));
  return unit === "days" ? safeVal * 24 : safeVal;
}

export function formatVaultUsedSize(
  fileUsedMb: number | null | undefined
): string {
  if (fileUsedMb === null || fileUsedMb === undefined) return "—";
  if (!Number.isFinite(fileUsedMb) || fileUsedMb < 0) return "—";
  if (fileUsedMb >= 1024) {
    return `${(fileUsedMb / 1024).toFixed(1)} GB`;
  }
  return `${Math.round(fileUsedMb)} MB`;
}

export function formatVaultCountdown(
  deadlineIso: string | null | undefined,
  nowMs: number,
  unlocked: boolean,
  autoLockEnabled: boolean,
  autoLockMinutes: number,
  failedAt?: string | null,
  _failedReason?: string | null
): string {
  if (!unlocked) {
    return autoLockEnabled ? `解锁后 ${autoLockMinutes} 分钟自动锁定` : "已关闭";
  }
  if (failedAt) {
    const failedMs = Date.parse(failedAt);
    if (Number.isFinite(failedMs)) {
      const fd = new Date(failedMs);
      const hh = String(fd.getHours()).padStart(2, "0");
      const mm = String(fd.getMinutes()).padStart(2, "0");
      return `上次自动锁定未成功（${hh}:${mm}，可能被占用）`;
    }
    return "上次自动锁定未成功（可能被占用）";
  }
  if (!autoLockEnabled && !deadlineIso) {
    return "已关闭（需手动锁定）";
  }
  if (!deadlineIso) {
    return autoLockEnabled ? "自动锁定已启用" : "已关闭（需手动锁定）";
  }
  const deadlineMs = Date.parse(deadlineIso);
  if (!Number.isFinite(deadlineMs)) {
    return deadlineIso;
  }
  const d = new Date(deadlineMs);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const clockText = `${hh}:${mm}`;
  const diffSec = Math.floor((deadlineMs - nowMs) / 1000);
  if (diffSec <= 0) {
    return `已到自动锁定时间（${clockText}）`;
  }
  if (diffSec < 60) {
    return `剩余 ${diffSec} 秒（即将锁定）`;
  }
  if (diffSec < 3600) {
    const mins = Math.floor(diffSec / 60);
    const secs = diffSec % 60;
    return `剩余 ${mins} 分 ${secs} 秒（${clockText} 锁定）`;
  }
  const hours = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  return `剩余 ${hours} 小时 ${mins} 分（${clockText} 锁定）`;
}

interface QuickEntry {
  id: string;
  subcmd: string;
  title: string;
  subtitle: string;
  keywords: string[];
  payload: VaultInitialPayload;
  isQuickLock?: boolean;
}

const VAULT_QUICK_ENTRIES: QuickEntry[] = [
  {
    id: "open",
    subcmd: "status",
    title: "私密保险库 · 状态总览",
    subtitle: "查看当前解锁状态、可用空间、自动锁定倒计时与备份情况",
    keywords: ["pv", "vault", "状态", "保险库", "私密", "status"],
    payload: { initialTab: "status" },
  },
  {
    id: "unlock",
    subcmd: "unlock",
    title: "私密保险库 · 解锁",
    subtitle: "使用密码解锁，或通过 48 位恢复密钥 / .bek 文件应急解锁",
    keywords: ["unlock", "解锁", "密码", "打开保险库"],
    payload: { initialTab: "unlock", recoveryMode: "password" },
  },
  {
    id: "lock",
    subcmd: "lock",
    title: "私密保险库 · 一键锁定",
    subtitle: "立即锁定并断开加密盘，完成后会弹出提示",
    keywords: ["pvlock", "lock", "锁定", "上锁", "关闭保险库"],
    payload: { initialTab: "status" },
    isQuickLock: true,
  },
  {
    id: "recovery",
    subcmd: "recovery",
    title: "私密保险库 · 恢复密钥与 U 盘 .bek",
    subtitle: "导出 48 位恢复密码、制作 U 盘钥匙、查看或更换恢复密钥",
    keywords: ["recovery", "恢复", "密钥", "bek", "u盘", "轮换", "保护器"],
    payload: { initialTab: "recovery" },
  },
  {
    id: "password",
    subcmd: "password",
    title: "私密保险库 · 修改密码",
    subtitle: "验证旧密码后修改加密盘的解锁密码",
    keywords: ["password", "pwd", "改密", "修改密码"],
    payload: { initialTab: "manage", manageSection: "change-password" },
  },
  {
    id: "resize",
    subcmd: "resize",
    title: "私密保险库 · 容器扩容",
    subtitle: "在锁定状态下扩大加密盘容量上限（仅支持扩容）",
    keywords: ["resize", "扩容", "容量"],
    payload: { initialTab: "manage", manageSection: "resize" },
  },
  {
    id: "backup",
    subcmd: "backup",
    title: "私密保险库 · 容器密文备份",
    subtitle: "在锁定状态下整份备份加密盘文件",
    keywords: ["backup", "备份", "容器备份"],
    payload: { initialTab: "manage", manageSection: "backup" },
  },
  {
    id: "add",
    subcmd: "add",
    title: "私密保险库 · 搬入目录",
    subtitle: "将本地文件夹移入保险库（移入后原文件夹会被删除）",
    keywords: ["add", "搬入", "移入", "导入"],
    payload: { initialTab: "manage", manageSection: "add" },
  },
  {
    id: "remove",
    subcmd: "remove",
    title: "私密保险库 · 取出目录",
    subtitle: "将保险库内的文件夹移出到本地指定位置",
    keywords: ["remove", "取出", "移出", "导出"],
    payload: { initialTab: "manage", manageSection: "remove" },
  },
  {
    id: "diagnose",
    subcmd: "diagnose",
    title: "私密保险库 · 一键全量诊断",
    subtitle: "检查保险库运行状态并生成可复制的诊断报告",
    keywords: ["diagnose", "diag", "诊断", "健康检查", "日志"],
    payload: { initialTab: "diagnose" },
  },
  {
    id: "setup",
    subcmd: "setup",
    title: "私密保险库 · 初始化 / 修复 / 卸载",
    subtitle: "新建加密盘、修复自动锁定任务或安全卸载保险库",
    keywords: ["setup", "init", "初始化", "修复", "卸载", "uninstall"],
    payload: { initialTab: "setup" },
  },
];

async function runQuickLock(ctx: ModuleContext): Promise<void> {
  await ctx.hideLauncher();
  try {
    const res = await ctx.invokeNative<VaultJobResult>("vault_submit_job", {
      action: "lock",
      params: {},
    });
    if (res.status === "OK") {
      if (res.message.includes("卸载失败")) {
        ctx.showToast(`保险库已锁定（警告：${res.message}）`, true, 4800);
      } else if (res.message.includes("已安全断开占用")) {
        ctx.showToast(res.message, false, 3200);
      } else {
        ctx.showToast("私密保险库已安全锁定。", false, 2800);
      }
    } else if (res.status === "OCCUPIED") {
      ctx.showToast(
        res.message || "私密盘正被占用，常规锁定失败；可输入 pv 进入面板点击「强制锁定」",
        true,
        5200
      );
    } else {
      ctx.showToast(res.message || `锁定失败（${res.status}）`, true, 4800);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    ctx.showToast(`保险库锁定失败：${msg}`, true, 4800);
  }
}

function openVaultWorkbench(ctx: ModuleContext, payload: VaultInitialPayload): void {
  ctx.openSubView({
    view: "private-vault",
    title: "私密保险库",
    payload: payload as Record<string, unknown>,
  });
}

export const privateVaultModule: LauncherModule = {
  manifest: {
    id: "mod-private-vault",
    name: "私密保险库",
    description:
      "内置本地加密盘管理，无需额外安装工具即可创建、解锁、备份与锁定私密空间",
    group: "builtin",
    icon: "mod-private-vault",
    accent: "#38bdf8",
    defaultEnabled: true,
    commands: [
      {
        id: "mod-private-vault.open",
        title: "私密保险库 · 工作台",
        subtitle: "打开保险库状态总览与完整管理面板",
        icon: "mod-private-vault",
        defaultEnabled: true,
        defaultAlias: "pv",
        hotkeyScope: "global",
        defaultHotkey: "",
        opensSubView: true,
      },
      {
        id: "mod-private-vault.unlock",
        title: "私密保险库 · 解锁",
        subtitle: "使用密码或恢复密钥解锁加密盘",
        icon: "cmd-lock",
        defaultEnabled: true,
        defaultAlias: "unlock",
        hotkeyScope: "global",
        defaultHotkey: "",
        opensSubView: true,
      },
      {
        id: "mod-private-vault.lock",
        title: "私密保险库 · 一键锁定",
        subtitle: "立即锁定并断开加密盘",
        icon: "cmd-lock",
        defaultEnabled: true,
        defaultAlias: "pvlock",
        hotkeyScope: "global",
        defaultHotkey: "",
      },
      {
        id: "mod-private-vault.status",
        title: "私密保险库 · 状态",
        subtitle: "查看空间占用、自动锁定倒计时与恢复密钥状态",
        icon: "mod-private-vault",
        defaultEnabled: true,
        defaultAlias: "vault",
        hotkeyScope: "global",
        defaultHotkey: "",
        opensSubView: true,
      },
    ],
    settingsSchema: [
      {
        key: "autoLockEnabled",
        label: "解锁时启用自动锁定",
        description: "解锁后到达设定时间自动锁定加密盘",
        type: "toggle",
        defaultValue: true,
      },
      {
        key: "autoLockMinutes",
        label: "自动锁定时间",
        description: "启用自动锁定时的倒计时分钟数（1–480）",
        type: "number",
        defaultValue: 15,
        min: 1,
        max: 480,
        step: 1,
        unit: "分钟",
      },
      {
        key: "autoLockForceOnIdle",
        label: "锁定时允许安全断开后台索引占用",
        description:
          "手动或自动锁定且没有打开私密盘程序时，安全断开索引服务占用并完成上锁",
        type: "toggle",
        defaultValue: true,
      },
      {
        key: "backupEnabled",
        label: "锁定时自动密文备份",
        description: "开启后按设定间隔自动备份加密盘文件",
        type: "toggle",
        defaultValue: false,
      },
      {
        key: "backupIntervalUnit",
        label: "自动备份间隔单位",
        type: "select",
        defaultValue: "days",
        options: [
          { label: "天", value: "days" },
          { label: "小时", value: "hours" },
        ],
      },
      {
        key: "backupIntervalValue",
        label: "自动备份间隔数值",
        type: "number",
        defaultValue: 7,
        min: 1,
        max: 365,
        step: 1,
      },
      {
        key: "backupKeep",
        label: "自动备份保留份数",
        type: "number",
        defaultValue: 3,
        min: 1,
        max: 50,
        step: 1,
        unit: "份",
      },
      {
        key: "backupDir",
        label: "自动备份输出目录",
        description: "留空则默认保存在加密盘所在文件夹",
        type: "text",
        defaultValue: "",
        placeholder: "留空默认保存在保险库所在目录",
      },
    ],
  },

  queryItemsSync(query, ctx) {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const lower = trimmed.toLowerCase();

    const openAlias = (
      ctx.getCommandAlias("mod-private-vault.open", "pv") || "pv"
    ).toLowerCase();
    const unlockAlias = (
      ctx.getCommandAlias("mod-private-vault.unlock", "unlock") || "unlock"
    ).toLowerCase();
    const lockAlias = (
      ctx.getCommandAlias("mod-private-vault.lock", "pvlock") || "pvlock"
    ).toLowerCase();
    const statusAlias = (
      ctx.getCommandAlias("mod-private-vault.status", "vault") || "vault"
    ).toLowerCase();

    const rows: ResultRowModel[] = [];

    // Direct aliases for unlock / lock / vault
    if (
      ctx.isCommandEnabled("mod-private-vault.unlock") &&
      lower === unlockAlias
    ) {
      rows.push({
        id: "mod-private-vault.unlock.direct",
        moduleId: "mod-private-vault",
        commandId: "mod-private-vault.unlock",
        title: "私密保险库 · 解锁",
        subtitle: "使用密码解锁，或通过 48 位恢复密钥 / .bek 文件应急解锁",
        score: 960,
        icon: "cmd-lock",
        tagText: "保险库",
        badgeText: unlockAlias,
        badgeColor: "#38bdf8",
        hotkey: ctx.getHotkey("mod-private-vault.unlock"),
        primaryActionLabel: "打开解锁",
        onPrimaryAction: () =>
          openVaultWorkbench(ctx, {
            initialTab: "unlock",
            recoveryMode: "password",
          }),
      });
      return rows;
    }

    if (
      ctx.isCommandEnabled("mod-private-vault.lock") &&
      lower === lockAlias
    ) {
      rows.push({
        id: "mod-private-vault.lock.direct",
        moduleId: "mod-private-vault",
        commandId: "mod-private-vault.lock",
        title: "私密保险库 · 一键锁定",
        subtitle: "立即锁定并断开加密盘，完成后会弹出提示",
        score: 960,
        icon: "cmd-lock",
        tagText: "保险库",
        badgeText: lockAlias,
        badgeColor: "#38bdf8",
        hotkey: ctx.getHotkey("mod-private-vault.lock"),
        primaryActionLabel: "立即锁定",
        onPrimaryAction: () => runQuickLock(ctx),
      });
      return rows;
    }

    // "pv" or "vault" prefix + optional subcommand
    const isRootAlias = lower === openAlias || lower === statusAlias;
    const isSubQuery =
      lower.startsWith(`${openAlias} `) || lower.startsWith(`${statusAlias} `);

    if (
      (isRootAlias || isSubQuery) &&
      (ctx.isCommandEnabled("mod-private-vault.open") ||
        ctx.isCommandEnabled("mod-private-vault.status"))
    ) {
      const arg = isSubQuery
        ? lower.slice(lower.indexOf(" ") + 1).trim()
        : "";
      const matched = arg
        ? VAULT_QUICK_ENTRIES.filter(
            (e) =>
              e.subcmd.includes(arg) ||
              e.title.toLowerCase().includes(arg) ||
              e.keywords.some((k) => k.includes(arg))
          )
        : VAULT_QUICK_ENTRIES.slice(0, 6);

      matched.forEach((entry, idx) => {
        rows.push({
          id: `mod-private-vault.entry.${entry.id}`,
          moduleId: "mod-private-vault",
          commandId: entry.isQuickLock
            ? "mod-private-vault.lock"
            : "mod-private-vault.open",
          title: entry.title,
          subtitle: entry.subtitle,
          score: 940 - idx * 10,
          icon: entry.isQuickLock ? "cmd-lock" : "mod-private-vault",
          tagText: "保险库",
          badgeText: entry.isQuickLock ? "一键锁定" : `${openAlias} ${entry.subcmd}`,
          badgeColor: "#38bdf8",
          primaryActionLabel: entry.isQuickLock ? "立即锁定" : "打开",
          onPrimaryAction: () =>
            entry.isQuickLock
              ? runQuickLock(ctx)
              : openVaultWorkbench(ctx, entry.payload),
        });
      });
      return rows;
    }

    // Natural Chinese keyword hits
    const zhTriggers = ["保险库", "私密盘", "私密保险库", "恢复密钥", "容器扩容", "容器备份", "保险库诊断"];
    if (zhTriggers.some((k) => lower.includes(k))) {
      const filtered = VAULT_QUICK_ENTRIES.filter(
        (e) =>
          e.title.toLowerCase().includes(lower) ||
          e.keywords.some((k) => lower.includes(k) || k.includes(lower))
      );
      const list = filtered.length > 0 ? filtered : VAULT_QUICK_ENTRIES.slice(0, 3);
      list.slice(0, 5).forEach((entry, idx) => {
        rows.push({
          id: `mod-private-vault.zh.${entry.id}`,
          moduleId: "mod-private-vault",
          commandId: "mod-private-vault.open",
          title: entry.title,
          subtitle: entry.subtitle,
          score: 860 - idx * 10,
          icon: "mod-private-vault",
          tagText: "保险库",
          badgeText: openAlias,
          badgeColor: "#38bdf8",
          primaryActionLabel: entry.isQuickLock ? "立即锁定" : "打开",
          onPrimaryAction: () =>
            entry.isQuickLock
              ? runQuickLock(ctx)
              : openVaultWorkbench(ctx, entry.payload),
        });
      });
    }

    return rows;
  },

  executeCommand(commandId, _arg, ctx) {
    if (commandId === "mod-private-vault.lock") {
      return runQuickLock(ctx);
    }
    if (commandId === "mod-private-vault.unlock") {
      openVaultWorkbench(ctx, { initialTab: "unlock", recoveryMode: "password" });
      return;
    }
    openVaultWorkbench(ctx, { initialTab: "status" });
  },
};
