import { useState, type ReactNode } from "react";
import { NavLink, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Brain,
  Clock,
  FlaskConical,
  MessageSquare,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  ShieldAlert,
  SquareTerminal,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api/client";
import type { PermissionMode } from "../api/types";
import { useTheme } from "../theme";
import { DirectoryField } from "./DirectoryPickerModal";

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
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { theme, toggleTheme } = useTheme();

  const [collapsed, setCollapsed] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<"all" | "web" | "cron">("all");
  const [showNewModal, setShowNewModal] = useState(false);
  const [newWorkspace, setNewWorkspace] = useState("");
  const [newPermission, setNewPermission] = useState<PermissionMode>("tiered");

  const activeSessionId = location.pathname === "/" ? searchParams.get("session") : null;

  const healthQuery = useQuery({
    queryKey: ["health"],
    queryFn: api.getHealth,
    refetchInterval: 15000,
    retry: 1,
  });

  const sessionsQuery = useQuery({
    queryKey: ["sessions", sourceFilter],
    queryFn: () =>
      api.listSessions({
        limit: 60,
        source: sourceFilter === "all" ? undefined : sourceFilter,
        includeCron: sourceFilter !== "web",
      }),
  });

  const createSessionMutation = useMutation({
    mutationFn: api.createSession,
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      setShowNewModal(false);
      setNewWorkspace("");
      navigate(`/?session=${encodeURIComponent(created.id)}`);
    },
  });

  const deleteSessionMutation = useMutation({
    mutationFn: api.deleteSession,
    onSuccess: (_, deletedId) => {
      void queryClient.invalidateQueries({ queryKey: ["sessions"] });
      if (activeSessionId === deletedId) {
        navigate("/");
      }
    },
  });

  const health = healthQuery.data;
  const isOnline = health?.status === "ok";
  const breakerOpen = health?.memoryCircuitBreaker?.state === "open";
  const sessions = sessionsQuery.data?.sessions ?? [];

  return (
    <div
      className="flex h-screen w-screen overflow-hidden"
      style={{ backgroundColor: "var(--bg-app)", color: "var(--text-primary)" }}
    >
      {/* 原生桌面一体式侧边栏（参考 Codex / Claude Code / Linear） */}
      <aside
        className={[
          "flex shrink-0 flex-col border-r transition-[width] duration-200 ease-out",
          collapsed ? "w-14" : "w-[248px]",
        ].join(" ")}
        style={{
          backgroundColor: "var(--bg-sidebar)",
          borderColor: "var(--border-subtle)",
        }}
      >
        {/* 顶栏：品牌标识 + 主题切换 + 折叠按钮 */}
        <div
          className="flex h-12 shrink-0 items-center justify-between px-3"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          {!collapsed && (
            <div className="flex items-center gap-2">
              <span
                className="flex h-6 w-6 items-center justify-center rounded-md text-xs font-semibold"
                style={{
                  backgroundColor: "var(--accent)",
                  color: "var(--accent-fg)",
                }}
              >
                F
              </span>
              <span className="text-[13px] font-semibold tracking-tight">Flux</span>
            </div>
          )}

          <div className={collapsed ? "mx-auto flex flex-col items-center gap-1" : "flex items-center gap-0.5"}>
            {!collapsed && (
              <button
                type="button"
                onClick={toggleTheme}
                aria-label={theme === "dark" ? "切换到浅色主题" : "切换到深色主题"}
                title={theme === "dark" ? "切换到浅色主题" : "切换到深色主题"}
                className="flux-btn-ghost flex h-7 w-7 items-center justify-center"
              >
                {theme === "dark" ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              </button>
            )}
            <button
              type="button"
              onClick={() => setCollapsed((v) => !v)}
              aria-label={collapsed ? "展开侧边栏" : "收起侧边栏"}
              title={collapsed ? "展开侧边栏" : "收起侧边栏"}
              className="flux-btn-ghost flex h-7 w-7 items-center justify-center"
            >
              {collapsed ? (
                <PanelLeftOpen className="h-4 w-4" />
              ) : (
                <PanelLeftClose className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>

        {/* 一级导航 */}
        <nav className="shrink-0 space-y-0.5 p-2" aria-label="主导航">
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
                    "flex items-center rounded-md text-[13px] font-medium transition-colors",
                    collapsed ? "h-9 w-9 justify-center mx-auto" : "h-8 gap-2.5 px-2.5",
                    isActive ? "shadow-[var(--shadow-xs)]" : "",
                  ].join(" ")
                }
                style={({ isActive }) => ({
                  backgroundColor: isActive ? "var(--bg-active)" : "transparent",
                  color: isActive ? "var(--text-primary)" : "var(--text-secondary)",
                })}
              >
                <Icon className="h-4 w-4 shrink-0" strokeWidth={1.75} />
                {!collapsed && <span className="truncate">{item.label}</span>}
              </NavLink>
            );
          })}
        </nav>

        {/* 会话区（折叠时仅显示新建按钮） */}
        {collapsed ? (
          <div className="mt-2 flex flex-1 flex-col items-center gap-2 border-t pt-3" style={{ borderColor: "var(--border-subtle)" }}>
            <button
              type="button"
              onClick={() => setShowNewModal(true)}
              aria-label="新建会话"
              title="新建会话"
              className="flux-btn-secondary flex h-9 w-9 items-center justify-center"
            >
              <Plus className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === "dark" ? "切换到浅色主题" : "切换到深色主题"}
              title={theme === "dark" ? "切换到浅色主题" : "切换到深色主题"}
              className="flux-btn-ghost flex h-9 w-9 items-center justify-center"
            >
              {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        ) : (
          <div
            className="mt-1 flex min-h-0 flex-1 flex-col border-t"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <div className="flex items-center justify-between px-3 pb-1.5 pt-3">
              <span
                className="text-[11px] font-medium tracking-wide"
                style={{ color: "var(--text-muted)" }}
              >
                会话
              </span>
              <button
                type="button"
                onClick={() => setShowNewModal(true)}
                className="flux-btn-ghost flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-medium"
              >
                <Plus className="h-3.5 w-3.5" />
                新建
              </button>
            </div>

            {/* 来源分段筛选 */}
            <div className="px-2.5 pb-2">
              <div
                className="grid grid-cols-3 rounded-md p-0.5 text-[11px]"
                style={{ backgroundColor: "var(--bg-subtle)" }}
              >
                {(["all", "web", "cron"] as const).map((tab) => {
                  const active = sourceFilter === tab;
                  return (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setSourceFilter(tab)}
                      className="rounded-[5px] py-0.5 font-medium transition-all"
                      style={{
                        backgroundColor: active ? "var(--bg-surface)" : "transparent",
                        color: active ? "var(--text-primary)" : "var(--text-muted)",
                        boxShadow: active ? "var(--shadow-xs)" : "none",
                      }}
                    >
                      {tab === "all" ? "全部" : tab === "web" ? "交互" : "定时"}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 会话列表 */}
            <div className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
              {sessions.length === 0 ? (
                <div
                  className="px-2.5 py-6 text-center text-xs"
                  style={{ color: "var(--text-muted)" }}
                >
                  暂无会话记录
                </div>
              ) : (
                sessions.map((s) => {
                  const selected = s.id === activeSessionId;
                  return (
                    <div
                      key={s.id}
                      onClick={() => navigate(`/?session=${encodeURIComponent(s.id)}`)}
                      className="group flex cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 transition-colors"
                      style={{
                        backgroundColor: selected ? "var(--bg-active)" : "transparent",
                        color: selected ? "var(--text-primary)" : "var(--text-secondary)",
                      }}
                      onMouseEnter={(e) => {
                        if (!selected) e.currentTarget.style.backgroundColor = "var(--bg-hover)";
                      }}
                      onMouseLeave={(e) => {
                        if (!selected) e.currentTarget.style.backgroundColor = "transparent";
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <MessageSquare
                            className="h-3.5 w-3.5 shrink-0 opacity-60"
                            strokeWidth={1.75}
                          />
                          <span className="truncate text-[12.5px] font-medium">
                            {s.title || "未命名会话"}
                          </span>
                        </div>
                        <div
                          className="mt-0.5 flex items-center gap-1.5 pl-5 font-mono text-[10px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          <span>{s.source}</span>
                          <span>·</span>
                          <span>{s.permissionMode === "full_access" ? "全权" : "审批"}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        aria-label="删除会话"
                        title="删除会话"
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteSessionMutation.mutate(s.id);
                        }}
                        className="rounded p-1 opacity-0 transition-opacity hover:opacity-100 group-hover:opacity-70"
                        style={{ color: "var(--text-muted)" }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* 底部桌面状态脚注 */}
        <div
          className="shrink-0 border-t px-3 py-2.5"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          {collapsed ? (
            <div
              className="flex flex-col items-center gap-1"
              title={
                isOnline
                  ? `在线 · ${health.model} · ${health.executionEnv}`
                  : "后端服务未连接"
              }
            >
              <span
                className="h-2 w-2 rounded-full"
                style={{
                  backgroundColor: isOnline ? "var(--success)" : "var(--danger)",
                }}
              />
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{
                    backgroundColor: isOnline ? "var(--success)" : "var(--danger)",
                  }}
                />
                <span className="truncate font-mono" style={{ color: "var(--text-secondary)" }}>
                  {health?.model ?? "连接中..."}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5 font-mono text-[10px]" style={{ color: "var(--text-muted)" }}>
                {breakerOpen && (
                  <span title="Layer 3 记忆熔断器打开" style={{ color: "var(--warning)" }}>
                    <ShieldAlert className="h-3.5 w-3.5" />
                  </span>
                )}
                <span>{health?.executionEnv ?? "off"}</span>
                {health && <span>· {Math.round(health.contextWindow / 1024)}K</span>}
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* 右侧主内容区域 */}
      <main className="flex min-w-0 flex-1 overflow-hidden">{children}</main>

      {/* 新建工作区会话弹窗 */}
      {showNewModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: "var(--bg-overlay)" }}
        >
          <div
            className="w-full max-w-md rounded-xl border p-5"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-default)",
              boxShadow: "var(--shadow-md)",
            }}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">新建工作区会话</h3>
              <button
                type="button"
                aria-label="关闭弹窗"
                onClick={() => setShowNewModal(false)}
                className="flux-btn-ghost p-1"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3.5 text-xs">
              <div>
                <label className="mb-1.5 block font-medium" style={{ color: "var(--text-secondary)" }}>
                  本地工作区目录（支持逐层点选或粘贴任意本机目录）
                </label>
                <DirectoryField
                  value={newWorkspace}
                  onChange={setNewWorkspace}
                  placeholder="留空使用默认工作区，或点击右侧浏览本机目录"
                  ariaLabel="会话本地工作区目录"
                />
              </div>

              <div>
                <label className="mb-1.5 block font-medium" style={{ color: "var(--text-secondary)" }}>
                  权限模式
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      {
                        id: "tiered" as const,
                        title: "分级审批",
                        desc: "只读自动放行，写入需确认",
                      },
                      {
                        id: "full_access" as const,
                        title: "完全访问",
                        desc: "工作区内工具免确认执行",
                      },
                    ] as const
                  ).map((opt) => {
                    const active = newPermission === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setNewPermission(opt.id)}
                        className="rounded-lg border p-2.5 text-left transition-colors"
                        style={{
                          backgroundColor: active ? "var(--bg-subtle)" : "var(--bg-surface)",
                          borderColor: active ? "var(--text-primary)" : "var(--border-default)",
                        }}
                      >
                        <div className="font-medium" style={{ color: "var(--text-primary)" }}>
                          {opt.title}
                        </div>
                        <div className="mt-0.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
                          {opt.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {createSessionMutation.isError && (
              <div
                role="alert"
                className="mt-3 rounded-lg border px-3 py-2 text-xs"
                style={{
                  backgroundColor: "var(--danger-soft)",
                  borderColor: "var(--danger-border)",
                  color: "var(--danger)",
                }}
              >
                {createSessionMutation.error.message}
              </div>
            )}

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                className="flux-btn-secondary px-3 py-1.5 text-xs"
              >
                取消
              </button>
              <button
                type="button"
                disabled={createSessionMutation.isPending}
                onClick={() =>
                  createSessionMutation.mutate({
                    workspacePath: newWorkspace.trim() || undefined,
                    permissionMode: newPermission,
                    source: "web",
                  })
                }
                className="flux-btn-primary px-3.5 py-1.5 text-xs disabled:opacity-50"
              >
                创建会话
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
