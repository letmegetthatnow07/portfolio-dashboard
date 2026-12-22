--
-- PostgreSQL database dump
--

\restrict 5pfEknIWuJymCvd2wl1xhCDLyXnb1jWiwTOOhxuy3KDp5D46S3hbL1c2SKJ9wCE

-- Dumped from database version 17.11
-- Dumped by pg_dump version 17.12 (Debian 17.12-1.pgdg13+1)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA public;


--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA public IS 'standard public schema';


--
-- Name: rls_auto_enable(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.rls_auto_enable() RETURNS event_trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  cmd record;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
     IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') AND cmd.schema_name NOT IN ('pg_catalog','information_schema') AND cmd.schema_name NOT LIKE 'pg_toast%' AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
     ELSE
        RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
     END IF;
  END LOOP;
END;
$$;


--
-- Name: upsert_daily_metrics(date, text, numeric, numeric, bigint, numeric, numeric, numeric, numeric, numeric, numeric, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.upsert_daily_metrics(p_date date, p_symbol text, p_price numeric, p_spy_price numeric, p_volume bigint, p_total_score numeric, p_fund_score numeric, p_tech_score numeric, p_analyst_score numeric, p_news_score numeric, p_insider_score numeric, p_signal text) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
  INSERT INTO daily_metrics (
    date, symbol, price, spy_price, volume,
    total_score, fund_score, tech_score, analyst_score,
    news_score, insider_score, signal, updated_at
  ) VALUES (
    p_date, p_symbol, p_price, p_spy_price, p_volume,
    p_total_score, p_fund_score, p_tech_score, p_analyst_score,
    p_news_score, p_insider_score, p_signal, NOW()
  )
  ON CONFLICT (date, symbol)
  DO UPDATE SET
    price         = EXCLUDED.price,
    spy_price     = EXCLUDED.spy_price,
    volume        = EXCLUDED.volume,
    total_score   = EXCLUDED.total_score,
    fund_score    = EXCLUDED.fund_score,
    tech_score    = EXCLUDED.tech_score,
    analyst_score = EXCLUDED.analyst_score,
    news_score    = EXCLUDED.news_score,
    insider_score = EXCLUDED.insider_score,
    signal        = EXCLUDED.signal,
    updated_at    = NOW();
END;
$$;


--
-- Name: upsert_fundamentals_snapshot(date, text, text, numeric, numeric, numeric, numeric, numeric, numeric, numeric, numeric, numeric, numeric, numeric, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.upsert_fundamentals_snapshot(p_date date, p_symbol text, p_fiscal_period text DEFAULT NULL::text, p_roic_pct numeric DEFAULT NULL::numeric, p_fcf_margin_pct numeric DEFAULT NULL::numeric, p_gross_margin_pct numeric DEFAULT NULL::numeric, p_operating_margin_pct numeric DEFAULT NULL::numeric, p_de_ratio numeric DEFAULT NULL::numeric, p_revenue_growth_yoy numeric DEFAULT NULL::numeric, p_revenue_growth_3y numeric DEFAULT NULL::numeric, p_sbc_millions numeric DEFAULT NULL::numeric, p_shares_outstanding_m numeric DEFAULT NULL::numeric, p_capex_millions numeric DEFAULT NULL::numeric, p_ocf_millions numeric DEFAULT NULL::numeric, p_net_income_millions numeric DEFAULT NULL::numeric) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
  INSERT INTO fundamentals_snapshot (
    date, symbol, fiscal_period,
    roic_pct, fcf_margin_pct, gross_margin_pct, operating_margin_pct,
    de_ratio, revenue_growth_yoy, revenue_growth_3y,
    sbc_millions, shares_outstanding_m, capex_millions, ocf_millions, net_income_millions
  ) VALUES (
    p_date, p_symbol, p_fiscal_period,
    p_roic_pct, p_fcf_margin_pct, p_gross_margin_pct, p_operating_margin_pct,
    p_de_ratio, p_revenue_growth_yoy, p_revenue_growth_3y,
    p_sbc_millions, p_shares_outstanding_m, p_capex_millions, p_ocf_millions, p_net_income_millions
  )
  ON CONFLICT (date, symbol)
  DO UPDATE SET
    fiscal_period        = EXCLUDED.fiscal_period,
    roic_pct             = EXCLUDED.roic_pct,
    fcf_margin_pct       = EXCLUDED.fcf_margin_pct,
    gross_margin_pct     = EXCLUDED.gross_margin_pct,
    operating_margin_pct = EXCLUDED.operating_margin_pct,
    de_ratio             = EXCLUDED.de_ratio,
    revenue_growth_yoy   = EXCLUDED.revenue_growth_yoy,
    revenue_growth_3y    = EXCLUDED.revenue_growth_3y,
    sbc_millions         = EXCLUDED.sbc_millions,
    shares_outstanding_m = EXCLUDED.shares_outstanding_m,
    capex_millions       = EXCLUDED.capex_millions,
    ocf_millions         = EXCLUDED.ocf_millions,
    net_income_millions  = EXCLUDED.net_income_millions;
END;
$$;


--
-- Name: upsert_fundamentals_snapshot(date, text, text, numeric, numeric, numeric, numeric, numeric, numeric, numeric, numeric, numeric, numeric, numeric, numeric, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.upsert_fundamentals_snapshot(p_date date, p_symbol text, p_fiscal_period text DEFAULT NULL::text, p_roic_pct numeric DEFAULT NULL::numeric, p_fcf_margin_pct numeric DEFAULT NULL::numeric, p_fcf_margin_adj_pct numeric DEFAULT NULL::numeric, p_gross_margin_pct numeric DEFAULT NULL::numeric, p_operating_margin_pct numeric DEFAULT NULL::numeric, p_de_ratio numeric DEFAULT NULL::numeric, p_revenue_growth_yoy numeric DEFAULT NULL::numeric, p_revenue_growth_3y numeric DEFAULT NULL::numeric, p_sbc_millions numeric DEFAULT NULL::numeric, p_shares_outstanding_m numeric DEFAULT NULL::numeric, p_capex_millions numeric DEFAULT NULL::numeric, p_ocf_millions numeric DEFAULT NULL::numeric, p_net_income_millions numeric DEFAULT NULL::numeric) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
  INSERT INTO fundamentals_snapshot (
    date, symbol, fiscal_period,
    roic_pct, fcf_margin_pct, fcf_margin_adj_pct,
    gross_margin_pct, operating_margin_pct,
    de_ratio, revenue_growth_yoy, revenue_growth_3y,
    sbc_millions, shares_outstanding_m,
    capex_millions, ocf_millions, net_income_millions
  ) VALUES (
    p_date, p_symbol, p_fiscal_period,
    p_roic_pct, p_fcf_margin_pct, p_fcf_margin_adj_pct,
    p_gross_margin_pct, p_operating_margin_pct,
    p_de_ratio, p_revenue_growth_yoy, p_revenue_growth_3y,
    p_sbc_millions, p_shares_outstanding_m,
    p_capex_millions, p_ocf_millions, p_net_income_millions
  )
  ON CONFLICT (date, symbol)
  DO UPDATE SET
    fiscal_period        = EXCLUDED.fiscal_period,
    roic_pct             = EXCLUDED.roic_pct,
    fcf_margin_pct       = EXCLUDED.fcf_margin_pct,
    fcf_margin_adj_pct   = EXCLUDED.fcf_margin_adj_pct,
    gross_margin_pct     = EXCLUDED.gross_margin_pct,
    operating_margin_pct = EXCLUDED.operating_margin_pct,
    de_ratio             = EXCLUDED.de_ratio,
    revenue_growth_yoy   = EXCLUDED.revenue_growth_yoy,
    revenue_growth_3y    = EXCLUDED.revenue_growth_3y,
    sbc_millions         = EXCLUDED.sbc_millions,
    shares_outstanding_m = EXCLUDED.shares_outstanding_m,
    capex_millions       = EXCLUDED.capex_millions,
    ocf_millions         = EXCLUDED.ocf_millions,
    net_income_millions  = EXCLUDED.net_income_millions;
END;
$$;


--
-- Name: upsert_regime_flags(date, text, boolean, boolean, boolean, boolean, numeric, numeric, text, text, integer, boolean, numeric, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.upsert_regime_flags(p_date date, p_symbol text, p_w1_signal boolean, p_w2_confirmed boolean, p_w3_confirmed boolean, p_w4_confirmed boolean, p_beta_63d numeric, p_excess_return_pct numeric, p_regime_status text, p_action text, p_spring_days integer, p_capex_exception boolean, p_quality_score numeric, p_rsi_14 numeric) RETURNS void
    LANGUAGE sql
    AS $$
  INSERT INTO regime_flags
    (date, symbol, w1_signal, w2_confirmed, w3_confirmed, w4_confirmed,
     beta_63d, excess_return_pct, regime_status, action, spring_days,
     capex_exception, quality_score, rsi_14, last_updated)
  VALUES
    (p_date, p_symbol, p_w1_signal, p_w2_confirmed, p_w3_confirmed, p_w4_confirmed,
     p_beta_63d, p_excess_return_pct, p_regime_status, p_action, p_spring_days,
     p_capex_exception, p_quality_score, p_rsi_14, NOW())
  ON CONFLICT (symbol, date) DO UPDATE SET
    w1_signal         = EXCLUDED.w1_signal,
    w2_confirmed      = EXCLUDED.w2_confirmed,
    w3_confirmed      = EXCLUDED.w3_confirmed,
    w4_confirmed      = EXCLUDED.w4_confirmed,
    beta_63d          = EXCLUDED.beta_63d,
    excess_return_pct = EXCLUDED.excess_return_pct,
    regime_status     = EXCLUDED.regime_status,
    action            = EXCLUDED.action,
    spring_days       = EXCLUDED.spring_days,
    capex_exception   = EXCLUDED.capex_exception,
    quality_score     = EXCLUDED.quality_score,
    rsi_14            = EXCLUDED.rsi_14,
    last_updated      = NOW();
$$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: app_backups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.app_backups (
    key text NOT NULL,
    value jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: daily_metrics; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.daily_metrics (
    id bigint NOT NULL,
    date date NOT NULL,
    symbol character varying(10) NOT NULL,
    price numeric(12,4) NOT NULL,
    spy_price numeric(12,4) NOT NULL,
    volume bigint DEFAULT 0,
    total_score numeric(4,2) NOT NULL,
    fund_score numeric(4,2) NOT NULL,
    tech_score numeric(4,2) NOT NULL,
    analyst_score numeric(4,2) NOT NULL,
    news_score numeric(4,2) NOT NULL,
    insider_score numeric(4,2) NOT NULL,
    signal character varying(20) NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    CONSTRAINT chk_signal CHECK (((signal)::text = ANY ((ARRAY['STRONG_BUY'::character varying, 'BUY'::character varying, 'HOLD'::character varying, 'WATCH'::character varying, 'TRIM_25'::character varying, 'SELL'::character varying, 'SPRING_CANDIDATE'::character varying, 'SPRING_CONFIRMED'::character varying, 'ADD'::character varying, 'HOLD_NOISE'::character varying, 'NORMAL'::character varying, 'INSUFFICIENT_DATA'::character varying, 'IDIOSYNCRATIC_DECAY'::character varying, 'REDUCE'::character varying])::text[])))
);


--
-- Name: daily_metrics_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.daily_metrics ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.daily_metrics_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: earnings_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.earnings_events (
    id bigint NOT NULL,
    symbol text NOT NULL,
    event_type text NOT NULL,
    event_date date,
    payload jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    date date,
    form text,
    quarter integer,
    year integer,
    eps_beat boolean,
    revenue_beat boolean,
    guidance_direction text,
    management_tone integer,
    summary text,
    thesis_risks jsonb DEFAULT '[]'::jsonb,
    thesis_confirms jsonb DEFAULT '[]'::jsonb,
    raw_payload jsonb,
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: earnings_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.earnings_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: earnings_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.earnings_events_id_seq OWNED BY public.earnings_events.id;


--
-- Name: fundamentals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fundamentals (
    id bigint NOT NULL,
    symbol character varying(10) NOT NULL,
    fiscal_quarter character varying(10) NOT NULL,
    report_date date NOT NULL,
    ocf numeric(18,2),
    capex numeric(18,2),
    fcf numeric(18,2),
    revenue numeric(18,2),
    capex_yoy_growth numeric(8,4),
    capex_exception boolean DEFAULT false,
    quality_score numeric(4,2),
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: fundamentals_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.fundamentals ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.fundamentals_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: fundamentals_snapshot; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.fundamentals_snapshot (
    id bigint NOT NULL,
    date date NOT NULL,
    symbol text NOT NULL,
    roic_pct numeric(8,4),
    fcf_margin_pct numeric(8,4),
    gross_margin_pct numeric(8,4),
    operating_margin_pct numeric(8,4),
    de_ratio numeric(8,4),
    revenue_growth_yoy numeric(8,4),
    revenue_growth_3y numeric(8,4),
    sbc_millions numeric(14,2),
    shares_outstanding_m numeric(12,2),
    capex_millions numeric(14,2),
    ocf_millions numeric(14,2),
    net_income_millions numeric(14,2),
    created_at timestamp with time zone DEFAULT now(),
    fiscal_period text,
    fcf_margin_adj_pct numeric
);


--
-- Name: fundamentals_snapshot_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.fundamentals_snapshot_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: fundamentals_snapshot_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.fundamentals_snapshot_id_seq OWNED BY public.fundamentals_snapshot.id;


--
-- Name: human_overrides; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.human_overrides (
    id bigint NOT NULL,
    symbol character varying(10) NOT NULL,
    date date NOT NULL,
    override character varying(30) NOT NULL,
    note text,
    created_at timestamp with time zone DEFAULT now(),
    CONSTRAINT chk_override CHECK (((override)::text = ANY ((ARRAY['CAPEX_EXCEPTION'::character varying, 'THESIS_INTACT'::character varying, 'IGNORE_SIGNAL'::character varying, 'MANUAL_TRIM'::character varying, 'MANUAL_SELL'::character varying])::text[])))
);


--
-- Name: human_overrides_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.human_overrides ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.human_overrides_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: intraday_news_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.intraday_news_log (
    id bigint NOT NULL,
    date date NOT NULL,
    symbol character varying(10) NOT NULL,
    run_slot smallint NOT NULL,
    news_score numeric(4,2) NOT NULL,
    recency_weight numeric(6,4) DEFAULT 0 NOT NULL,
    article_count smallint DEFAULT 0 NOT NULL,
    headlines jsonb,
    created_at timestamp with time zone DEFAULT now(),
    CONSTRAINT intraday_news_log_run_slot_check CHECK ((run_slot = ANY (ARRAY[1, 2, 3])))
);


--
-- Name: intraday_news_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.intraday_news_log ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.intraday_news_log_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: regime_flags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.regime_flags (
    id bigint NOT NULL,
    date date NOT NULL,
    symbol character varying(10) NOT NULL,
    w1_signal boolean DEFAULT false,
    w2_confirmed boolean DEFAULT false,
    w3_confirmed boolean DEFAULT false,
    w4_confirmed boolean DEFAULT false,
    beta_63d numeric(6,4) DEFAULT 1.0,
    excess_return_pct numeric(8,4) DEFAULT 0,
    regime_status character varying(30) DEFAULT 'MARKET_NOISE'::character varying,
    action character varying(20) DEFAULT 'HOLD'::character varying,
    spring_days smallint DEFAULT 0,
    capex_exception boolean DEFAULT false,
    quality_score numeric(4,2),
    rsi_14 numeric(6,2),
    last_updated timestamp with time zone DEFAULT now(),
    CONSTRAINT chk_action CHECK (((action)::text = ANY ((ARRAY['STRONG_BUY'::character varying, 'BUY'::character varying, 'HOLD'::character varying, 'WATCH'::character varying, 'TRIM_25'::character varying, 'SELL'::character varying, 'SPRING_CANDIDATE'::character varying, 'SPRING_CONFIRMED'::character varying, 'ADD'::character varying, 'HOLD_NOISE'::character varying, 'NORMAL'::character varying, 'INSUFFICIENT_DATA'::character varying])::text[]))),
    CONSTRAINT chk_regime CHECK (((regime_status)::text = ANY ((ARRAY['MARKET_NOISE'::character varying, 'WATCH'::character varying, 'IDIOSYNCRATIC_DECAY'::character varying, 'INSUFFICIENT_DATA'::character varying])::text[])))
);


--
-- Name: latest_regime; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.latest_regime AS
 SELECT DISTINCT ON (symbol) symbol,
    date,
    w1_signal,
    w2_confirmed,
    w3_confirmed,
    w4_confirmed,
    beta_63d,
    excess_return_pct,
    regime_status,
    action,
    spring_days,
    capex_exception,
    quality_score,
    rsi_14,
    last_updated
   FROM public.regime_flags
  ORDER BY symbol, date DESC;


--
-- Name: material_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.material_events (
    id bigint NOT NULL,
    symbol text NOT NULL,
    filed_date date NOT NULL,
    form_type text NOT NULL,
    item text NOT NULL,
    label text NOT NULL,
    hint text NOT NULL,
    score_adj numeric(5,2),
    is_amendment boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: material_events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.material_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: material_events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.material_events_id_seq OWNED BY public.material_events.id;


--
-- Name: multibagger_results; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.multibagger_results (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    symbol text NOT NULL,
    source text NOT NULL,
    checked_at timestamp with time zone NOT NULL,
    held boolean DEFAULT false NOT NULL,
    status text NOT NULL,
    raw_status text,
    verdict text,
    action text,
    score integer,
    confidence text,
    expected_growth numeric,
    forward_source text,
    mult_5y numeric,
    after_tax_cagr numeric,
    bear_cagr numeric,
    quality_state text,
    sector_label text,
    payload jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT multibagger_results_source_check CHECK ((source = ANY (ARRAY['portfolio'::text, 'watchlist'::text])))
);


--
-- Name: regime_flags_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.regime_flags ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.regime_flags_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: earnings_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.earnings_events ALTER COLUMN id SET DEFAULT nextval('public.earnings_events_id_seq'::regclass);


--
-- Name: fundamentals_snapshot id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fundamentals_snapshot ALTER COLUMN id SET DEFAULT nextval('public.fundamentals_snapshot_id_seq'::regclass);


--
-- Name: material_events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.material_events ALTER COLUMN id SET DEFAULT nextval('public.material_events_id_seq'::regclass);


--
-- Name: app_backups app_backups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.app_backups
    ADD CONSTRAINT app_backups_pkey PRIMARY KEY (key);


--
-- Name: daily_metrics daily_metrics_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daily_metrics
    ADD CONSTRAINT daily_metrics_pkey PRIMARY KEY (id);


--
-- Name: earnings_events earnings_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.earnings_events
    ADD CONSTRAINT earnings_events_pkey PRIMARY KEY (id);


--
-- Name: earnings_events earnings_events_symbol_date_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.earnings_events
    ADD CONSTRAINT earnings_events_symbol_date_key UNIQUE (symbol, date);


--
-- Name: fundamentals fundamentals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fundamentals
    ADD CONSTRAINT fundamentals_pkey PRIMARY KEY (id);


--
-- Name: fundamentals_snapshot fundamentals_snapshot_date_symbol_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fundamentals_snapshot
    ADD CONSTRAINT fundamentals_snapshot_date_symbol_key UNIQUE (date, symbol);


--
-- Name: fundamentals_snapshot fundamentals_snapshot_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fundamentals_snapshot
    ADD CONSTRAINT fundamentals_snapshot_pkey PRIMARY KEY (id);


--
-- Name: human_overrides human_overrides_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.human_overrides
    ADD CONSTRAINT human_overrides_pkey PRIMARY KEY (id);


--
-- Name: intraday_news_log intraday_news_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.intraday_news_log
    ADD CONSTRAINT intraday_news_log_pkey PRIMARY KEY (id);


--
-- Name: material_events material_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.material_events
    ADD CONSTRAINT material_events_pkey PRIMARY KEY (id);


--
-- Name: material_events material_events_symbol_filed_date_item_form_type_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.material_events
    ADD CONSTRAINT material_events_symbol_filed_date_item_form_type_key UNIQUE (symbol, filed_date, item, form_type);


--
-- Name: multibagger_results multibagger_results_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.multibagger_results
    ADD CONSTRAINT multibagger_results_pkey PRIMARY KEY (id);


--
-- Name: multibagger_results multibagger_results_symbol_source_checked_at_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.multibagger_results
    ADD CONSTRAINT multibagger_results_symbol_source_checked_at_key UNIQUE (symbol, source, checked_at);


--
-- Name: regime_flags regime_flags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.regime_flags
    ADD CONSTRAINT regime_flags_pkey PRIMARY KEY (id);


--
-- Name: fundamentals uq_fundamental; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.fundamentals
    ADD CONSTRAINT uq_fundamental UNIQUE (symbol, fiscal_quarter);


--
-- Name: intraday_news_log uq_news_slot; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.intraday_news_log
    ADD CONSTRAINT uq_news_slot UNIQUE (date, symbol, run_slot);


--
-- Name: regime_flags uq_regime_symbol_date; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.regime_flags
    ADD CONSTRAINT uq_regime_symbol_date UNIQUE (symbol, date);


--
-- Name: daily_metrics uq_symbol_date; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.daily_metrics
    ADD CONSTRAINT uq_symbol_date UNIQUE (symbol, date);


--
-- Name: earnings_events_symbol_date_uidx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX earnings_events_symbol_date_uidx ON public.earnings_events USING btree (symbol, date);


--
-- Name: earnings_events_symbol_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX earnings_events_symbol_idx ON public.earnings_events USING btree (symbol, created_at DESC);


--
-- Name: idx_daily_metrics_symbol_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_daily_metrics_symbol_date ON public.daily_metrics USING btree (symbol, date DESC);


--
-- Name: idx_earnings_events_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_earnings_events_date ON public.earnings_events USING btree (date DESC);


--
-- Name: idx_earnings_events_symbol; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_earnings_events_symbol ON public.earnings_events USING btree (symbol);


--
-- Name: idx_earnings_events_symbol_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_earnings_events_symbol_date ON public.earnings_events USING btree (symbol, event_date DESC);


--
-- Name: idx_fundamentals_snapshot_symbol_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fundamentals_snapshot_symbol_date ON public.fundamentals_snapshot USING btree (symbol, date DESC);


--
-- Name: idx_fundamentals_snapshot_symbol_period; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fundamentals_snapshot_symbol_period ON public.fundamentals_snapshot USING btree (symbol, fiscal_period);


--
-- Name: idx_fundamentals_symbol; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_fundamentals_symbol ON public.fundamentals USING btree (symbol, report_date DESC);


--
-- Name: idx_intraday_news_date_symbol; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_intraday_news_date_symbol ON public.intraday_news_log USING btree (date DESC, symbol);


--
-- Name: idx_material_events_symbol_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_material_events_symbol_date ON public.material_events USING btree (symbol, filed_date DESC);


--
-- Name: idx_regime_flags_symbol_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_regime_flags_symbol_date ON public.regime_flags USING btree (symbol, date DESC);


--
-- Name: multibagger_results_symbol_time_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX multibagger_results_symbol_time_idx ON public.multibagger_results USING btree (symbol, checked_at DESC);


--
-- Name: app_backups; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.app_backups ENABLE ROW LEVEL SECURITY;

--
-- Name: earnings_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.earnings_events ENABLE ROW LEVEL SECURITY;

--
-- Name: fundamentals_snapshot; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.fundamentals_snapshot ENABLE ROW LEVEL SECURITY;

--
-- Name: material_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.material_events ENABLE ROW LEVEL SECURITY;

--
-- Name: multibagger_results; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.multibagger_results ENABLE ROW LEVEL SECURITY;

--
-- PostgreSQL database dump complete
--

\unrestrict 5pfEknIWuJymCvd2wl1xhCDLyXnb1jWiwTOOhxuy3KDp5D46S3hbL1c2SKJ9wCE

