-- Stage 0 fixes: columns and event types that later stages need. Additive; no row is changed or removed.

-- Ledger (Stage 5): every event type in the plan, lot, security identity, source and correction link.
alter table public.portfolio_transactions drop constraint portfolio_transactions_type_check;
alter table public.portfolio_transactions add constraint portfolio_transactions_type_check
  check (type in ('BUY','SELL','DIVIDEND','WITHHOLDING','FEE','SPLIT','MERGER','SPIN_OFF','DEPOSIT','WITHDRAWAL','TRANSFER'));
alter table public.portfolio_transactions alter column symbol drop not null;
alter table public.portfolio_transactions add constraint portfolio_transactions_symbol_check
  check (symbol is not null or type in ('DEPOSIT','WITHDRAWAL','FEE','TRANSFER'));
alter table public.portfolio_transactions
  add column lot_id text,
  add column security_id text,
  add column source text not null default 'DASHBOARD',
  add column corrects_id bigint references public.portfolio_transactions(id);

-- Filing facts (Stage 3)
alter table public.financial_facts
  add column taxonomy text,
  add column form text,
  add column context_ref text,
  add column fiscal_year integer,
  add column fiscal_period text;

-- Insider trades (Stage 3): 10b5-1 flag and amendments
alter table public.insider_transactions
  add column is_10b5_1 boolean,
  add column form text,
  add column amends_accession text;

-- Shock record (Stage 2): size, end and what was dampened
alter table public.shock_events
  add column size numeric,
  add column end_date date,
  add column dampened jsonb;
