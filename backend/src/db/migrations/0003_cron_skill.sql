ALTER TABLE cron_jobs ADD COLUMN skill_name varchar(64);
COMMENT ON COLUMN cron_jobs.skill_name IS '定时 Agent 任务运行时加载的技能名称，空值表示不加载技能正文';
