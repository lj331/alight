import { invoke } from "@tauri-apps/api/core";
import type {
  AppSettings,
  CommandDecl,
  LauncherModule,
  ModuleContext,
  ModuleRuntime,
} from "./types";

export class ModuleRegistry {
  private modules: LauncherModule[] = [];
  private moduleMap = new Map<string, LauncherModule>();
  private commandToModule = new Map<string, LauncherModule>();
  private commandDeclMap = new Map<string, CommandDecl>();

  register(mod: LauncherModule): void {
    const existing = this.moduleMap.get(mod.manifest.id);
    if (existing) {
      for (const cmd of existing.manifest.commands) {
        this.commandToModule.delete(cmd.id);
        this.commandDeclMap.delete(cmd.id);
      }
      const idx = this.modules.indexOf(existing);
      if (idx >= 0) {
        this.modules[idx] = mod;
      }
    } else {
      this.modules.push(mod);
    }

    this.moduleMap.set(mod.manifest.id, mod);
    for (const cmd of mod.manifest.commands) {
      this.commandToModule.set(cmd.id, mod);
      this.commandDeclMap.set(cmd.id, cmd);
    }
  }

  registerAll(mods: LauncherModule[]): void {
    for (const mod of mods) {
      this.register(mod);
    }
  }

  getModules(): LauncherModule[] {
    return [...this.modules];
  }

  getModule(id: string): LauncherModule | undefined {
    return this.moduleMap.get(id);
  }

  findModuleByCommand(commandId: string): LauncherModule | undefined {
    const direct = this.commandToModule.get(commandId);
    if (direct) return direct;
    const dotIdx = commandId.lastIndexOf(".");
    if (dotIdx > 0) {
      const modId = commandId.slice(0, dotIdx);
      return this.moduleMap.get(modId);
    }
    return undefined;
  }

  isModuleEnabled(settings: AppSettings, moduleId: string): boolean {
    const entry = settings.modules[moduleId];
    if (entry !== undefined) {
      return entry.enabled;
    }
    return this.moduleMap.get(moduleId)?.manifest.defaultEnabled ?? true;
  }

  isCommandEnabled(
    settings: AppSettings,
    moduleId: string,
    commandId: string
  ): boolean {
    if (!this.isModuleEnabled(settings, moduleId)) {
      return false;
    }
    const entry = settings.commands[commandId];
    if (entry !== undefined) {
      return entry.enabled;
    }
    return this.commandDeclMap.get(commandId)?.defaultEnabled ?? true;
  }

  getEffectiveAlias(
    settings: AppSettings,
    commandId: string,
    defaultAlias = ""
  ): string {
    const mod = this.findModuleByCommand(commandId);
    if (mod && !this.isCommandEnabled(settings, mod.manifest.id, commandId)) {
      return "";
    }
    const entry = settings.commands[commandId];
    if (entry?.alias !== undefined) {
      return entry.alias;
    }
    return this.commandDeclMap.get(commandId)?.defaultAlias ?? defaultAlias;
  }

  getEffectiveHotkey(settings: AppSettings, commandId: string): string {
    const mod = this.findModuleByCommand(commandId);
    if (mod && !this.isCommandEnabled(settings, mod.manifest.id, commandId)) {
      return "";
    }
    const entry = settings.commands[commandId];
    if (entry !== undefined) {
      return entry.hotkey ?? "";
    }
    return this.commandDeclMap.get(commandId)?.defaultHotkey ?? "";
  }

  buildContext(
    settings: AppSettings,
    moduleId: string,
    runtime: ModuleRuntime
  ): ModuleContext {
    const mod = this.moduleMap.get(moduleId);
    const modConfig = settings.modules[moduleId]?.config ?? {};

    const getConfig = <T = unknown>(key: string, defaultValue?: T): T => {
      if (key in modConfig && modConfig[key] !== undefined) {
        return modConfig[key] as T;
      }
      const schemaDefault = mod?.manifest.settingsSchema.find(
        (field) => field.key === key
      )?.defaultValue;
      if (schemaDefault !== undefined) {
        return schemaDefault as T;
      }
      return defaultValue as T;
    };

    const invokeNative = <T = unknown>(
      cmd: string,
      args?: Record<string, unknown>
    ): Promise<T> => {
      if (runtime.invokeNative) {
        return runtime.invokeNative<T>(cmd, args);
      }
      return invoke<T>(cmd, args);
    };

    const hideLauncher = async () => {
      runtime.onActionExecuted?.(moduleId);
      await runtime.hideLauncher();
    };

    const copyAndHide = async (text: string, toastMessage?: string) => {
      runtime.onActionExecuted?.(moduleId);
      await runtime.copyAndHide(text, toastMessage);
    };

    const openSubView = (req: Parameters<ModuleRuntime["openSubView"]>[0]) => {
      runtime.onActionExecuted?.(moduleId);
      runtime.openSubView(req);
    };

    const showHud = (message: string, kind: "success" | "info" | "warn" = "success") => {
      if (runtime.showHud) {
        runtime.showHud(message, kind);
      } else {
        runtime.showToast(message, kind === "warn");
      }
    };

    return {
      moduleId,
      settings,
      getConfig,
      isCommandEnabled: (commandId: string) =>
        this.isCommandEnabled(settings, moduleId, commandId),
      getCommandAlias: (commandId: string, defaultAlias = "") =>
        this.getEffectiveAlias(settings, commandId, defaultAlias),
      getHotkey: (commandId: string) =>
        this.getEffectiveHotkey(settings, commandId),
      invokeNative,
      copyAndHide,
      prefillQuery: runtime.prefillQuery,
      showLauncher: runtime.showLauncher ?? (() => {}),
      hideLauncher,
      openSubView,
      requestConfirm: runtime.requestConfirm,
      showToast: runtime.showToast,
      showHud,
      log: runtime.log ?? (() => {}),
      getApps: runtime.getApps,
      getCalcHistory: runtime.getCalcHistory,
      setCalcHistory: runtime.setCalcHistory,
      getScripts: runtime.getScripts,
      getAppUsage: runtime.getAppUsage ?? (() => ({})),
      getFxRates: runtime.getFxRates ?? (() => null),
      getBridgeIcon: runtime.getBridgeIcon ?? (() => undefined),
      retryAsync: runtime.retryAsync ?? (() => {}),
    };
  }

  async dispatchCommand(
    commandId: string,
    arg: string,
    settings: AppSettings,
    runtime: ModuleRuntime
  ): Promise<void> {
    const mod = this.findModuleByCommand(commandId);
    if (!mod || !this.isCommandEnabled(settings, mod.manifest.id, commandId)) {
      runtime.showToast("模块或命令已停用", true);
      return;
    }
    const ctx = this.buildContext(settings, mod.manifest.id, runtime);
    await mod.executeCommand?.(commandId, arg, ctx);
  }
}
