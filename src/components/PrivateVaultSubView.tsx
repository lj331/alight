import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  AppSettings,
  ConfirmOptions,
  VaultJobResult,
  VaultProbeResult,
  VaultRemovableDrive,
} from "../core/types";
import { isImeComposing } from "../core/keyboard";
import {
  formatRecoveryKey48,
  formatVaultCountdown,
  formatVaultUsedSize,
  isAsciiAbsolutePath,
  normalizeVhdxPath,
  type VaultInitialPayload,
  type VaultManageSection,
  type VaultTabId,
} from "../modules/private-vault";
import { ModuleIcon } from "./ModuleIcon";
import { OverlayScrollbar } from "./OverlayScrollbar";
import { KiteSelect } from "./KiteSelect";
import { KiteCheckbox } from "./KiteControls";

interface PrivateVaultSubViewProps {
  settings: AppSettings;
  payload?: VaultInitialPayload;
  isConfirmOpen: boolean;
  onBack: () => void;
  onShowToast: (text: string, warn?: boolean, durationMs?: number) => void;
  onRequestConfirm?: (options: ConfirmOptions | string) => Promise<boolean>;
}

const VAULT_TABS: Array<{ id: VaultTabId; label: string }> = [
  { id: "status", label: "状态" },
  { id: "unlock", label: "解锁" },
  { id: "manage", label: "维护" },
  { id: "recovery", label: "恢复密钥" },
  { id: "diagnose", label: "运行检查" },
  { id: "setup", label: "创建/移除" },
];

const MANAGE_SECTIONS: Array<{ id: VaultManageSection; label: string }> = [
  { id: "change-password", label: "修改密码" },
  { id: "resize", label: "扩容" },
  { id: "backup", label: "整份备份" },
  { id: "add", label: "移入文件夹" },
  { id: "remove", label: "取出文件夹" },
];

