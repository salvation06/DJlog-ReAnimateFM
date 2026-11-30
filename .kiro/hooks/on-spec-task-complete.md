---
name: on-spec-task-complete
event: spec_task_complete
---

# On Spec Task Complete — Update DEVPOST_NOTES

When any task in `.kiro/specs/analog-ai-synth/tasks.md` is marked complete:

1. Append a one-line entry to `DEVPOST_NOTES.md` in this format:
   ```
   [YYYY-MM-DD HH:MM] TASK COMPLETE: {task title} | Kiro feature used: {Specs|Steering|Agents|Hooks|MCP|PBT}
   ```
2. Update the `## Progress` section of `DEVPOST_NOTES.md` with the current completion percentage.
3. If all tasks are complete, append the final submission checklist to `DEVPOST_NOTES.md`.
