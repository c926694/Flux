import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ListChecks,
  MessageCircleQuestion,
  Shield,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";
import type { PermissionMode } from "../api/types";

export interface SessionModeMeta {
  id: PermissionMode;
  label: string;
  shortLabel: string;
  description: string;
  placeholder: string;
  icon: LucideIcon;
  tone: "neutral" | "brand" | "warning";
}

export const SESSION_MODES: readonly SessionModeMeta[] = [
  {
    id: "ask",
    label: "询问模式",
    shortLabel: "询问",
    description: "仅只读查阅并回答问题，不修改任何文件",
    placeholder: "询问模式：输入问题，仅只读分析与解答，不修改工作区...",
    icon: MessageCircleQuestion,
    tone: "neutral",
  },
  {
    id: "plan",
    label: "计划模式",
    shortLabel: "计划",
    description: "先调研上下文并列出可执行步骤计划，不执行改动",
    placeholder: "计划模式：描述目标，先生成清晰可执行的分步方案...",
    icon: ListChecks,
    tone: "brand",
  },
  {
    id: "normal",
    label: "正常模式",
    shortLabel: "正常",
    description: "只读自动运行，写入文件与高风险操作前询问确认",
    placeholder: "输入指令或任务（写入与高风险工具执行前会请求确认）...",
    icon: Shield,
    tone: "neutral",
  },
  {
    id: "full_access",
    label: "完全访问",
    shortLabel: "全权",
    description: "工作区内全部工具与命令免审批直接执行",
    placeholder: "完全访问模式：输入任务，AI 将在工作区内直接执行...",
    icon: ShieldCheck,
    tone: "warning",
  },
] as const;

export function getSessionModeMeta(mode: string | undefined): SessionModeMeta {
  return SESSION_MODES.find((item) => item.id === mode) ?? SESSION_MODES[2];
}

interface SessionModeMenuProps {
  value: PermissionMode;
  onChange: (next: PermissionMode) => void;
  disabled?: boolean;
  align?: "left" | "right";
  direction?: "up" | "down";
  compact?: boolean;
}

export function SessionModeMenu({
  value,
  onChange,
  disabled = false,
  align = "left",
  direction = "down",
  compact = false,
}: SessionModeMenuProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const current = getSessionModeMeta(value);
  const CurrentIcon = current.icon;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const triggerStyle =
    current.tone === "warning"
      ? {
          backgroundColor: "var(--warning-soft)",
          borderColor: "var(--warning-border)",
          color: "var(--warning)",
        }
      : current.tone === "brand"
        ? {
            backgroundColor: "var(--brand-soft)",
            borderColor: "var(--brand-border)",
            color: "var(--brand)",
          }
        : {
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-default)",
            color: "var(--text-secondary)",
          };

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`切换会话模式，当前为${current.label}`}
        onClick={() => setOpen((v) => !v)}
        className={[
          "flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border font-medium transition-colors disabled:opacity-50",
          compact ? "px-2 py-1 text-[11px]" : "px-2.5 py-1 text-xs",
        ].join(" ")}
        style={triggerStyle}
      >
        <CurrentIcon className={compact ? "h-3 w-3 shrink-0" : "h-3.5 w-3.5 shrink-0"} />
        <span>{current.label}</span>
        <ChevronDown className="h-3 w-3 shrink-0 opacity-65" />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="选择会话模式"
          className={[
            "absolute z-50 w-64 rounded-xl border p-1.5",
            align === "right" ? "right-0" : "left-0",
            direction === "up" ? "bottom-full mb-1.5" : "top-full mt-1.5",
          ].join(" ")}
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-default)",
            boxShadow: "var(--shadow-md)",
          }}
        >
          {SESSION_MODES.map((mode) => {
            const Icon = mode.icon;
            const selected = mode.id === current.id;
            return (
              <button
                key={mode.id}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => {
                  setOpen(false);
                  if (mode.id !== value) onChange(mode.id);
                }}
                className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors"
                style={{
                  backgroundColor: selected ? "var(--bg-subtle)" : "transparent",
                }}
                onMouseEnter={(e) => {
                  if (!selected) e.currentTarget.style.backgroundColor = "var(--bg-hover)";
                }}
                onMouseLeave={(e) => {
                  if (!selected) e.currentTarget.style.backgroundColor = "transparent";
                }}
              >
                <Icon
                  className="mt-0.5 h-3.5 w-3.5 shrink-0"
                  style={{
                    color:
                      mode.tone === "warning"
                        ? "var(--warning)"
                        : mode.tone === "brand"
                          ? "var(--brand)"
                          : "var(--text-secondary)",
                  }}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2 text-xs font-medium">
                    <span style={{ color: "var(--text-primary)" }}>{mode.label}</span>
                    {selected && <Check className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-primary)" }} />}
                  </div>
                  <div
                    className="mt-0.5 text-[11px] leading-snug"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {mode.description}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface SessionModeGridProps {
  value: PermissionMode;
  onChange: (next: PermissionMode) => void;
}

export function SessionModeGrid({ value, onChange }: SessionModeGridProps) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {SESSION_MODES.map((mode) => {
        const Icon = mode.icon;
        const active = value === mode.id;
        return (
          <button
            key={mode.id}
            type="button"
            onClick={() => onChange(mode.id)}
            className="rounded-lg border p-2.5 text-left transition-colors"
            style={{
              backgroundColor: active ? "var(--bg-subtle)" : "var(--bg-surface)",
              borderColor: active ? "var(--text-primary)" : "var(--border-default)",
            }}
          >
            <div className="flex items-center gap-1.5 font-medium" style={{ color: "var(--text-primary)" }}>
              <Icon
                className="h-3.5 w-3.5 shrink-0"
                style={{
                  color:
                    mode.tone === "warning"
                      ? "var(--warning)"
                      : mode.tone === "brand"
                        ? "var(--brand)"
                        : "var(--text-secondary)",
                }}
              />
              <span>{mode.label}</span>
            </div>
            <div
              className="mt-1 text-[11px] leading-snug"
              style={{ color: "var(--text-muted)" }}
            >
              {mode.description}
            </div>
          </button>
        );
      })}
    </div>
  );
}