function extractBaseName(filePath: string | null | undefined): string {
  if (!filePath) return "Private.vhdx";
  const parts = filePath.replace(/\//g, "\\").split("\\");
  return parts[parts.length - 1] || "Private.vhdx";
}

function extractDirName(filePath: string | null | undefined): string {
  if (!filePath) return "";
  const norm = filePath.replace(/\//g, "\\");
  const idx = norm.lastIndexOf("\\");
  return idx > 0 ? norm.slice(0, idx) : norm;
}

function extractRecoveryKeyText(res: VaultJobResult): string | null {
  const data = res.data ?? {};
  const candidate =
    (typeof data.recoveryKey === "string" && data.recoveryKey) ||
    (typeof data.key === "string" && data.key) ||
    (typeof data.recoveryPassword === "string" && data.recoveryPassword) ||
    "";
  return candidate.trim() || null;
}

export const PrivateVaultSubView: React.FC<PrivateVaultSubViewProps> = ({
  settings,
  payload,
  isConfirmOpen,
  onBack,
  onShowToast,
  onRequestConfirm,
}) => {
  const [tab, setTab] = useState<VaultTabId>(payload?.initialTab ?? "status");
  const [manageSection, setManageSection] = useState<VaultManageSection>(
    payload?.manageSection ?? "change-password"
  );
  const [probe, setProbe] = useState<VaultProbeResult | null>(null);
  const [loadingProbe, setLoadingProbe] = useState(true);
  const [busyText, setBusyText] = useState<string | null>(null);
  const [canForceLock, setCanForceLock] = useState(false);
  const [isWindowVisible, setIsWindowVisible] = useState(true);
  const [notice, setNotice] = useState<{
    kind: "ok" | "warn" | "error";
    text: string;
  } | null>(null);
  const bodyViewportRef = useRef<HTMLDivElement | null>(null);

  // Unlock form (never persisted)
  const [unlockMode, setUnlockMode] = useState<"password" | "recovery">(
    payload?.recoveryMode ?? "password"
  );
  const [unlockPassword, setUnlockPassword] = useState("");
  const [unlockRecoveryInput, setUnlockRecoveryInput] = useState("");
  const [unlockOpenExplorer, setUnlockOpenExplorer] = useState(true);

  // Change password form
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");

  // Resize form
  const [resizeGb, setResizeGb] = useState("");
  const [resizePassword, setResizePassword] = useState("");

  // Backup form
  const [backupTargetPath, setBackupTargetPath] = useState("");

  // Add / Remove directory forms
  const [addSourceDir, setAddSourceDir] = useState("");
  const [addTargetName, setAddTargetName] = useState("");
  const [removeSourceDir, setRemoveSourceDir] = useState("");
  const [removeTargetDir, setRemoveTargetDir] = useState("");

  // Recovery forms & inline unlock gate
  const [removableDrives, setRemovableDrives] = useState<VaultRemovableDrive[]>([]);
  const [usbLetter, setUsbLetter] = useState("");
  const [recoveryOutput, setRecoveryOutput] = useState<string | null>(null);
  const [protectorsText, setProtectorsText] = useState<string | null>(null);
  const [gateAction, setGateAction] = useState<
    null | "recovery-export" | "recovery-usb" | "protectors" | "recovery-rotate"
  >(null);
  const [gatePassword, setGatePassword] = useState("");

  // Diagnose report
  const [diagnoseReport, setDiagnoseReport] = useState<string | null>(null);

  // Setup, Attach Existing & Uninstall
  const [setupMode, setSetupMode] = useState<"create" | "attach">("create");
  const [setupVhdPath, setSetupVhdPath] = useState("D:\\Private.vhdx");
  const [setupLetter, setSetupLetter] = useState("V");
  const [setupLabel, setSetupLabel] = useState("Private");
  const [setupSizeGb, setSetupSizeGb] = useState("20");
  const [setupPassword, setSetupPassword] = useState("");
  const [setupConfirmPassword, setSetupConfirmPassword] = useState("");
  const [setupRiskAccepted, setSetupRiskAccepted] = useState(false);
  const [setupRecoveryResult, setSetupRecoveryResult] = useState<string | null>(null);
  const [attachVhdPath, setAttachVhdPath] = useState("");
  const [attachLetter, setAttachLetter] = useState("V");
  const [attachLabel, setAttachLabel] = useState("私密空间");
  const [attachSizeGb, setAttachSizeGb] = useState("100");
  const [bootstrapPolling, setBootstrapPolling] = useState(false);
  const [uninstallDeleteData, setUninstallDeleteData] = useState(false);
  const [uninstallConfirmName, setUninstallConfirmName] = useState("");
  const [nowMs, setNowMs] = useState(() => Date.now());

  const mountedRef = useRef(true);

  const vaultCfg = settings.modules["mod-private-vault"]?.config ?? {};
  const autoLockEnabled = vaultCfg.autoLockEnabled !== false;
  const autoLockMinutes = Number(vaultCfg.autoLockMinutes) || 15;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshProbe = useCallback(async (silent = false) => {
    if (!silent) setLoadingProbe(true);
    try {
      const res = await invoke<VaultProbeResult>("vault_probe");
      if (!mountedRef.current) return;
      setProbe(res);
      if (res.vhdPath && !backupTargetPath) {
        const dir = extractDirName(res.vhdPath);
        const base = extractBaseName(res.vhdPath).replace(/\.vhdx$/i, "");
        setBackupTargetPath(`${dir}\\${base}-backup.vhdx`);
      }
      if (res.sizeLimitGb && !resizeGb) {
        setResizeGb(String(Math.ceil(res.sizeLimitGb) + 10));
      }
      if (res.engineTaskOk && bootstrapPolling) {
        setBootstrapPolling(false);
        setNotice({ kind: "ok", text: "保险库后台服务已准备就绪。" });
      }
      if (res.bootstrapFatal && bootstrapPolling) {
        setBootstrapPolling(false);
        setNotice({ kind: "error", text: `初始化服务失败：${res.bootstrapFatal}` });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setNotice({ kind: "error", text: `状态读取失败：${msg}` });
    } finally {
      if (mountedRef.current && !silent) setLoadingProbe(false);
    }
  }, [backupTargetPath, bootstrapPolling, resizeGb]);

  useEffect(() => {
    void refreshProbe();
  }, []);

  useEffect(() => {
    if (!bootstrapPolling || !isWindowVisible) return;
    const id = window.setInterval(() => void refreshProbe(true), 3000);
    return () => window.clearInterval(id);
  }, [bootstrapPolling, isWindowVisible, refreshProbe]);

  useEffect(() => {
    if (!isWindowVisible || tab !== "status" || !probe?.unlocked || !probe.autolockDeadline) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isWindowVisible, probe?.autolockDeadline, probe?.unlocked, tab]);

  useEffect(() => {
    let active = true;
    const unlisteners: Array<() => void> = [];
    const register = (p: Promise<() => void>) => {
      p.then((fn) => {
        if (active) unlisteners.push(fn);
        else fn();
      }).catch(() => {});
    };

    register(
      listen("launcher://vault-bootstrap-done", () => {
        if (!active) return;
        setBootstrapPolling(false);
        void refreshProbe(true);
      })
    );
    register(
      listen("launcher://hidden", () => {
        if (!active) return;
        setIsWindowVisible(false);
        setUnlockPassword("");
        setUnlockRecoveryInput("");
        setGatePassword("");
        setGateAction(null);
        setOldPassword("");
        setNewPassword("");
        setConfirmNewPassword("");
        setResizePassword("");
        setSetupPassword("");
        setSetupConfirmPassword("");
      })
    );
    const handleShown = () => {
      if (!active) return;
      setIsWindowVisible(true);
      void refreshProbe(true);
    };
    register(listen("launcher://shown", handleShown));
    register(listen("launcher://main-shown", handleShown));

    return () => {
      active = false;
      for (const fn of unlisteners) {
        try {
          fn();
        } catch {
          // ignore
        }
      }
    };
  }, [refreshProbe]);

  const refreshRemovable = useCallback(async () => {
    try {
      const list = await invoke<VaultRemovableDrive[]>("vault_list_removable_drives");
      if (!mountedRef.current) return;
      setRemovableDrives(list);
      if (list.length > 0 && !usbLetter) {
        setUsbLetter(list[0].letter);
      }
    } catch {
      // ignore
    }
  }, [usbLetter]);

  useEffect(() => {
    if (tab === "recovery") {
      void refreshRemovable();
    }
  }, [tab, refreshRemovable]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e) || isConfirmOpen) return;
      if (e.key === "Escape") {
        if (document.querySelector(".kite-select-menu")) return;
        e.preventDefault();
        e.stopPropagation();
        if (gateAction) {
          setGateAction(null);
          setGatePassword("");
          return;
        }
        onBack();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [gateAction, isConfirmOpen, onBack]);

  const copyText = useCallback(
    async (text: string, label: string) => {
      try {
        await invoke("copy_to_clipboard", { text });
        onShowToast(`已复制${label}`);
      } catch {
        onShowToast("复制失败", true);
      }
    },
    [onShowToast]
  );

  const submitJob = useCallback(
    async (
      action: string,
      params: Record<string, unknown>,
      label: string
    ): Promise<VaultJobResult | null> => {
      setBusyText(label);
      setNotice(null);
      try {
        const res = await invoke<VaultJobResult>("vault_submit_job", {
          action,
          params,
        });
        if (!mountedRef.current) return null;
        return res;
      } catch (err) {
        if (!mountedRef.current) return null;
        const msg = err instanceof Error ? err.message : String(err);
        setNotice({ kind: "error", text: msg });
        return null;
      } finally {
        if (mountedRef.current) setBusyText(null);
      }
    },
    []
  );

  const runVaultJobWithNotice = useCallback(
    async (
      action: string,
      params: Record<string, unknown>,
      busyLabel: string,
      opts: {
        fallbackOk: string;
        fallbackErrPrefix: string;
        onAfterSubmit?: () => void;
        onSuccess?: () => void;
      }
    ) => {
      const res = await submitJob(action, params, busyLabel);
      opts.onAfterSubmit?.();
      if (!res) return;
      if (res.status === "OK") {
        opts.onSuccess?.();
        setNotice({ kind: "ok", text: res.message || opts.fallbackOk });
        await refreshProbe(true);
      } else {
        setNotice({
          kind: "error",
          text: res.message || `${opts.fallbackErrPrefix}（${res.status}）`,
        });
      }
    },
    [refreshProbe, submitJob]
  );

  const syncSettingsSafe = useCallback(async () => {
    try {
      await invoke("vault_sync_engine_settings");
    } catch {
      // best effort
    }
  }, []);

  useEffect(() => {
    if (bodyViewportRef.current) {
      bodyViewportRef.current.scrollTop = 0;
    }
  }, [tab, manageSection]);

  useEffect(() => {
    setCanForceLock(false);
  }, [tab]);

  useEffect(() => {
    if (!probe?.unlocked && canForceLock) {
      setCanForceLock(false);
    }
  }, [canForceLock, probe?.unlocked]);

  const handleLock = useCallback(async (force = false) => {
    const res = await submitJob(
      "lock",
      force ? { force: true } : {},
      force ? "正在安全断开占用并锁定保险库…" : "正在锁定并关闭保险库…"
    );
    if (!res) return;
    if (res.status === "OK") {
      setCanForceLock(false);
      if (res.message.includes("卸载失败")) {
        setNotice({ kind: "warn", text: `已锁定，但退出时出现提示：${res.message}` });
        onShowToast("已锁定（存在提示）", true, 4000);
      } else {
        setNotice({ kind: "ok", text: res.message || "私密保险库已安全锁定。" });
        onShowToast(force ? "已安全断开占用并锁定" : "已锁定");
      }
      await refreshProbe(true);
    } else if (res.status === "OCCUPIED" || Boolean(res.data?.canForce)) {
      setCanForceLock(true);
      setNotice({
        kind: "warn",
        text: res.message || "私密盘正被占用，常规锁定失败。",
      });
    } else {
      setCanForceLock(false);
      setNotice({ kind: "error", text: res.message || `锁定失败（${res.status}）` });
    }
  }, [onShowToast, refreshProbe, submitJob]);

  const handleUnlock = useCallback(async () => {
    await syncSettingsSafe();
    const lockMins = autoLockEnabled ? autoLockMinutes : 0;
    if (unlockMode === "password") {
      if (!unlockPassword) {
        setNotice({ kind: "warn", text: "请输入解锁密码。" });
        return;
      }
      const res = await submitJob(
        "unlock",
        {
          password: unlockPassword,
          autoLockMinutes: lockMins,
          openExplorer: unlockOpenExplorer,
        },
        "正在解锁保险库…"
      );
      setUnlockPassword("");
      if (!res) return;
      if (res.status === "OK") {
        setNotice({ kind: "ok", text: res.message || "解锁成功。" });
        onShowToast("保险库已解锁");
        await refreshProbe(true);
        setTab("status");
      } else {
        setNotice({
          kind: res.status === "BAD_PASSWORD" ? "warn" : "error",
          text: res.message || `解锁失败（${res.status}）`,
        });
      }
      return;
    }

    const raw = unlockRecoveryInput.trim();
    if (!raw) {
      setNotice({ kind: "warn", text: "请输入 48 位恢复密钥或密钥文件路径。" });
      return;
    }
    const isBekPath = /\.bek$/i.test(raw) || /^[A-Za-z]:[\\/]/.test(raw);
    const formattedKey = isBekPath ? null : formatRecoveryKey48(raw);
    if (!isBekPath && !formattedKey) {
      setNotice({
        kind: "warn",
        text: "格式不正确：请输入 48 位数字恢复密钥（可带横杠）或密钥文件的完整路径。",
      });
      return;
    }
    const res = await submitJob(
      "unlock-recovery",
      isBekPath
        ? { bekPath: raw, autoLockMinutes: lockMins, openExplorer: unlockOpenExplorer }
        : { recoveryPassword: formattedKey, autoLockMinutes: lockMins, openExplorer: unlockOpenExplorer },
      "正在使用恢复密钥解锁…"
    );
    setUnlockRecoveryInput("");
    if (!res) return;
    if (res.status === "OK") {
      setNotice({ kind: "ok", text: res.message || "应急解锁成功。" });
      onShowToast("应急解锁成功");
      await refreshProbe(true);
      setTab("status");
    } else {
      setNotice({ kind: "error", text: res.message || `应急解锁失败（${res.status}）` });
    }
  }, [
    autoLockEnabled,
    autoLockMinutes,
    onShowToast,
    refreshProbe,
    submitJob,
    syncSettingsSafe,
    unlockMode,
    unlockOpenExplorer,
    unlockPassword,
    unlockRecoveryInput,
  ]);

  const handleChangePassword = useCallback(async () => {
    if (!oldPassword) {
      setNotice({ kind: "warn", text: "请输入当前旧密码。" });
      return;
    }
    if (newPassword.length < 4) {
      setNotice({ kind: "warn", text: "新密码至少需要 4 个字符。" });
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setNotice({ kind: "warn", text: "两次输入的新密码不一致。" });
      return;
    }
    const res = await submitJob(
      "change-password",
      { oldPassword, newPassword },
      "正在更新解锁密码…"
    );
    setOldPassword("");
    setNewPassword("");
    setConfirmNewPassword("");
    if (!res) return;
    if (res.status === "OK") {
      const oldKept = Boolean(res.data?.oldKept);
      setNotice({
        kind: oldKept ? "warn" : "ok",
        text: oldKept
          ? `${res.message || "新密码已生效"}（提示：系统仍保留旧密码，建议运行检查确认）`
          : res.message || "密码修改成功。",
      });
      await refreshProbe(true);
    } else {
      setNotice({ kind: "error", text: res.message || `修改密码失败（${res.status}）` });
    }
  }, [confirmNewPassword, newPassword, oldPassword, refreshProbe, submitJob]);

  const handleResize = useCallback(async () => {
    if (probe?.unlocked) {
      setNotice({ kind: "warn", text: "请先锁定保险库后再调整容量。" });
      return;
    }
    const targetGb = Math.round(Number(resizeGb));
    const currentGb = probe?.sizeLimitGb ?? 0;
    if (!Number.isFinite(targetGb) || targetGb <= currentGb) {
      setNotice({
        kind: "warn",
        text: `目标容量必须大于当前上限（${currentGb} GB），容量只能调大不能缩小。`,
      });
      return;
    }
    if (!resizePassword) {
      setNotice({ kind: "warn", text: "请输入解锁密码以确认调整容量。" });
      return;
    }
    await runVaultJobWithNotice(
      "resize",
      { sizeGB: targetGb, password: resizePassword },
      "正在扩大保险库容量…",
      {
        fallbackOk: `已扩容至 ${targetGb} GB。`,
        fallbackErrPrefix: "扩容失败",
        onAfterSubmit: () => setResizePassword(""),
      }
    );
  }, [probe?.sizeLimitGb, probe?.unlocked, resizeGb, resizePassword, runVaultJobWithNotice]);

  const handleBackup = useCallback(async () => {
    if (probe?.unlocked) {
      setNotice({ kind: "warn", text: "请先锁定保险库后再进行整份备份。" });
      return;
    }
    const target = backupTargetPath.trim();
    if (!target) {
      setNotice({ kind: "warn", text: "请填写备份输出路径。" });
      return;
    }
    await runVaultJobWithNotice(
      "backup",
      { targetPath: target, destination: target },
      "正在备份保险库文件（文件较大时请耐心等待）…",
      { fallbackOk: "保险库整份备份完成。", fallbackErrPrefix: "备份失败" }
    );
  }, [backupTargetPath, probe?.unlocked, runVaultJobWithNotice]);

  const handleAddDir = useCallback(async () => {
    if (!addSourceDir.trim()) {
      setNotice({ kind: "warn", text: "请选择要移入保险库的本地文件夹。" });
      return;
    }
    if (onRequestConfirm) {
      const ok = await onRequestConfirm({
        title: "确认移入私密保险库",
        message: `确定将「${addSourceDir.trim()}」移入保险库吗？原位置的文件会直接清除且不会进入回收站。`,
        confirmLabel: "确认移入",
        danger: true,
      });
      if (!ok) return;
    }
    await runVaultJobWithNotice(
      "add",
      { sourcePath: addSourceDir.trim(), targetName: addTargetName.trim() },
      "正在移动文件夹到保险库…",
      {
        fallbackOk: "文件夹已移入保险库。",
        fallbackErrPrefix: "移入失败",
        onSuccess: () => {
          setAddSourceDir("");
          setAddTargetName("");
        },
      }
    );
  }, [addSourceDir, addTargetName, onRequestConfirm, runVaultJobWithNotice]);

  const handleRemoveDir = useCallback(async () => {
    const src = removeSourceDir.trim();
    const dst = removeTargetDir.trim();
    const expectedPrefix = probe?.letter ? `${probe.letter.toUpperCase()}\\` : "";
    if (!src || (expectedPrefix && !src.toUpperCase().startsWith(expectedPrefix))) {
      setNotice({
        kind: "warn",
        text: expectedPrefix
          ? `源文件夹必须位于保险库盘符 ${expectedPrefix} 下。`
          : "请先确认保险库已解锁并选择源文件夹。",
      });
      return;
    }
    if (!dst) {
      setNotice({ kind: "warn", text: "请指定本地保存路径（需填写尚未创建的文件夹路径）。" });
      return;
    }
    await runVaultJobWithNotice(
      "remove",
      { innerPath: src, targetPath: dst },
      "正在取出文件夹到本地…",
      {
        fallbackOk: "文件夹已移出到本地。",
        fallbackErrPrefix: "取出失败",
        onSuccess: () => {
          setRemoveSourceDir("");
          setRemoveTargetDir("");
        },
      }
    );
  }, [probe?.letter, removeSourceDir, removeTargetDir, runVaultJobWithNotice]);

  const runRecoveryAction = useCallback(
    async (
      action: "recovery-export" | "recovery-usb" | "protectors" | "recovery-rotate",
      skipGate = false
    ) => {
      if (action === "recovery-rotate" && !skipGate && onRequestConfirm) {
        const ok = await onRequestConfirm({
          title: "确认更换恢复密钥",
          message:
            "更换后将生成新的 48 位恢复密钥，旧的 48 位恢复密钥立即作废且无法再用于解锁。确定继续吗？",
          confirmLabel: "确认更换",
          danger: true,
        });
        if (!ok) return;
      }
      if (!skipGate && !probe?.unlocked) {
        setGateAction(action);
        return;
      }
      if (action === "recovery-usb" && !usbLetter) {
        setNotice({ kind: "warn", text: "未选中可用的 U 盘可移动驱动器。" });
        return;
      }
      const params =
        action === "recovery-usb"
          ? { bekPath: `${usbLetter}\\VaultRecovery.bek` }
          : {};
      const labelMap = {
        "recovery-export": "正在导出 48 位恢复密钥…",
        "recovery-usb": "正在写入 U 盘恢复密钥文件…",
        protectors: "正在读取解锁方式信息…",
        "recovery-rotate": "正在更换新的 48 位恢复密钥…",
      };
      const res = await submitJob(action, params, labelMap[action]);
      if (!res) return;
      if (res.status !== "OK") {
        setNotice({ kind: "error", text: res.message || `操作失败（${res.status}）` });
        return;
      }
      if (action === "protectors") {
        const pretty =
          typeof res.data?.report === "string"
            ? res.data.report
            : JSON.stringify(res.data ?? {}, null, 2);
        setProtectorsText(pretty);
        setNotice({ kind: "ok", text: res.message || "已获取解锁方式信息。" });
      } else {
        const key = extractRecoveryKeyText(res);
        if (key) setRecoveryOutput(key);
        setNotice({ kind: "ok", text: res.message || "操作完成。" });
      }
      await refreshProbe(true);
    },
    [onRequestConfirm, probe?.unlocked, refreshProbe, submitJob, usbLetter]
  );

  const handleGateUnlockAndContinue = useCallback(async () => {
    if (!gateAction || !gatePassword) return;
    const pendingAct = gateAction;
    await syncSettingsSafe();
    const res = await submitJob(
      "unlock",
      {
        password: gatePassword,
        autoLockMinutes: autoLockEnabled ? autoLockMinutes : 0,
        openExplorer: false,
      },
      "正在验证密码并临时解锁…"
    );
    setGatePassword("");
    if (!res) return;
    if (res.status !== "OK") {
      setNotice({ kind: "error", text: res.message || "解锁失败，无法继续。" });
      return;
    }
    setGateAction(null);
    await refreshProbe(true);
    await runRecoveryAction(pendingAct, true);
  }, [
    autoLockEnabled,
    autoLockMinutes,
    gateAction,
    gatePassword,
    refreshProbe,
    runRecoveryAction,
    submitJob,
    syncSettingsSafe,
  ]);

  const handleDiagnose = useCallback(async () => {
    const res = await submitJob("diagnose", {}, "正在进行运行检查…");
    if (!res) return;
    const report =
      (typeof res.data?.report === "string" && res.data.report) ||
      (typeof res.data?.markdown === "string" && res.data.markdown) ||
      res.message ||
      JSON.stringify(res.data ?? {}, null, 2);
    setDiagnoseReport(report);
    setNotice({
      kind: res.status === "OK" ? "ok" : "warn",
      text: res.status === "OK" ? "运行检查完成。" : res.message,
    });
  }, [submitJob]);

  const handleBootstrap = useCallback(async () => {
    try {
      await invoke("vault_trigger_bootstrap");
      setBootstrapPolling(true);
      setNotice({
        kind: "ok",
        text: "已发起管理员权限确认请求，请在系统弹窗中点击“是”；页面将每 3 秒自动检查一次…",
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setNotice({ kind: "error", text: msg });
    }
  }, []);

  const handleSetup = useCallback(async () => {
    const normPath = normalizeVhdxPath(setupVhdPath);
    if (!isAsciiAbsolutePath(normPath)) {
      setNotice({
        kind: "warn",
        text: "保险库加密文件保存路径必须仅包含英文字母和常见符号，例如 D:\\Private",
      });
      return;
    }
    const letter = setupLetter.trim().replace(/[:\\/]/g, "").toUpperCase();
    if (!/^[D-Z]$/.test(letter)) {
      setNotice({ kind: "warn", text: "挂载盘符请填写 D–Z 中的单个英文字母。" });
      return;
    }
    const sizeGB = Math.round(Number(setupSizeGb));
    if (!Number.isFinite(sizeGB) || sizeGB < 1) {
      setNotice({ kind: "warn", text: "容量上限需为 ≥ 1 的整数 GB。" });
      return;
    }
    if (setupPassword.length < 4) {
      setNotice({ kind: "warn", text: "解锁密码至少需要 4 个字符。" });
      return;
    }
    if (setupPassword !== setupConfirmPassword) {
      setNotice({ kind: "warn", text: "两次输入的密码不一致。" });
      return;
    }
    if (!setupRiskAccepted) {
      setNotice({ kind: "warn", text: "请先勾选风险知悉确认框。" });
      return;
    }
    await syncSettingsSafe();
    const res = await submitJob(
      "setup",
      {
        containerPath: normPath,
        letter,
        label: setupLabel.trim() || "Private",
        sizeGB,
        password: setupPassword,
      },
      "正在创建并加密保险库文件…"
    );
    setSetupPassword("");
    setSetupConfirmPassword("");
    if (!res) return;
    if (res.status === "OK") {
      const key = extractRecoveryKeyText(res);
      if (key) setSetupRecoveryResult(key);
      setNotice({
        kind: "ok",
        text: res.message || "私密保险库创建完成，请务必妥善保存 48 位恢复密钥！",
      });
      await refreshProbe(true);
    } else {
      setNotice({ kind: "error", text: res.message || `初始化失败（${res.status}）` });
    }
  }, [
    refreshProbe,
    setupConfirmPassword,
    setupLabel,
    setupLetter,
    setupPassword,
    setupRiskAccepted,
    setupSizeGb,
    setupVhdPath,
    submitJob,
    syncSettingsSafe,
  ]);

  const expectedContainerName = useMemo(
    () => extractBaseName(probe?.vhdPath),
    [probe?.vhdPath]
  );

  const canConfirmUninstall =
    !uninstallDeleteData ||
    uninstallConfirmName.trim().toLowerCase() ===
      expectedContainerName.toLowerCase();

  const handlePickAttachVhdx = useCallback(async () => {
    try {
      const picked = await invoke<string | null>("pick_local_vhdx");
      if (picked) {
        setAttachVhdPath(picked);
        setNotice(null);
        try {
          const sizeGb = await invoke<number | null>("vault_inspect_vhdx_size", {
            path: picked,
          });
          if (mountedRef.current && typeof sizeGb === "number" && Number.isFinite(sizeGb) && sizeGb > 0) {
            setAttachSizeGb(String(Math.round(sizeGb * 10) / 10));
          }
        } catch {
          // ignore size probe failure
        }
      }
    } catch (err) {
      setNotice({ kind: "error", text: String(err) });
    }
  }, []);

  const handleAttachExisting = useCallback(async () => {
    const cleanPath = attachVhdPath.trim().replace(/^["']|["']$/g, "");
    if (!isAsciiAbsolutePath(cleanPath) || !/\.vhdx$/i.test(cleanPath)) {
      setNotice({
        kind: "warn",
        text: "请选择路径仅包含英文字母的已有保险库加密文件",
      });
      return;
    }
    const letter = attachLetter.trim().replace(/[:\\/]/g, "").toUpperCase();
    if (!/^[D-Z]$/.test(letter)) {
      setNotice({ kind: "warn", text: "挂载盘符请填写 D–Z 中的单个英文字母。" });
      return;
    }
    const sizeGb = Number(attachSizeGb);
    if (!Number.isFinite(sizeGb) || sizeGb < 1) {
      setNotice({ kind: "warn", text: "容量上限需为 ≥ 1 的数字 GB。" });
      return;
    }
    setBusyText("正在关联已有保险库文件…");
    setNotice(null);
    try {
      const nextProbe = await invoke<VaultProbeResult>("vault_attach_existing", {
        vhdPath: cleanPath,
        letter,
        label: attachLabel.trim() || "私密空间",
        sizeGb,
      });
      if (!mountedRef.current) return;
      setProbe(nextProbe);
      setNotice({
        kind: "ok",
        text: `已关联已有保险库文件 ${cleanPath}（原文件未改动）。请确认后台服务已就绪后即可解锁使用。`,
      });
      onShowToast("已关联已有保险库");
    } catch (err) {
      if (!mountedRef.current) return;
      setNotice({ kind: "error", text: err instanceof Error ? err.message : String(err) });
    } finally {
      if (mountedRef.current) setBusyText(null);
    }
  }, [attachLabel, attachLetter, attachSizeGb, attachVhdPath, onShowToast]);

  const handleUninstall = useCallback(async () => {
    if (!canConfirmUninstall) {
      setNotice({
        kind: "warn",
        text: `请输入完整保险库文件名「${expectedContainerName}」以确认删除数据。`,
      });
      return;
    }
    await runVaultJobWithNotice(
      "uninstall",
      {
        deleteData: uninstallDeleteData,
        confirmText: uninstallConfirmName.trim(),
      },
      "正在停用并移除保险库服务…",
      {
        fallbackOk: "已完成移除。",
        fallbackErrPrefix: "移除失败",
        onSuccess: () => {
          setUninstallConfirmName("");
          setUninstallDeleteData(false);
        },
      }
    );
  }, [canConfirmUninstall, expectedContainerName, runVaultJobWithNotice, uninstallConfirmName, uninstallDeleteData]);

  const statusBadge = useMemo(() => {
    if (!probe) return { cls: "", text: "检查中…" };
    if (probe.pendingJob || busyText) return { cls: "is-warn", text: "处理中" };
    if (probe.unlocked)
      return { cls: "is-ok", text: `已解锁 ${probe.letter ?? ""}` };
    if (probe.orphanConfig) return { cls: "is-warn", text: "配置异常" };
    if (probe.repairNeeded) return { cls: "is-warn", text: "需修复服务" };
    if (!probe.containerExists) return { cls: "", text: "未初始化" };
    return { cls: "", text: "已锁定" };
  }, [busyText, probe]);

  const usedPercent = useMemo(() => {
    if (!probe?.volumeUsedGb || probe.volumeFreeGb === null) return 0;
    const total = probe.volumeUsedGb + probe.volumeFreeGb;
    if (total <= 0) return 0;
    return Math.min(100, Math.round((probe.volumeUsedGb / total) * 100));
  }, [probe]);

  return (
    <div className="subview-shell">
      <div className="subview-header" data-tauri-drag-region>
        <button
          type="button"
          className="subview-back-btn"
          title="返回主搜索 (Esc / Backspace)"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onBack}
        >
          ←
        </button>
        <ModuleIcon iconKey="mod-private-vault" size="sm" tile />
        <span className="subview-title">私密保险库</span>
        <span className={`sv-pill ${statusBadge.cls}`}>{statusBadge.text}</span>
        <div className="subview-spacer" />
        <button
          type="button"
          className="btn-mini"
          disabled={Boolean(busyText) || loadingProbe}
          onClick={() => void refreshProbe()}
        >
          {loadingProbe ? "检查中…" : "刷新"}
        </button>
        {probe?.unlocked ? (
          <button
            type="button"
            className="btn-mini is-danger"
            disabled={Boolean(busyText)}
            onClick={() => void handleLock()}
          >
            锁定
          </button>
        ) : probe?.containerExists ? (
          <button
            type="button"
            className="btn-mini"
            disabled={Boolean(busyText)}
            onClick={() => setTab("unlock")}
          >
            解锁
          </button>
        ) : null}
      </div>

      <div className="sv-tabs">
        {VAULT_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`sv-tab ${tab === t.id ? "is-active" : ""}`}
            onClick={() => {
              setTab(t.id);
              setNotice(null);
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      <OverlayScrollbar viewportRef={bodyViewportRef}>
        <div className="sv-body">
          {(busyText || notice) && (
            <div
              className={`sv-banner ${
                busyText
                  ? "is-info"
                  : notice?.kind === "ok"
                  ? "is-ok"
                  : notice?.kind === "warn"
                  ? "is-warn"
                  : "is-error"
              }`}
              style={
                !busyText && notice && canForceLock && probe?.unlocked
                  ? {
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      flexWrap: "wrap",
                    }
                  : undefined
              }
            >
              <span style={{ flex: "1 1 220px" }}>{busyText || notice?.text}</span>
              {!busyText && notice && canForceLock && probe?.unlocked && (
                <button
                  type="button"
                  className="btn-mini is-danger"
                  style={{ flexShrink: 0 }}
                  onClick={() => void handleLock(true)}
                >
                  强制锁定
                </button>
              )}
            </div>
          )}

          {tab === "status" && (
            <div className="sv-stack">
              <div className="sv-kv-grid">
                <div className="sv-kv">
                  <span className="sv-kv-label">保险库状态</span>
                  <span className="sv-kv-val">
                    {probe?.unlocked
                      ? `已解锁（${probe.letter} 盘）`
                      : probe?.containerExists
                      ? probe.attached
                        ? "状态异常（已连接但未解锁）"
                        : "已安全锁定"
                      : probe?.orphanConfig
                      ? "找不到保险库文件"
                      : "尚未初始化"}
                  </span>
                </div>
                <div className="sv-kv">
                  <span className="sv-kv-label">保险库后台服务</span>
                  <span className="sv-kv-val">
                    {probe?.engineTaskOk ? "已就绪" : "未启用（需授权）"}
                  </span>
                </div>
                <div className="sv-kv">
                  <span className="sv-kv-label">已用 / 总容量</span>
                  <span className="sv-kv-val tabular-nums">
                    {formatVaultUsedSize(probe?.fileUsedMb)} /{" "}
                    {probe?.sizeLimitGb ? `${probe.sizeLimitGb} GB` : "—"}
                  </span>
                </div>
                <div className="sv-kv">
                  <span className="sv-kv-label">自动锁定</span>
                  <span className="sv-kv-val tabular-nums">
                    {formatVaultCountdown(
                      probe?.autolockDeadline,
                      nowMs,
                      Boolean(probe?.unlocked),
                      autoLockEnabled,
                      autoLockMinutes,
                      probe?.autolockFailedAt,
                      probe?.autolockFailedReason
                    )}
                  </span>
                </div>
                <div className="sv-kv">
                  <span className="sv-kv-label">恢复密钥导出</span>
                  <span className="sv-kv-val">
                    {probe?.recoveryKeyFiles.length
                      ? `${probe.recoveryKeyFiles.length} 份文件`
                      : "未发现导出文件"}
                  </span>
                </div>
                <div className="sv-kv">
                  <span className="sv-kv-label">整份备份</span>
                  <span className="sv-kv-val">
                    {probe?.backupCount ?? 0} 份（U 盘密钥：
                    {probe?.bekExists ? "已插入" : probe?.bekPath ? "未插入" : "未设置"}）
                  </span>
                </div>
              </div>

              {probe?.unlocked && probe.volumeUsedGb !== null && (
                <div className="sv-card">
                  <div className="sv-card-row">
                    <span>卷内空间</span>
                    <span className="sv-muted tabular-nums">
                      已用 {probe.volumeUsedGb} GB · 可用 {probe.volumeFreeGb} GB
                    </span>
                  </div>
                  <div className="sv-progress">
                    <div
                      className="sv-progress-bar"
                      style={{ width: `${usedPercent}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="sv-actions">
                {probe?.unlocked && probe.letter && (
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() =>
                      void invoke("vault_open_drive", { letter: probe.letter }).catch(
                        (e) => onShowToast(String(e), true)
                      )
                    }
                  >
                    打开 {probe.letter}
                  </button>
                )}
                {probe?.unlocked ? (
                  <button
                    type="button"
                    className="btn-danger"
                    disabled={Boolean(busyText)}
                    onClick={() => void handleLock()}
                  >
                    立即锁定
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => setTab(probe?.containerExists ? "unlock" : "setup")}
                  >
                    {probe?.containerExists ? "前往解锁" : "前往创建"}
                  </button>
                )}
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() =>
                    void invoke("vault_open_logs_dir").catch((e) =>
                      onShowToast(String(e), true)
                    )
                  }
                >
                  打开日志目录
                </button>
              </div>
            </div>
          )}

          {tab === "unlock" && (
            <div className="sv-stack">
              <div className="sv-seg">
                <button
                  type="button"
                  className={`sv-seg-btn ${unlockMode === "password" ? "is-active" : ""}`}
                  onClick={() => setUnlockMode("password")}
                >
                  常规密码解锁
                </button>
                <button
                  type="button"
                  className={`sv-seg-btn ${unlockMode === "recovery" ? "is-active" : ""}`}
                  onClick={() => setUnlockMode("recovery")}
                >
                  48 位恢复密钥 / 密钥文件
                </button>
              </div>

              {unlockMode === "password" ? (
                <div className="sv-field">
                  <label className="sv-label">解锁密码</label>
                  <input
                    type="password"
                    className="sv-input"
                    autoFocus
                    value={unlockPassword}
                    placeholder="请输入解锁密码…"
                    onChange={(e) => setUnlockPassword(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !isImeComposing(e)) {
                        void handleUnlock();
                      }
                    }}
                  />
                </div>
              ) : (
                <div className="sv-field">
                  <label className="sv-label">48 位恢复密钥或 U 盘密钥文件路径</label>
                  <input
                    type="text"
                    className="sv-input sv-mono"
                    autoFocus
                    value={unlockRecoveryInput}
                    placeholder="48 位恢复密钥（XXXXXX-...）或 U 盘密钥文件路径"
                    onChange={(e) => setUnlockRecoveryInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !isImeComposing(e)) {
                        void handleUnlock();
                      }
                    }}
                  />
                </div>
              )}

              <KiteCheckbox
                checked={unlockOpenExplorer}
                onChange={setUnlockOpenExplorer}
                label="解锁成功后自动打开文件浏览器"
              />

              <div className="sv-actions">
                <button
                  type="button"
                  className="btn-primary"
                  disabled={Boolean(busyText)}
                  onClick={() => void handleUnlock()}
                >
                  {busyText ? "解锁中…" : "立即解锁"}
                </button>
                <span className="sv-muted" style={{ fontSize: 11.5 }}>
                  密码仅用于本次解锁，不会写入日志或保留记录
                </span>
              </div>
            </div>
          )}

          {tab === "manage" && (
            <div className="sv-stack">
              <div className="sv-seg">
                {MANAGE_SECTIONS.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    className={`sv-seg-btn ${manageSection === s.id ? "is-active" : ""}`}
                    onClick={() => {
                      setManageSection(s.id);
                      setNotice(null);
                    }}
                  >
                    {s.label}
                  </button>
                ))}
              </div>

              {manageSection === "change-password" && (
                <div className="sv-stack">
                  <div className="sv-field">
                    <label className="sv-label">旧密码</label>
                    <input
                      type="password"
                      className="sv-input"
                      value={oldPassword}
                      onChange={(e) => setOldPassword(e.target.value)}
                    />
                  </div>
                  <div className="sv-field-row">
                    <div className="sv-field">
                      <label className="sv-label">新密码（≥4位）</label>
                      <input
                        type="password"
                        className="sv-input"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                      />
                    </div>
                    <div className="sv-field">
                      <label className="sv-label">确认新密码</label>
                      <input
                        type="password"
                        className="sv-input"
                        value={confirmNewPassword}
                        onChange={(e) => setConfirmNewPassword(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="sv-actions">
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={Boolean(busyText)}
                      onClick={() => void handleChangePassword()}
                    >
                      确认修改密码
                    </button>
                  </div>
                </div>
              )}

              {manageSection === "resize" && (
                <div className="sv-stack">
                  <div className="sv-muted" style={{ fontSize: 12 }}>
                    当前上限：{probe?.sizeLimitGb ?? "—"} GB（需先锁定再扩容，容量只能调大不能缩小）
                  </div>
                  <div className="sv-field-row">
                    <div className="sv-field">
                      <label className="sv-label">目标容量 (GB)</label>
                      <input
                        type="text"
                        inputMode="numeric"
                        className="sv-input"
                        value={resizeGb}
                        onChange={(e) => setResizeGb(e.target.value.replace(/[^\d.]/g, ""))}
                      />
                    </div>
                    <div className="sv-field">
                      <label className="sv-label">解锁密码</label>
                      <input
                        type="password"
                        className="sv-input"
                        value={resizePassword}
                        onChange={(e) => setResizePassword(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="sv-actions">
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={Boolean(busyText)}
                      onClick={() => void handleResize()}
                    >
                      执行扩容
                    </button>
                  </div>
                </div>
              )}

              {manageSection === "backup" && (
                <div className="sv-stack">
                  <div className="sv-muted" style={{ fontSize: 12 }}>
                    锁定状态下整份复制保险库文件，保证备份内容完整一致。
                  </div>
                  <div className="sv-field">
                    <label className="sv-label">备份保存路径</label>
                    <div className="sv-input-row">
                      <input
                        type="text"
                        className="sv-input sv-mono"
                        value={backupTargetPath}
                        onChange={(e) => setBackupTargetPath(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() =>
                          void invoke<string | null>("pick_local_folder").then((dir) => {
                            if (dir) {
                              const base = extractBaseName(probe?.vhdPath).replace(
                                /\.vhdx$/i,
                                ""
                              );
                              setBackupTargetPath(`${dir}\\${base}-backup.vhdx`);
                            }
                          })
                        }
                      >
                        选文件夹
                      </button>
                    </div>
                  </div>
                  <div className="sv-actions">
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={Boolean(busyText)}
                      onClick={() => void handleBackup()}
                    >
                      开始备份保险库
                    </button>
                  </div>
                </div>
              )}

              {manageSection === "add" && (
                <div className="sv-stack">
                  <div className="sv-banner is-warn">
                    重要提示：将文件夹移入保险库后，原位置的文件会直接移除（不经过回收站）。
                  </div>
                  <div className="sv-field">
                    <label className="sv-label">要移入的本地文件夹</label>
                    <div className="sv-input-row">
                      <input
                        type="text"
                        className="sv-input sv-mono"
                        value={addSourceDir}
                        placeholder="选择或输入本地文件夹…"
                        onChange={(e) => setAddSourceDir(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() =>
                          void invoke<string | null>("pick_local_folder").then((dir) => {
                            if (dir) setAddSourceDir(dir);
                          })
                        }
                      >
                        选择
                      </button>
                    </div>
                  </div>
                  <div className="sv-field">
                    <label className="sv-label">目标文件夹名称（可选，留空保持原名）</label>
                    <input
                      type="text"
                      className="sv-input"
                      value={addTargetName}
                      onChange={(e) => setAddTargetName(e.target.value)}
                    />
                  </div>
                  <div className="sv-actions">
                    <button
                      type="button"
                      className="btn-danger"
                      disabled={Boolean(busyText)}
                      onClick={() => void handleAddDir()}
                    >
                      确认移入保险库
                    </button>
                  </div>
                </div>
              )}

              {manageSection === "remove" && (
                <div className="sv-stack">
                  <div className="sv-field">
                    <label className="sv-label">
                      保险库内文件夹（须以 {probe?.letter ?? "盘符"}\ 开头）
                    </label>
                    <div className="sv-input-row">
                      <input
                        type="text"
                        className="sv-input sv-mono"
                        value={removeSourceDir}
                        placeholder={`${probe?.letter ?? "V:"}\\某个文件夹`}
                        onChange={(e) => setRemoveSourceDir(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() =>
                          void invoke<string | null>("pick_local_folder").then((dir) => {
                            if (dir) setRemoveSourceDir(dir);
                          })
                        }
                      >
                        选择
                      </button>
                    </div>
                  </div>
                  <div className="sv-field">
                    <label className="sv-label">本地保存路径（必须填写尚未创建的文件夹）</label>
                    <input
                      type="text"
                      className="sv-input sv-mono"
                      value={removeTargetDir}
                      placeholder="例如 D:\\ExportedFolder"
                      onChange={(e) => setRemoveTargetDir(e.target.value)}
                    />
                  </div>
                  <div className="sv-actions">
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={Boolean(busyText)}
                      onClick={() => void handleRemoveDir()}
                    >
                      取出文件夹
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "recovery" && (
            <div className="sv-stack">
              {gateAction && (
                <div className="sv-card">
                  <div className="sv-kv-label">
                    此操作需保险库处于解锁状态，请输入密码临时解锁后自动继续：
                  </div>
                  <div className="sv-input-row" style={{ marginTop: 6 }}>
                    <input
                      type="password"
                      className="sv-input"
                      value={gatePassword}
                      placeholder="输入解锁密码…"
                      onChange={(e) => setGatePassword(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !isImeComposing(e)) {
                          void handleGateUnlockAndContinue();
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={Boolean(busyText)}
                      onClick={() => void handleGateUnlockAndContinue()}
                    >
                      解锁并继续
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        setGateAction(null);
                        setGatePassword("");
                      }}
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}

              <div className="sv-actions">
                <button
                  type="button"
                  className="btn-primary"
                  disabled={Boolean(busyText)}
                  onClick={() => void runRecoveryAction("recovery-export")}
                >
                  导出 48 位恢复密钥
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={Boolean(busyText)}
                  onClick={() => void runRecoveryAction("protectors")}
                >
                  查看解锁方式
                </button>
                <button
                  type="button"
                  className="btn-danger"
                  disabled={Boolean(busyText)}
                  onClick={() => void runRecoveryAction("recovery-rotate")}
                >
                  更换恢复密钥
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setUnlockMode("recovery");
                    setTab("unlock");
                  }}
                >
                  应急解锁
                </button>
              </div>

              <div className="sv-card">
                <div className="sv-kv-label">制作 U 盘启动钥匙</div>
                <div className="sv-input-row" style={{ marginTop: 6 }}>
                  <KiteSelect
                    value={usbLetter}
                    style={{ flex: 1 }}
                    placeholder="未检测到可移动 U 盘"
                    disabled={removableDrives.length === 0}
                    ariaLabel="选择 U 盘驱动器"
                    options={removableDrives.map((d) => ({
                      value: d.letter,
                      label: `${d.letter} ${d.label || "可移动磁盘"}（可用 ${d.freeGb} GB）`,
                    }))}
                    onChange={(val) => setUsbLetter(val)}
                  />
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => void refreshRemovable()}
                  >
                    刷新 U 盘
                  </button>
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={Boolean(busyText) || !usbLetter}
                    onClick={() => void runRecoveryAction("recovery-usb")}
                  >
                    写入 U 盘
                  </button>
                </div>
              </div>

              {recoveryOutput && (
                <div className="sv-card">
                  <div className="sv-card-row">
                    <span className="sv-kv-label">恢复密钥结果（请立即妥善备份）</span>
                    <button
                      type="button"
                      className="btn-mini"
                      onClick={() => void copyText(recoveryOutput, "恢复密钥")}
                    >
                      复制密钥
                    </button>
                  </div>
                  <div className="sv-mono" style={{ marginTop: 4 }}>
                    {recoveryOutput}
                  </div>
                </div>
              )}

              {protectorsText && (
                <div className="sv-card">
                  <div className="sv-kv-label">当前解锁方式列表</div>
                  <pre className="script-pre" style={{ marginTop: 4 }}>
                    {protectorsText}
                  </pre>
                </div>
              )}
            </div>
          )}

          {tab === "diagnose" && (
            <div className="sv-stack">
              <div className="sv-actions">
                <button
                  type="button"
                  className="btn-primary"
                  disabled={Boolean(busyText)}
                  onClick={() => void handleDiagnose()}
                >
                  开始运行检查
                </button>
                {diagnoseReport && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => void copyText(diagnoseReport, "检查报告")}
                  >
                    复制检查结果
                  </button>
                )}
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() =>
                    void invoke("vault_open_logs_dir").catch((e) =>
                      onShowToast(String(e), true)
                    )
                  }
                >
                  打开日志目录
                </button>
              </div>
              {diagnoseReport ? (
                <div className="sv-card">
                  <pre className="script-pre">{diagnoseReport}</pre>
                </div>
              ) : (
                <div className="sv-muted" style={{ fontSize: 12 }}>
                  点击上方按钮进行运行检查，核对后台服务、保险库文件、解锁方式和自动锁定状态。
                </div>
              )}
            </div>
          )}

          {tab === "setup" && (
            <div className="sv-stack">
              {setupRecoveryResult && (
                <div className="sv-banner is-ok sv-stack">
                  <div className="sv-card-row">
                    <span>
                      私密保险库已创建，请立即妥善保存以下 48 位恢复密钥（仅展示一次）：
                    </span>
                    <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="btn-mini"
                        onClick={() =>
                          void copyText(setupRecoveryResult, "48 位恢复密钥")
                        }
                      >
                        复制密钥
                      </button>
                      <button
                        type="button"
                        className="btn-mini"
                        onClick={() => setSetupRecoveryResult(null)}
                      >
                        我已妥善保存
                      </button>
                    </div>
                  </div>
                  <div className="sv-mono">{setupRecoveryResult}</div>
                </div>
              )}

              {probe?.orphanConfig && (
                <div className="sv-banner is-warn">
                  检测到旧的配置记录，但找不到对应的保险库文件。建议先点击下方「仅停用服务与配置（保留数据）」后再重新创建或关联。
                </div>
              )}

              {!probe?.engineTaskOk && (
                <div className="sv-card">
                  <div className="sv-card-row">
                    <div>
                      <div className="sv-kv-val">
                        {probe?.repairNeeded
                          ? "检测到已有保险库文件，但后台服务尚未启用"
                          : "第 1 步：启用保险库后台服务"}
                      </div>
                      <div className="sv-muted" style={{ fontSize: 11.5 }}>
                        点击后会弹出一次管理员权限确认，授权后日常解锁无需再次确认。
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={bootstrapPolling}
                      onClick={() => void handleBootstrap()}
                    >
                      {bootstrapPolling ? "等待授权…" : "立即授权启用"}
                    </button>
                  </div>
                </div>
              )}

              {!probe?.containerExists && (
                <div className="sv-card sv-stack">
                  <div className="sv-seg">
                    <button
                      type="button"
                      className={`sv-seg-btn ${setupMode === "create" ? "is-active" : ""}`}
                      onClick={() => {
                        setSetupMode("create");
                        setNotice(null);
                      }}
                    >
                      新建加密保险库
                    </button>
                    <button
                      type="button"
                      className={`sv-seg-btn ${setupMode === "attach" ? "is-active" : ""}`}
                      onClick={() => {
                        setSetupMode("attach");
                        setNotice(null);
                      }}
                    >
                      关联已有保险库文件
                    </button>
                  </div>

                  {setupMode === "create" ? (
                    <>
                      <div className="sv-kv-val">创建新的加密保险库文件</div>
                      <div className="sv-field">
                        <label className="sv-label">保险库加密文件保存位置（路径仅限英文字母）</label>
                        <input
                          type="text"
                          className="sv-input sv-mono"
                          value={setupVhdPath}
                          onChange={(e) => setSetupVhdPath(e.target.value)}
                        />
                      </div>
                      <div className="sv-field-row">
                        <div className="sv-field">
                          <label className="sv-label">盘符 (D-Z)</label>
                          <input
                            type="text"
                            className="sv-input"
                            value={setupLetter}
                            maxLength={2}
                            onChange={(e) => setSetupLetter(e.target.value)}
                          />
                        </div>
                        <div className="sv-field">
                          <label className="sv-label">卷标</label>
                          <input
                            type="text"
                            className="sv-input"
                            value={setupLabel}
                            onChange={(e) => setSetupLabel(e.target.value)}
                          />
                        </div>
                        <div className="sv-field">
                          <label className="sv-label">容量 (GB)</label>
                          <input
                            type="text"
                            inputMode="numeric"
                            className="sv-input"
                            value={setupSizeGb}
                            onChange={(e) => setSetupSizeGb(e.target.value.replace(/[^\d.]/g, ""))}
                          />
                        </div>
                      </div>
                      <div className="sv-field-row">
                        <div className="sv-field">
                          <label className="sv-label">解锁密码（≥4位）</label>
                          <input
                            type="password"
                            className="sv-input"
                            value={setupPassword}
                            onChange={(e) => setSetupPassword(e.target.value)}
                          />
                        </div>
                        <div className="sv-field">
                          <label className="sv-label">确认密码</label>
                          <input
                            type="password"
                            className="sv-input"
                            value={setupConfirmPassword}
                            onChange={(e) => setSetupConfirmPassword(e.target.value)}
                          />
                        </div>
                      </div>
                      <KiteCheckbox
                        checked={setupRiskAccepted}
                        onChange={setSetupRiskAccepted}
                        label="我已了解：若同时遗忘密码与 48 位恢复密钥，数据将永久无法恢复"
                      />
                      <div className="sv-actions">
                        <button
                          type="button"
                          className="btn-primary"
                          disabled={Boolean(busyText) || !probe?.engineTaskOk}
                          onClick={() => void handleSetup()}
                        >
                          创建加密保险库
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="sv-kv-val">关联已有保险库文件（仅记录位置，不会改动原文件）</div>
                      <div className="sv-field">
                        <label className="sv-label">已有保险库加密文件（路径仅限英文字母）</label>
                        <div style={{ display: "flex", gap: 6 }}>
                          <input
                            type="text"
                            className="sv-input sv-mono"
                            style={{ flex: 1 }}
                            value={attachVhdPath}
                            placeholder="选择已有保险库加密文件"
                            onChange={(e) => setAttachVhdPath(e.target.value)}
                          />
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => void handlePickAttachVhdx()}
                          >
                            浏览…
                          </button>
                        </div>
                      </div>
                      <div className="sv-field-row">
                        <div className="sv-field">
                          <label className="sv-label">盘符 (D-Z)</label>
                          <input
                            type="text"
                            className="sv-input"
                            value={attachLetter}
                            maxLength={2}
                            onChange={(e) => setAttachLetter(e.target.value)}
                          />
                        </div>
                        <div className="sv-field">
                          <label className="sv-label">卷标</label>
                          <input
                            type="text"
                            className="sv-input"
                            value={attachLabel}
                            onChange={(e) => setAttachLabel(e.target.value)}
                          />
                        </div>
                        <div className="sv-field">
                          <label className="sv-label">容量上限 (GB)</label>
                          <input
                            type="text"
                            inputMode="numeric"
                            className="sv-input"
                            value={attachSizeGb}
                            onChange={(e) => setAttachSizeGb(e.target.value.replace(/[^\d.]/g, ""))}
                          />
                        </div>
                      </div>
                      <div className="sv-actions">
                        <button
                          type="button"
                          className="btn-primary"
                          disabled={Boolean(busyText)}
                          onClick={() => void handleAttachExisting()}
                        >
                          关联并保存
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {Boolean(
                probe?.configured ||
                  probe?.containerExists ||
                  probe?.orphanConfig ||
                  probe?.engineTaskOk
              ) && (
                <div className="sv-card sv-stack">
                  <div className="sv-kv-val">停用保险库服务或卸载</div>
                  <KiteCheckbox
                    checked={uninstallDeleteData}
                    onChange={setUninstallDeleteData}
                    label={`同时永久删除保险库文件（${expectedContainerName}，删后无法恢复）`}
                  />
                  {uninstallDeleteData && (
                    <div className="sv-field">
                      <label className="sv-label">
                        请输入完整文件名「{expectedContainerName}」以解锁删除
                      </label>
                      <input
                        type="text"
                        className="sv-input sv-mono"
                        value={uninstallConfirmName}
                        placeholder={expectedContainerName}
                        onChange={(e) => setUninstallConfirmName(e.target.value)}
                      />
                    </div>
                  )}
                  <div className="sv-actions">
                    <button
                      type="button"
                      className="btn-danger"
                      disabled={Boolean(busyText) || !canConfirmUninstall}
                      onClick={() => void handleUninstall()}
                    >
                      {uninstallDeleteData ? "停用并永久删除保险库文件" : "仅停用服务与配置（保留数据）"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </OverlayScrollbar>
    </div>
  );
};
