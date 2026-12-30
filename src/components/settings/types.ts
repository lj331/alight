import type {
  AppSettings,
  BridgesStatus,
  CommandScope,
  FxRatesPayload,
  ScriptCommandEntry,
} from "../../core/types";
import type { BluetoothDeviceEntry } from "../../modules/bluetooth";
import type { IndexedApp } from "../../types/command";

export type CorePageId =
  | "core:welcome"
  | "core:general"
  | "core:dashboard"
  | "core:appearance"
  | "core:hotkeys"
  | "core:backup"
  | "core:diagnostics";

export type SettingsPageId = CorePageId | string;

export interface ToastState {
  id: number;
  text: string;
  kind: "ok" | "warn" | "info";
}

export interface ConfirmState {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
}

export interface SharedPageProps {
  settings: AppSettings;
  conflictIds: string[];
  bridgesStatus: BridgesStatus | null;
  scripts: ScriptCommandEntry[];
  apps: IndexedApp[];
  bluetoothDevices: BluetoothDeviceEntry[];
  fxRates: FxRatesPayload | null;
  recordingTarget: string | null;
  onStartRecord: (targetId: string) => void;
  onCancelRecord: () => void;
  onNavigate: (pageId: SettingsPageId) => void;
  onShowToast: (text: string, kind?: "ok" | "warn" | "info") => void;
  onRequestConfirm: (opts: ConfirmState) => void;
  onUpsertDynamicCommand: (
    commandId: string,
    enabled: boolean,
    alias: string,
    hotkey: string,
    scope?: CommandScope
  ) => Promise<boolean>;
  onDeleteDynamicCommand: (commandId: string) => Promise<boolean>;
  onRefreshFx: () => Promise<void>;
  onRefreshBluetooth: () => Promise<BluetoothDeviceEntry[]>;
}
