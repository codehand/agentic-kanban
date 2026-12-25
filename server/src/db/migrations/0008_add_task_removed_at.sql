-- Migration 0008: soft delete for tasks
-- Removing a task used to DELETE the row, which the append-only triggers on
-- transition and evidence reject for any task that has history. A removed task
-- is now marked instead: removed_at is the removal time, NULL = not removed.
--
-- Additive: existing rows keep NULL, so every task present before the upgrade
-- stays visible. The row, its transitions, evidence, comments and gitrefs are
-- kept; the task repository hides rows whose removed_at is set. The UNIQUE
-- (project_id, key) constraint still covers removed rows, so a removed task's
-- key is never handed to a new task.

ALTER TABLE task ADD COLUMN removed_at TEXT;
