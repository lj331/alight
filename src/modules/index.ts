import type { LauncherModule } from "../core/types";
import { appLauncherModule } from "./app-launcher";
import { bluetoothModule } from "./bluetooth";
import { calculatorModule } from "./calculator";
import { quickToolsModule } from "./quick-tools";
import { recentFilesModule } from "./recent-files";
import { runModule } from "./run";
import { scriptCommandsModule } from "./script-commands";
import { systemActionsModule } from "./system-actions";
import { privateVaultModule } from "./private-vault";
import { clashRulesModule } from "./clash-rules";
import { webSearchModule } from "./web-search";
import { argusBridgeModule } from "./bridges/argus";
import { arkeBridgeModule } from "./bridges/arke";
import { miHyperconnectBridgeModule } from "./bridges/mi-hyperconnect";
import { tailremoteBridgeModule } from "./bridges/tailremote";
import { tools3000BridgeModule } from "./bridges/tools3000";

/**
 * Registered modules in strict evaluation priority order:
 * calculator -> quick-tools -> app-launcher -> web-search -> run ->
 * system-actions -> private-vault -> clash-rules -> script-commands ->
 * bridge-arke -> bridge-tools3000 -> bridge-argus -> bridge-tailremote -> bridge-mi-hyperconnect
 */
export const ALL_MODULES: LauncherModule[] = [
  calculatorModule,
  quickToolsModule,
  bluetoothModule,
  appLauncherModule,
  recentFilesModule,
  webSearchModule,
  runModule,
  systemActionsModule,
  privateVaultModule,
  clashRulesModule,
  scriptCommandsModule,
  arkeBridgeModule,
  tools3000BridgeModule,
  argusBridgeModule,
  tailremoteBridgeModule,
  miHyperconnectBridgeModule,
];

export {
  calculatorModule,
  quickToolsModule,
  bluetoothModule,
  appLauncherModule,
  recentFilesModule,
  webSearchModule,
  runModule,
  systemActionsModule,
  privateVaultModule,
  clashRulesModule,
  scriptCommandsModule,
  arkeBridgeModule,
  tools3000BridgeModule,
  argusBridgeModule,
  tailremoteBridgeModule,
  miHyperconnectBridgeModule,
};
