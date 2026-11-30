ALTER TABLE tenants ADD COLUMN monthly_budget_usd_micros bigint CHECK (monthly_budget_usd_micros > 0);
ALTER TABLE agent_runs ADD UNIQUE (tenant_id, id);
ALTER TABLE usage_ledger ADD COLUMN agent_run_id uuid;
ALTER TABLE usage_ledger ADD CONSTRAINT usage_run_tenant_fk FOREIGN KEY (tenant_id, agent_run_id) REFERENCES agent_runs (tenant_id, id);
CREATE UNIQUE INDEX usage_ledger_once_per_run ON usage_ledger (tenant_id, agent_run_id) WHERE agent_run_id IS NOT NULL;
CREATE INDEX usage_ledger_period_idx ON usage_ledger (tenant_id, period);

CREATE TABLE operation_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  kind text NOT NULL CHECK (kind IN ('INBOX_DEAD','INBOX_BACKLOG','OUTBOX_STALLED','HOLDS_OVERDUE','BUDGET_50','BUDGET_80','BUDGET_100')),
  opened_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE UNIQUE INDEX operation_alerts_active_idx ON operation_alerts(tenant_id, kind) WHERE resolved_at IS NULL;
