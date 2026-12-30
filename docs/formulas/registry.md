# Formula registry

Fixtures record what the code does today. They catch change; they do not prove a formula is right.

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
| L1-BETA v1 | slope of stock on SPY daily returns, clamped | lib/quant-engine.calculateBeta | 2 | null when too few returns |
| L1-BETAD v1 | beta with sample size, window and flags | lib/quant-engine.calculateBetaDetailed | 2 | state INSUFFICIENT_DATA |
| L1-W1 v1 | recent average score below older average by more than 0.5 | lib/quant-engine._w1Trigger | 2 | false when under 3 points |
| L1-W2 v1 | 2 of 3 blocks trigger W1 | lib/quant-engine._w2Trigger | 2 | false when under 9 points |
| L1-W3 v1 | 2 of 3 21-day blocks trigger W2 | lib/quant-engine._w3Trigger | 2 | false when under 63 points |
| L1-W4 v1 | 3 of 4 63-day blocks trigger W3 | lib/quant-engine._w4Trigger | 2 | false when under 252 points |
| L1-DECAY v1 | action from W1-W4 triggers and regime | lib/quant-engine.evaluateFractalDecay | 2 | INSUFFICIENT_DATA |
| L1-SPRING v1 | quality stock: low RSI, rising price and above-average volume | lib/quant-engine.evaluateSpring | 2 | false |
| L1-ADD v1 | quality improving, positive excess, not overbought, under max weight | lib/quant-engine.evaluateAdd | 2 | false |
| L1-VOL v1 | annualised standard deviation of 21 log returns, in percent | lib/quant-engine.computeVolatility | 2 | null |
| L1-MOM v1 | label from 50 and 200-bar averages and 21-bar rate of change | lib/quant-engine.evaluateMomentum | 2 | NEUTRAL when short |
| RET-ALIGN v1 | daily returns on dates both series have | lib/shared/returns.alignedReturns | unowned | empty lists |
| RET-BETAD v1 | covariance over benchmark variance, clamped | lib/shared/returns.calculateBetaDetailed | unowned | state INSUFFICIENT_DATA |
| RET-BETA v1 | beta value only | lib/shared/returns.calculateBeta | unowned | null |
| RET-EXCESS v1 | actual - beta x benchmark | lib/shared/returns.excessReturn | unowned | null |
| RET-NBAR v1 | percent change over n bars | lib/shared/returns.nBarReturnPct | unowned | null |
| EC-SURPRISE v1 | (actual - estimate) / |estimate| | lib/earnings-context.surprise | unowned | null for missing, zero estimate or over 50% |
| EC-GRADE v1 | beat or miss label from surprise | lib/earnings-context.grade | unowned | null |
| EC-EXPECT v1 | forward P/E over 35, hypergrowth or g0 at least 25% | lib/earnings-context.isHighExpectation | unowned | false |
| EC-ASSESS v2 | points, streaks and add-block from reported numbers only (no AI input) | lib/earnings-context.assessEarningsContext | unowned | source NONE |
| L2-EARNSIG v1 | identity of the latest reported quarter | lib/multibagger.earningsSignature | 1 | null |
| L2-SECETF v1 | sector ETF from industry labels | lib/multibagger.sectorEtfFor | 1 | null |
| L2-SECKEY v1 | peer group or sector ETF from labels | lib/multibagger.sectorKeyFor | 1 | null |
| L2-SECPRICE v1 | sector ETF trend against SPY | lib/multibagger.assessSectorPrice | 1 | not ok when short |
| L2-SECFUND v3 | peer revenue growth state | lib/multibagger.assessSectorFundamentals | 1 | unknown label |
| L2-SECCOMB v1 | price and fundamental sector states combined | lib/multibagger.combineSector | 1 | unknown |
| L2-TIMING v1 | entry timing from weekly closes | lib/multibagger.timingOverlay | 1 | null when short |
| L2-DE v1 | debt to equity from provider metrics | lib/multibagger.readDebtToEquity | 1 | null |
| L2-GATE v2 | Layer 1 quality needed to enter or stay | lib/multibagger.qualityGate | 1 | not passed |
| L2-STATUS v1 | display status of a screen result | lib/multibagger.statusOf | 1 | PENDING |
| L2-EMPTY v1 | empty screening store | lib/multibagger.emptyBlob | 1 | not applicable |
| IND-CHECK v2 | industry-specific checks on metrics | lib/industry.industryChecks | unowned | checks skipped |
| IND-CLASS v1 | industry key from labels | lib/industry.classifyDetailed | unowned | UNCLASSIFIED |
| IND-KEY v1 | industry key only | lib/industry.classifyIndustry | unowned | UNCLASSIFIED |
| IND-PROFILE v1 | profile for a key | lib/industry.profileOf | unowned | UNCLASSIFIED profile |
| IND-GROUP v1 | peer group key when one exists | lib/industry.groupKey | unowned | null |
| IND-ETF v1 | ETF used to price a group | lib/industry.priceEtfFor | unowned | the key itself |
| IND-PEERS v1 | peer list for a key | lib/industry.constituentsFor | unowned | ETF constituents |
| IND-CYC v1 | whether a group is cyclical | lib/industry.isCyclicalKey | unowned | false |
| SC-OBS v1 | full observation with state | lib/contracts.observation | 0 | MISSING |
| SC-PUBLIC v1 | fact was public by the cutoff | lib/contracts.publicBy | 0 | false |
| SHOCK-DETECT v1 | market and stock shock window | lib/shock.detectShock | 0 | INSUFFICIENT_HISTORY |
| SHOCK-CAT v1 | catalyst label for a shock day | lib/shock.catalystFor | 0 | UNEXPLAINED |

