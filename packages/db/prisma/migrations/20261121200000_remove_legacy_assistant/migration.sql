BEGIN;

CREATE TEMP TABLE retired_agent_conversations ON COMMIT DROP AS
SELECT id FROM agent_conversations WHERE mode <> 'workflow';
CREATE UNIQUE INDEX ON retired_agent_conversations (id);

-- Keep admitted generation, its assets, and its task status. Remove the old
-- conversation association from execution records that have no foreign key.
UPDATE workflow_executions SET conversation_id = NULL
WHERE conversation_id IN (SELECT id FROM retired_agent_conversations);
UPDATE canvas_creation_runs SET conversation_id = NULL
WHERE conversation_id IN (SELECT id FROM retired_agent_conversations);

DELETE FROM agent_plan_revisions
WHERE conversation_id IN (SELECT id FROM retired_agent_conversations);
DELETE FROM agent_turns
WHERE conversation_id IN (SELECT id FROM retired_agent_conversations);
DELETE FROM workflow_proposals
WHERE conversation_id IN (SELECT id FROM retired_agent_conversations);

DROP TABLE agent_run_step_attempts;
DROP TABLE agent_run_steps;
DROP TABLE agent_runs;

-- Messages and context summaries follow their conversation's foreign key.
DELETE FROM agent_conversations WHERE id IN (SELECT id FROM retired_agent_conversations);
ALTER TABLE agent_conversations DROP COLUMN mode;

DELETE FROM assistant_skills WHERE scope = 'WORKSPACE';
ALTER TABLE assistant_skills DROP COLUMN scope, DROP COLUMN workspace_id;
DROP TYPE "AssistantSkillScope";

COMMIT;
