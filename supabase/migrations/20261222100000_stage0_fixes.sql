-- Stage 0 fixes: columns and event types that later stages need. No row is changed or removed.
-- Safe to run whatever already exists: each constraint is replaced and each column added only if absent.

-- Ledger (Stage 5): every event type in the plan, lot, security identity, source and correction link.
alter table public.portfolio_transactions drop constraint if exists portfolio_transactions_type_check;
alter table public.portfolio_transactions add constraint portfolio_transactions_type_check
  check (type in ('BUY','SELL','DIVIDEND','WITHHOLDING','FEE','SPLIT','MERGER','SPIN_OFF','DEPOSIT','WITHDRAWAL','TRANSFER'));
alter table public.portfolio_transactions alter column symbol drop not null;
alter table public.portfolio_transactions drop constraint if exists portfolio_transactions_symbol_check;
alter table public.portfolio_transactions add constraint portfolio_transactions_symbol_check
  check (symbol is not null or type in ('DEPOSIT','WITHDRAWAL','FEE','TRANSFER'));
alter table public.portfolio_transactions
  add column if not exists lot_id text,
  add column if not exists security_id text,
  add column if not exists source text not null default 'DASHBOARD',
  add column if not exists corrects_id bigint references public.portfolio_transactions(id);

-- Filing facts (Stage 3)
alter table public.financial_facts
  add column if not exists taxonomy text,
  add column if not exists form text,
  add column if not exists context_ref text,
  add column if not exists fiscal_year integer,
  add column if not exists fiscal_period text;

-- Insider trades (Stage 3): 10b5-1 flag and amendments
alter table public.insider_transactions
  add column if not exists is_10b5_1 boolean,
  add column if not exists form text,
  add column if not exists amends_accession text;

-- Shock record (Stage 2): size, end and what was dampened
alter table public.shock_events
  add column if not exists size numeric,
  add column if not exists end_date date,
  add column if not exists dampened jsonb;

-- "if not exists" keeps an existing column as it is, so stop (and change nothing) if one has the wrong type.
do $$
declare bad text;
begin
  select string_agg(w.t || '.' || w.c || ' should be ' || w.typ, ', ') into bad
  from (values
    ('portfolio_transactions','lot_id','text'), ('portfolio_transactions','security_id','text'),
    ('portfolio_transactions','source','text'), ('portfolio_transactions','corrects_id','bigint'),
    ('financial_facts','taxonomy','text'), ('financial_facts','form','text'), ('financial_facts','context_ref','text'),
    ('financial_facts','fiscal_year','integer'), ('financial_facts','fiscal_period','text'),
    ('insider_transactions','is_10b5_1','boolean'), ('insider_transactions','form','text'),
    ('insider_transactions','amends_accession','text'),
    ('shock_events','size','numeric'), ('shock_events','end_date','date'), ('shock_events','dampened','jsonb')
  ) as w(t, c, typ)
  where not exists (select 1 from information_schema.columns i
    where i.table_schema = 'public' and i.table_name = w.t and i.column_name = w.c and i.data_type = w.typ);
  if bad is not null then raise exception 'Unexpected column types: %', bad; end if;
end $$;
