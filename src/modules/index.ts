import type { LauncherModule } from "../core/types";
import { appLauncherModule } from "./app-launcher";
import { calculatorModule } from "./calculator";
import { quickToolsModule } from "./quick-tools";
import { runModule } from "./run";
import { scriptCommandsModule } from "./script-commands";
import { systemActionsModule } from "./system-actions";
import { privateVaultModule } from "./private-vault";
import { clashRulesModule } from "./clash-rules";
import { webSearchModule } from "./web-search";
import { argusBridgeModule } from "./bridges/argus";
import { arkeBridgeModule } from "./bridges/arke";
import { tools3000BridgeModule } from "./bridges/tools3000";

/**
 * Registered modules in strict evaluation priority order:
 * calculator -> quick-tools -> app-launcher -> web-search -> run ->
 * system-actions -> script-commands -> bridge-arke -> bridge-tools3000 -> bridge-argus
 */
export const ALL_MODULES: LauncherModule[] = [
  calculatorModule,
  quickToolsModule,
  appLauncherModule,
  webSearchModule,
  runModule,
  systemActionsModule,
  privateVaultModule,
  clashRulesModule,
  scriptCommandsModule,
  arkeBridgeModule,
  tools3000BridgeModule,
  argusBridgeModule,
];

export {
  calculatorModule,
  quickToolsModule,
  appLauncherModule,
  webSearchModule,
  runModule,
  systemActionsModule,
  privateVaultModule,
  clashRulesModule,
  scriptCommandsModule,
  arkeBridgeModule,
  tools3000BridgeModule,
  argusBridgeModule,
};
