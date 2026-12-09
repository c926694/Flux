-- 会话指定的模型配置标识，空值跟随默认主模型。
ALTER TABLE sessions ADD COLUMN model_profile_id text;

-- 模型供应商及其连接配置。
CREATE TABLE model_providers (
    -- 供应商标识
    id text NOT NULL PRIMARY KEY,
    -- 供应商显示名称
    name text NOT NULL,
    -- 请求使用的模型协议
    protocol text NOT NULL DEFAULT 'openai',
    -- 兼容接口的基础地址
    base_url text NOT NULL,
    -- 上游请求使用的密钥
    api_key text NOT NULL DEFAULT '',
    -- 供应商是否启用
    enabled integer NOT NULL DEFAULT 1,
    -- 创建时间，UTC 毫秒
    created_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    -- 更新时间，UTC 毫秒
    updated_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

-- 供应商下的模型配置及默认角色。
CREATE TABLE model_profiles (
    -- 模型配置标识
    id text NOT NULL PRIMARY KEY,
    -- 所属供应商标识
    provider_id text NOT NULL,
    -- 模型配置显示名称
    name text NOT NULL,
    -- 上游请求传入的模型标识
    model_id text NOT NULL,
    -- 模型上下文 Token 上限
    context_window integer NOT NULL DEFAULT 131072,
    -- 单次流式生成的输出 Token 上限
    max_output_tokens integer NOT NULL DEFAULT 16384,
    -- 是否为默认主模型
    is_default_primary integer NOT NULL DEFAULT 0,
    -- 是否为默认辅助模型
    is_default_auxiliary integer NOT NULL DEFAULT 0,
    -- 是否为默认备用模型
    is_default_fallback integer NOT NULL DEFAULT 0,
    -- 是否为默认裁判模型
    is_default_judge integer NOT NULL DEFAULT 0,
    -- 模型配置是否启用
    enabled integer NOT NULL DEFAULT 1,
    -- 创建时间，UTC 毫秒
    created_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
    -- 更新时间，UTC 毫秒
    updated_at integer NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
);

CREATE INDEX model_profiles_provider_idx ON model_profiles (provider_id);
CREATE UNIQUE INDEX model_profiles_default_primary_uq ON model_profiles (is_default_primary) WHERE is_default_primary = 1;
CREATE UNIQUE INDEX model_profiles_default_auxiliary_uq ON model_profiles (is_default_auxiliary) WHERE is_default_auxiliary = 1;
CREATE UNIQUE INDEX model_profiles_default_fallback_uq ON model_profiles (is_default_fallback) WHERE is_default_fallback = 1;
CREATE UNIQUE INDEX model_profiles_default_judge_uq ON model_profiles (is_default_judge) WHERE is_default_judge = 1;
