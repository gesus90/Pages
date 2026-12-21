ALTER TABLE conversation_messages
    DROP CONSTRAINT conversation_messages_notice_check,
    ADD CONSTRAINT conversation_messages_notice_check
        CHECK (notice IS NULL OR notice IN (
            'agent_inactive', 'agent_cost_limit', 'agent_unavailable',
            'agent_failed', 'agent_interrupted', 'agent_stopped',
            'round_limit', 'session_event'
        ));
