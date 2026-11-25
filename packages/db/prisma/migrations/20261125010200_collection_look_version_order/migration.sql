CREATE FUNCTION advance_collection_look_version() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := GREATEST(
    OLD.updated_at + INTERVAL '1 millisecond',
    date_trunc('milliseconds', statement_timestamp() AT TIME ZONE 'UTC')
  );
  RETURN NEW;
END;
$$;

CREATE TRIGGER collection_look_version_order
  BEFORE UPDATE ON collection_looks
  FOR EACH ROW WHEN (NEW.updated_at <= OLD.updated_at)
  EXECUTE FUNCTION advance_collection_look_version();
