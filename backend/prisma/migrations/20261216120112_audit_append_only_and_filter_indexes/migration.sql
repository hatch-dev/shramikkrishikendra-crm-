-- Audit log is append-only: UPDATE is always rejected; DELETE only inside an explicit
-- retention purge that sets app.audit_purge = 'on' for the transaction.
CREATE OR REPLACE FUNCTION audit_logs_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'audit_logs is append-only';
  END IF;
  IF TG_OP = 'DELETE' AND coalesce(current_setting('app.audit_purge', true), '') <> 'on' THEN
    RAISE EXCEPTION 'audit_logs rows can only be removed by the retention purge';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_logs_append_only
  BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH ROW EXECUTE FUNCTION audit_logs_guard();

-- Segment filter indexes
CREATE INDEX "customers_crop_types_gin" ON "customers" USING GIN ("cropTypes");
CREATE INDEX "customers_custom_fields_gin" ON "customers" USING GIN ("customFields" jsonb_path_ops);
CREATE INDEX "customers_full_name_lower" ON "customers" (lower("fullName"));
CREATE INDEX "customers_total_spend" ON "customers" ("totalSpend");
CREATE INDEX "customers_order_count" ON "customers" ("orderCount");
CREATE INDEX "orders_number" ON "orders" ("number");
