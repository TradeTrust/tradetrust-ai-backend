ALTER TABLE users ADD COLUMN IF NOT EXISTS retained boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN users.retained IS 'Set when a developer role rule matches sign-in. The nightly job does not clear this account id.';

CREATE OR REPLACE FUNCTION reject_developer_rule_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.role = 'developer' THEN
    RAISE EXCEPTION 'developer role rules cannot be deleted';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS role_rules_keep_developer ON role_rules;
CREATE TRIGGER role_rules_keep_developer
  BEFORE DELETE ON role_rules
  FOR EACH ROW
  EXECUTE FUNCTION reject_developer_rule_delete();
