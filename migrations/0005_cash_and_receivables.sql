-- Novas tabelas para seção CAIXA (fluxo/calendário financeiro + pagamento de faturas) e aba RECEBÍVEIS.

CREATE TABLE IF NOT EXISTS cash_items (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Outros',
  amount REAL NOT NULL DEFAULT 0,
  due_date TEXT NOT NULL,
  recurring TEXT NOT NULL DEFAULT 'once',
  account_id TEXT,
  settled_months_json TEXT NOT NULL DEFAULT '{}',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS receivables (
  id TEXT PRIMARY KEY,
  debtor_name TEXT NOT NULL,
  person_id TEXT,
  description TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'Empréstimo',
  amount REAL NOT NULL DEFAULT 0,
  received_amount REAL NOT NULL DEFAULT 0,
  expected_date TEXT NOT NULL,
  account_id TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  paid_at TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS card_bill_payments (
  card_id TEXT NOT NULL,
  month_key TEXT NOT NULL,
  paid_amount REAL NOT NULL DEFAULT 0,
  account_id TEXT,
  paid_at TEXT NOT NULL,
  PRIMARY KEY (card_id, month_key)
);

CREATE INDEX IF NOT EXISTS idx_cash_items_date ON cash_items(due_date);
CREATE INDEX IF NOT EXISTS idx_receivables_date ON receivables(expected_date);
CREATE INDEX IF NOT EXISTS idx_receivables_status ON receivables(status);
