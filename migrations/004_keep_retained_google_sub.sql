-- A retained developer account keeps its Google account id even if an older anonymise job,
-- one that does not check users.retained, runs against this database.
-- To clear a retained account on purpose, set retained = false in the same UPDATE.
CREATE OR REPLACE FUNCTION keep_retained_google_sub()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.retained AND OLD.google_sub IS NOT NULL AND NEW.google_sub IS NULL THEN
    NEW.google_sub := OLD.google_sub;
    NEW.anonymised_at := OLD.anonymised_at;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS users_keep_retained_google_sub ON users;
CREATE TRIGGER users_keep_retained_google_sub
  BEFORE UPDATE OF google_sub ON users
  FOR EACH ROW
  EXECUTE FUNCTION keep_retained_google_sub();