## Exported functions without fixtures

- lib/quant-engine.fetchSECCashFlow: network call; its arithmetic is inline and needs a Stage 2 refactor to test
- lib/multibagger.finnhub: network or timing helper
- lib/multibagger.fetchEstimates: network or timing helper
- lib/multibagger.fetchInputs: network or timing helper
- lib/multibagger.fetchBars: network or timing helper
- lib/multibagger.attachTiming: network or timing helper
- lib/multibagger.sleep: network or timing helper
- lib/multibagger.screen: reads the clock; locked by golden.test.js
- lib/multibagger.parseEstimates: reads the clock; exercised by mb-scenarios.js
- lib/multibagger.preserveOrExpire: reads the clock; exercised by mb-scenarios.js
- lib/multibagger.makeProjector: returns a function; exercised through screen
- lib/multibagger.requiredG0: takes a function; exercised through screen
- lib/multibagger.isEtfProfile: instrument type check, no arithmetic
- lib/shared/returns.dayKey: date formatting
- lib/multibagger.constituentsFor: wrapper over lib/industry.constituentsFor (registered)
- lib/multibagger.isCyclicalKey: wrapper over lib/industry.isCyclicalKey (registered)

## Not registered

Formulas written inline in the scripts, ingested fields and analytics. See docs/handoff/stage-00.md.
| MB-COVERAGE v1 | Layer 2 score with missing weight kept (proven and highest possible) | lib/multibagger.scoreWithCoverage | Stage 1 | weight stays in the denominator |
| MB-BREAK v1 | Sector break confirmed by three distinct readings | lib/multibagger.confirmedBreak | Stage 1 | false |
| MB-THESIS v5 | Kill criteria from stored SEC facts (trial) | lib/thesis.evaluateThesis | Stage 1 | UNVERIFIED |
| MB-SALES v1 | Whether stored filings show sales | lib/thesis.salesEvidence | Stage 1 | UNKNOWN |
| MB-GOINGCONCERN v1 | Reads a stored going-concern sentence | lib/thesis.classifyGoingConcern | Stage 1 | UNVERIFIED |
