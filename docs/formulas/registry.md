# Formula registry

| ID | Statement | Code | Owner stage | Missing input |
|---|---|---|---|---|
| L1-EXCESS v1 | actual % - beta x SPY % | lib/quant-engine.calculateExcessReturn | 2 | null |
| L1-REGIME v1 | classes excess return against params.regime | lib/quant-engine.classifyRegime | 2 | INSUFFICIENT_DATA |
| SH-BAND v1 | 0-10 score to signal, by market regime | lib/shared/score-band.scoreBand | unowned | not defined |
| L2-PATH v1 | linear fade from g0 to terminal growth | lib/multibagger.growthPath | 1 | not defined |
| L2-CAGR v1 | multiple^(1/5) - 1 | lib/multibagger.cagr | 1 | -1 when multiple <= 0 |
| L2-TAX v1 | gains taxed at the exit rate | lib/multibagger.afterTaxMult | 1 | not defined |
| RET-SPLIT v1 | large move matching a split ratio | lib/shared/returns.looksLikeSplit | unowned | not defined |
| SC-RESULT v1 | weighted score with missing weight kept in the denominator | lib/contracts.scoreResult | 0 | missing component lowers score and coverage; none observed = null |
| SC-GATES v1 | which gates a result passes | lib/contracts.gatesFor | 0 | provisional |
| SHOCK-VOL v1 | 5-day realised volatility over its 252-day median | lib/shock.volRatio | 0 | null when history is short |

Not yet registered: 39 exported functions (listed under "pending" in registry.json). Not yet covered at all: formulas inside the scripts, ingested fields and analytics.
