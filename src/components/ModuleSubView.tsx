import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { AppSettings, ConfirmOptions, ViewStackEntry } from "../core/types";
import { isImeComposing } from "../core/keyboard";
import { parseTodoQuickInput } from "../modules/bridges/tools3000";
import type { VaultInitialPayload } from "../modules/private-vault";
import { ModuleIcon } from "./ModuleIcon";
import { OverlayScrollbar } from "./OverlayScrollbar";
import { PrivateVaultSubView } from "./PrivateVaultSubView";
import { ClashRulesSubView } from "./ClashRulesSubView";

type TodoViewId = "my_day" | "important" | "planned" | "attention" | "all";

const TODO_VIEWS: Array<{ id: TodoViewId; label: string }> = [
  { id: "my_day", label: "我的一天" },
  { id: "important", label: "重要" },
  { id: "planned", label: "计划内" },
  { id: "attention", label: "需关注" },
  { id: "all", label: "全部" },
];

interface TodoStep {
  id: string;
  title: string;
  completed: boolean;
}

interface TodoTask {
  id: string;
  title: string;
  completed: boolean;
  important: boolean;
  due: string;
  note: string;
  steps: TodoStep[];
}

interface ModuleSubViewProps {
  entry: Extract<ViewStackEntry, { type: "subview" }>;
  settings: AppSettings;
  isConfirmOpen: boolean;
  shownTick?: number;
  onBack: () => void;
  onShowToast: (text: string, warn?: boolean, durationMs?: number) => void;
  onRequestConfirm?: (options: ConfirmOptions | string) => Promise<boolean>;
}

function parseTodoSteps(rawSteps: unknown): TodoStep[] {
  if (!Array.isArray(rawSteps)) return [];
  const out: TodoStep[] = [];
  for (let i = 0; i < rawSteps.length; i++) {
    const item = rawSteps[i];
    if (typeof item === "string" && item.trim()) {
      out.push({ id: `step-${i}`, title: item.trim(), completed: false });
      continue;
    }
    if (typeof item === "object" && item !== null) {
      const rec = item as Record<string, unknown>;
      const title =
        typeof rec.title === "string"
          ? rec.title
          : typeof rec.text === "string"
          ? rec.text
          : typeof rec.name === "string"
          ? rec.name
          : typeof rec.displayName === "string"
          ? rec.displayName
          : "";
      if (!title.trim()) continue;
      const completed = Boolean(
        rec.completed ??
          rec.done ??
          rec.isCompleted ??
          (rec.status === "completed" || rec.status === "done")
      );
      out.push({
        id: String(rec.id ?? `step-${i}`),
        title: title.trim(),
        completed,
      });
    }
  }
  return out;
}

function parseTodoTasks(raw: unknown): TodoTask[] {
  if (!raw) return [];
  const obj =
    typeof raw === "object" && raw !== null
      ? (raw as Record<string, unknown>)
      : null;
  const nestedData =
    obj && typeof obj.data === "object" && obj.data !== null
      ? (obj.data as Record<string, unknown>)
      : null;

  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(obj?.tasks)
    ? obj.tasks
    : Array.isArray(obj?.items)
    ? obj.items
    : Array.isArray(obj?.results)
    ? obj.results
    : Array.isArray(obj?.data)
    ? obj.data
    : Array.isArray(nestedData?.tasks)
    ? nestedData.tasks
    : Array.isArray(nestedData?.items)
    ? nestedData.items
    : [];

  const tasks: TodoTask[] = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (typeof item !== "object" || item === null) continue;
    const rec = item as Record<string, unknown>;
    const rawId = rec.id ?? rec.taskId ?? rec.task_id ?? i;
    const title =
      typeof rec.title === "string"
        ? rec.title
        : typeof rec.name === "string"
        ? rec.name
        : typeof rec.text === "string"
        ? rec.text
        : "";
    if (!title.trim()) continue;

    const statusStr = typeof rec.status === "string" ? rec.status.toLowerCase() : "";
    const completed = Boolean(
      rec.completed ??
        rec.done ??
        rec.isCompleted ??
        rec.is_completed ??
        (statusStr === "completed" || statusStr === "done")
    );
    const due =
      typeof rec.due === "string"
        ? rec.due
        : typeof rec.dueDate === "string"
        ? rec.dueDate
        : typeof rec.due_date === "string"
        ? rec.due_date
        : "";
    const note =
      typeof rec.note === "string"
        ? rec.note
        : typeof rec.notes === "string"
        ? rec.notes
        : typeof rec.body === "string"
        ? rec.body
        : typeof rec.description === "string"
        ? rec.description
        : "";
    const important = Boolean(rec.important ?? rec.isImportant ?? rec.is_important);
    const steps = parseTodoSteps(rec.steps ?? rec.subtasks ?? rec.checklist);

    tasks.push({
      id: String(rawId),
      title: title.trim(),
      completed,
      important,
      due: due.trim(),
      note: note.trim(),
      steps,
    });
  }
  return tasks;
}

