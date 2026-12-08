---
name: bug-triage
description: 复现报错、定位根因、验证修复并补充回归测试的标准故障排查步骤。
tags:
  - debugging
  - testing
---

# 故障排查与修复流程

1. 读取报错日志或复现命令，使用 `search_files` 定位错误堆栈对应的源码文件。
2. 使用 `read_file` 阅读完整上下文，确认直接触发原因与关联调用方。
3. 使用 `patch_file` 修改最小必要范围的源码，不引入无关改动。
4. 使用 `terminal` 运行对应单元测试与类型检查，确认问题消失且既有测试全部通过。
