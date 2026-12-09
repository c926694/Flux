import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Cpu, Settings2 } from "lucide-react";
import { api } from "../api/client";
import type { ModelProfileDTO, ModelProviderDTO } from "../api/types";

export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1024 && tokens % 1024 === 0) return `${tokens / 1024}K`;
  if (tokens >= 1000) return `${Math.round(tokens / 1024)}K`;
  return String(tokens);
}

interface SessionModelSelectorProps {
  value: string | null;
  effectiveLabel?: string;
  onChange: (nextProfileId: string | null) => void;
  disabled?: boolean;
  align?: "left" | "right";
  direction?: "up" | "down";
  compact?: boolean;
  fullWidth?: boolean;
}

export function SessionModelSelector({
  value,
  effectiveLabel,
  onChange,
  disabled = false,
  align = "left",
  direction = "down",
  compact = false,
  fullWidth = false,
}: SessionModelSelectorProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const overviewQuery = useQuery({
    queryKey: ["model-providers"],
    queryFn: api.listModelProviders,
    staleTime: 10000,
  });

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

  const { groups, defaultPrimary, selectedProfile } = useMemo(() => {
    const providers = overviewQuery.data?.providers ?? [];
    const primaryId = overviewQuery.data?.defaults.primaryProfileId ?? null;
    const activeGroups: Array<{ provider: ModelProviderDTO; models: ModelProfileDTO[] }> = [];
    let primary: ModelProfileDTO | null = null;
    let selected: ModelProfileDTO | null = null;

    for (const provider of providers) {
      if (!provider.enabled) continue;
      const enabledModels = provider.models.filter((m) => m.enabled);
      if (enabledModels.length > 0) {
        activeGroups.push({ provider, models: enabledModels });
      }
      for (const model of provider.models) {
        if (model.id === primaryId) primary = model;
        if (value && model.id === value) selected = model;
      }
    }
    return { groups: activeGroups, defaultPrimary: primary, selectedProfile: selected };
  }, [overviewQuery.data, value]);

  const triggerText = value
    ? (selectedProfile?.name ?? effectiveLabel ?? "已选模型")
    : (effectiveLabel ?? (defaultPrimary ? `默认 · ${defaultPrimary.name}` : "跟随默认主模型"));

  return (
    <div ref={containerRef} className={fullWidth ? "relative w-full" : "relative shrink-0"}>
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`选择会话模型，当前为${triggerText}`}
        onClick={() => setOpen((prev) => !prev)}
        className={[
          "flex items-center justify-between gap-1.5 whitespace-nowrap rounded-md border font-medium transition-colors disabled:opacity-50",
          fullWidth ? "w-full px-2.5 py-2 text-xs" : compact ? "max-w-[190px] px-2 py-1 text-[11px]" : "max-w-[220px] px-2.5 py-1 text-xs",
        ].join(" ")}
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-default)",
          color: "var(--text-secondary)",
        }}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <Cpu className={compact ? "h-3 w-3 shrink-0" : "h-3.5 w-3.5 shrink-0"} />
          <span className="truncate">{triggerText}</span>
        </span>
        <ChevronDown className="h-3 w-3 shrink-0 opacity-65" />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="选择会话模型"
          className={[
            "absolute z-50 max-h-80 overflow-y-auto rounded-xl border p-1.5",
            fullWidth ? "left-0 right-0" : "w-72",
            align === "right" ? "right-0" : "left-0",
            direction === "up" ? "bottom-full mb-1.5" : "top-full mt-1.5",
          ].join(" ")}
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-default)",
            boxShadow: "var(--shadow-md)",
          }}
        >
          <button
            type="button"
            role="option"
            aria-selected={value === null}
            onClick={() => {
              setOpen(false);
              if (value !== null) onChange(null);
            }}
            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left transition-colors"
            style={{
              backgroundColor: value === null ? "var(--bg-subtle)" : "transparent",
            }}
          >
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium" style={{ color: "var(--text-primary)" }}>
                跟随默认主模型
              </div>
              {defaultPrimary && (
                <div className="mt-0.5 truncate font-mono text-[10px]" style={{ color: "var(--text-muted)" }}>
                  {defaultPrimary.name} ({formatTokenCount(defaultPrimary.contextWindow)})
                </div>
              )}
            </div>
            {value === null && <Check className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-primary)" }} />}
          </button>

          {groups.map(({ provider, models }) => (
            <div key={provider.id} className="mt-1.5 border-t pt-1.5" style={{ borderColor: "var(--border-subtle)" }}>
              <div
                className="flex items-center justify-between px-2.5 py-1 text-[10px] font-medium uppercase tracking-wide"
                style={{ color: "var(--text-muted)" }}
              >
                <span className="truncate">{provider.name}</span>
                <span className="font-mono">OpenAI</span>
              </div>
              {models.map((model) => {
                const selected = value === model.id;
                return (
                  <button
                    key={model.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => {
                      setOpen(false);
                      if (value !== model.id) onChange(model.id);
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors"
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
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-xs font-medium">
                        <span className="truncate" style={{ color: "var(--text-primary)" }}>
                          {model.name}
                        </span>
                        {model.isDefaultPrimary && (
                          <span
                            className="shrink-0 rounded px-1 py-0.2 text-[9px]"
                            style={{
                              backgroundColor: "var(--brand-soft)",
                              color: "var(--brand)",
                            }}
                          >
                            默认
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 font-mono text-[10px]" style={{ color: "var(--text-muted)" }}>
                        <span className="truncate">{model.modelId}</span>
                        <span className="shrink-0">{formatTokenCount(model.contextWindow)}</span>
                      </div>
                    </div>
                    {selected && <Check className="h-3.5 w-3.5 shrink-0" style={{ color: "var(--text-primary)" }} />}
                  </button>
                );
              })}
            </div>
          ))}

          <div className="mt-1.5 border-t pt-1.5" style={{ borderColor: "var(--border-subtle)" }}>
            <Link
              to="/models"
              onClick={() => setOpen(false)}
              className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs transition-colors"
              style={{ color: "var(--text-secondary)" }}
            >
              <Settings2 className="h-3.5 w-3.5" />
              <span>管理供应商与模型</span>
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
