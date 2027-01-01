# Every review recommendation, with its status

LIVE = affects the running app. TRIAL = shown in a report or side-by-side column only. TO DO = accepted, not built. SKIP = rejected, with reason.
Decisions and order for the open items: roadmap.md. Repeated recommendations are listed once. Status as of 25 Dec 2026, with the rows on cash flow and research evidence updated on 1 Jan 2027. Other rows were not re-checked since 25 Dec; integration-open-items.md is the current open list.

## Missing data and verdict ranges
| Recommendation | Status |
|---|---|
| Missing weight stays in the denominator, never renormalised | TRIAL |
| Carry gaps up from raw inputs through nested scores | TRIAL |
| Fix weights before fetching; a failed feed never changes them | TRIAL (live still switches profile) |
| Both ends through the same regime-aware bands; verdict only if they agree | TRIAL |
| Critical verified filing handled separately from the score | TRIAL (live still sets score to 0) |
| Keep partial data and store the range | TRIAL |
| Test every threshold below, at and above | LIVE (tests) |
| Old verdict shown as "last available" with date when data is insufficient | TO DO (when the range rule goes live) |
| Stale observations treated as unavailable | TO DO (partly: SEC cash flow) |

## Cash flow
| Recommendation | Status |
|---|---|
| Keep positive, zero, negative and missing distinct | LIVE (provider); filed figures behind switch secCashFlow (off) |
| Missing capex never becomes zero | LIVE |
| Matched trailing periods by date; never year-to-date as a quarter | LIVE: the year-to-date reader was removed; filed quarters only |
| Capex fallback field declared and checked against filings | TRIAL (Lilly checked) |
| Average operating and free cash margins; no zero cliff beyond today's floor | TO DO |
| Count cash flow once; remove moat cash terms, price adjustment in quality, SBC-to-cash penalty | TRIAL (revised rules column) |
| Remove the 2.5 capex bonus | TRIAL (revised rules column) |
| Investment-led versus burn: show facts first, no labels or fixed penalties | TRIAL (unscored growth-spending reading) |
| Burn depth, runway and funding risk shown | TRIAL (reading shows funding and runway) |

## Insiders
| Recommendation | Status |
|---|---|
| "Checked, nothing found" differs from "fetch failed" | TRIAL |
| Missing price is never $1 | LIVE |
| Delete the invented dollar amounts in the fallback feed | LIVE |
| No AI rating changes warning windows (found in code, not raised by a review) | LIVE |
| Pre-planned sales apart; others are "no plan indicated" | TRIAL |
| Outside the quality score; selling only a flag | TRIAL; live still scores selling with a fixed dollar limit: TO DO |
| Real shares outstanding as denominator, never the EPS average | TRIAL |
| One amendment rule; rows and filings counted separately | TRIAL |
| 10% holders apart from management | TRIAL |
| Compare against company size and own history, complete windows only | TRIAL (history); materiality test TO DO, not set from current holdings |
| Use filing date for when information became known | TO DO (needed for backtests) |
| Split-adjust using filed split ratios instead of "unknown" | TO DO |

## Peers, industry and sector
| Recommendation | Status |
|---|---|
| Replace hand-picked peer lists with filer cohorts | TRIAL; live still uses the lists: TO DO |
| Company never in its own comparison, including right after adding | LIVE |
| New issuers enter without code changes; one entry per company | TRIAL |
| Keep industry code strict; no widening | TRIAL |
| Better peer discovery than industry code | TO DO: no method yet that avoids hand-picking or circularity |
| Gross margin from revenue less cost when needed; match periods | TRIAL |
| Keep revenue definitions comparable and show the mix | TRIAL (mix shown); separate margin definitions TO DO |
| Confidence levels by peer count | SKIP for now: cut-offs would be unvalidated; counts and spread are shown |
| Same-size context | TRIAL |
| Observation metadata, data vintage, no look-ahead | TO DO |
| One metric and period in the live sector check; 4 valid peers | TO DO (Stage 1) |
| Best in a weak industry is not enough: keep absolute checks | TO DO (design) |
| Validate industry gross-margin and ROIC ranges on broad history | TO DO |

