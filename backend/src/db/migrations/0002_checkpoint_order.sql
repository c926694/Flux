ALTER TABLE messages ADD COLUMN checkpoint_after_seq integer;
COMMENT ON COLUMN messages.checkpoint_after_seq IS '检查点在活动上下文中插入的位置，等于摘要覆盖的最后一条消息序号';