function formatShortDue(due: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(due) ? due.slice(5) : due;
}

const Tools3000TodoSubView: React.FC<{
  isConfirmOpen: boolean;
  shownTick?: number;
  onBack: () => void;
  onShowToast: (text: string, warn?: boolean, durationMs?: number) => void;
}> = ({ isConfirmOpen, shownTick, onBack, onShowToast }) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const detailViewportRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);
  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const [view, setView] = useState<TodoViewId>("my_day");
  const [tasks, setTasks] = useState<TodoTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [filterText, setFilterText] = useState("");
  const [newStepText, setNewStepText] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [mutating, setMutating] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadTasks = useCallback(async (targetView: TodoViewId = view) => {
    const seq = ++loadSeqRef.current;
    if (!mountedRef.current) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const args =
        targetView === "all"
          ? ["tasks", "--status", "all", "--limit", "100"]
          : ["tasks", "--view", targetView, "--status", "all", "--limit", "100"];
      const raw = await invoke<unknown>("tools3000_todo", { args });
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setTasks(parseTodoTasks(raw));
    } catch (err) {
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [view]);

  useEffect(() => {
    void loadTasks(view);
  }, [loadTasks, view]);

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  useEffect(() => {
    if (shownTick === undefined) return;
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [shownTick]);

  const filteredTasks = useMemo(() => {
    const kw = filterText.trim().toLowerCase();
    if (!kw) return tasks;
    return tasks.filter(
      (t) =>
        t.title.toLowerCase().includes(kw) ||
        t.note.toLowerCase().includes(kw)
    );
  }, [filterText, tasks]);

  const safeIndex =
    filteredTasks.length === 0
      ? -1
      : Math.min(Math.max(0, selectedIndex), filteredTasks.length - 1);
  const selectedTask = safeIndex >= 0 ? filteredTasks[safeIndex] : null;

  useEffect(() => {
    setConfirmDeleteId(null);
    setNewStepText("");
  }, [selectedTask?.id]);

  useEffect(() => {
    if (detailViewportRef.current) {
      detailViewportRef.current.scrollTop = 0;
    }
  }, [selectedTask?.id, view]);

  useEffect(() => {
    if (safeIndex < 0) return;
    rowRefs.current[safeIndex]?.scrollIntoView({ block: "nearest" });
  }, [safeIndex]);

  const runTodoMutation = useCallback(
    async (
      args: string[],
      errPrefix: string,
      opts?: {
        onOptimistic?: () => void;
        onRollback?: () => void;
        onSuccess?: () => void;
      }
    ) => {
      if (mutating) return;
      setMutating(true);
      opts?.onOptimistic?.();
      let ok = false;
      try {
        await invoke("tools3000_todo", { args });
        ok = true;
      } catch (err) {
        if (mountedRef.current) {
          const msg = err instanceof Error ? err.message : String(err);
          onShowToast(`${errPrefix}：${msg}`, true);
          opts?.onRollback?.();
        }
      }
      if (ok && mountedRef.current) {
        opts?.onSuccess?.();
        await loadTasks(view);
      }
      if (mountedRef.current) {
        setMutating(false);
      }
    },
    [loadTasks, mutating, onShowToast, view]
  );

  const handleToggleTask = useCallback(
    (task: TodoTask) => {
      const nextDone = !task.completed;
      return runTodoMutation(
        [nextDone ? "done" : "reopen", task.id],
        "更新待办状态失败",
        {
          onOptimistic: () =>
            setTasks((prev) =>
              prev.map((t) =>
                t.id === task.id ? { ...t, completed: nextDone } : t
              )
            ),
          onRollback: () =>
            setTasks((prev) =>
              prev.map((t) =>
                t.id === task.id ? { ...t, completed: !nextDone } : t
              )
            ),
        }
      );
    },
    [runTodoMutation]
  );

  const handleToggleImportant = useCallback(
    (task: TodoTask) => {
      const nextImp = !task.important;
      return runTodoMutation(
        ["update", task.id, "--important", nextImp ? "true" : "false"],
        "更新重要标记失败",
        {
          onOptimistic: () =>
            setTasks((prev) =>
              prev.map((t) =>
                t.id === task.id ? { ...t, important: nextImp } : t
              )
            ),
          onRollback: () =>
            setTasks((prev) =>
              prev.map((t) =>
                t.id === task.id ? { ...t, important: !nextImp } : t
              )
            ),
        }
      );
    },
    [runTodoMutation]
  );

  const handleSetDue = useCallback(
    (task: TodoTask, dueValue: string) =>
      runTodoMutation(
        ["update", task.id, "--due", dueValue],
        "更新截止日期失败",
        {
          onSuccess: () =>
            onShowToast(
              dueValue === "clear" ? "已清除截止日期" : `已设截止日期：${dueValue}`
            ),
        }
      ),
    [onShowToast, runTodoMutation]
  );

  const handleDeleteTask = useCallback(
    (task: TodoTask) =>
      runTodoMutation(["delete", task.id], "删除待办失败", {
        onSuccess: () => {
          setConfirmDeleteId(null);
          onShowToast(`已删除待办：${task.title}`);
        },
      }),
    [onShowToast, runTodoMutation]
  );

  const handleToggleStep = useCallback(
    (task: TodoTask, stepIndex: number, step: TodoStep) =>
      runTodoMutation(
        [
          "step",
          !step.completed ? "done" : "reopen",
          task.id,
          String(stepIndex + 1),
        ],
        "更新子步骤失败"
      ),
    [runTodoMutation]
  );

  const handleAddStep = useCallback(
    (task: TodoTask) => {
      const text = newStepText.trim();
      if (!text) return Promise.resolve();
      return runTodoMutation(
        ["step", "add", task.id, text],
        "添加子步骤失败",
        { onSuccess: () => setNewStepText("") }
      );
    },
    [newStepText, runTodoMutation]
  );

  const handleRemoveStep = useCallback(
    (task: TodoTask, stepIndex: number) =>
      runTodoMutation(
        ["step", "rm", task.id, String(stepIndex + 1)],
        "移除子步骤失败"
      ),
    [runTodoMutation]
  );

  const handleAddTask = useCallback(
    (rawInput: string) => {
      const parsed = parseTodoQuickInput(rawInput);
      if (!parsed.title) return Promise.resolve();
      const args = ["add", parsed.title];
      if (view === "my_day") args.push("--my-day");
      if (view === "important" || parsed.important) args.push("--important");
      if (parsed.due) {
        args.push("--due", parsed.due);
      } else if (view === "planned") {
        args.push("--due", "today");
      }
      return runTodoMutation(args, "添加待办失败", {
        onSuccess: () => {
          setFilterText("");
          setSelectedIndex(0);
          onShowToast(`已添加待办：${parsed.title}`);
        },
      });
    },
    [onShowToast, runTodoMutation, view]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isConfirmOpen || isImeComposing(e)) return;

      // Ctrl+1..5 switches Todo views
      if (e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
        const num = Number(e.key);
        if (num >= 1 && num <= TODO_VIEWS.length) {
          e.preventDefault();
          e.stopPropagation();
          setView(TODO_VIEWS[num - 1].id);
          setSelectedIndex(0);
          return;
        }
      }

      const activeTag = document.activeElement?.getAttribute("data-todo-step-input");
      if (activeTag === "true") {
        return;
      }

      if (e.key === "ArrowDown") {
        if (filteredTasks.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          setSelectedIndex((prev) => (prev + 1) % filteredTasks.length);
        }
        return;
      }

      if (e.key === "ArrowUp") {
        if (filteredTasks.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          setSelectedIndex(
            (prev) => (prev - 1 + filteredTasks.length) % filteredTasks.length
          );
        }
        return;
      }

      if (
        (e.key === "Enter" || e.code === "NumpadEnter") &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        if (document.querySelector(".kite-select-menu")) return;
        const activeEl = document.activeElement;
        if (
          activeEl instanceof HTMLButtonElement ||
          activeEl instanceof HTMLTextAreaElement ||
          (activeEl instanceof HTMLInputElement && activeEl !== inputRef.current)
        ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        const trimmed = filterText.trim();
        if (trimmed && filteredTasks.length === 0) {
          void handleAddTask(trimmed);
          return;
        }
        if (selectedTask) {
          void handleToggleTask(selectedTask);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    filterText,
    filteredTasks.length,
    handleAddTask,
    handleToggleTask,
    isConfirmOpen,
    selectedTask,
  ]);

  const currentViewLabel =
    TODO_VIEWS.find((v) => v.id === view)?.label ?? "我的一天";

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
        <ModuleIcon
          iconKey="bridge-tools3000"
          size="sm"
          tile
          className="module-icon-tile"
        />
        <span className="subview-badge">Tools3000 · {currentViewLabel}</span>
        <input
          ref={inputRef}
          type="text"
          className="subview-input"
          value={filterText}
          placeholder="搜索或直接输入新建待办…"
          autoFocus
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            setFilterText(e.target.value);
            setSelectedIndex(0);
          }}
        />
      </div>

      <div className="todo-view-tabs" role="tablist" aria-label="待办视图">
        {TODO_VIEWS.map((tab, idx) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={view === tab.id}
            className={`todo-view-tab ${view === tab.id ? "is-active" : ""}`}
            title={`Ctrl+${idx + 1}`}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setView(tab.id);
              setSelectedIndex(0);
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="todo-split">
        <div className="todo-list-pane">
          {loading ? (
            <div className="subview-empty">正在读取{currentViewLabel}…</div>
          ) : errorMsg ? (
            <div className="subview-empty">
              <span>{errorMsg}</span>
              <button
                type="button"
                className="btn-mini"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void loadTasks(view)}
              >
                重新加载
              </button>
            </div>
          ) : filteredTasks.length === 0 ? (
            <div className="subview-empty">
              {filterText.trim() ? (
                <>
                  <span>未找到匹配「{filterText.trim()}」的待办</span>
                  <button
                    type="button"
                    className="btn-mini"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => void handleAddTask(filterText)}
                  >
                    + 添加到{currentViewLabel}（Enter）
                  </button>
                </>
              ) : (
                <span>{currentViewLabel}暂无待办，在上方输入内容回车即可新建</span>
              )}
            </div>
          ) : (
            <OverlayScrollbar>
              <div className="todo-list-inner">
                {filteredTasks.map((task, idx) => {
                  const isActive = idx === safeIndex;
                  return (
                    <div
                      key={task.id}
                      ref={(el) => {
                        rowRefs.current[idx] = el;
                      }}
                      className={`todo-row ${isActive ? "is-active" : ""}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setSelectedIndex(idx)}
                      onDoubleClick={() => void handleToggleTask(task)}
                    >
                      <button
                        type="button"
                        className={`todo-checkbox ${task.completed ? "is-checked" : ""}`}
                        aria-label={task.completed ? "标记为未完成" : "标记为已完成"}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedIndex(idx);
                          void handleToggleTask(task);
                        }}
                      >
                        {task.completed ? "✓" : ""}
                      </button>
                      <span
                        className={`todo-row-title ${task.completed ? "is-done" : ""}`}
                      >
                        {task.title}
                      </span>
                      {task.due && (
                        <span className="todo-row-due">{formatShortDue(task.due)}</span>
                      )}
                      {task.important && (
                        <span className="todo-row-star" title="重要">
                          ★
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </OverlayScrollbar>
          )}
        </div>

        <OverlayScrollbar viewportRef={detailViewportRef}>
          <div className="todo-detail-pane">
            {selectedTask ? (
              <>
                <div className="todo-detail-meta">
                  <span className={`exit-badge ${selectedTask.completed ? "" : "is-fail"}`}>
                    {selectedTask.completed ? "已完成" : "进行中"}
                  </span>
                  {selectedTask.due && (
                    <span className="subview-badge">截止：{selectedTask.due}</span>
                  )}
                </div>
                <div className="todo-detail-title">{selectedTask.title}</div>
                <div className="todo-detail-actions">
                  <button
                    type="button"
                    className="btn-mini"
                    disabled={mutating}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => void handleToggleImportant(selectedTask)}
                  >
                    {selectedTask.important ? "★ 取消重要" : "☆ 标为重要"}
                  </button>
                  <button
                    type="button"
                    className="btn-mini"
                    disabled={mutating}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => void handleSetDue(selectedTask, "today")}
                  >
                    今天
                  </button>
                  <button
                    type="button"
                    className="btn-mini"
                    disabled={mutating}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => void handleSetDue(selectedTask, "tomorrow")}
                  >
                    明天
                  </button>
                  {selectedTask.due && (
                    <button
                      type="button"
                      className="btn-mini"
                      disabled={mutating}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => void handleSetDue(selectedTask, "clear")}
                    >
                      清日期
                    </button>
                  )}
                  {confirmDeleteId === selectedTask.id ? (
                    <>
                      <button
                        type="button"
                        className="btn-mini is-danger"
                        disabled={mutating}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => void handleDeleteTask(selectedTask)}
                      >
                        确认删除
                      </button>
                      <button
                        type="button"
                        className="btn-mini"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn-mini"
                      disabled={mutating}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setConfirmDeleteId(selectedTask.id)}
                    >
                      删除
                    </button>
                  )}
                </div>

                <div className="todo-detail-note">
                  {selectedTask.note || "暂无备注"}
                </div>

                <div className="todo-steps">
                  {selectedTask.steps.map((step, sIdx) => (
                    <div
                      key={step.id}
                      className={`todo-step-item ${step.completed ? "is-done" : ""}`}
                    >
                      <button
                        type="button"
                        className={`todo-step-check ${step.completed ? "is-checked" : ""}`}
                        disabled={mutating}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => void handleToggleStep(selectedTask, sIdx, step)}
                      >
                        {step.completed ? "✓" : "○"}
                      </button>
                      <span className="todo-step-title">{step.title}</span>
                      <button
                        type="button"
                        className="todo-step-rm"
                        title="移除子步骤"
                        disabled={mutating}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => void handleRemoveStep(selectedTask, sIdx)}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                  <div className="todo-step-add">
                    <input
                      type="text"
                      className="todo-step-input"
                      data-todo-step-input="true"
                      value={newStepText}
                      placeholder="+ 添加子步骤回车…"
                      onChange={(e) => setNewStepText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !isImeComposing(e.nativeEvent)) {
                          e.preventDefault();
                          e.stopPropagation();
                          void handleAddStep(selectedTask);
                        }
                      }}
                    />
                  </div>
                </div>
              </>
            ) : (
              <div className="subview-empty">选择左侧待办查看详情</div>
            )}
          </div>
        </OverlayScrollbar>
      </div>
    </div>
  );
};

const ScriptOutputSubView: React.FC<{
  entry: Extract<ViewStackEntry, { type: "subview" }>;
  isConfirmOpen: boolean;
  onBack: () => void;
  onShowToast: (text: string, warn?: boolean, durationMs?: number) => void;
}> = ({ entry, isConfirmOpen, onBack, onShowToast }) => {
  const payload = entry.payload ?? {};
  const title =
    typeof payload.title === "string" && payload.title.trim()
      ? payload.title
      : entry.title;
  const runId = typeof payload.runId === "string" ? payload.runId : "";
  const command =
    typeof payload.command === "string" && payload.command.trim()
      ? payload.command.trim()
      : "";
  const shell =
    typeof payload.shell === "string" && payload.shell.trim()
      ? payload.shell.trim()
      : "";
  const streamKind = payload.streamKind === "script" ? "script" : "shell";
  const scriptPath =
    typeof payload.scriptPath === "string" && payload.scriptPath.trim()
      ? payload.scriptPath.trim()
      : "";
  const scriptArg =
    typeof payload.scriptArg === "string" ? payload.scriptArg : "";
  const isScriptStream =
    streamKind === "script" && Boolean(scriptPath) && payload.streaming === true;
  const isShellStream =
    streamKind !== "script" &&
    Boolean(command && shell) &&
    payload.streaming === true;
  const isStreaming =
    payload.streaming === true && Boolean(runId) && (isScriptStream || isShellStream);
  const initialStdout = typeof payload.stdout === "string" ? payload.stdout : "";
  const initialStderr = typeof payload.stderr === "string" ? payload.stderr : "";
  const initialExitCode =
    typeof payload.exitCode === "number" ? payload.exitCode : null;
  const initialOk = payload.ok === true;
  const canRerunInTerminal = Boolean(command && shell);

  const [stdout, setStdout] = useState(initialStdout);
  const [stderr, setStderr] = useState(initialStderr);
  const [status, setStatus] = useState<
    "running" | "done" | "cancelled" | "error"
  >(isStreaming ? "running" : initialOk ? "done" : "error");
  const [exitCode, setExitCode] = useState<number | null>(initialExitCode);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [timedOut, setTimedOut] = useState(false);

  const bodyWrapRef = useRef<HTMLDivElement | null>(null);
  const autoScrollRef = useRef(true);
  const statusRef = useRef(status);
  statusRef.current = status;

  const getViewport = useCallback((): HTMLElement | null => {
    return bodyWrapRef.current?.querySelector(".scroll-viewport") ?? null;
  }, []);

  const scrollToBottomIfNeeded = useCallback(() => {
    if (!autoScrollRef.current) return;
    requestAnimationFrame(() => {
      const vp = getViewport();
      if (vp) {
        vp.scrollTop = vp.scrollHeight;
      }
    });
  }, [getViewport]);

  // Track user manual scroll so scrolling up pauses auto-follow
  useEffect(() => {
    if (!isStreaming) return;
    const vp = getViewport();
    if (!vp) return;
    const onScroll = () => {
      const distanceToBottom = vp.scrollHeight - vp.scrollTop - vp.clientHeight;
      autoScrollRef.current = distanceToBottom < 28;
    };
    vp.addEventListener("scroll", onScroll, { passive: true });
    return () => vp.removeEventListener("scroll", onScroll);
  }, [getViewport, isStreaming]);

  // Subscribe to streaming events BEFORE invoking start_shell_stream / start_script_stream
  useEffect(() => {
    if (!isStreaming || !runId) return;
    let active = true;
    const unlisteners: Array<() => void> = [];

    const setup = async () => {
      try {
        const unlistenOut = await listen<{
          runId: string;
          stream: "stdout" | "stderr";
          chunk: string;
        }>("launcher://shell-output", (event) => {
          if (!active || event.payload?.runId !== runId) return;
          const chunk = event.payload.chunk ?? "";
          if (!chunk) return;
          if (event.payload.stream === "stderr") {
            setStderr((prev) => prev + chunk);
          } else {
            setStdout((prev) => prev + chunk);
          }
          scrollToBottomIfNeeded();
        });
        if (!active) {
          unlistenOut();
          return;
        }
        unlisteners.push(unlistenOut);

        const unlistenExit = await listen<{
          runId: string;
          ok: boolean;
          exitCode?: number | null;
          cancelled?: boolean;
          timedOut?: boolean;
          durationMs?: number;
        }>("launcher://shell-exit", (event) => {
          if (!active || event.payload?.runId !== runId) return;
          const p = event.payload;
          setExitCode(typeof p.exitCode === "number" ? p.exitCode : null);
          setDurationMs(typeof p.durationMs === "number" ? p.durationMs : null);
          setTimedOut(Boolean(p.timedOut));
          if (p.cancelled) {
            setStatus("cancelled");
          } else if (p.ok) {
            setStatus("done");
          } else {
            setStatus("error");
          }
          scrollToBottomIfNeeded();
        });
        if (!active) {
          unlistenExit();
          return;
        }
        unlisteners.push(unlistenExit);

        if (!active) return;

        if (isScriptStream) {
          await invoke("start_script_stream", {
            runId,
            path: scriptPath,
            arg: scriptArg || null,
          });
        } else {
          await invoke("start_shell_stream", {
            runId,
            command,
            shell,
            workingDir: null,
          });
        }
      } catch (err) {
        if (!active) return;
        const msg = err instanceof Error ? err.message : String(err);
        setStderr((prev) => (prev ? `${prev}\n${msg}` : msg));
        setStatus("error");
      }
    };

    void setup();

    return () => {
      active = false;
      for (const fn of unlisteners) {
        try {
          fn();
        } catch {
          // ignore
        }
      }
      if (statusRef.current === "running") {
        void invoke("cancel_shell_stream", { runId }).catch(() => {});
      }
    };
  }, [command, isScriptStream, isStreaming, runId, scriptArg, scriptPath, scrollToBottomIfNeeded, shell]);

  const stopStream = useCallback(async () => {
    if (!runId || statusRef.current !== "running") return;
    try {
      await invoke("cancel_shell_stream", { runId });
      setStatus("cancelled");
      onShowToast("已停止命令执行");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onShowToast(`停止命令失败：${msg}`, true);
    }
  }, [onShowToast, runId]);

  const copyOutput = useCallback(async () => {
    const parts: string[] = [];
    if (stdout) parts.push(stdout);
    if (stderr) parts.push(stdout ? `\n错误输出：\n${stderr}` : stderr);
    const text = parts.join("\n").trim() || "(无输出)";
    try {
      await invoke("copy_to_clipboard", { text });
      onShowToast("已复制输出到剪贴板");
    } catch {
      try {
        await navigator.clipboard.writeText(text);
        onShowToast("已复制输出到剪贴板");
      } catch {
        onShowToast("复制失败，请手动选中文本复制", true);
      }
    }
  }, [onShowToast, stderr, stdout]);

  const rerunInTerminal = useCallback(async () => {
    if (!command || !shell) return;
    try {
      await invoke("run_shell_command", {
        command,
        shell,
        mode: "terminal",
        workingDir: null,
      });
      onShowToast("已在外部终端重新运行命令");
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onShowToast(`外部终端运行失败：${msg}`, true);
    }
  }, [command, onShowToast, shell]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isConfirmOpen || isImeComposing(e)) return;
      if (
        isStreaming &&
        statusRef.current === "running" &&
        e.ctrlKey &&
        !e.shiftKey &&
        !e.altKey &&
        !e.metaKey &&
        (e.key.toLowerCase() === "c" || e.code === "KeyC")
      ) {
        const selection = window.getSelection()?.toString() ?? "";
        if (!selection) {
          e.preventDefault();
          e.stopPropagation();
          void stopStream();
          return;
        }
      }
      if (
        canRerunInTerminal &&
        e.shiftKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        (e.key === "Enter" || e.code === "NumpadEnter")
      ) {
        e.preventDefault();
        e.stopPropagation();
        void rerunInTerminal();
        return;
      }
      if (
        (e.key === "Enter" || e.code === "NumpadEnter") &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.altKey
      ) {
        e.preventDefault();
        e.stopPropagation();
        void copyOutput();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    canRerunInTerminal,
    copyOutput,
    isConfirmOpen,
    isStreaming,
    rerunInTerminal,
    stopStream,
  ]);

  const durationLabel =
    durationMs !== null && durationMs >= 100
      ? ` · ${(durationMs / 1000).toFixed(1)}s`
      : "";

  const badgeClass =
    status === "running"
      ? "exit-badge is-running"
      : status === "cancelled" || timedOut
      ? "exit-badge is-warn"
      : status === "done"
      ? "exit-badge"
      : "exit-badge is-fail";

  const badgeText =
    status === "running"
      ? "运行中…"
      : status === "cancelled"
      ? `已停止${durationLabel}`
      : timedOut
      ? `超时已终止${durationLabel}`
      : status === "done"
      ? `成功${durationLabel}`
      : `失败 错误码 ${exitCode ?? "未知"}${durationLabel}`;

  return (
    <div className="subview-shell" ref={bodyWrapRef}>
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
        <ModuleIcon
          iconKey={canRerunInTerminal ? "mod-run" : "cmd-script"}
          size="sm"
          tile
          className="module-icon-tile"
        />
        <div className="subview-title" data-tauri-drag-region>
          {title}
        </div>
        <span className={badgeClass}>
          {status === "running" && <span className="run-pulse-dot" aria-hidden="true" />}
          {badgeText}
        </span>
        {isStreaming && status === "running" && (
          <button
            type="button"
            className="btn-mini is-danger"
            title="Ctrl+C 停止运行"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void stopStream()}
          >
            停止
          </button>
        )}
        {canRerunInTerminal && (
          <button
            type="button"
            className="btn-mini"
            title="Shift+Enter 在外部终端重新运行"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void rerunInTerminal()}
          >
            外部终端 (Shift+Enter)
          </button>
        )}
        <button
          type="button"
          className="btn-mini"
          title="Enter 复制输出"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void copyOutput()}
        >
          复制
        </button>
      </div>

      <OverlayScrollbar>
        <div className="script-output-body">
          <pre className="script-pre">
            {stdout ||
              (status === "running"
                ? "等待命令输出…"
                : !stderr
                ? "(无输出)"
                : "")}
          </pre>
          {stderr && <pre className="script-pre is-stderr">{stderr}</pre>}
        </div>
      </OverlayScrollbar>
    </div>
  );
};

export const ModuleSubView: React.FC<ModuleSubViewProps> = ({
  entry,
  settings,
  isConfirmOpen,
  shownTick,
  onBack,
  onShowToast,
  onRequestConfirm,
}) => {
  if (entry.view === "tools3000-todo") {
    return (
      <Tools3000TodoSubView
        isConfirmOpen={isConfirmOpen}
        shownTick={shownTick}
        onBack={onBack}
        onShowToast={onShowToast}
      />
    );
  }
  if (entry.view === "private-vault") {
    return (
      <PrivateVaultSubView
        settings={settings}
        payload={entry.payload as VaultInitialPayload | undefined}
        isConfirmOpen={isConfirmOpen}
        onBack={onBack}
        onShowToast={onShowToast}
        onRequestConfirm={onRequestConfirm}
      />
    );
  }
  if (entry.view === "clash-rules") {
    return (
      <ClashRulesSubView
        settings={settings}
        initialTarget={
          typeof entry.payload?.initialTarget === "string"
            ? entry.payload.initialTarget
            : undefined
        }
        isConfirmOpen={isConfirmOpen}
        onBack={onBack}
        onShowToast={onShowToast}
      />
    );
  }
  return (
    <ScriptOutputSubView
      entry={entry}
      isConfirmOpen={isConfirmOpen}
      onBack={onBack}
      onShowToast={onShowToast}
    />
  );
};
