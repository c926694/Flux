import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Pencil,
  PlugZap,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { api } from "../api/client";
import type {
  DiscoveredModelItem,
  ModelProfileDTO,
  ModelProtocol,
  ModelProviderDTO,
  ModelTestResult,
} from "../api/types";
import { formatTokenCount } from "../components/SessionModelSelector";

const PROVIDER_PRESETS = [
  { label: "DeepSeek", name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1" },
  { label: "OpenAI", name: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  { label: "Ollama 本地", name: "本地 Ollama", baseUrl: "http://127.0.0.1:11434/v1" },
] as const;

const CONTEXT_PRESETS = [
  { label: "32K", value: 32768 },
  { label: "64K", value: 65536 },
  { label: "128K", value: 131072 },
  { label: "200K", value: 204800 },
  { label: "256K", value: 262144 },
] as const;

const OUTPUT_PRESETS = [
  { label: "4K", value: 4096 },
  { label: "8K", value: 8192 },
  { label: "16K", value: 16384 },
  { label: "32K", value: 32768 },
] as const;

interface ProviderFormState {
  editingId: string | null;
  name: string;
  protocol: ModelProtocol;
  baseUrl: string;
  apiKey: string;
  clearApiKey: boolean;
  hasExistingKey: boolean;
  enabled: boolean;
}

interface ProfileFormState {
  editingId: string | null;
  providerId: string;
  name: string;
  modelId: string;
  contextWindow: number;
  maxOutputTokens: number;
  enabled: boolean;
  isDefaultPrimary: boolean;
  isDefaultAuxiliary: boolean;
  isDefaultFallback: boolean;
  isDefaultJudge: boolean;
}

export function ModelSettings() {
  const queryClient = useQueryClient();

  const [providerModal, setProviderModal] = useState<ProviderFormState | null>(null);
  const [showApiKey, setShowApiKey] = useState(false);
  const [profileModal, setProfileModal] = useState<ProfileFormState | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [discoveredByProvider, setDiscoveredByProvider] = useState<Record<string, DiscoveredModelItem[]>>({});
  const [discoveringProviderId, setDiscoveringProviderId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, ModelTestResult>>({});
  const [testingProfileId, setTestingProfileId] = useState<string | null>(null);
  const [draftTestResult, setDraftTestResult] = useState<ModelTestResult | null>(null);

  const overviewQuery = useQuery({
    queryKey: ["model-providers"],
    queryFn: api.listModelProviders,
  });

  const invalidateModelState = () => {
    void queryClient.invalidateQueries({ queryKey: ["model-providers"] });
    void queryClient.invalidateQueries({ queryKey: ["health"] });
    void queryClient.invalidateQueries({ queryKey: ["sessions"] });
    void queryClient.invalidateQueries({ queryKey: ["session-detail"] });
  };

  const saveProviderMutation = useMutation({
    mutationFn: async (form: ProviderFormState) => {
      if (form.editingId) {
        return api.updateModelProvider(form.editingId, {
          name: form.name.trim(),
          protocol: form.protocol,
          baseUrl: form.baseUrl.trim(),
          ...(form.clearApiKey ? { clearApiKey: true } : form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
          enabled: form.enabled,
        });
      }
      return api.createModelProvider({
        name: form.name.trim(),
        protocol: form.protocol,
        baseUrl: form.baseUrl.trim(),
        apiKey: form.apiKey.trim(),
        enabled: form.enabled,
      });
    },
    onSuccess: () => {
      setPageError(null);
      setProviderModal(null);
      setShowApiKey(false);
      invalidateModelState();
    },
    onError: (err) => setPageError(err.message),
  });

  const toggleProviderMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api.updateModelProvider(id, { enabled }),
    onSuccess: () => {
      setPageError(null);
      invalidateModelState();
    },
    onError: (err) => setPageError(err.message),
  });

  const deleteProviderMutation = useMutation({
    mutationFn: api.deleteModelProvider,
    onSuccess: () => {
      setPageError(null);
      invalidateModelState();
    },
    onError: (err) => setPageError(err.message),
  });

  const saveProfileMutation = useMutation({
    mutationFn: async (form: ProfileFormState) => {
      const payload = {
        name: form.name.trim(),
        modelId: form.modelId.trim(),
        contextWindow: form.contextWindow,
        maxOutputTokens: form.maxOutputTokens,
        enabled: form.enabled,
        isDefaultPrimary: form.isDefaultPrimary,
        isDefaultAuxiliary: form.isDefaultAuxiliary,
        isDefaultFallback: form.isDefaultFallback,
        isDefaultJudge: form.isDefaultJudge,
      };
      if (form.editingId) {
        return api.updateModelProfile(form.editingId, payload);
      }
      return api.createModelProfile({ providerId: form.providerId, ...payload });
    },
    onSuccess: () => {
      setPageError(null);
      setProfileModal(null);
      setDraftTestResult(null);
      invalidateModelState();
    },
    onError: (err) => setPageError(err.message),
  });

  const patchProfileMutation = useMutation({
    mutationFn: ({
      id,
      body,
    }: {
      id: string;
      body: Parameters<typeof api.updateModelProfile>[1];
    }) => api.updateModelProfile(id, body),
    onSuccess: () => {
      setPageError(null);
      invalidateModelState();
    },
    onError: (err) => setPageError(err.message),
  });

  const deleteProfileMutation = useMutation({
    mutationFn: api.deleteModelProfile,
    onSuccess: () => {
      setPageError(null);
      invalidateModelState();
    },
    onError: (err) => setPageError(err.message),
  });

  const draftTestMutation = useMutation({
    mutationFn: api.testDraftModel,
    onSuccess: (res) => setDraftTestResult(res),
    onError: (err) =>
      setDraftTestResult({ ok: false, latencyMs: 0, resolvedModel: null, error: err.message }),
  });

  const providers = overviewQuery.data?.providers ?? [];
  const defaults = overviewQuery.data?.defaults;

  const roleCards = useMemo(() => {
    const profileMap = new Map<string, { model: ModelProfileDTO; provider: ModelProviderDTO }>();
    for (const provider of providers) {
      for (const model of provider.models) {
        profileMap.set(model.id, { model, provider });
      }
    }
    const items = [
      { key: "primary", label: "默认主模型", hint: "主对话与工具调用", id: defaults?.primaryProfileId ?? null },
      { key: "auxiliary", label: "辅助模型", hint: "标题、摘要与记忆提取", id: defaults?.auxiliaryProfileId ?? null },
      { key: "fallback", label: "备用模型", hint: "主模型故障自动切换", id: defaults?.fallbackProfileId ?? null },
      { key: "judge", label: "评测裁判", hint: "离线评测自动打分", id: defaults?.judgeProfileId ?? null },
    ];
    return items.map((item) => ({
      ...item,
      entry: item.id ? profileMap.get(item.id) ?? null : null,
    }));
  }, [providers, defaults]);

  const handleDiscover = async (providerId: string) => {
    setPageError(null);
    setDiscoveringProviderId(providerId);
    try {
      const res = await api.discoverProviderModels(providerId);
      setDiscoveredByProvider((prev) => ({ ...prev, [providerId]: res.models }));
    } catch (err) {
      setPageError(err instanceof Error ? err.message : "拉取模型列表失败");
    } finally {
      setDiscoveringProviderId(null);
    }
  };

  const handleTestProfile = async (profileId: string) => {
    setPageError(null);
    setTestingProfileId(profileId);
    try {
      const res = await api.testModelProfile(profileId);
      setTestResults((prev) => ({ ...prev, [profileId]: res }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [profileId]: {
          ok: false,
          latencyMs: 0,
          resolvedModel: null,
          error: err instanceof Error ? err.message : "连通性测试失败",
        },
      }));
    } finally {
      setTestingProfileId(null);
    }
  };

  const openCreateProvider = () => {
    setPageError(null);
    setShowApiKey(false);
    setProviderModal({
      editingId: null,
      name: "",
      protocol: "openai",
      baseUrl: "",
      apiKey: "",
      clearApiKey: false,
      hasExistingKey: false,
      enabled: true,
    });
  };

  const openEditProvider = (provider: ModelProviderDTO) => {
    setPageError(null);
    setShowApiKey(false);
    setProviderModal({
      editingId: provider.id,
      name: provider.name,
      protocol: provider.protocol,
      baseUrl: provider.baseUrl,
      apiKey: "",
      clearApiKey: false,
      hasExistingKey: provider.hasApiKey,
      enabled: provider.enabled,
    });
  };

  const openCreateProfile = (providerId: string, presetModelId = "") => {
    setPageError(null);
    setDraftTestResult(null);
    setProfileModal({
      editingId: null,
      providerId,
      name: presetModelId,
      modelId: presetModelId,
      contextWindow: 131072,
      maxOutputTokens: 16384,
      enabled: true,
      isDefaultPrimary: false,
      isDefaultAuxiliary: false,
      isDefaultFallback: false,
      isDefaultJudge: false,
    });
  };

  const openEditProfile = (model: ModelProfileDTO) => {
    setPageError(null);
    setDraftTestResult(null);
    setProfileModal({
      editingId: model.id,
      providerId: model.providerId,
      name: model.name,
      modelId: model.modelId,
      contextWindow: model.contextWindow,
      maxOutputTokens: model.maxOutputTokens,
      enabled: model.enabled,
      isDefaultPrimary: model.isDefaultPrimary,
      isDefaultAuxiliary: model.isDefaultAuxiliary,
      isDefaultFallback: model.isDefaultFallback,
      isDefaultJudge: model.isDefaultJudge,
    });
  };

  const activeModalProvider = profileModal
    ? providers.find((p) => p.id === profileModal.providerId) ?? null
    : null;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden" style={{ backgroundColor: "var(--bg-app)" }}>
      {/* 顶栏 */}
      <header
        className="flex h-12 shrink-0 items-center justify-between border-b px-6"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div className="flex items-center gap-2.5">
          <Cpu className="h-4 w-4" style={{ color: "var(--text-secondary)" }} />
          <h1 className="text-sm font-semibold">模型设置</h1>
          <span
            className="rounded px-1.5 py-0.5 font-mono text-[10px]"
            style={{ backgroundColor: "var(--bg-subtle)", color: "var(--text-muted)" }}
          >
            OpenAI 兼容协议
          </span>
        </div>
        <button
          type="button"
          onClick={openCreateProvider}
          className="flux-btn-primary flex items-center gap-1.5 px-3 py-1.5 text-xs"
        >
          <Plus className="h-3.5 w-3.5" />
          新增供应商
        </button>
      </header>

      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto max-w-5xl space-y-5">
          {pageError && (
            <div
              role="alert"
              className="flex items-center justify-between rounded-lg border px-3.5 py-2.5 text-xs"
              style={{
                backgroundColor: "var(--danger-soft)",
                borderColor: "var(--danger-border)",
                color: "var(--danger)",
              }}
            >
              <span>{pageError}</span>
              <button type="button" onClick={() => setPageError(null)} className="p-0.5 opacity-75 hover:opacity-100">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* 全局默认角色总览 */}
          <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {roleCards.map((card) => (
              <div key={card.key} className="flux-card p-3.5">
                <div className="flex items-center justify-between text-[11px]" style={{ color: "var(--text-muted)" }}>
                  <span className="font-medium" style={{ color: "var(--text-secondary)" }}>
                    {card.label}
                  </span>
                  {card.entry && (
                    <span className="font-mono">{formatTokenCount(card.entry.model.contextWindow)}</span>
                  )}
                </div>
                <div className="mt-1.5 truncate text-xs font-semibold" style={{ color: "var(--text-primary)" }}>
                  {card.entry ? card.entry.model.name : "未单独指定"}
                </div>
                <div className="mt-0.5 truncate font-mono text-[11px]" style={{ color: "var(--text-muted)" }}>
                  {card.entry ? `${card.entry.provider.name} · ${card.entry.model.modelId}` : card.hint}
                </div>
              </div>
            ))}
          </section>

          {/* 供应商与模型列表 */}
          {overviewQuery.isLoading ? (
            <div className="flex items-center gap-2 py-12 text-xs" style={{ color: "var(--text-muted)" }}>
              <Loader2 className="h-4 w-4 animate-spin" />
              正在加载模型配置...
            </div>
          ) : providers.length === 0 ? (
            <div className="flux-card flex flex-col items-center justify-center py-12 text-center">
              <Server className="h-7 w-7" style={{ color: "var(--text-muted)" }} />
              <div className="mt-3 text-sm font-medium">尚未配置模型供应商</div>
              <p className="mt-1 text-xs" style={{ color: "var(--text-muted)" }}>
                填写 Base URL、API Key 与模型名称即可接入 OpenAI 兼容服务。
              </p>
              <button
                type="button"
                onClick={openCreateProvider}
                className="flux-btn-primary mt-4 px-3.5 py-1.5 text-xs"
              >
                新增首个供应商
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {providers.map((provider) => {
                const discovered = discoveredByProvider[provider.id];
                const isDiscovering = discoveringProviderId === provider.id;

                return (
                  <section key={provider.id} className="flux-card overflow-hidden">
                    {/* 供应商头部 */}
                    <div
                      className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3"
                      style={{
                        borderColor: "var(--border-subtle)",
                        backgroundColor: "var(--bg-subtle)",
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold">{provider.name}</span>
                          <span
                            className="rounded border px-1.5 py-0.5 font-mono text-[10px]"
                            style={{
                              backgroundColor: "var(--bg-surface)",
                              borderColor: "var(--border-default)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {provider.protocol.toUpperCase()}
                          </span>
                          <span
                            className="rounded px-1.5 py-0.5 text-[10px] font-medium"
                            style={{
                              backgroundColor: provider.enabled ? "var(--success-soft)" : "var(--bg-hover)",
                              color: provider.enabled ? "var(--success)" : "var(--text-muted)",
                            }}
                          >
                            {provider.enabled ? "已启用" : "已停用"}
                          </span>
                        </div>
                        <div
                          className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          <span className="truncate">{provider.baseUrl}</span>
                          <span className="inline-flex items-center gap-1">
                            <KeyRound className="h-3 w-3" />
                            {provider.hasApiKey ? provider.apiKeyMasked : "无密钥"}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openCreateProfile(provider.id)}
                          className="flux-btn-secondary flex items-center gap-1 px-2.5 py-1 text-xs"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          添加模型
                        </button>
                        <button
                          type="button"
                          disabled={isDiscovering}
                          onClick={() => void handleDiscover(provider.id)}
                          className="flux-btn-secondary flex items-center gap-1 px-2.5 py-1 text-xs disabled:opacity-50"
                        >
                          <RefreshCw className={`h-3 w-3 ${isDiscovering ? "animate-spin" : ""}`} />
                          拉取模型
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            toggleProviderMutation.mutate({ id: provider.id, enabled: !provider.enabled })
                          }
                          className="flux-btn-ghost px-2 py-1 text-xs"
                        >
                          {provider.enabled ? "停用" : "启用"}
                        </button>
                        <button
                          type="button"
                          aria-label={`编辑供应商 ${provider.name}`}
                          onClick={() => openEditProvider(provider)}
                          className="flux-btn-ghost p-1.5"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-label={`删除供应商 ${provider.name}`}
                          onClick={() => deleteProviderMutation.mutate(provider.id)}
                          className="flux-btn-ghost p-1.5"
                          style={{ color: "var(--danger)" }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* 远端拉取到的候选模型条 */}
                    {discovered && discovered.length > 0 && (
                      <div
                        className="border-b px-4 py-2.5 text-xs"
                        style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-app)" }}
                      >
                        <div className="mb-1.5 flex items-center justify-between">
                          <span className="text-[11px] font-medium" style={{ color: "var(--text-secondary)" }}>
                            远端接口返回 {discovered.length} 个模型（点击可一键添加）
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setDiscoveredByProvider((prev) => {
                                const next = { ...prev };
                                delete next[provider.id];
                                return next;
                              })
                            }
                            className="text-[11px] hover:underline"
                            style={{ color: "var(--text-muted)" }}
                          >
                            收起
                          </button>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {discovered.slice(0, 24).map((item) => {
                            const exists = provider.models.some((m) => m.modelId === item.id);
                            return (
                              <button
                                key={item.id}
                                type="button"
                                disabled={exists}
                                onClick={() => openCreateProfile(provider.id, item.id)}
                                className="rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors disabled:opacity-45"
                                style={{
                                  borderColor: "var(--border-default)",
                                  backgroundColor: "var(--bg-subtle)",
                                  color: "var(--text-secondary)",
                                }}
                              >
                                {exists ? `${item.id} (已添加)` : `+ ${item.id}`}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* 模型列表 */}
                    {provider.models.length === 0 ? (
                      <div className="px-4 py-5 text-xs" style={{ color: "var(--text-muted)" }}>
                        该供应商下暂无模型，点击右上角「添加模型」或「拉取模型」进行配置。
                      </div>
                    ) : (
                      <div className="divide-y" style={{ borderColor: "var(--border-subtle)" }}>
                        {provider.models.map((model) => {
                          const testResult = testResults[model.id];
                          const isTesting = testingProfileId === model.id;
                          return (
                            <div
                              key={model.id}
                              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                              style={{ borderColor: "var(--border-subtle)" }}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span
                                    className="text-xs font-semibold"
                                    style={{
                                      color: model.enabled ? "var(--text-primary)" : "var(--text-muted)",
                                    }}
                                  >
                                    {model.name}
                                  </span>
                                  <span
                                    className="font-mono text-[11px]"
                                    style={{ color: "var(--text-muted)" }}
                                  >
                                    {model.modelId}
                                  </span>
                                  {model.isDefaultPrimary && (
                                    <RoleBadge label="主模型" tone="brand" />
                                  )}
                                  {model.isDefaultAuxiliary && (
                                    <RoleBadge label="辅助" tone="neutral" />
                                  )}
                                  {model.isDefaultFallback && (
                                    <RoleBadge label="备用" tone="warning" />
                                  )}
                                  {model.isDefaultJudge && (
                                    <RoleBadge label="裁判" tone="neutral" />
                                  )}
                                  {!model.enabled && <RoleBadge label="已停用" tone="muted" />}
                                </div>

                                <div
                                  className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px]"
                                  style={{ color: "var(--text-muted)" }}
                                >
                                  <span>上下文 {formatTokenCount(model.contextWindow)} ({model.contextWindow.toLocaleString()})</span>
                                  <span>最大输出 {formatTokenCount(model.maxOutputTokens)} ({model.maxOutputTokens.toLocaleString()})</span>
                                  {testResult && (
                                    <span
                                      className="inline-flex items-center gap-1 font-sans"
                                      style={{
                                        color: testResult.ok ? "var(--success)" : "var(--danger)",
                                      }}
                                    >
                                      {testResult.ok ? (
                                        <>
                                          <CheckCircle2 className="h-3 w-3" />
                                          连通正常 · {testResult.latencyMs}ms
                                          {testResult.resolvedModel ? ` (${testResult.resolvedModel})` : ""}
                                        </>
                                      ) : (
                                        <>
                                          <XCircle className="h-3 w-3" />
                                          {testResult.error || "连接失败"}
                                        </>
                                      )}
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5">
                                {!model.isDefaultPrimary && model.enabled && provider.enabled && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      patchProfileMutation.mutate({
                                        id: model.id,
                                        body: { isDefaultPrimary: true },
                                      })
                                    }
                                    className="flux-btn-secondary px-2 py-1 text-[11px]"
                                  >
                                    设为主模型
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={isTesting}
                                  onClick={() => void handleTestProfile(model.id)}
                                  className="flux-btn-secondary flex items-center gap-1 px-2 py-1 text-[11px] disabled:opacity-50"
                                >
                                  {isTesting ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <PlugZap className="h-3 w-3" />
                                  )}
                                  测试
                                </button>
                                <button
                                  type="button"
                                  aria-label={`编辑模型 ${model.name}`}
                                  onClick={() => openEditProfile(model)}
                                  className="flux-btn-ghost p-1.5"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  aria-label={`删除模型 ${model.name}`}
                                  onClick={() => deleteProfileMutation.mutate(model.id)}
                                  className="flux-btn-ghost p-1.5"
                                  style={{ color: "var(--danger)" }}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 新增 / 编辑供应商弹窗 */}
      {providerModal && (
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
              <h3 className="text-sm font-semibold">
                {providerModal.editingId ? "编辑模型供应商" : "新增模型供应商"}
              </h3>
              <button
                type="button"
                aria-label="关闭弹窗"
                onClick={() => setProviderModal(null)}
                className="flux-btn-ghost p-1"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3.5 text-xs">
              {!providerModal.editingId && (
                <div>
                  <div className="mb-1.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
                    快捷填充
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {PROVIDER_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() =>
                          setProviderModal((prev) =>
                            prev ? { ...prev, name: preset.name, baseUrl: preset.baseUrl } : prev,
                          )
                        }
                        className="flux-btn-secondary px-2 py-1 text-[11px]"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="mb-1 block font-medium" style={{ color: "var(--text-secondary)" }}>
                  供应商名称
                </label>
                <input
                  type="text"
                  aria-label="供应商名称"
                  value={providerModal.name}
                  onChange={(e) =>
                    setProviderModal((prev) => (prev ? { ...prev, name: e.target.value } : prev))
                  }
                  placeholder="例如 DeepSeek、OpenAI 或 本地 Ollama"
                  className="flux-input w-full px-3 py-2 text-xs"
                />
              </div>

              <div>
                <label className="mb-1 block font-medium" style={{ color: "var(--text-secondary)" }}>
                  接口协议
                </label>
                <select
                  aria-label="接口协议"
                  value={providerModal.protocol}
                  onChange={(e) =>
                    setProviderModal((prev) =>
                      prev ? { ...prev, protocol: e.target.value as ModelProtocol } : prev,
                    )
                  }
                  className="flux-input h-[34px] w-full px-2.5 text-xs"
                >
                  <option value="openai">OpenAI 兼容协议 (Chat Completions)</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block font-medium" style={{ color: "var(--text-secondary)" }}>
                  Base URL
                </label>
                <input
                  type="url"
                  aria-label="Base URL"
                  value={providerModal.baseUrl}
                  onChange={(e) =>
                    setProviderModal((prev) => (prev ? { ...prev, baseUrl: e.target.value } : prev))
                  }
                  placeholder="https://api.openai.com/v1"
                  className="flux-input w-full px-3 py-2 font-mono text-xs"
                />
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="font-medium" style={{ color: "var(--text-secondary)" }}>
                    API Key
                  </label>
                  {providerModal.editingId && providerModal.hasExistingKey && (
                    <label className="flex items-center gap-1.5 text-[11px]" style={{ color: "var(--text-muted)" }}>
                      <input
                        type="checkbox"
                        checked={providerModal.clearApiKey}
                        onChange={(e) =>
                          setProviderModal((prev) =>
                            prev ? { ...prev, clearApiKey: e.target.checked, apiKey: "" } : prev,
                          )
                        }
                      />
                      清空已保存密钥
                    </label>
                  )}
                </div>
                <div className="relative">
                  <input
                    type={showApiKey ? "text" : "password"}
                    aria-label="API Key"
                    disabled={providerModal.clearApiKey}
                    value={providerModal.apiKey}
                    onChange={(e) =>
                      setProviderModal((prev) => (prev ? { ...prev, apiKey: e.target.value } : prev))
                    }
                    placeholder={
                      providerModal.editingId && providerModal.hasExistingKey
                        ? "留空则保持现有密钥不变"
                        : "本地免鉴权服务可留空"
                    }
                    className="flux-input w-full py-2 pl-3 pr-9 font-mono text-xs disabled:opacity-50"
                  />
                  <button
                    type="button"
                    aria-label={showApiKey ? "隐藏密钥" : "显示密钥"}
                    onClick={() => setShowApiKey((v) => !v)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-1"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {showApiKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setProviderModal(null)}
                className="flux-btn-secondary px-3 py-1.5 text-xs"
              >
                取消
              </button>
              <button
                type="button"
                disabled={
                  saveProviderMutation.isPending ||
                  !providerModal.name.trim() ||
                  !providerModal.baseUrl.trim()
                }
                onClick={() => saveProviderMutation.mutate(providerModal)}
                className="flux-btn-primary px-3.5 py-1.5 text-xs disabled:opacity-50"
              >
                {saveProviderMutation.isPending ? "保存中..." : "保存供应商"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 新增 / 编辑模型弹窗 */}
      {profileModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ backgroundColor: "var(--bg-overlay)" }}
        >
          <div
            className="w-full max-w-lg rounded-xl border p-5"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-default)",
              boxShadow: "var(--shadow-md)",
            }}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                {profileModal.editingId ? "编辑模型配置" : "添加模型配置"}
              </h3>
              <button
                type="button"
                aria-label="关闭弹窗"
                onClick={() => setProfileModal(null)}
                className="flux-btn-ghost p-1"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3.5 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-medium" style={{ color: "var(--text-secondary)" }}>
                    显示名称
                  </label>
                  <input
                    type="text"
                    aria-label="模型显示名称"
                    value={profileModal.name}
                    onChange={(e) =>
                      setProfileModal((prev) => (prev ? { ...prev, name: e.target.value } : prev))
                    }
                    placeholder="例如 DeepSeek Flash"
                    className="flux-input w-full px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-medium" style={{ color: "var(--text-secondary)" }}>
                    模型标识 (modelId)
                  </label>
                  <input
                    type="text"
                    aria-label="模型标识"
                    value={profileModal.modelId}
                    onChange={(e) =>
                      setProfileModal((prev) => (prev ? { ...prev, modelId: e.target.value } : prev))
                    }
                    placeholder="例如 deepseek-flash / gpt-4.1"
                    className="flux-input w-full px-3 py-2 font-mono text-xs"
                  />
                </div>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="font-medium" style={{ color: "var(--text-secondary)" }}>
                    上下文窗口大小 (Tokens)
                  </label>
                  <div className="flex items-center gap-1">
                    {CONTEXT_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() =>
                          setProfileModal((prev) =>
                            prev ? { ...prev, contextWindow: preset.value } : prev,
                          )
                        }
                        className="rounded border px-1.5 py-0.5 font-mono text-[10px]"
                        style={{
                          borderColor:
                            profileModal.contextWindow === preset.value
                              ? "var(--text-primary)"
                              : "var(--border-default)",
                          backgroundColor:
                            profileModal.contextWindow === preset.value
                              ? "var(--bg-subtle)"
                              : "transparent",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
                <input
                  type="number"
                  min={1024}
                  max={2000000}
                  step={1024}
                  aria-label="上下文窗口大小"
                  value={profileModal.contextWindow}
                  onChange={(e) =>
                    setProfileModal((prev) =>
                      prev ? { ...prev, contextWindow: Number(e.target.value) || 0 } : prev,
                    )
                  }
                  className="flux-input w-full px-3 py-2 font-mono text-xs"
                />
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="font-medium" style={{ color: "var(--text-secondary)" }}>
                    单次最大输出 (max_tokens)
                  </label>
                  <div className="flex items-center gap-1">
                    {OUTPUT_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() =>
                          setProfileModal((prev) =>
                            prev ? { ...prev, maxOutputTokens: preset.value } : prev,
                          )
                        }
                        className="rounded border px-1.5 py-0.5 font-mono text-[10px]"
                        style={{
                          borderColor:
                            profileModal.maxOutputTokens === preset.value
                              ? "var(--text-primary)"
                              : "var(--border-default)",
                          backgroundColor:
                            profileModal.maxOutputTokens === preset.value
                              ? "var(--bg-subtle)"
                              : "transparent",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
                <input
                  type="number"
                  min={256}
                  max={131072}
                  step={256}
                  aria-label="单次最大输出"
                  value={profileModal.maxOutputTokens}
                  onChange={(e) =>
                    setProfileModal((prev) =>
                      prev ? { ...prev, maxOutputTokens: Number(e.target.value) || 0 } : prev,
                    )
                  }
                  className="flux-input w-full px-3 py-2 font-mono text-xs"
                />
              </div>

              <div>
                <div className="mb-1.5 font-medium" style={{ color: "var(--text-secondary)" }}>
                  默认角色分配
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { key: "isDefaultPrimary" as const, label: "默认主模型" },
                    { key: "isDefaultAuxiliary" as const, label: "辅助模型（标题/摘要）" },
                    { key: "isDefaultFallback" as const, label: "备用故障转移模型" },
                    { key: "isDefaultJudge" as const, label: "离线评测裁判模型" },
                  ].map((role) => (
                    <label
                      key={role.key}
                      className="flex items-center gap-2 rounded-lg border px-2.5 py-2"
                      style={{
                        borderColor: "var(--border-default)",
                        backgroundColor: profileModal[role.key] ? "var(--bg-subtle)" : "transparent",
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={profileModal[role.key]}
                        onChange={(e) =>
                          setProfileModal((prev) =>
                            prev ? { ...prev, [role.key]: e.target.checked } : prev,
                          )
                        }
                      />
                      <span>{role.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              {draftTestResult && (
                <div
                  className="rounded-lg border px-3 py-2 text-xs"
                  style={{
                    backgroundColor: draftTestResult.ok ? "var(--success-soft)" : "var(--danger-soft)",
                    borderColor: draftTestResult.ok ? "var(--success-border)" : "var(--danger-border)",
                    color: draftTestResult.ok ? "var(--success)" : "var(--danger)",
                  }}
                >
                  {draftTestResult.ok
                    ? `连通测试通过 · ${draftTestResult.latencyMs}ms${draftTestResult.resolvedModel ? ` (${draftTestResult.resolvedModel})` : ""}`
                    : `连通测试失败：${draftTestResult.error ?? "未知错误"}`}
                </div>
              )}
            </div>

            <div className="mt-5 flex items-center justify-between gap-2">
              <button
                type="button"
                disabled={
                  draftTestMutation.isPending ||
                  !activeModalProvider ||
                  !profileModal.modelId.trim()
                }
                onClick={() => {
                  if (!activeModalProvider) return;
                  draftTestMutation.mutate({
                    protocol: activeModalProvider.protocol,
                    baseUrl: activeModalProvider.baseUrl,
                    providerId: activeModalProvider.id,
                    modelId: profileModal.modelId.trim(),
                  });
                }}
                className="flux-btn-secondary flex items-center gap-1.5 px-3 py-1.5 text-xs disabled:opacity-50"
              >
                {draftTestMutation.isPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <PlugZap className="h-3.5 w-3.5" />
                )}
                测试连通性
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setProfileModal(null)}
                  className="flux-btn-secondary px-3 py-1.5 text-xs"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={
                    saveProfileMutation.isPending ||
                    !profileModal.name.trim() ||
                    !profileModal.modelId.trim() ||
                    profileModal.contextWindow < 1024 ||
                    profileModal.maxOutputTokens < 256
                  }
                  onClick={() => saveProfileMutation.mutate(profileModal)}
                  className="flux-btn-primary px-3.5 py-1.5 text-xs disabled:opacity-50"
                >
                  {saveProfileMutation.isPending ? "保存中..." : "保存模型"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function RoleBadge({ label, tone }: { label: string; tone: "brand" | "warning" | "neutral" | "muted" }) {
  const style =
    tone === "brand"
      ? { backgroundColor: "var(--brand-soft)", color: "var(--brand)" }
      : tone === "warning"
        ? { backgroundColor: "var(--warning-soft)", color: "var(--warning)" }
        : tone === "muted"
          ? { backgroundColor: "var(--bg-hover)", color: "var(--text-muted)" }
          : { backgroundColor: "var(--bg-subtle)", color: "var(--text-secondary)" };
  return (
    <span className="rounded px-1.5 py-0.5 text-[10px] font-medium" style={style}>
      {label}
    </span>
  );
}
