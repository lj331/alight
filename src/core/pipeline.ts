import type { ModuleRegistry } from "./registry";
import type {
  AppSettings,
  HeroOutputView,
  ModuleRuntime,
  ResultRowModel,
} from "./types";

export interface SyncPipelineResult {
  hero: HeroOutputView | null;
  items: ResultRowModel[];
  fallback: ResultRowModel | null;
}

/**
 * Strictly synchronous, zero-debounce query pipeline.
 * Evaluates Hero slots (mod-calculator before mod-quick-tools), ranked sync items,
 * and fallback only when neither hero nor items matched a non-empty query.
 */
export function runSyncPipeline(
  query: string,
  registry: ModuleRegistry,
  settings: AppSettings,
  runtime: ModuleRuntime
): SyncPipelineResult {
  let hero: HeroOutputView | null = null;
  const items: ResultRowModel[] = [];

  const modules = registry.getModules();
  const enabledContexts = new Map<
    string,
    ReturnType<ModuleRegistry["buildContext"]>
  >();

  for (const mod of modules) {
    if (!registry.isModuleEnabled(settings, mod.manifest.id)) {
      continue;
    }
    const ctx = registry.buildContext(settings, mod.manifest.id, runtime);
    enabledContexts.set(mod.manifest.id, ctx);

    if (!hero && mod.evaluateHeroSync) {
      const evaluated = mod.evaluateHeroSync(query, ctx);
      if (evaluated) {
        hero = evaluated;
      }
    }

    if (mod.queryItemsSync) {
      const modItems = mod.queryItemsSync(query, ctx);
      if (modItems.length > 0) {
        items.push(...modItems);
      }
    }
  }

  items.sort((a, b) => b.score - a.score);

  let fallback: ResultRowModel | null = null;
  if (!hero && items.length === 0 && query.trim().length > 0) {
    for (const mod of modules) {
      const ctx = enabledContexts.get(mod.manifest.id);
      if (!ctx || !mod.queryFallback) continue;
      const fb = mod.queryFallback(query, ctx);
      if (fb) {
        fallback = fb;
        break;
      }
    }
  }

  return { hero, items, fallback };
}

/**
 * Returns true only if an enabled module declares canRunAsync(query, ctx) === true,
 * preventing unnecessary timers or loading indicators during normal typing.
 */
export function hasAsyncBridgeMatch(
  query: string,
  registry: ModuleRegistry,
  settings: AppSettings,
  runtime: ModuleRuntime
): boolean {
  for (const mod of registry.getModules()) {
    if (!registry.isModuleEnabled(settings, mod.manifest.id)) {
      continue;
    }
    if (!mod.queryItemsAsync || !mod.canRunAsync) {
      continue;
    }
    const ctx = registry.buildContext(settings, mod.manifest.id, runtime);
    if (mod.canRunAsync(query, ctx)) {
      return true;
    }
  }
  return false;
}

/**
 * Runs matching enabled async bridge modules concurrently with AbortSignal support.
 */
export async function runAsyncBridges(
  query: string,
  registry: ModuleRegistry,
  settings: AppSettings,
  runtime: ModuleRuntime,
  signal: AbortSignal
): Promise<ResultRowModel[]> {
  if (signal.aborted) {
    return [];
  }

  const tasks: Array<Promise<ResultRowModel[]>> = [];

  for (const mod of registry.getModules()) {
    if (!registry.isModuleEnabled(settings, mod.manifest.id)) {
      continue;
    }
    if (!mod.queryItemsAsync) {
      continue;
    }
    const ctx = registry.buildContext(settings, mod.manifest.id, runtime);
    if (mod.canRunAsync && !mod.canRunAsync(query, ctx)) {
      continue;
    }

    const task = mod
      .queryItemsAsync(query, signal, ctx)
      .then((rows) => (signal.aborted ? [] : rows))
      .catch((err: unknown) => {
        if (!signal.aborted) {
          const msg = err instanceof Error ? err.message : String(err);
          ctx.log("warn", `[${mod.manifest.id}] 异步检索失败：${msg}`);
        }
        return [] as ResultRowModel[];
      });

    tasks.push(task);
  }

  if (tasks.length === 0) {
    return [];
  }

  const results = await Promise.all(tasks);
  if (signal.aborted) {
    return [];
  }

  const merged = results.flat();
  merged.sort((a, b) => b.score - a.score);
  return merged;
}
