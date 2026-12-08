-- 保留会话及冻结提示词，只更新原审批模式的名称。
UPDATE sessions SET permission_mode = 'normal' WHERE permission_mode = 'tiered';
