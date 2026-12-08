import type { ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  Brain,
  Clock,
  Cpu,
  FlaskConical,
  ShieldAlert,
  Sparkles,
  SquareTerminal,
} from "lucide-react";
import { api } from "../api/client";

interface AppShellProps {
  children: ReactNode;
}

const NAV_ITEMS = [
  { to: "/", label: "对话工作台", icon: SquareTerminal, end: true },
  { to: "/memory", label: "记忆与技能", icon: Brain, end: false },
  { to: "/cron", label: "定时任务", icon: Clock, end: false },
  { to: "/eval", label: "评测与轨迹", icon: FlaskConical, end: false },
];

export function AppShell({ children }: AppShellProps) {
  const healthQuery = useQuery({
    queryKey: ["health"],
    queryFn: api.getHealth,
    refetchInterval: 15000,
    retry: 1,
  });

  const health = healthQuery.data;
  const isOnline = health?.status === "ok";
  const breakerOpen = health?.memoryCircuitBreaker?.state === "open";

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#0b0d12] text-zinc-100">
      {/* 最左侧窄导航轨（类似 Codex / Claude Code / Hermes 深色工具栏） */}
      <aside className="flex w-16 shrink-0 flex-col items-center justify-between border-r border-[#1e2433] bg-[#0e1118] py-3">
        <div className="flex flex-col items-center gap-3">
          <div
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-sky-500/30 bg-sky-500/10 text-sky-400 shadow-sm"
            title="Flux Autonomous Agent"
          >
            <Sparkles className="h-5 w-5" />
          </div>

          <nav className="mt-2 flex flex-col items-center gap-1.5">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  title={item.label}
                  className={({ isActive }) =>
                    [
                      "group relative flex h-11 w-11 flex-col items-center justify-center rounded-xl transition-colors",
                      isActive
                        ? "bg-[#1a2234] text-sky-400 ring-1 ring-sky-500/30"
                        : "text-zinc-400 hover:bg-[#151925] hover:text-zinc-100",
                    ].join(" ")
                  }
                >
                  <Icon className="h-5 w-5" />
                  <span className="mt-0.5 text-[10px] leading-none tracking-tight">
                    {item.label.slice(0, 2)}
                  </span>
                </NavLink>
              );
            })}
          </nav>
        </div>

        {/* 底部实时健康状态指示 */}
        <div className="flex flex-col items-center gap-2.5 pb-1">
          {breakerOpen && (
            <div
              title="Layer 3 记忆熔断器当前处于打开状态"
              className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/15 text-amber-400"
            >
              <ShieldAlert className="h-4 w-4" />
            </div>
          )}

          <div
            title={
              isOnline
                ? `服务在线 | 模型: ${health.model} | 环境: ${health.executionEnv}`
                : "后端服务未连接"
            }
            className="flex flex-col items-center gap-1"
          >
            <span
              className={[
                "h-2.5 w-2.5 rounded-full",
                isOnline
                  ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.6)]"
                  : "bg-rose-500",
              ].join(" ")}
            />
            <span className="font-mono text-[9px] uppercase text-zinc-500">
              {health?.executionEnv ?? "off"}
            </span>
          </div>
        </div>
      </aside>

      {/* 主体工作区容器 */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* 顶部极简全局状态细条 */}
        <header className="flex h-9 shrink-0 items-center justify-between border-b border-[#1b2030] bg-[#0e1118]/90 px-4 text-xs text-zinc-400">
          <div className="flex items-center gap-2.5">
            <span className="font-semibold tracking-wide text-zinc-200">FLUX</span>
            <span className="text-zinc-600">/</span>
            <span className="flex items-center gap-1.5 font-mono text-[11px] text-zinc-400">
              <Cpu className="h-3.5 w-3.5 text-sky-400" />
              {health?.model ?? "connecting..."}
            </span>
          </div>

          <div className="flex items-center gap-4 font-mono text-[11px]">
            <span className="flex items-center gap-1.5">
              <Activity className="h-3.5 w-3.5 text-emerald-400" />
              DB: {health?.database ?? "checking"}
            </span>
            {health && (
              <span className="text-zinc-500">
                Window: {Math.round(health.contextWindow / 1024)}K
              </span>
            )}
          </div>
        </header>

        <main className="flex min-h-0 flex-1 overflow-hidden">{children}</main>
      </div>
    </div>
  );
}
