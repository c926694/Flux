import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Check,
  ChevronRight,
  CornerLeftUp,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  Home,
  X,
} from "lucide-react";
import { api } from "../api/client";

interface DirectoryPickerModalProps {
  open: boolean;
  initialPath?: string;
  onClose: () => void;
  onSelect: (path: string) => void;
}

export function DirectoryPickerModal({
  open,
  initialPath,
  onClose,
  onSelect,
}: DirectoryPickerModalProps) {
  const [browsePath, setBrowsePath] = useState<string>(initialPath?.trim() || "");
  const [pathInput, setPathInput] = useState<string>(initialPath?.trim() || "");
  const [showHidden, setShowHidden] = useState(false);

  useEffect(() => {
    if (open) {
      const next = initialPath?.trim() || "";
      setBrowsePath(next);
      setPathInput(next);
    }
  }, [open, initialPath]);

  const dirsQuery = useQuery({
    queryKey: ["filesystem-dirs", browsePath, showHidden],
    queryFn: () => api.listFilesystemDirs(browsePath || undefined, showHidden),
    enabled: open,
    retry: false,
  });

  useEffect(() => {
    if (dirsQuery.data?.currentPath) {
      setPathInput(dirsQuery.data.currentPath);
    }
  }, [dirsQuery.data?.currentPath]);

  if (!open) return null;

  const currentPath = dirsQuery.data?.currentPath ?? (browsePath || "~");
  const parentPath = dirsQuery.data?.parentPath ?? null;
  const homePath = dirsQuery.data?.homePath;
  const entries = dirsQuery.data?.entries ?? [];

  const handleJump = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = pathInput.trim();
    if (trimmed) setBrowsePath(trimmed);
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
      style={{ backgroundColor: "var(--bg-overlay)" }}
    >
      <div
        className="flex max-h-[78vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-default)",
          boxShadow: "var(--shadow-md)",
        }}
      >
        {/* 顶栏 */}
        <div
          className="flex items-center justify-between border-b px-4 py-3"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div className="flex items-center gap-2">
            <FolderOpen className="h-4 w-4" style={{ color: "var(--text-secondary)" }} />
            <h3 className="text-[13px] font-semibold">选择本地目录</h3>
          </div>
          <button
            type="button"
            aria-label="关闭目录选择器"
            onClick={onClose}
            className="flux-btn-ghost p-1"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 路径跳转工具条 */}
        <form
          onSubmit={handleJump}
          className="flex items-center gap-1.5 border-b px-4 py-2.5"
          style={{
            borderColor: "var(--border-subtle)",
            backgroundColor: "var(--bg-sidebar)",
          }}
        >
          <button
            type="button"
            title="回到用户主目录"
            onClick={() => setBrowsePath(homePath ?? "~")}
            className="flux-btn-secondary flex h-8 w-8 shrink-0 items-center justify-center"
          >
            <Home className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="上级目录"
            disabled={!parentPath}
            onClick={() => {
              if (parentPath) setBrowsePath(parentPath);
            }}
            className="flux-btn-secondary flex h-8 w-8 shrink-0 items-center justify-center disabled:opacity-40"
          >
            <CornerLeftUp className="h-3.5 w-3.5" />
          </button>
          <input
            type="text"
            aria-label="目录绝对路径"
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            placeholder="输入本机绝对路径或 ~ 开头路径后回车..."
            className="flux-input h-8 min-w-0 flex-1 px-2.5 font-mono text-xs"
          />
          <button
            type="submit"
            className="flux-btn-secondary h-8 shrink-0 px-2.5 text-xs"
          >
            前往
          </button>
          <button
            type="button"
            title={showHidden ? "隐藏点开头目录" : "显示点开头目录"}
            onClick={() => setShowHidden((v) => !v)}
            className="flux-btn-ghost flex h-8 w-8 shrink-0 items-center justify-center"
          >
            {showHidden ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
          </button>
        </form>

        {/* 目录列表 */}
        <div className="flex-1 overflow-y-auto p-2">
          {dirsQuery.isLoading ? (
            <div className="py-12 text-center text-xs" style={{ color: "var(--text-muted)" }}>
              读取本机目录中...
            </div>
          ) : dirsQuery.isError ? (
            <div
              role="alert"
              className="m-2 rounded-lg border px-3 py-2 text-xs"
              style={{
                backgroundColor: "var(--danger-soft)",
                borderColor: "var(--danger-border)",
                color: "var(--danger)",
              }}
            >
              {dirsQuery.error.message}
            </div>
          ) : entries.length === 0 ? (
            <div className="py-12 text-center text-xs" style={{ color: "var(--text-muted)" }}>
              当前目录下没有可进入的子文件夹
            </div>
          ) : (
            <div className="space-y-0.5">
              {entries.map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  onClick={() => setBrowsePath(entry.path)}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-xs transition-colors"
                  onMouseEnter={(e) => {
                    e.currentTarget.style.backgroundColor = "var(--bg-hover)";
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.backgroundColor = "transparent";
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Folder className="h-4 w-4 shrink-0" style={{ color: "var(--text-muted)" }} />
                    <span className="truncate font-mono">{entry.name}</span>
                  </span>
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-45" />
                </button>
              ))}
            </div>
          )}
        </div>

        {/* 底部确认条 */}
        <div
          className="flex items-center justify-between gap-3 border-t px-4 py-3"
          style={{
            borderColor: "var(--border-subtle)",
            backgroundColor: "var(--bg-sidebar)",
          }}
        >
          <span
            title={currentPath}
            className="min-w-0 flex-1 truncate font-mono text-[11px]"
            style={{ color: "var(--text-muted)" }}
          >
            已选：{currentPath}
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="flux-btn-secondary px-3 py-1.5 text-xs"
            >
              取消
            </button>
            <button
              type="button"
              disabled={!dirsQuery.data?.currentPath}
              onClick={() => {
                if (dirsQuery.data?.currentPath) {
                  onSelect(dirsQuery.data.currentPath);
                  onClose();
                }
              }}
              className="flux-btn-primary flex items-center gap-1.5 px-3.5 py-1.5 text-xs disabled:opacity-40"
            >
              <Check className="h-3.5 w-3.5" />
              选择此目录
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

interface DirectoryFieldProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
}

export function DirectoryField({
  value,
  onChange,
  placeholder = "选择或输入本机项目目录（留空使用默认工作区）",
  ariaLabel = "本地工作区目录",
}: DirectoryFieldProps) {
  const [pickerOpen, setPickerOpen] = useState(false);

  return (
    <>
      <div className="flex gap-2">
        <input
          type="text"
          aria-label={ariaLabel}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="flux-input min-w-0 flex-1 px-3 py-2 font-mono text-xs"
        />
        <button
          type="button"
          onClick={() => setPickerOpen(true)}
          className="flux-btn-secondary flex shrink-0 items-center gap-1.5 px-3 py-2 text-xs"
        >
          <FolderOpen className="h-3.5 w-3.5" />
          浏览目录
        </button>
      </div>

      <DirectoryPickerModal
        open={pickerOpen}
        initialPath={value}
        onClose={() => setPickerOpen(false)}
        onSelect={onChange}
      />
    </>
  );
}