## Architecture and market conditions
| Recommendation | Status |
|---|---|
| Separate quality, price and conditions; quality alone never says Buy | TO DO (design written) |
| Quality unchanged by price or market moves | TO DO |
| Market stress called a proxy; unknown never shown as healthy | TO DO |
| Remove universal gross-margin scale and hypergrowth margin switch | TO DO (needs peer scale) |
| Banks, insurers, REITs not forced through operating formulas | TRIAL (growth reading marks them not applicable); live TO DO |
| IFRS filers, ADR share ratios, funds | TO DO |
| Specialist financial and REIT models | TO DO (later) |
| AI-chosen numbers or self-adjusting weights | SKIP: hidden judgement |
| Company-specific exceptions | SKIP: bias |
| Estimated maintenance capex / "owner cash flow" | SKIP for now: needs assumptions |
| Many new market indicators | SKIP until historical tests show value |

## Parameters and tests
| Recommendation | Status |
|---|---|
| One FCF-yield table, correlation limits and band text from the shared file | LIVE |
| Centralise remaining calibration (earnings, news age, industry ranges, Layer 2 score ranges) | TO DO |
| Keep the two news-age stages but name them and test together | TO DO |
| Every parameter has a tested consumer | TO DO |
| Same inputs, different ticker, same score | LIVE (tests) |
| No tickers in code | LIVE (tests, two old lists excepted) |
| Validation across many sectors and sizes before go-live | TO DO |
| Website dependencies checked by a test | LIVE (tests) |

## Research evidence
| Recommendation | Status |
|---|---|
| Cash, debt, leases, current ratio, interest cover | TRIAL |
| Stock pay, receivables, inventory, revenue change | TRIAL |
| Coverage summary; failed differs from too few peers; retries | TRIAL |
| Restricted cash, debt maturities, payables, contract balances | TO DO |
| Capex intensity, depreciation, acquisitions, incremental ROIC, buybacks, multi-year dilution | TRIAL: intensity and incremental return shown; depreciation and acquisitions now stored, not yet used |
| Segments, concentration, backlog, RPO, geography (filings and transcripts) | TO DO (Stages 3 and 4) |
| Saved SEC cache, request budget and counts | TO DO |
| Reason beside each stale or no-data result | LIVE |

## Growth-spending review (1 January 2027)
| Recommendation | Status |
|---|---|
| Separate: investing, measurable, attractive, strained | TRIAL (lib/reinvestment.js, with the seven required scenarios as tests) |
| "In progress" never hides a measurable poor return; slow sales alone is not low return | TRIAL |
| Productive requires an actual profit, not just smaller losses | TRIAL |
| Same four quarters for all flows; closest balance; debt completeness; verified share change; banks, insurers, REITs excluded | TRIAL. Departure: absent current debt with long-term debt filed is accepted and noted; absent short-term investments counts as cash only and is noted |
| Show what it would mean if productive spending were excused | TRIAL (growth-aware column; in-progress is excused nothing) |
| Add R&D, depreciation, acquisitions, goodwill, intangibles, leases | Tags added to sec-config (stored, unused). Not yet checked against filings across sectors |
| R&D and capex intensity against same-industry peers (8 minimum, no widening) | TO DO (screener stage, existing lib/sec/peers.js) |
| Historical point-in-time test before any label scores | TO DO (analytics). Required before scoring |
| Dashboard research section | TO DO (dashboard stage) |
| EdgarTools for original filings, custom tags and segments; Arelle only if it fails | ACCEPTED for the ombudsman stage, which already plans edgartools. Not part of the nightly job |
| AI interpretation awards points | SKIP: hidden judgement |

