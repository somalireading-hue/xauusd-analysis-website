// lib/indicators.ts
function wilderAtrSeries(candles, period = 14) {
  const n = candles.length;
  if (n === 0) return [];
  const tr = new Array(n);
  for (let i = 0; i < n; i++) {
    if (i === 0) {
      tr[0] = candles[0].high - candles[0].low;
      continue;
    }
    const pc = candles[i - 1].close;
    tr[i] = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - pc),
      Math.abs(candles[i].low - pc)
    );
  }
  const out = new Array(n).fill(NaN);
  if (n < period + 1) {
    const avg = tr.reduce((a, b) => a + b, 0) / n;
    out[n - 1] = avg;
    return out;
  }
  let atr = 0;
  for (let i = 0; i < period; i++) atr += tr[i];
  atr /= period;
  out[period - 1] = atr;
  for (let i = period; i < n; i++) {
    atr = (atr * (period - 1) + tr[i]) / period;
    out[i] = atr;
  }
  return out;
}

// lib/module2.ts
var M2_TZ = "America/New_York";
var M2_BORAMA_TZ = "Africa/Mogadishu";
var M2_INTERVAL_SECONDS = 300;
var M2_ASIAN_START_HOUR = 19;
var M2_MIN_ASIAN_BARS = 48;
var M2_MIN_DAILY_BARS = 60;
var M2_MIN_LO_BARS = 20;
var M2_MIN_NY_BARS = 60;
var DEFAULT_MODULE2_OPTIONS = {
  biasSource: "prev-daily",
  manualBias: "bearish",
  models: "both",
  fvgTimeframe: "15m",
  fvgEntry: "mss",
  fvgSweepMode: "asian-pool",
  stTrigger: "mss",
  judasEndHour: 5,
  exitHour: 12,
  requireOpenCross: true,
  quietPools: ["pdhl"],
  fvgPools: ["pdhl"],
  fvgAnyPoolSide: false,
  skipPreMidnightFvgTouch: false,
  slAnchor: "judas-extreme",
  stopBufferAtr: 0.5,
  targetMode: "ch11",
  targetR: 2,
  tp1Usd: 25,
  tp2Usd: 45,
  costPerOz: 0.45
};
var POOL_KEYS = ["pdhl", "lo", "ny"];
function clamp(value, fallback, min, max) {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}
function poolList(value, fallback) {
  if (!Array.isArray(value)) return [...fallback];
  return POOL_KEYS.filter((key) => value.includes(key));
}
function resolveModule2Options(input = {}) {
  const d = DEFAULT_MODULE2_OPTIONS;
  const judasEndHour = Math.round(clamp(input.judasEndHour, d.judasEndHour, 1, 10));
  const exitHour = Math.round(clamp(input.exitHour, d.exitHour, 5, 16));
  const safeExitHour = exitHour > judasEndHour ? exitHour : Math.min(16, judasEndHour + 1);
  const oneOf = (val, list, fallback) => typeof val === "string" && list.includes(val) ? val : fallback;
  const tp1Usd = clamp(input.tp1Usd, d.tp1Usd, 0.1, 1e3);
  return {
    biasSource: oneOf(input.biasSource, ["prev-daily", "prev-4h", "d4h-agree", "manual"], d.biasSource),
    manualBias: input.manualBias === "bullish" ? "bullish" : input.manualBias === "bearish" ? "bearish" : d.manualBias,
    models: oneOf(input.models, ["both", "fvg", "stophunt"], d.models),
    fvgTimeframe: oneOf(input.fvgTimeframe, ["5m", "15m", "30m"], d.fvgTimeframe),
    fvgEntry: oneOf(input.fvgEntry, ["mss", "limit-ce"], d.fvgEntry),
    fvgSweepMode: oneOf(input.fvgSweepMode, ["asian-pool", "london-range"], d.fvgSweepMode),
    stTrigger: oneOf(input.stTrigger, ["mss", "turtle-soup"], d.stTrigger),
    judasEndHour,
    exitHour: safeExitHour,
    requireOpenCross: typeof input.requireOpenCross === "boolean" ? input.requireOpenCross : d.requireOpenCross,
    quietPools: poolList(input.quietPools, d.quietPools),
    fvgPools: poolList(input.fvgPools, d.fvgPools),
    fvgAnyPoolSide: Boolean(input.fvgAnyPoolSide),
    skipPreMidnightFvgTouch: Boolean(input.skipPreMidnightFvgTouch),
    slAnchor: oneOf(input.slAnchor, ["judas-extreme", "fvg-edge"], d.slAnchor),
    stopBufferAtr: clamp(input.stopBufferAtr, d.stopBufferAtr, 0, 5),
    targetMode: oneOf(input.targetMode, ["ch11", "fixed-r", "liquidity", "adr5"], d.targetMode),
    targetR: clamp(input.targetR, d.targetR, 0.25, 20),
    tp1Usd,
    tp2Usd: clamp(input.tp2Usd, d.tp2Usd, tp1Usd, 2e3),
    costPerOz: clamp(input.costPerOz, d.costPerOz, 0, 10)
  };
}
var nyFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: M2_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  weekday: "short"
});
var WEEKDAY_NUM = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
function readZoned(epochMs) {
  const rec = {};
  for (const part of nyFmt.formatToParts(new Date(epochMs))) {
    if (part.type !== "literal") rec[part.type] = part.value;
  }
  return {
    y: Number(rec.year),
    m: Number(rec.month),
    d: Number(rec.day),
    h: Number(rec.hour) % 24,
    min: Number(rec.minute),
    s: Number(rec.second),
    wd: WEEKDAY_NUM[rec.weekday] ?? 0
  };
}
function nyWallParts(epochSec) {
  const z = readZoned(Math.floor(epochSec) * 1e3);
  const date = `${String(z.y).padStart(4, "0")}-${String(z.m).padStart(2, "0")}-${String(z.d).padStart(2, "0")}`;
  return { date, weekday: z.wd, hour: z.h, minute: z.min, minutesOfDay: z.h * 60 + z.min };
}
function weekdayOfDate(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1)).getUTCDay();
}
function isWeekdayDate(dateStr) {
  const wd = weekdayOfDate(dateStr);
  return wd >= 1 && wd <= 5;
}
function addDaysDate(dateStr, deltaDays) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
}
function priorWeekdayDate(dateStr) {
  let cur = addDaysDate(dateStr, -1);
  while (!isWeekdayDate(cur)) cur = addDaysDate(cur, -1);
  return cur;
}
function offsetMsAt(epochMs) {
  const sec = Math.floor(epochMs / 1e3);
  const z = readZoned(sec * 1e3);
  return Date.UTC(z.y, z.m - 1, z.d, z.h, z.min, z.s) - sec * 1e3;
}
function nyEpoch(dateStr, hour, minute = 0) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const wallAsUtcMs = Date.UTC(y, m - 1, d, hour, minute, 0);
  const first = wallAsUtcMs - offsetMsAt(wallAsUtcMs);
  const second = wallAsUtcMs - offsetMsAt(first);
  const result = Math.round(second / 1e3);
  const w = nyWallParts(result);
  return w.hour === hour && w.minute === minute ? result : result + 3600;
}
function formatClockNy(epochSec) {
  if (epochSec == null || !Number.isFinite(epochSec)) return "\u2014";
  const w = nyWallParts(epochSec);
  return `${String(w.hour).padStart(2, "0")}:${String(w.minute).padStart(2, "0")}`;
}
function formatClockBorama(epochSec) {
  if (epochSec == null || !Number.isFinite(epochSec)) return "\u2014";
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: M2_BORAMA_TZ,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).format(new Date(epochSec * 1e3));
  } catch {
    return formatClockNy((epochSec ?? 0) + 8 * 3600);
  }
}
function formatDateTimeNy(epochSec) {
  if (epochSec == null || !Number.isFinite(epochSec)) return "\u2014";
  return `${nyWallParts(epochSec).date} ${formatClockNy(epochSec)} NY`;
}
function prepareModule2Bars(input, asOf) {
  const cutoff = asOf ?? Number.POSITIVE_INFINITY;
  const byTime = /* @__PURE__ */ new Map();
  for (const b of input) {
    if (!b || !Number.isFinite(b.time) || !Number.isFinite(b.open) || !Number.isFinite(b.high) || !Number.isFinite(b.low) || !Number.isFinite(b.close)) continue;
    if (b.time % M2_INTERVAL_SECONDS !== 0 || b.time + M2_INTERVAL_SECONDS > cutoff) continue;
    if (b.open <= 0 || b.high <= 0 || b.low <= 0 || b.close <= 0) continue;
    if (b.high < Math.max(b.open, b.close, b.low) || b.low > Math.min(b.open, b.close, b.high)) continue;
    if (!byTime.has(b.time)) byTime.set(b.time, b);
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}
function statsBetween(sorted, startSec, endSec) {
  const from = lowerBound(sorted, startSec);
  let first = null;
  let last = null;
  let count = 0;
  let high = -Infinity;
  let low = Infinity;
  for (let i = from; i < sorted.length; i++) {
    const b = sorted[i];
    if (b.time >= endSec) break;
    if (!first) first = b;
    last = b;
    count++;
    if (b.high > high) high = b.high;
    if (b.low < low) low = b.low;
  }
  if (!first || !last || count === 0) return null;
  return { count, high, low, open: first.open, close: last.close, firstTime: first.time, lastTime: last.time };
}
function lowerBound(sorted, targetTime) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = lo + hi >>> 1;
    if (sorted[mid].time < targetTime) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
function upperBoundTime(sorted, maxTimeSec) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = lo + hi >>> 1;
    if (sorted[mid].time <= maxTimeSec) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
function findTimeIndex(sorted, timeSec) {
  const i = lowerBound(sorted, timeSec);
  return i < sorted.length && sorted[i].time === timeSec ? i : -1;
}
function fvgSecondsFor(tf) {
  return tf === "5m" ? 300 : tf === "15m" ? 900 : 1800;
}
function buildFvgSeries(asian5m, seconds) {
  const buckets = /* @__PURE__ */ new Map();
  for (const b of asian5m) {
    const key = Math.floor(b.time / seconds) * seconds;
    const list = buckets.get(key);
    if (list) list.push(b);
    else buckets.set(key, [b]);
  }
  const perBucket = seconds / M2_INTERVAL_SECONDS;
  const out = [];
  const keys = [...buckets.keys()].sort((a, b) => a - b);
  for (const key of keys) {
    const list = buckets.get(key);
    const complete = list.length === perBucket && list.every((b, idx) => b.time === key + idx * M2_INTERVAL_SECONDS);
    if (!complete) continue;
    let high = list[0].high;
    let low = list[0].low;
    for (const b of list) {
      if (b.high > high) high = b.high;
      if (b.low < low) low = b.low;
    }
    out.push({
      time: key,
      open: list[0].open,
      high,
      low,
      close: list[list.length - 1].close,
      fvgSeconds: seconds
    });
  }
  return out;
}
function tradeGrossMovePerOz(t) {
  let move = 0;
  for (const leg of t.legs) move += leg.fraction * t.dirSign * (leg.price - t.entryPrice);
  if (t.status === "open") {
    const mark = t.markPrice ?? t.entryPrice;
    move += t.remainingFraction * t.dirSign * (mark - t.entryPrice);
  }
  return move;
}
function tradeNetMovePerOz(t) {
  return tradeGrossMovePerOz(t) - t.costPerOz;
}
function tradeNetR(t) {
  return t.riskUsd > 0 ? tradeNetMovePerOz(t) / t.riskUsd : 0;
}
function directionFromDiff(a, b) {
  if (a > b) return "bullish";
  if (a < b) return "bearish";
  return null;
}
function computeDayBase(prepared, dayKey, asOf) {
  const allClosed = prepared.slice(0, upperBoundTime(prepared, Math.floor(asOf) - M2_INTERVAL_SECONDS));
  let prevDay = priorWeekdayDate(dayKey);
  let pd = statsBetween(allClosed, nyEpoch(prevDay, 0, 0), nyEpoch(addDaysDate(prevDay, 1), 0, 0));
  for (let hop = 0; hop < 10 && !(pd && pd.count >= M2_MIN_DAILY_BARS); hop++) {
    prevDay = priorWeekdayDate(prevDay);
    pd = statsBetween(allClosed, nyEpoch(prevDay, 0, 0), nyEpoch(addDaysDate(prevDay, 1), 0, 0));
  }
  const asianStart = nyEpoch(addDaysDate(dayKey, -1), M2_ASIAN_START_HOUR, 0);
  const midnight = nyEpoch(dayKey, 0, 0);
  const asian5m = allClosed.filter((b) => b.time >= asianStart && b.time < midnight);
  const asianStat = statsBetween(asian5m, asianStart, midnight);
  const arH = asianStat ? asianStat.high : null;
  const arL = asianStat ? asianStat.low : null;
  const midIdx = findTimeIndex(allClosed, midnight);
  const midO = midIdx >= 0 ? allClosed[midIdx].open : null;
  const pdReady = pd !== null && pd.count >= M2_MIN_DAILY_BARS;
  const pdh = pdReady && pd ? pd.high : null;
  const pdl = pdReady && pd ? pd.low : null;
  const lo = statsBetween(allClosed, nyEpoch(prevDay, 2, 0), nyEpoch(prevDay, 5, 0));
  const nyS = statsBetween(allClosed, nyEpoch(prevDay, 7, 0), nyEpoch(prevDay, 16, 0));
  const loHigh = lo && lo.count >= M2_MIN_LO_BARS ? lo.high : null;
  const loLow = lo && lo.count >= M2_MIN_LO_BARS ? lo.low : null;
  const nyHigh = nyS && nyS.count >= M2_MIN_NY_BARS ? nyS.high : null;
  const nyLow = nyS && nyS.count >= M2_MIN_NY_BARS ? nyS.low : null;
  const weekdayHere = weekdayOfDate(dayKey);
  const offsetToMonday = (weekdayHere + 6) % 7;
  const thisMonday = addDaysDate(dayKey, -offsetToMonday);
  const prevMonday = addDaysDate(thisMonday, -7);
  const wk = statsBetween(allClosed, nyEpoch(prevMonday, 0, 0), nyEpoch(thisMonday, 0, 0));
  const weekHigh = wk && wk.count >= 60 ? wk.high : null;
  const weekLow = wk && wk.count >= 60 ? wk.low : null;
  const adrDays = [];
  let cur = dayKey;
  for (let k = 0; k < 5; k++) {
    cur = priorWeekdayDate(cur);
    adrDays.push(cur);
  }
  const adrRanges = [];
  for (const d of adrDays) {
    const st = statsBetween(allClosed, nyEpoch(d, 0, 0), nyEpoch(addDaysDate(d, 1), 0, 0));
    if (st && st.count >= M2_MIN_DAILY_BARS) adrRanges.push(st.high - st.low);
  }
  const adr5 = adrRanges.length === 5 ? adrRanges.reduce((a, b) => a + b, 0) / 5 : null;
  const adr5Detail = adr5 != null ? `Mean H\u2013L of prior 5 Mon\u2013Fri NY days (${adrDays.slice().reverse().map((d) => d.slice(5)).join(", ")}) = $${adr5.toFixed(2)}` : `ADR(5) needs 5 prior Mon\u2013Fri NY days with \u2265${M2_MIN_DAILY_BARS} 5m bars each (have ${adrRanges.length}/5)`;
  const dailyBias = pdReady && pd ? directionFromDiff(pd.close, pd.open) : null;
  const dailyText = pd && pdReady ? `Prior NY day ${prevDay} O ${pd.open.toFixed(2)} \u2192 C ${pd.close.toFixed(2)} (${pd.count} bars)` : `Prior NY day ${prevDay} incomplete (${pd?.count ?? 0} bars \u2014 need \u2265${M2_MIN_DAILY_BARS})`;
  const fourHourBuckets = [];
  for (let back = 3; back >= 1; back--) {
    const d = addDaysDate(dayKey, -back);
    for (const h of [0, 4, 8, 12, 16, 20]) {
      const start = nyEpoch(d, h, 0);
      const end = h === 20 ? nyEpoch(addDaysDate(d, 1), 0, 0) : nyEpoch(d, h + 4, 0);
      if (end > midnight) continue;
      const st = statsBetween(allClosed, start, end);
      if (st && st.count >= 6) fourHourBuckets.push({ start, end, close: st.close });
    }
  }
  fourHourBuckets.sort((a, b) => a.start - b.start);
  const bLast = fourHourBuckets[fourHourBuckets.length - 1] ?? null;
  const bPrev = fourHourBuckets[fourHourBuckets.length - 2] ?? null;
  const fourHourBias = bLast && bPrev ? directionFromDiff(bLast.close, bPrev.close) : null;
  const fourHourText = bLast && bPrev ? `Last closed 4H ${formatClockNy(bLast.start)}\u2013${formatClockNy(bLast.end)} NY C ${bLast.close.toFixed(2)} vs prior 4H C ${bPrev.close.toFixed(2)}` : "Need two NY-aligned 4H buckets (\u22656 closed 5m bars each) before midnight";
  const poolStatus = [
    {
      group: "pdhl",
      label: "PDH / PDL",
      high: pdh,
      low: pdl,
      meta: `${prevDay} NY 00:00\u201324:00 [${pd?.count ?? 0} bars]`,
      highSweptInAsian: arH != null && pdh != null ? arH > pdh : false,
      lowSweptInAsian: arL != null && pdl != null ? arL < pdl : false,
      quietOk: arH != null && arL != null && pdh != null && pdl != null ? arH <= pdh && arL >= pdl : false
    },
    {
      group: "lo",
      label: "Prev London 02\u201305 NY",
      high: loHigh,
      low: loLow,
      meta: `${prevDay} 02:00\u201305:00 NY (${lo?.count ?? 0} bars, need \u2265${M2_MIN_LO_BARS})`,
      highSweptInAsian: arH != null && loHigh != null ? arH > loHigh : false,
      lowSweptInAsian: arL != null && loLow != null ? arL < loLow : false,
      quietOk: arH != null && arL != null && loHigh != null && loLow != null ? arH <= loHigh && arL >= loLow : false
    },
    {
      group: "ny",
      label: "Prev NY 07\u201316 NY",
      high: nyHigh,
      low: nyLow,
      meta: `${prevDay} 07:00\u201316:00 NY (${nyS?.count ?? 0} bars, need \u2265${M2_MIN_NY_BARS})`,
      highSweptInAsian: arH != null && nyHigh != null ? arH > nyHigh : false,
      lowSweptInAsian: arL != null && nyLow != null ? arL < nyLow : false,
      quietOk: arH != null && arL != null && nyHigh != null && nyLow != null ? arH <= nyHigh && arL >= nyLow : false
    }
  ];
  const poolByGroup = new Map(poolStatus.map((p) => [p.group, p]));
  return { allClosed, prevDay, asianStart, midnight, asian5m, asianStat, arH, arL, midO, pd, pdReady, pdh, pdl, loHigh, loLow, nyHigh, nyLow, weekHigh, weekLow, adr5, adr5Detail, dailyBias, dailyText, fourHourBias, fourHourText, poolStatus, poolByGroup };
}
function resolveBias(base, opts) {
  const { dailyBias, dailyText, pd, pdReady, prevDay, fourHourBias, fourHourText } = base;
  let biasDirection = null;
  let biasDetail = "";
  switch (opts.biasSource) {
    case "prev-daily":
      biasDirection = dailyBias;
      biasDetail = dailyBias ? `${dailyText} \u2192 ${dailyBias}` : pd && pdReady ? `Prior NY day ${prevDay} doji (O == C ${pd.open.toFixed(2)}) \u2192 no bias` : `Prior daily bias not ready: ${dailyText}`;
      break;
    case "prev-4h":
      biasDirection = fourHourBias;
      biasDetail = fourHourBias ? `${fourHourText} \u2192 ${fourHourBias}` : fourHourText;
      break;
    case "d4h-agree":
      biasDirection = dailyBias && dailyBias === fourHourBias ? dailyBias : null;
      biasDetail = biasDirection ? `Daily (${dailyBias}) and last closed 4H (${fourHourBias}) agree \u2192 ${biasDirection}` : `Daily (${dailyBias ?? "n/a"}) and 4H (${fourHourBias ?? "n/a"}) do not both agree \u2192 no bias`;
      break;
    case "manual":
      biasDirection = opts.manualBias;
      biasDetail = `Manual bias selected: ${opts.manualBias} (PDF leaves Daily Bias to your HTF read)`;
      break;
  }
  return { biasDirection, biasDetail };
}
function fvgPoolSweep(base, biasDirection, pools, anyPoolSide) {
  const { arH, arL, poolByGroup } = base;
  const fvgSweptLabels = [];
  let fvgPoolDataMissing = [];
  for (const g of pools) {
    const pv = poolByGroup.get(g);
    const hasLevel = pv.high != null && pv.low != null;
    if (!hasLevel) fvgPoolDataMissing.push(pv.label);
    if (arH != null && arL != null && pv.high != null && pv.low != null && biasDirection != null) {
      const sweptHere = anyPoolSide ? arH > pv.high || arL < pv.low : biasDirection === "bullish" ? arL < pv.low : arH > pv.high;
      if (sweptHere) fvgSweptLabels.push(pv.group === "pdhl" ? biasDirection === "bullish" ? "PDL side" : "PDH" : pv.label);
    }
  }
  const fvgPoolSwept = pools.length > 0 && fvgPoolDataMissing.length === 0 && fvgSweptLabels.length > 0;
  return { labels: fvgSweptLabels, missing: fvgPoolDataMissing, swept: fvgPoolSwept };
}
var fvgCandidateMemo = /* @__PURE__ */ new WeakMap();
function selectFvgCandidate(base, biasDirection, tf, skipTouch) {
  const memoKey = `${biasDirection ?? "none"}|${tf}|${skipTouch ? 1 : 0}`;
  let perBase = fvgCandidateMemo.get(base);
  if (!perBase) {
    perBase = /* @__PURE__ */ new Map();
    fvgCandidateMemo.set(base, perBase);
  }
  const hit = perBase.get(memoKey);
  if (hit) return hit;
  const { asian5m, asianStart, midnight, allClosed, midO, asianStat } = base;
  const fvgSec = fvgSecondsFor(tf);
  const series = buildFvgSeries(asian5m, fvgSec);
  const candidates = [];
  let skippedClosedThrough = 0;
  let skippedOffSide = 0;
  let skippedWick = 0;
  if (biasDirection) {
    for (let i = 2; i < series.length; i++) {
      const b1 = series[i - 2];
      const b2 = series[i - 1];
      const b3 = series[i];
      if (b2.time !== b1.time + fvgSec || b3.time !== b2.time + fvgSec) continue;
      if (b1.time < asianStart || b3.time + fvgSec > midnight) continue;
      let lo = 0;
      let hi = 0;
      if (biasDirection === "bullish") {
        if (!(b3.low > b1.high && b2.close > b2.open)) continue;
        lo = b1.high;
        hi = b3.low;
      } else {
        if (!(b3.high < b1.low && b2.close < b2.open)) continue;
        lo = b3.high;
        hi = b1.low;
      }
      if (midO != null) {
        if (biasDirection === "bullish" && lo > midO) {
          skippedOffSide++;
          continue;
        }
        if (biasDirection === "bearish" && hi < midO) {
          skippedOffSide++;
          continue;
        }
      }
      const b3Close = b3.time + fvgSec;
      let closedThrough = false;
      let wickTapped = false;
      let piercedFar = false;
      let extreme = null;
      const startScan = lowerBound(allClosed, b3Close);
      for (let k = startScan; k < allClosed.length; k++) {
        const cb = allClosed[k];
        if (cb.time >= midnight) break;
        if (biasDirection === "bullish" ? cb.close < lo : cb.close > hi) closedThrough = true;
        if (cb.low <= hi && cb.high >= lo) wickTapped = true;
        if (biasDirection === "bullish") {
          extreme = extreme == null ? cb.low : Math.min(extreme, cb.low);
          if (cb.low < lo) piercedFar = true;
        } else {
          extreme = extreme == null ? cb.high : Math.max(extreme, cb.high);
          if (cb.high > hi) piercedFar = true;
        }
      }
      if (closedThrough) {
        skippedClosedThrough++;
        continue;
      }
      if (skipTouch && wickTapped) {
        skippedWick++;
        continue;
      }
      const dist = midO == null ? 0 : midO > hi ? midO - hi : midO < lo ? lo - midO : 0;
      candidates.push({
        timeframe: tf,
        direction: biasDirection,
        lo,
        hi,
        mid: (lo + hi) / 2,
        width: hi - lo,
        b1Time: b1.time,
        confirmTime: b3Close,
        preMidnightWickTapped: wickTapped,
        preMidnightPiercedFar: piercedFar,
        preMidnightExtreme: extreme,
        distanceToOpen: dist
      });
    }
  }
  candidates.sort((a, b) => a.distanceToOpen - b.distanceToOpen || b.confirmTime - a.confirmTime || a.hi - b.hi);
  const chosenFvg = candidates[0] ?? null;
  let fvgRejectNote = "";
  if (!chosenFvg) {
    if (!biasDirection) fvgRejectNote = "No daily bias direction yet";
    else if (!asianStat || asianStat.count < M2_MIN_ASIAN_BARS) fvgRejectNote = "Asian session does not have enough closed 5m bars yet";
    else {
      const parts = [];
      if (skippedClosedThrough) parts.push(`${skippedClosedThrough} closed-through before midnight`);
      if (skippedOffSide) parts.push(`${skippedOffSide} on wrong side of O`);
      if (skippedWick) parts.push(`${skippedWick} already wick-tapped pre-midnight (skipped by setting)`);
      fvgRejectNote = parts.length ? `No qualifying Asian ${tf} FVG (${parts.join(", ")})` : `No bias-aligned Asian ${tf} FVG formed inside 19:00\u201300:00 NY`;
    }
  }
  const result = { chosenFvg, rejectNote: fvgRejectNote, candidatesCount: candidates.length };
  perBase.set(memoKey, result);
  return result;
}
function findLondonSweepBar(allClosed, start, end, level, bullish) {
  for (const b of allClosed) {
    if (b.time < start) continue;
    if (b.time >= end) break;
    if (bullish ? b.low < level : b.high > level) return b;
  }
  return null;
}
function londonWindowStats(allClosed, start, end) {
  let high = null;
  let low = null;
  let count = 0;
  for (const b of allClosed) {
    if (b.time < start) continue;
    if (b.time >= end) break;
    count++;
    high = high == null ? b.high : Math.max(high, b.high);
    low = low == null ? b.low : Math.min(low, b.low);
  }
  return { high, low, count };
}
var londonFvgMemo = /* @__PURE__ */ new WeakMap();
function selectLondonFvgCandidate(base, biasDirection, tf, skipTouch, sweepBar, londonStart, exitTime) {
  const memoKey = `${biasDirection ?? "none"}|${tf}|${skipTouch ? 1 : 0}|${sweepBar.time}`;
  let perBase = londonFvgMemo.get(base);
  if (!perBase) {
    perBase = /* @__PURE__ */ new Map();
    londonFvgMemo.set(base, perBase);
  }
  const hit = perBase.get(memoKey);
  if (hit) return hit;
  const { allClosed, midO } = base;
  const sweepClose = sweepBar.time + M2_INTERVAL_SECONDS;
  const series = buildFvgSeries(allClosed.filter((b) => b.time >= londonStart && b.time < exitTime), fvgSecondsFor(tf));
  const candidates = [];
  let skippedClosedThrough = 0;
  let skippedOffSide = 0;
  let skippedWick = 0;
  if (biasDirection) {
    for (let i = 2; i < series.length; i++) {
      const b1 = series[i - 2];
      const b2 = series[i - 1];
      const b3 = series[i];
      const fvgSec = fvgSecondsFor(tf);
      if (b2.time !== b1.time + fvgSec || b3.time !== b2.time + fvgSec) continue;
      if (b1.time < londonStart || b3.time + fvgSec > exitTime) continue;
      if (b3.time + fvgSec <= sweepClose) continue;
      let lo = 0;
      let hi = 0;
      if (biasDirection === "bullish") {
        if (!(b3.low > b1.high && b2.close > b2.open)) continue;
        lo = b1.high;
        hi = b3.low;
      } else {
        if (!(b3.high < b1.low && b2.close < b2.open)) continue;
        lo = b3.high;
        hi = b1.low;
      }
      if (midO != null) {
        if (biasDirection === "bullish" && lo > midO) {
          skippedOffSide++;
          continue;
        }
        if (biasDirection === "bearish" && hi < midO) {
          skippedOffSide++;
          continue;
        }
      }
      const b3Close = b3.time + fvgSec;
      let closedThrough = false;
      let wickTapped = false;
      let piercedFar = false;
      let extreme = null;
      const startScan = lowerBound(allClosed, b3Close);
      for (let k = startScan; k < allClosed.length; k++) {
        const cb = allClosed[k];
        if (cb.time >= exitTime) break;
        if (biasDirection === "bullish" ? cb.close < lo : cb.close > hi) closedThrough = true;
        if (cb.low <= hi && cb.high >= lo) wickTapped = true;
        if (biasDirection === "bullish") {
          extreme = extreme == null ? cb.low : Math.min(extreme, cb.low);
          if (cb.low < lo) piercedFar = true;
        } else {
          extreme = extreme == null ? cb.high : Math.max(extreme, cb.high);
          if (cb.high > hi) piercedFar = true;
        }
      }
      if (closedThrough) {
        skippedClosedThrough++;
        continue;
      }
      if (skipTouch && wickTapped) {
        skippedWick++;
        continue;
      }
      const dist = midO == null ? 0 : midO > hi ? midO - hi : midO < lo ? lo - midO : 0;
      candidates.push({
        timeframe: tf,
        direction: biasDirection,
        lo,
        hi,
        mid: (lo + hi) / 2,
        width: hi - lo,
        b1Time: b1.time,
        confirmTime: b3Close,
        preMidnightWickTapped: wickTapped,
        preMidnightPiercedFar: piercedFar,
        preMidnightExtreme: extreme,
        distanceToOpen: dist
      });
    }
  }
  candidates.sort((a, b) => a.distanceToOpen - b.distanceToOpen || b.confirmTime - a.confirmTime || a.hi - b.hi);
  const chosenFvg = candidates[0] ?? null;
  let fvgRejectNote = "";
  if (!chosenFvg) {
    if (!biasDirection) fvgRejectNote = "No daily bias direction yet";
    else {
      const parts = [];
      if (skippedClosedThrough) parts.push(`${skippedClosedThrough} closed-through before entry`);
      if (skippedOffSide) parts.push(`${skippedOffSide} on wrong side of O`);
      if (skippedWick) parts.push(`${skippedWick} already wick-tapped (skipped by setting)`);
      fvgRejectNote = parts.length ? `No qualifying post-sweep London ${tf} FVG (${parts.join(", ")})` : `No bias-aligned ${tf} FVG formed after the London sweep`;
    }
  }
  const result = { chosenFvg, rejectNote: fvgRejectNote, candidatesCount: candidates.length };
  perBase.set(memoKey, result);
  return result;
}
function biasBlockKind(base, opts) {
  const fourHourDataMissing = base.fourHourText.startsWith("Need two");
  switch (opts.biasSource) {
    case "prev-daily":
      return base.pdReady ? "setup" : "data";
    case "prev-4h":
      return fourHourDataMissing ? "data" : "setup";
    case "d4h-agree":
      return !base.pdReady || fourHourDataMissing ? "data" : "setup";
    default:
      return "setup";
  }
}
function firstAsianCrossTime(base, level, above) {
  for (const b of base.asian5m) {
    if (above ? b.high > level : b.low < level) return b.time;
  }
  return null;
}
function buildContextBundleFromBase(base, dayKey, opts, asOf, stamps, scope = "full", trace) {
  const { allClosed, prevDay, asianStart, midnight, asianStat, arH, arL, midO, pd, pdReady, pdh, pdl, loHigh, loLow, nyHigh, nyLow, weekHigh, weekLow, adr5, adr5Detail, dailyBias, fourHourBias, dailyText, fourHourText, poolStatus, poolByGroup } = base;
  const judasEnd = stamps?.judasEnd ?? nyEpoch(dayKey, opts.judasEndHour, 0);
  const exitTime = stamps?.exitTime ?? nyEpoch(dayKey, opts.exitHour, 0);
  const asianComplete = asOf >= midnight;
  const phase = asOf < asianStart ? "pre-asian" : asOf < midnight ? "asian" : asOf < judasEnd ? "judas" : asOf < exitTime ? "distribution" : "after-lunch";
  const { biasDirection, biasDetail } = resolveBias(base, opts);
  const wantFvgSelection = scope !== "stophunt";
  const isLondonFvg = opts.fvgSweepMode === "london-range";
  const londonStart = nyEpoch(dayKey, 2, 0);
  const londonEnd = nyEpoch(dayKey, 5, 0);
  const londonRequiredLevel = biasDirection === "bullish" ? arL : biasDirection === "bearish" ? arH : null;
  const londonSweepBar = isLondonFvg && wantFvgSelection && biasDirection && londonRequiredLevel != null ? findLondonSweepBar(allClosed, londonStart, londonEnd, londonRequiredLevel, biasDirection === "bullish") : null;
  const londonStats = isLondonFvg ? londonWindowStats(allClosed, londonStart, londonEnd) : { high: null, low: null, count: 0 };
  const fvgSweep = wantFvgSelection && !isLondonFvg ? fvgPoolSweep(base, biasDirection, opts.fvgPools, opts.fvgAnyPoolSide) : { labels: [], missing: [], swept: false };
  const fvgSweptLabels = isLondonFvg && londonSweepBar ? [`London swept ${biasDirection === "bullish" ? "ARL" : "ARH"} (Asian range)`] : fvgSweep.labels;
  const fvgPoolDataMissing = fvgSweep.missing;
  const fvgPoolSwept = isLondonFvg ? londonSweepBar != null : fvgSweep.swept;
  const fvgSel = !wantFvgSelection ? null : isLondonFvg ? londonSweepBar ? selectLondonFvgCandidate(base, biasDirection, opts.fvgTimeframe, opts.skipPreMidnightFvgTouch, londonSweepBar, londonStart, exitTime) : { chosenFvg: null, rejectNote: "London 02:00\u201305:00 NY did not sweep the Asian range counter-bias side", candidatesCount: 0 } : selectFvgCandidate(base, biasDirection, opts.fvgTimeframe, opts.skipPreMidnightFvgTouch);
  const chosenFvg = fvgSel?.chosenFvg ?? null;
  const fvgRejectNote = fvgSel?.rejectNote ?? "";
  const candidatesCount = fvgSel?.candidatesCount ?? 0;
  const stReasons = [];
  if (!asianComplete) {
    stReasons.push(`Asian 19:00\u201300:00 NY still forming (${asianStat?.count ?? 0}/60 5m bars closed so far)`);
    trace?.({ code: "asian-forming", label: "Asian session still forming", category: "data", detail: `${asianStat?.count ?? 0}/60 5m bars closed so far in 19:00\u201300:00 NY`, price: null, time: asianStart }, "stophunt");
    trace?.({ code: "asian-forming", label: "Asian session still forming", category: "data", detail: `${asianStat?.count ?? 0}/60 5m bars closed so far in 19:00\u201300:00 NY`, price: null, time: asianStart }, "fvg");
  } else if (!asianStat || asianStat.count < M2_MIN_ASIAN_BARS) {
    stReasons.push(`Asian has ${asianStat?.count ?? 0}/60 5m bars (need \u2265${M2_MIN_ASIAN_BARS})`);
    trace?.({ code: "asian-bars", label: "Too few Asian bars", category: "data", detail: `Asian has ${asianStat?.count ?? 0}/60 5m bars (need \u2265${M2_MIN_ASIAN_BARS})`, price: null, time: asianStart }, "stophunt");
    trace?.({ code: "asian-bars", label: "Too few Asian bars", category: "data", detail: `Asian has ${asianStat?.count ?? 0}/60 5m bars (need \u2265${M2_MIN_ASIAN_BARS})`, price: null, time: asianStart }, "fvg");
  }
  if (!biasDirection) {
    stReasons.push(`Daily bias: ${biasDetail}`);
    const kind = biasBlockKind(base, opts);
    const gate = kind === "data" ? { code: "bias-data", label: "No bias \u2014 input data incomplete", category: "data", detail: biasDetail, price: null, time: midnight } : { code: "bias-none", label: "No bias \u2014 market gave no direction", category: "setup", detail: biasDetail, price: null, time: midnight };
    trace?.(gate, "stophunt");
    trace?.(gate, "fvg");
  }
  if (asianComplete && midO == null) {
    stReasons.push("00:00 NY 5m bar (O) not closed in dataset yet");
    trace?.({ code: "open-bar-missing", label: "No 00:00 NY open bar", category: "data", detail: "00:00 NY 5m bar (Daily Open O) not closed in dataset yet", price: null, time: midnight }, "stophunt");
    trace?.({ code: "open-bar-missing", label: "No 00:00 NY open bar", category: "data", detail: "00:00 NY 5m bar (Daily Open O) not closed in dataset yet", price: null, time: midnight }, "fvg");
  }
  for (const g of opts.quietPools) {
    const pv = poolByGroup.get(g);
    if (arH == null || arL == null || pv.high == null || pv.low == null) {
      stReasons.push(`${pv.label} unavailable for quiet check (${pv.meta})`);
      trace?.({ code: "quiet-pool-data", label: "Quiet-check pool level missing", category: "data", detail: `${pv.label} unavailable for quiet check (${pv.meta})`, price: null, time: midnight }, "stophunt");
    } else if (!pv.quietOk) {
      const side = pv.highSweptInAsian ? `above ${pv.high.toFixed(2)} by $${(arH - pv.high).toFixed(2)}` : `below ${pv.low.toFixed(2)} by $${(pv.low - arL).toFixed(2)}`;
      stReasons.push(`Asian was not quiet: AR swept ${pv.label} (${side})`);
      const level = pv.highSweptInAsian ? pv.high : pv.low;
      trace?.({ code: "quiet-swept", label: "Asian not quiet \u2014 pool swept pre-midnight", category: "setup", detail: `Asian range took out ${pv.label} (${side}) before midnight`, price: level, time: firstAsianCrossTime(base, level, pv.highSweptInAsian) ?? midnight }, "stophunt");
    }
  }
  const fvgReasons = [];
  if (!asianComplete) fvgReasons.push(`Asian 19:00\u201300:00 NY still forming (${asianStat?.count ?? 0}/60 closed so far)`);
  else if (!asianStat || asianStat.count < M2_MIN_ASIAN_BARS) fvgReasons.push(`Asian has ${asianStat?.count ?? 0}/60 5m bars (need \u2265${M2_MIN_ASIAN_BARS})`);
  if (!biasDirection) fvgReasons.push(`Daily bias: ${biasDetail}`);
  if (asianComplete && midO == null) fvgReasons.push("00:00 NY 5m bar (O) not closed in dataset yet");
  if (isLondonFvg) {
    if (biasDirection && !londonSweepBar) {
      const bullSideL = biasDirection === "bullish";
      fvgReasons.push(`London 02:00\u201305:00 NY did not sweep ${bullSideL ? "Asian low" : "Asian high"} (counter-bias side of the Asian range)`);
      const fmtLvlL = (v) => v != null ? v.toFixed(2) : "\u2014";
      const crossedL = bullSideL ? londonStats.low != null && londonRequiredLevel != null && londonStats.low < londonRequiredLevel : londonStats.high != null && londonRequiredLevel != null && londonStats.high > londonRequiredLevel;
      trace?.({
        code: "london-no-sweep",
        label: "No London sweep of Asian range",
        category: "setup",
        detail: `London 02:00\u201305:00 NY did not sweep ${bullSideL ? "lows below" : "highs above"} the Asian range${londonRequiredLevel != null ? ` (${londonRequiredLevel.toFixed(2)})` : ""} \xB7 bias ${biasDirection} \xB7 Asian high ${fmtLvlL(arH)} / low ${fmtLvlL(arL)} \xB7 required ${bullSideL ? `low < ${fmtLvlL(londonRequiredLevel)}` : `high > ${fmtLvlL(londonRequiredLevel)}`} \xB7 window ${formatDateTimeNy(londonStart)} \u2192 ${formatClockNy(londonEnd)} NY \xB7 London high ${fmtLvlL(londonStats.high)} / low ${fmtLvlL(londonStats.low)} \xB7 crossed: ${crossedL ? "YES" : "no"}`,
        price: londonRequiredLevel,
        time: londonEnd,
        sweep: { biasDirection, anyPoolSide: false, requiredSide: bullSideL ? "lows" : "highs", poolLabel: "Asian range", poolHigh: arH, poolLow: arL, requiredLevel: londonRequiredLevel, windowStart: londonStart, windowEnd: londonEnd, windowHigh: londonStats.high, windowLow: londonStats.low, crossed: crossedL }
      }, "fvg");
    }
  } else if (opts.fvgPools.length === 0) {
    fvgReasons.push("Select at least one FVG liquidity pool group");
    trace?.({ code: "fvg-no-pools", label: "No FVG pool group selected", category: "config", detail: "Select at least one FVG liquidity pool group", price: null, time: midnight }, "fvg");
  } else if (fvgPoolDataMissing.length > 0) {
    fvgReasons.push(`Selected FVG pool level missing: ${fvgPoolDataMissing.join(", ")}`);
    trace?.({ code: "fvg-pool-data", label: "FVG pool level missing", category: "data", detail: `Selected FVG pool level missing: ${fvgPoolDataMissing.join(", ")}`, price: null, time: midnight }, "fvg");
  } else if (!fvgPoolSwept) {
    fvgReasons.push(opts.fvgAnyPoolSide ? "Asian 19:00\u201300:00 did not take out any selected liquidity pool (FVG branch needs a pool sweep)" : `Asian 19:00\u201300:00 did not sweep counter-bias liquidity (${biasDirection === "bullish" ? "lows below" : "highs above"} of selected pools)`);
    const pv0 = poolByGroup.get(opts.fvgPools[0]);
    const bullSide = biasDirection === "bullish";
    const level = bullSide ? pv0.low : pv0.high;
    const crossedRequired = opts.fvgAnyPoolSide ? arH != null && pv0.high != null && arH > pv0.high || arL != null && pv0.low != null && arL < pv0.low : bullSide ? arL != null && level != null && arL < level : arH != null && level != null && arH > level;
    const fmtLvl = (v) => v != null ? v.toFixed(2) : "\u2014";
    const sweepDetail = `Asian 19:00\u201300:00 NY did not sweep ${bullSide ? "lows below" : "highs above"} ${pv0.label}${level != null ? ` (${level.toFixed(2)})` : ""} \xB7 bias ${biasDirection ?? "none"} \xB7 ${pv0.label} high ${fmtLvl(pv0.high)} / low ${fmtLvl(pv0.low)} \xB7 required ${opts.fvgAnyPoolSide ? "sweep either side" : bullSide ? `low < ${fmtLvl(level)}` : `high > ${fmtLvl(level)}`} \xB7 window ${formatDateTimeNy(asianStart)} \u2192 ${formatClockNy(midnight)} NY \xB7 Asian high ${fmtLvl(arH)} / low ${fmtLvl(arL)} \xB7 crossed: ${crossedRequired ? "YES" : "no"}`;
    trace?.({
      code: "fvg-no-pool-sweep",
      label: "No counter-bias pool sweep in Asian",
      category: "setup",
      detail: sweepDetail,
      price: level,
      time: level != null ? firstAsianCrossTime(base, level, !bullSide) ?? midnight : midnight,
      sweep: { biasDirection, anyPoolSide: opts.fvgAnyPoolSide, requiredSide: opts.fvgAnyPoolSide ? "either" : bullSide ? "lows" : "highs", poolLabel: pv0.label, poolHigh: pv0.high, poolLow: pv0.low, requiredLevel: level, windowStart: asianStart, windowEnd: midnight, windowHigh: arH, windowLow: arL, crossed: crossedRequired }
    }, "fvg");
  }
  if (!chosenFvg) {
    fvgReasons.push(fvgRejectNote || "No FVG candidate");
    trace?.({ code: "fvg-no-candidate", label: "No qualifying Asian FVG", category: "setup", detail: fvgRejectNote || "No FVG candidate", price: null, time: midnight }, "fvg");
  }
  const stOk = stReasons.length === 0;
  const fvgOk = fvgReasons.length === 0;
  const context = {
    dayKey,
    prevDay,
    asianStart,
    midnight,
    judasEnd,
    exitTime,
    asOf,
    phase,
    asianComplete,
    asian: {
      high: arH,
      low: arL,
      mid: arH != null && arL != null ? (arH + arL) / 2 : null,
      width: arH != null && arL != null ? arH - arL : null,
      count: asianStat?.count ?? 0,
      expected: 60
    },
    midO,
    pools: { pdh, pdl, loHigh, loLow, nyHigh, nyLow, weekHigh, weekLow, pdBars: pd?.count ?? 0 },
    bias: {
      direction: biasDirection,
      source: opts.biasSource,
      detail: biasDetail,
      dailyBias,
      fourHourBias,
      dailyText,
      fourHourText
    },
    adr5,
    adr5Detail,
    fvgCandidates: candidatesCount,
    selectedFvg: chosenFvg,
    fvgRejectNote,
    poolStatus,
    fvgSweptLabels,
    stophunt: {
      eligible: stOk,
      reasons: stReasons,
      summary: stOk ? `Asian stayed inside selected pools; Judas must sweep Asian ${biasDirection === "bullish" ? "low (ARL)" : "high (ARH)"}${opts.requireOpenCross ? ` and cross O (${midO?.toFixed(2)}) counter-bias` : ""}, then ${opts.stTrigger === "mss" ? "5m MSS close" : "Turtle Soup close back inside AR"}` : stReasons[0] ?? "Stophunt conditions not met"
    },
    fvg: {
      eligible: fvgOk,
      reasons: fvgReasons,
      summary: fvgOk && chosenFvg ? (isLondonFvg ? `London swept the Asian range counter-bias side \u2192 post-sweep ${chosenFvg.timeframe} ${chosenFvg.direction} FVG ${chosenFvg.lo.toFixed(2)}\u2013${chosenFvg.hi.toFixed(2)} (CE ${chosenFvg.mid.toFixed(2)})` : `Asian swept ${fvgSweptLabels.join(" + ")} \u2192 ${chosenFvg.timeframe} ${chosenFvg.direction} FVG ${chosenFvg.lo.toFixed(2)}\u2013${chosenFvg.hi.toFixed(2)} (CE ${chosenFvg.mid.toFixed(2)})`) + `${chosenFvg.preMidnightWickTapped ? " \xB7 wick tapped pre-midnight" : ""}` : fvgReasons[0] ?? "FVG branch conditions not met"
    }
  };
  const simBars = allClosed.filter((b) => b.time >= midnight && b.time < exitTime);
  return { context, allClosed, simBars };
}
function buildContextBundle(prepared, dayKey, opts, asOf, stamps, scope = "full", trace) {
  return buildContextBundleFromBase(computeDayBase(prepared, dayKey, asOf), dayKey, opts, asOf, stamps, scope, trace);
}
function buildManagementConfig(direction, entry, stop, ctx, opts) {
  const posDir = direction === "bullish" ? 1 : -1;
  const risk = Math.abs(entry - stop);
  const fmtExit = `${String(opts.exitHour).padStart(2, "0")}:00 NY`;
  switch (opts.targetMode) {
    case "ch11":
      return {
        steps: [
          { price: entry + posDir * opts.tp1Usd, fraction: 0.25, closesRest: false, label: `Ch 11 partial +$${opts.tp1Usd}/oz (25%)` },
          { price: entry + posDir * opts.tp2Usd, fraction: 0.75, closesRest: true, label: `Ch 11 main +$${opts.tp2Usd}/oz (remaining 75%)` }
        ],
        targetLabel: `Ch 11: 25% @ +$${opts.tp1Usd}/oz, 75% @ +$${opts.tp2Usd}/oz, flat ${fmtExit}`
      };
    case "fixed-r":
      return {
        steps: [{ price: entry + posDir * opts.targetR * risk, fraction: 1, closesRest: true, label: `${opts.targetR}R target` }],
        targetLabel: `Fixed ${opts.targetR}R ($${(opts.targetR * risk).toFixed(2)}/oz), flat ${fmtExit}`
      };
    case "liquidity": {
      const candidates = direction === "bullish" ? [
        { label: "Asian High (ARH)", price: ctx.asian.high },
        { label: "PDH", price: ctx.pools.pdh },
        { label: "Prior Week High", price: ctx.pools.weekHigh }
      ] : [
        { label: "Asian Low (ARL)", price: ctx.asian.low },
        { label: "PDL", price: ctx.pools.pdl },
        { label: "Prior Week Low", price: ctx.pools.weekLow }
      ];
      const ahead = candidates.filter((c) => c.price != null && posDir * (c.price - entry) > 0).sort((a, b) => posDir * (a.price - entry) - posDir * (b.price - entry));
      const chosen = ahead[0] ?? null;
      return {
        steps: chosen ? [{ price: chosen.price, fraction: 1, closesRest: true, label: `Liquidity target: ${chosen.label}` }] : [],
        targetLabel: chosen ? `Ch 11 liquidity target ${chosen.label} (${chosen.price.toFixed(2)}), flat ${fmtExit}` : `No Ch 11 liquidity pool ahead of entry \u2014 SL or ${fmtExit} flat`
      };
    }
    case "adr5": {
      const level = ctx.adr5 != null && ctx.midO != null ? ctx.midO + posDir * ctx.adr5 : null;
      const ahead = level != null && posDir * (level - entry) > 0;
      return {
        steps: ahead && level != null ? [{ price: level, fraction: 0.7, closesRest: false, label: `5 ADR ref (70% off) @ ${level.toFixed(2)}` }] : [],
        targetLabel: ahead ? `70% off at O \xB1 ADR5 (${level.toFixed(2)}), rest SL / ${fmtExit} (our formula, not TradingView purple band)` : level != null ? `5 ADR ref (${level.toFixed(2)}) already passed at entry \u2014 SL / ${fmtExit} flat` : `5 ADR unavailable (ADR5 missing) \u2014 SL / ${fmtExit} flat`
      };
    }
  }
}
function managePosition(a) {
  const cfg = buildManagementConfig(a.direction, a.entryPrice, a.stopPrice, a.ctx, a.opts);
  const legs = [];
  let rem = 1;
  let stepIdx = 0;
  let tp1Hit = false;
  let status = "open";
  let exitTime = null;
  let exitReason = null;
  let lastBar = null;
  for (let i = a.entrySimIndex; i < a.simBars.length; i++) {
    const b = a.simBars[i];
    if (b.time + M2_INTERVAL_SECONDS > a.simCutoff) break;
    lastBar = b;
    const slHit = a.direction === "bullish" ? b.low <= a.stopPrice : b.high >= a.stopPrice;
    if (slHit) {
      const reason = legs.length > 0 ? "Stop loss on remaining position (SL-first, after earlier partial)" : "Stop loss";
      legs.push({ time: b.time, price: a.stopPrice, fraction: rem, label: reason });
      rem = 0;
      status = "closed";
      exitTime = b.time;
      exitReason = reason;
      break;
    }
    while (stepIdx < cfg.steps.length) {
      const st = cfg.steps[stepIdx];
      if (st.price == null) {
        stepIdx++;
        continue;
      }
      const hit = a.direction === "bullish" ? b.high >= st.price : b.low <= st.price;
      if (!hit) break;
      const frac = st.closesRest ? rem : Math.min(rem, st.fraction);
      legs.push({ time: b.time, price: st.price, fraction: frac, label: st.label });
      if (stepIdx === 0) tp1Hit = true;
      rem = st.closesRest ? 0 : Math.max(0, rem - frac);
      stepIdx++;
      if (rem <= 1e-9 || st.closesRest) {
        status = "closed";
        exitTime = b.time;
        exitReason = st.label;
        break;
      }
    }
    if (status === "closed") break;
  }
  if (status === "open" && a.simCutoff >= a.ctx.exitTime) {
    const closeBar = lastBar;
    const price = closeBar ? closeBar.close : a.entryPrice;
    const label = `Lunch close before ${String(a.opts.exitHour).padStart(2, "0")}:00 NY`;
    legs.push({ time: closeBar ? closeBar.time : a.ctx.exitTime - M2_INTERVAL_SECONDS, price, fraction: rem, label });
    rem = 0;
    status = "closed";
    exitTime = closeBar ? closeBar.time : a.ctx.exitTime - M2_INTERVAL_SECONDS;
    exitReason = label;
  }
  const legFracSum = legs.reduce((s, l) => s + l.fraction, 0);
  const weightedExit = status === "closed" && legs.length && legFracSum > 0 ? legs.reduce((s, l) => s + l.price * l.fraction, 0) / legFracSum : null;
  return {
    dayKey: a.dayKey,
    branch: a.branch,
    branchLabel: a.branch === "fvg" ? `FVG (${a.opts.fvgTimeframe})` : `Stophunt (${a.opts.stTrigger === "mss" ? "MSS" : "Turtle Soup"})`,
    direction: a.direction,
    dirSign: a.direction === "bullish" ? 1 : -1,
    entryStyle: a.entryStyle,
    signalTime: a.signalBarTime,
    entryTime: a.simBars[a.entrySimIndex].time,
    entryPrice: a.entryPrice,
    stopPrice: a.stopPrice,
    riskUsd: Math.abs(a.entryPrice - a.stopPrice),
    costPerOz: a.opts.costPerOz,
    atr5: a.atr5,
    judasExtreme: a.judasExtreme,
    targetLabel: cfg.targetLabel,
    status,
    legs,
    remainingFraction: status === "closed" ? 0 : rem,
    tp1Hit,
    exitTime,
    exitPrice: weightedExit,
    exitReason,
    markPrice: status === "closed" ? null : lastBar?.close ?? a.entryPrice,
    lastEvalTime: lastBar ? lastBar.time : a.simBars[a.entrySimIndex].time,
    fvg: a.fvgMeta
  };
}
function mssClose(bars, gi, direction) {
  if (gi < 3) return false;
  const s = bars[gi];
  const p1 = bars[gi - 1];
  const p2 = bars[gi - 2];
  const p3 = bars[gi - 3];
  if (p1.time !== s.time - 300 || p2.time !== s.time - 600 || p3.time !== s.time - 900) return false;
  if (direction === "bullish") return s.close > Math.max(p1.high, p2.high, p3.high);
  return s.close < Math.min(p1.low, p2.low, p3.low);
}
function atrAtIndex(atrArr, allClosed, gi) {
  if (gi >= 0 && gi < atrArr.length && Number.isFinite(atrArr[gi]) && atrArr[gi] > 0) return atrArr[gi];
  return Math.max(1, gi >= 0 && gi < allClosed.length ? allClosed[gi].high - allClosed[gi].low : 3);
}
function simulateStophunt(bundle, opts, asOf, trace) {
  const { context: ctx, allClosed, simBars } = bundle;
  const label = `Stophunt / Turtle Soup (5m ${opts.stTrigger === "mss" ? "MSS" : "close inside AR"})`;
  const enabled = opts.models !== "fvg";
  const base = { branch: "stophunt", label, enabled, setupEligible: ctx.stophunt.eligible };
  if (!enabled) return { ...base, statusLabel: "OFF", detail: "Models filter is FVG only.", trade: null };
  if (!ctx.stophunt.eligible) {
    return { ...base, statusLabel: "NO SETUP", detail: ctx.stophunt.reasons.join(" \xB7 ") || ctx.stophunt.summary, trade: null };
  }
  const direction = ctx.bias.direction;
  const bull = direction === "bullish";
  const arL = ctx.asian.low;
  const arH = ctx.asian.high;
  const midO = ctx.midO;
  const simCutoff = Math.min(asOf, ctx.exitTime);
  const atrArr = wilderAtrSeries(allClosed, 14);
  let crossedOpen = false;
  let sweptAsian = false;
  let judasExtreme = bull ? Infinity : -Infinity;
  for (let i = 0; i < simBars.length; i++) {
    const b = simBars[i];
    if (b.time + M2_INTERVAL_SECONDS > simCutoff) break;
    if (b.time >= ctx.judasEnd) break;
    if (bull) judasExtreme = Math.min(judasExtreme, b.low);
    else judasExtreme = Math.max(judasExtreme, b.high);
    if (bull ? b.low < midO : b.high > midO) crossedOpen = true;
    if (bull ? b.low < arL : b.high > arH) sweptAsian = true;
    const gi = findTimeIndex(allClosed, b.time);
    const signalReady = b.time + M2_INTERVAL_SECONDS <= ctx.judasEnd && sweptAsian && (!opts.requireOpenCross || crossedOpen) && (opts.stTrigger === "mss" ? mssClose(allClosed, gi, direction) : bull ? b.close > arL : b.close < arH);
    if (!signalReady) continue;
    const next = gi >= 0 && gi + 1 < allClosed.length ? allClosed[gi + 1] : null;
    const atr5 = atrAtIndex(atrArr, allClosed, gi);
    const buffer = opts.stopBufferAtr * atr5;
    const stopApprox = bull ? judasExtreme - buffer : judasExtreme + buffer;
    if (!next || next.time !== b.time + M2_INTERVAL_SECONDS || next.time + M2_INTERVAL_SECONDS > simCutoff || simBars[i + 1]?.time !== next.time) {
      trace?.({ code: "sh-entry-bar-missing", label: "Signal confirmed \u2014 entry bar missing", category: "entry", detail: `${opts.stTrigger === "mss" ? "MSS" : "Turtle Soup"} confirmed on the ${formatDateTimeNy(b.time)} NY bar but the next 5m entry bar is absent/gapped before the cutoff`, price: stopApprox, time: b.time + M2_INTERVAL_SECONDS }, "stophunt");
      return {
        ...base,
        statusLabel: "SIGNAL \u2014 NEXT 5M OPEN",
        detail: `${direction} ${opts.stTrigger === "mss" ? "MSS" : "Turtle Soup"} confirmed on closed 5m (${formatClockNy(b.time)}\u2013${formatClockNy(b.time + 300)} NY). Enters at next 5m open (${formatClockNy(b.time + 300)} NY); stop ref ${stopApprox.toFixed(2)}.`,
        trade: null,
        pendingEntryNote: `Signal confirmed; entry fills at next 5m open (approx SL ${stopApprox.toFixed(2)} until fill bar closes)`
      };
    }
    const entryPrice = next.open;
    const risk = bull ? entryPrice - stopApprox : stopApprox - entryPrice;
    if (!(risk > 1e-4)) {
      trace?.({ code: "sh-gap-past-stop", label: "Next open gapped past stop anchor", category: "entry", detail: "Next 5m open gapped past stop anchor; no trade taken", price: entryPrice, time: next.time }, "stophunt");
      return { ...base, statusLabel: "SKIPPED", detail: "Next 5m open gapped past stop anchor; no trade taken.", trade: null };
    }
    const trade = managePosition({
      dayKey: ctx.dayKey,
      direction,
      entrySimIndex: i + 1,
      entryPrice,
      stopPrice: stopApprox,
      signalBarTime: b.time,
      judasExtreme,
      atr5,
      entryStyle: `${opts.stTrigger === "mss" ? "5m MSS" : "Turtle Soup"} market (next 5m open)`,
      branch: "stophunt",
      fvgMeta: null,
      ctx,
      simBars,
      opts,
      simCutoff
    });
    return {
      ...base,
      statusLabel: trade.status === "open" ? "IN POSITION" : "TRADE CLOSED",
      detail: trade.status === "open" ? `${direction === "bullish" ? "LONG" : "SHORT"} @ ${trade.entryPrice.toFixed(2)} (SL ${trade.stopPrice.toFixed(2)}, risk $${trade.riskUsd.toFixed(2)}/oz) \u2014 open at last closed 5m ${trade.markPrice?.toFixed(2)} (mark ${tradeNetR(trade).toFixed(2)}R net).` : `${direction === "bullish" ? "LONG" : "SHORT"} @ ${trade.entryPrice.toFixed(2)} (${formatClockNy(trade.entryTime)} NY) \u2014 ${trade.exitReason} \u2192 ${tradeNetR(trade).toFixed(2)}R net.`,
      trade
    };
  }
  const windowOver = asOf >= ctx.judasEnd;
  let detail;
  if (sweptAsian) {
    detail = `Judas swept Asian ${bull ? "low" : "high"} (extreme ${judasExtreme.toFixed(2)})${crossedOpen ? ` and crossed O (${midO.toFixed(2)}) counter-bias` : ""}; ` + (windowOver ? `no valid ${opts.stTrigger === "mss" ? "MSS" : "re-entry close"} before ${formatClockNy(ctx.judasEnd)} NY cutoff.` : `waiting for ${opts.stTrigger === "mss" ? "5m MSS close" : `close back inside AR`}${!crossedOpen && opts.requireOpenCross ? " (open cross still pending)" : ""}.`);
  } else {
    detail = windowOver ? `Judas window (00:00\u2013${formatClockNy(ctx.judasEnd)} NY) ended without sweeping Asian ${bull ? "low ARL " + arL.toFixed(2) : "high ARH " + arH.toFixed(2)}.` : `Watching Judas: ${bull ? "low ARL" : "high ARH"} ${bull ? arL.toFixed(2) : arH.toFixed(2)} not swept yet in 00:00\u2013${formatClockNy(ctx.judasEnd)} NY.`;
  }
  if (trace) {
    if (!sweptAsian) trace({ code: "sh-no-sweep", label: "No Judas sweep of Asian range", category: "setup", detail, price: bull ? arL : arH, time: ctx.judasEnd }, "stophunt");
    else if (opts.requireOpenCross && !crossedOpen) trace({ code: "sh-no-cross", label: "No counter-bias cross of Daily Open", category: "setup", detail, price: midO, time: ctx.judasEnd }, "stophunt");
    else trace({ code: "sh-no-trigger", label: opts.stTrigger === "mss" ? "No 5m MSS confirmation" : "No Turtle Soup re-entry close", category: "setup", detail, price: Number.isFinite(judasExtreme) ? judasExtreme : null, time: ctx.judasEnd }, "stophunt");
  }
  return { ...base, statusLabel: windowOver ? "NO ENTRY (WINDOW OVER)" : "WATCHING JUDAS", detail, trade: null };
}
function simulateFvg(bundle, opts, asOf, trace) {
  const { context: ctx, allClosed, simBars } = bundle;
  const label = `FVG ${opts.fvgTimeframe} (${opts.fvgEntry === "mss" ? "5m MSS after touch" : "Limit at CE"})${opts.fvgSweepMode === "london-range" ? " \xB7 London sweep" : ""}`;
  const enabled = opts.models !== "stophunt";
  const base = { branch: "fvg", label, enabled, setupEligible: ctx.fvg.eligible };
  if (!enabled) return { ...base, statusLabel: "OFF", detail: "Models filter is Stophunt only.", trade: null };
  if (!ctx.fvg.eligible || !ctx.selectedFvg) {
    return { ...base, statusLabel: "NO SETUP", detail: ctx.fvg.reasons.filter(Boolean).slice(0, 3).join(" \xB7 ") || ctx.fvg.summary, trade: null };
  }
  const f = ctx.selectedFvg;
  const direction = f.direction;
  const bull = direction === "bullish";
  const midO = ctx.midO;
  const fvgMeta = { timeframe: f.timeframe, lo: f.lo, hi: f.hi, mid: f.mid };
  const simCutoff = Math.min(asOf, ctx.exitTime);
  const atrArr = wilderAtrSeries(allClosed, 14);
  const wickNote = f.preMidnightWickTapped ? opts.fvgSweepMode === "london-range" ? " (note: FVG wick was tapped after confirmation)" : " (note: FVG wick was tapped before midnight)" : "";
  const isLondonFvg = opts.fvgSweepMode === "london-range";
  const londonStart = nyEpoch(ctx.dayKey, 2, 0);
  const londonEnd = nyEpoch(ctx.dayKey, 5, 0);
  const londonSweepBar = isLondonFvg && ctx.asian.low != null && ctx.asian.high != null ? findLondonSweepBar(allClosed, londonStart, londonEnd, bull ? ctx.asian.low : ctx.asian.high, bull) : null;
  const windowEnd = isLondonFvg ? ctx.exitTime : ctx.judasEnd;
  if (opts.fvgEntry === "mss") {
    let crossedOpen = false;
    let fvgTouched = false;
    let judasExtreme = bull ? Infinity : -Infinity;
    for (let i = 0; i < simBars.length; i++) {
      const b = simBars[i];
      if (b.time + M2_INTERVAL_SECONDS > simCutoff) break;
      if (isLondonFvg) {
        if (b.time >= londonStart) {
          if (bull) judasExtreme = Math.min(judasExtreme, b.low);
          else judasExtreme = Math.max(judasExtreme, b.high);
        }
        if (!londonSweepBar || b.time < londonSweepBar.time) continue;
        if (bull ? b.low < midO : b.high > midO) crossedOpen = true;
        if (b.time + M2_INTERVAL_SECONDS >= f.confirmTime && b.low <= f.hi && b.high >= f.lo) fvgTouched = true;
      } else {
        if (b.time >= ctx.judasEnd) break;
        if (bull) judasExtreme = Math.min(judasExtreme, b.low);
        else judasExtreme = Math.max(judasExtreme, b.high);
        if (bull ? b.low < midO : b.high > midO) crossedOpen = true;
        if (b.low <= f.hi && b.high >= f.lo) fvgTouched = true;
      }
      const gi = findTimeIndex(allClosed, b.time);
      const signalReady = (isLondonFvg ? b.time + M2_INTERVAL_SECONDS >= f.confirmTime : b.time + M2_INTERVAL_SECONDS <= ctx.judasEnd) && fvgTouched && (!opts.requireOpenCross || crossedOpen) && mssClose(allClosed, gi, direction);
      if (!signalReady) continue;
      const next = gi >= 0 && gi + 1 < allClosed.length ? allClosed[gi + 1] : null;
      const atr5 = atrAtIndex(atrArr, allClosed, gi);
      const buffer = opts.stopBufferAtr * atr5;
      const anchor = opts.slAnchor === "fvg-edge" ? bull ? f.lo : f.hi : judasExtreme;
      const stopApprox = bull ? anchor - buffer : anchor + buffer;
      if (!next || next.time !== b.time + M2_INTERVAL_SECONDS || next.time + M2_INTERVAL_SECONDS > simCutoff || simBars[i + 1]?.time !== next.time) {
        trace?.({ code: "fvg-entry-bar-missing", label: "Signal confirmed \u2014 entry bar missing", category: "entry", detail: `FVG touch + MSS confirmed on the ${formatDateTimeNy(b.time)} NY bar but the next 5m entry bar is absent/gapped before the cutoff`, price: stopApprox, time: b.time + M2_INTERVAL_SECONDS }, "fvg");
        return {
          ...base,
          statusLabel: "SIGNAL \u2014 NEXT 5M OPEN",
          detail: `${direction} FVG touch + 5m MSS confirmed on closed bar (${formatClockNy(b.time)}\u2013${formatClockNy(b.time + 300)} NY). Enters at next 5m open; SL ref ${stopApprox.toFixed(2)}.`,
          trade: null,
          pendingEntryNote: `FVG MSS signal confirmed; enters at next 5m open (SL ref ${stopApprox.toFixed(2)})`
        };
      }
      const entryPrice = next.open;
      const risk = bull ? entryPrice - stopApprox : stopApprox - entryPrice;
      if (!(risk > 1e-4)) {
        trace?.({ code: "fvg-gap-past-stop", label: "Next open gapped past stop anchor", category: "entry", detail: "Next 5m open gapped past FVG stop anchor; no trade taken", price: entryPrice, time: next.time }, "fvg");
        return { ...base, statusLabel: "SKIPPED", detail: "Next 5m open gapped past FVG stop anchor; no trade taken.", trade: null };
      }
      const trade = managePosition({
        dayKey: ctx.dayKey,
        direction,
        entrySimIndex: i + 1,
        entryPrice,
        stopPrice: stopApprox,
        signalBarTime: b.time,
        judasExtreme,
        atr5,
        entryStyle: `FVG ${f.timeframe} touch + 5m MSS (next 5m open)`,
        branch: "fvg",
        fvgMeta,
        ctx,
        simBars,
        opts,
        simCutoff
      });
      return {
        ...base,
        statusLabel: trade.status === "open" ? "IN POSITION" : "TRADE CLOSED",
        detail: trade.status === "open" ? `${direction === "bullish" ? "LONG" : "SHORT"} @ ${trade.entryPrice.toFixed(2)} (SL ${trade.stopPrice.toFixed(2)}, risk $${trade.riskUsd.toFixed(2)}/oz) \u2014 open at last closed 5m ${trade.markPrice?.toFixed(2)} (mark ${tradeNetR(trade).toFixed(2)}R net).` : `${direction === "bullish" ? "LONG" : "SHORT"} @ ${trade.entryPrice.toFixed(2)} (${formatClockNy(trade.entryTime)} NY) \u2014 ${trade.exitReason} \u2192 ${tradeNetR(trade).toFixed(2)}R net.`,
        trade
      };
    }
    const windowOver = isLondonFvg ? asOf >= ctx.exitTime : asOf >= ctx.judasEnd;
    const missingSteps = [];
    if (opts.requireOpenCross && !crossedOpen) missingSteps.push(`counter-bias cross of O (${midO.toFixed(2)})`);
    if (!fvgTouched) missingSteps.push(`touch of FVG ${f.lo.toFixed(2)}\u2013${f.hi.toFixed(2)}`);
    missingSteps.push(`5m MSS close`);
    const detail = windowOver ? `Window ended without FVG+MSS entry (${missingSteps.join(" / ")} not completed by ${formatClockNy(windowEnd)} NY).${wickNote}` : `${isLondonFvg ? "London setup" : "Judas"} needs ${missingSteps.join(" \u2192 ")}.${wickNote}`;
    if (trace) {
      if (opts.requireOpenCross && !crossedOpen) trace({ code: "fvg-no-cross", label: "No counter-bias cross of Daily Open", category: "setup", detail, price: midO, time: windowEnd }, "fvg");
      else if (!fvgTouched) trace({ code: "fvg-no-touch", label: "FVG never touched in Judas window", category: "setup", detail: isLondonFvg ? `FVG ${f.lo.toFixed(2)}\u2013${f.hi.toFixed(2)} never touched after its ${formatClockNy(f.confirmTime)} NY confirmation` : `FVG ${f.lo.toFixed(2)}\u2013${f.hi.toFixed(2)} never touched in 00:00\u2013${formatClockNy(ctx.judasEnd)} NY`, price: f.mid, time: windowEnd }, "fvg");
      else trace({ code: "fvg-no-mss", label: "No 5m MSS confirmation after FVG touch", category: "setup", detail, price: Number.isFinite(judasExtreme) ? judasExtreme : null, time: windowEnd }, "fvg");
    }
    return { ...base, statusLabel: windowOver ? "NO ENTRY (WINDOW OVER)" : isLondonFvg ? "WATCHING LONDON" : "WATCHING JUDAS", detail, trade: null };
  }
  let order = null;
  for (let i = 0; i < simBars.length; i++) {
    const b = simBars[i];
    if (b.time + M2_INTERVAL_SECONDS > simCutoff) break;
    if (!order) {
      if (!isLondonFvg && (b.time >= ctx.judasEnd || b.time + M2_INTERVAL_SECONDS > ctx.judasEnd)) break;
      if (isLondonFvg && (!londonSweepBar || b.time < londonSweepBar.time || b.time + M2_INTERVAL_SECONDS < f.confirmTime)) continue;
      const crossOpen = bull ? b.low < midO : b.high > midO;
      if (!crossOpen) continue;
      const gi = findTimeIndex(allClosed, b.time);
      const atr5 = atrAtIndex(atrArr, allClosed, gi);
      const buffer = opts.stopBufferAtr * atr5;
      let extreme = bull ? b.low : b.high;
      for (const pb of simBars) {
        if (pb.time >= b.time) break;
        if (isLondonFvg && pb.time < londonStart) continue;
        if (bull) extreme = Math.min(extreme, pb.low);
        else extreme = Math.max(extreme, pb.high);
      }
      const anchor = opts.slAnchor === "fvg-edge" ? bull ? f.lo : f.hi : extreme;
      const stopPrice = bull ? anchor - buffer : anchor + buffer;
      const risk = bull ? f.mid - stopPrice : stopPrice - f.mid;
      if (!(risk > 0.01)) {
        trace?.({ code: "limit-anchor-invalid", label: "Limit SL anchor invalid", category: "entry", detail: "Limit SL anchor sat on wrong side of FVG CE; order skipped", price: f.mid, time: b.time + M2_INTERVAL_SECONDS }, "fvg");
        return { ...base, statusLabel: "NO LIMIT PLACED", detail: "Limit SL anchor sat on wrong side of FVG CE; order skipped.", trade: null };
      }
      order = { placedTime: b.time + M2_INTERVAL_SECONDS, placedBarTime: b.time, stopPrice, atr5 };
      continue;
    }
    if (b.time < order.placedTime) continue;
    if (!isLondonFvg && b.time >= ctx.judasEnd) break;
    const limitHit = bull ? b.low <= f.mid : b.high >= f.mid;
    if (!limitHit) continue;
    const trade = managePosition({
      dayKey: ctx.dayKey,
      direction,
      entrySimIndex: i,
      entryPrice: f.mid,
      stopPrice: order.stopPrice,
      signalBarTime: order.placedBarTime,
      judasExtreme: bull ? f.lo : f.hi,
      atr5: order.atr5,
      entryStyle: `FVG limit at CE (${f.mid.toFixed(2)})`,
      branch: "fvg",
      fvgMeta,
      ctx,
      simBars,
      opts,
      simCutoff
    });
    return {
      ...base,
      statusLabel: trade.status === "open" ? "IN POSITION" : "TRADE CLOSED",
      detail: trade.status === "open" ? `Limit filled @ ${trade.entryPrice.toFixed(2)} (SL ${trade.stopPrice.toFixed(2)}, risk $${trade.riskUsd.toFixed(2)}/oz) \u2014 open at last closed 5m ${trade.markPrice?.toFixed(2)} (mark ${tradeNetR(trade).toFixed(2)}R net).` : `Limit filled @ ${trade.entryPrice.toFixed(2)} (${formatClockNy(trade.entryTime)} NY) \u2014 ${trade.exitReason} \u2192 ${tradeNetR(trade).toFixed(2)}R net.`,
      trade
    };
  }
  if (order && simCutoff < windowEnd) {
    trace?.({ code: "limit-resting", label: "Limit resting \u2014 not yet filled", category: "entry", detail: `Limit at FVG CE ${f.mid.toFixed(2)} armed and resting unfilled at the evaluation cutoff`, price: f.mid, time: order.placedTime }, "fvg");
    return {
      ...base,
      statusLabel: "LIMIT RESTING",
      detail: `Limit at FVG CE ${f.mid.toFixed(2)} active after ${formatClockNy(order.placedTime)} NY close; unfilled order cancels at ${formatClockNy(windowEnd)} NY (${formatClockBorama(windowEnd)} Borama).`,
      trade: null,
      workingOrder: {
        branch: "fvg",
        direction,
        limitPrice: f.mid,
        stopPrice: order.stopPrice,
        placedTime: order.placedTime,
        cancelTime: windowEnd,
        label: `FVG CE limit`
      }
    };
  }
  if (trace) {
    if (order) trace({ code: "limit-unfilled", label: "Limit at CE never filled", category: "entry", detail: `Limit at FVG CE ${f.mid.toFixed(2)} armed at ${formatClockNy(order.placedTime)} NY but price never traded there before the ${formatClockNy(windowEnd)} NY cancel`, price: f.mid, time: windowEnd }, "fvg");
    else trace({ code: "limit-no-arm", label: "Limit never armed \u2014 no cross of Daily Open", category: "setup", detail: `Waiting for Judas to cross Daily Open O (${midO.toFixed(2)}) counter-bias by ${formatClockNy(windowEnd)} NY to arm limit at CE ${f.mid.toFixed(2)}`, price: midO, time: windowEnd }, "fvg");
  }
  return {
    ...base,
    statusLabel: order ? "LIMIT EXPIRED" : "WATCHING JUDAS",
    detail: order ? `FVG limit at CE ${f.mid.toFixed(2)} did not fill before ${formatClockNy(windowEnd)} NY and was cancelled.` : `Waiting for Judas to cross Daily Open O (${midO.toFixed(2)}) counter-bias (${bull ? "below" : "above"} O) by ${formatClockNy(windowEnd)} NY to arm limit at CE ${f.mid.toFixed(2)}.`,
    trade: null
  };
}
function analyzePreparedDay(prepared, dayKey, opts, asOf, stamps, scope = "full", base, trace) {
  const bundle = base ? buildContextBundleFromBase(base, dayKey, opts, asOf, stamps, scope, trace) : buildContextBundle(prepared, dayKey, opts, asOf, stamps, scope, trace);
  const branches = [];
  if (opts.models !== "stophunt") branches.push(simulateFvg(bundle, opts, asOf, trace));
  if (opts.models !== "fvg") branches.push(simulateStophunt(bundle, opts, asOf, trace));
  const trades = branches.map((b) => b.trade).filter((t) => t != null);
  trades.sort((a, b) => a.entryTime - b.entryTime || (a.branch === "fvg" ? -1 : 1));
  const trade = trades[0] ?? null;
  const workingOrder = trade ? null : branches.find((b) => b.workingOrder)?.workingOrder ?? null;
  let statusLabel = "NO SETUP";
  let summaryReason = "";
  const ctx = bundle.context;
  if (trade) {
    statusLabel = trade.status === "open" ? "IN POSITION" : "TRADE CLOSED";
    summaryReason = trade.status === "open" ? `${trade.branchLabel}: ${trade.direction} position open from ${formatClockNy(trade.entryTime)} NY (${trade.entryPrice.toFixed(2)}), SL ${trade.stopPrice.toFixed(2)}, mark at last closed 5m (${trade.markPrice?.toFixed(2)}).` : `${trade.branchLabel}: ${trade.direction} closed (${trade.exitReason}), net ${tradeNetR(trade).toFixed(2)}R after $${trade.costPerOz}/oz cost.`;
  } else if (branches.some((b) => b.pendingEntryNote)) {
    statusLabel = "SETUP SIGNALED";
    summaryReason = branches.find((b) => b.pendingEntryNote)?.pendingEntryNote ?? "Signal confirmed.";
  } else if (workingOrder) {
    statusLabel = "LIMIT RESTING";
    summaryReason = `Limit order working at ${workingOrder.limitPrice.toFixed(2)}, SL ${workingOrder.stopPrice.toFixed(2)}, cancels ${formatClockNy(workingOrder.cancelTime)} NY.`;
  } else if (!ctx.asianComplete) {
    statusLabel = ctx.phase === "pre-asian" ? "BEFORE ASIAN" : "ASIAN FORMING";
    summaryReason = `Session for NY midnight ${dayKey}: Asian 19:00\u201300:00 NY runs ${formatDateTimeNy(ctx.asianStart)} to ${formatDateTimeNy(ctx.midnight)} (${formatClockBorama(ctx.asianStart)}\u2013${formatClockBorama(ctx.midnight)} Borama). Branches confirm on closed 5m bars once midnight arrives.`;
  } else {
    statusLabel = asOf >= ctx.exitTime ? "NO TRADE TODAY" : "NO ENTRY YET";
    summaryReason = branches.length ? branches.map((b) => `${b.branch === "fvg" ? "FVG" : "Stophunt"}: ${b.statusLabel === "NO SETUP" ? b.detail : b.detail}`).join("  |  ") : "No models enabled.";
  }
  return { dayKey, asOf, context: ctx, branches, trade, workingOrder, statusLabel, summaryReason };
}
function classifyTestableDay(prepared, dayKey, opts, dataAsOf, minBarTime) {
  const midnight = nyEpoch(dayKey, 0, 0);
  const asianStart = nyEpoch(addDaysDate(dayKey, -1), M2_ASIAN_START_HOUR, 0);
  const exitTime = nyEpoch(dayKey, opts.exitHour, 0);
  if (exitTime > dataAsOf) {
    return { code: "day-after-data", label: "Session not fully in loaded data", category: "data", detail: `Session needs bars through the ${formatClockNy(exitTime)} NY exit; loaded data ends ${formatDateTimeNy(dataAsOf)} NY`, price: null, time: exitTime };
  }
  if (exitTime <= minBarTime) {
    return { code: "day-before-data", label: "Session before loaded data", category: "data", detail: `Session ends ${formatDateTimeNy(exitTime)} NY, at or before the first loaded bar ${formatDateTimeNy(minBarTime)} NY`, price: null, time: exitTime };
  }
  const asianCount = statsBetween(prepared, asianStart, midnight)?.count ?? 0;
  if (asianCount < M2_MIN_ASIAN_BARS) {
    return { code: "day-asian-bars", label: "Too few Asian-session bars", category: "data", detail: `${asianCount} of 60 5m slots present in 19:00\u201300:00 NY (need \u2265${M2_MIN_ASIAN_BARS})`, price: null, time: asianStart };
  }
  const dayCount = statsBetween(prepared, midnight, exitTime)?.count ?? 0;
  const minDayBars = opts.exitHour * 10;
  if (dayCount < minDayBars) {
    return { code: "day-bars", label: "Too few day-session bars", category: "data", detail: `${dayCount} 5m bars in 00:00\u2013${formatClockNy(exitTime)} NY (need \u2265${minDayBars})`, price: null, time: midnight };
  }
  if (findTimeIndex(prepared, midnight) < 0) {
    return { code: "day-open-bar", label: "No 00:00 NY bar", category: "data", detail: "No 5m bar opens at 00:00 NY (Daily Open missing)", price: null, time: midnight };
  }
  return null;
}
function backtestModule2(bars, options = {}) {
  const opts = resolveModule2Options(options);
  const prepared = prepareModule2Bars(bars);
  const trades = [];
  const reasonCounts = /* @__PURE__ */ new Map();
  const dataAsOf = prepared.length ? prepared[prepared.length - 1].time + M2_INTERVAL_SECONDS : 0;
  let daysTested = 0;
  let firstDay = null;
  let lastDay = null;
  if (prepared.length) {
    const minDate = nyWallParts(prepared[0].time).date;
    const maxDate = nyWallParts(prepared[prepared.length - 1].time).date;
    const minBarTime = prepared[0].time;
    for (let d = minDate; d <= maxDate; d = addDaysDate(d, 1)) {
      if (!isWeekdayDate(d)) continue;
      const exitTime = nyEpoch(d, opts.exitHour, 0);
      if (classifyTestableDay(prepared, d, opts, dataAsOf, minBarTime)) continue;
      const res = analyzePreparedDay(prepared, d, opts, exitTime);
      daysTested++;
      if (res.trade && res.trade.status === "closed") {
        trades.push(res.trade);
        if (!firstDay || d < firstDay) firstDay = d;
        if (!lastDay || d > lastDay) lastDay = d;
      } else {
        const why = res.branches.length ? res.branches.find((b) => b.enabled && b.setupEligible) ? "Setup present but no entry before cutoff" : res.branches[0].detail.slice(0, 90) : "No models enabled";
        reasonCounts.set(why, (reasonCounts.get(why) ?? 0) + 1);
      }
    }
  }
  trades.sort((a, b) => (a.exitTime ?? a.entryTime) - (b.exitTime ?? b.entryTime));
  const n = trades.length;
  const netRs = trades.map(tradeNetR);
  const wins = netRs.filter((r) => r > 0).length;
  const losses = netRs.filter((r) => r < 0).length;
  const sumNetR = netRs.reduce((a, b) => a + b, 0);
  const sumGrossR = trades.reduce((s, t) => s + tradeGrossMovePerOz(t) / t.riskUsd, 0);
  const posSum = netRs.filter((r) => r > 0).reduce((a, b) => a + b, 0);
  const negSumAbs = Math.abs(netRs.filter((r) => r < 0).reduce((a, b) => a + b, 0));
  const profitFactor = negSumAbs > 0 ? posSum / negSumAbs : posSum > 0 ? null : 0;
  let equity = 0;
  let peak = 0;
  let maxDrawdownR = 0;
  for (const r of netRs) {
    equity += r;
    if (equity > peak) peak = equity;
    const dd = peak - equity;
    if (dd > maxDrawdownR) maxDrawdownR = dd;
  }
  const stopsSorted = trades.map((t) => t.riskUsd).sort((a, b) => a - b);
  const medianStopUsd = stopsSorted.length ? stopsSorted.length % 2 ? stopsSorted[(stopsSorted.length - 1) / 2] : (stopsSorted[stopsSorted.length / 2 - 1] + stopsSorted[stopsSorted.length / 2]) / 2 : null;
  const noTradeReasons = [...reasonCounts.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count).slice(0, 4);
  const sampleDay = n ? trades[0].targetLabel : buildManagementConfigLabelPreview(opts);
  return {
    daysTested,
    tradesTaken: n,
    daysNoTrade: daysTested - n,
    wins,
    losses,
    winRate: n ? wins / n * 100 : 0,
    avgNetR: n ? sumNetR / n : 0,
    sumNetR,
    sumGrossR,
    profitFactor,
    maxDrawdownR,
    medianStopUsd,
    tp1Rate: n ? trades.filter((t) => t.tp1Hit).length / n * 100 : 0,
    fvgTrades: trades.filter((t) => t.branch === "fvg").length,
    stTrades: trades.filter((t) => t.branch === "stophunt").length,
    firstDay,
    lastDay,
    costPerOz: opts.costPerOz,
    tpModeLabel: sampleDay,
    universeNote: `Completed Mon\u2013Fri NY sessions with \u2265${M2_MIN_ASIAN_BARS}/60 Asian (19:00\u201300:00 NY) 5m bars and \u2265${opts.exitHour * 10} closed 5m bars in 00:00\u2013${String(opts.exitHour).padStart(2, "0")}:00 NY. Signals on closed 5m; market entries next contiguous 5m open; SL-first on each bar; original SL kept; flat before ${String(opts.exitHour).padStart(2, "0")}:00 NY; $${opts.costPerOz}/oz round-trip cost subtracted once per trade. Max 1 trade/day.`,
    noTradeReasons,
    trades
  };
}
function buildManagementConfigLabelPreview(opts) {
  switch (opts.targetMode) {
    case "ch11":
      return `Ch 11: 25% @ +$${opts.tp1Usd}/oz, 75% @ +$${opts.tp2Usd}/oz, flat ${opts.exitHour}:00 NY`;
    case "fixed-r":
      return `Fixed ${opts.targetR}R target, flat ${opts.exitHour}:00 NY`;
    case "liquidity":
      return `Nearest Ch 11 liquidity pool (Asia H/L, PDH/PDL, Prior Week H/L), flat ${opts.exitHour}:00 NY`;
    case "adr5":
      return `70% at O \xB1 ADR5 reference, rest SL or ${opts.exitHour}:00 NY flat`;
  }
}

// lib/strategySynthesis.ts
function bootstrapNetRci(trades, reps = 5e3, seed = 20261228) {
  const netR = trades.map(tradeNetR).filter((r) => Number.isFinite(r));
  const n = netR.length;
  if (n === 0) {
    return {
      n: 0,
      mean: 0,
      ciLow: 0,
      ciHigh: 0,
      lowerBoundAboveZero: false,
      reps,
      note: "No trades to bootstrap \u2014 cannot compute an expectancy CI."
    };
  }
  if (n < 8) {
    const mean2 = netR.reduce((a, b) => a + b, 0) / n;
    return {
      n,
      mean: mean2,
      ciLow: 0,
      ciHigh: 0,
      lowerBoundAboveZero: false,
      reps,
      note: `Only ${n} trades \u2014 below the bootstrap stability threshold (need \u22658). Fails the significance gate by sample size.`
    };
  }
  let s = seed >>> 0;
  const rand = () => {
    s |= 0;
    s = s + 1831565813 | 0;
    let t = Math.imul(s ^ s >>> 15, 1 | s);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
  const means = new Array(reps);
  for (let r = 0; r < reps; r++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += netR[Math.floor(rand() * n)];
    means[r] = sum / n;
  }
  means.sort((a, b) => a - b);
  const lo = Math.floor(reps * 0.025);
  const hi = Math.min(reps - 1, Math.ceil(reps * 0.975));
  const ciLow = means[lo];
  const ciHigh = means[hi];
  const mean = netR.reduce((a, b) => a + b, 0) / n;
  return {
    n,
    mean,
    ciLow,
    ciHigh,
    lowerBoundAboveZero: ciLow > 0,
    reps,
    note: `${reps}-rep percentile bootstrap of per-trade net-R. CI [${ciLow.toFixed(3)}, ${ciHigh.toFixed(3)}] \u2014 ${ciLow > 0 ? "lower bound > 0 (passes the audit's CI screen)" : "lower bound \u2264 0 (fails the audit's CI screen)"}.`
  };
}

// lib/swarmEngine.ts
function cfgLabel(cfg) {
  const parts = [];
  if (cfg.biasSource) parts.push(`bias=${cfg.biasSource}`);
  if (cfg.models) parts.push(`models=${cfg.models}`);
  if (cfg.fvgTimeframe) parts.push(`tf=${cfg.fvgTimeframe}`);
  if (cfg.fvgEntry) parts.push(`fvgEntry=${cfg.fvgEntry}`);
  if (cfg.fvgSweepMode) parts.push(`fvgSweep=${cfg.fvgSweepMode}`);
  if (cfg.stTrigger) parts.push(`st=${cfg.stTrigger}`);
  if (cfg.judasEndHour != null) parts.push(`cut=${cfg.judasEndHour}`);
  if (cfg.exitHour != null) parts.push(`exit=${cfg.exitHour}`);
  if (cfg.requireOpenCross != null) parts.push(`openx=${cfg.requireOpenCross ? 1 : 0}`);
  if (cfg.slAnchor) parts.push(`sl=${cfg.slAnchor}`);
  if (cfg.stopBufferAtr != null) parts.push(`buf=${cfg.stopBufferAtr}`);
  if (cfg.targetMode) parts.push(`exitM=${cfg.targetMode}`);
  if (cfg.targetR != null) parts.push(`R=${cfg.targetR}`);
  if (cfg.tp1Usd != null) parts.push(`tp1=${cfg.tp1Usd}`);
  if (cfg.tp2Usd != null) parts.push(`tp2=${cfg.tp2Usd}`);
  if (cfg.costPerOz != null) parts.push(`cost=${cfg.costPerOz}`);
  if (cfg.fvgAnyPoolSide) parts.push(`anyside=1`);
  if (cfg.skipPreMidnightFvgTouch) parts.push(`skiptouch=1`);
  return parts.join(" ");
}
function evaluate(bars, cfg) {
  const bt = backtestModule2(bars, cfg);
  const passesTradeGate = bt.tradesTaken >= 30;
  let bootCiLow = null;
  let bootCiHigh = null;
  let bootMean = null;
  let passesExpectancy = false;
  let passesCiGate = false;
  if (passesTradeGate) {
    const boot = bootstrapNetRci(bt.trades, 2e3);
    bootCiLow = boot.ciLow;
    bootCiHigh = boot.ciHigh;
    bootMean = boot.mean;
    passesExpectancy = boot.n > 0 && boot.mean > 0 && (bt.profitFactor ?? 0) > 1;
    passesCiGate = boot.lowerBoundAboveZero;
  }
  return {
    config: cfg,
    label: cfgLabel(cfg),
    trades: bt.tradesTaken,
    winRate: bt.winRate,
    profitFactor: bt.profitFactor,
    avgNetR: bt.avgNetR,
    sumNetR: bt.sumNetR,
    maxDrawdownR: bt.maxDrawdownR,
    tp1Rate: bt.tp1Rate,
    fvgTrades: bt.fvgTrades,
    stTrades: bt.stTrades,
    daysTested: bt.daysTested,
    bootCiLow,
    bootCiHigh,
    bootMean,
    passesTradeGate,
    passesExpectancy,
    passesCiGate,
    passesAll: passesTradeGate && passesExpectancy && passesCiGate
  };
}
function stage1(bars) {
  const results = [];
  const biasSources = ["prev-daily", "prev-4h", "d4h-agree"];
  const models = ["both", "fvg", "stophunt"];
  const timeframes = ["5m", "15m", "30m"];
  const sweepModes = ["asian-pool", "london-range"];
  const triggers = ["mss", "turtle-soup"];
  const openCross = [true, false];
  for (const biasSource of biasSources) {
    for (const model of models) {
      for (const tf of timeframes) {
        for (const sweepMode of sweepModes) {
          for (const trigger of triggers) {
            for (const oc of openCross) {
              const cfg = {
                biasSource,
                models: model,
                fvgTimeframe: tf,
                fvgSweepMode: sweepMode,
                stTrigger: trigger,
                requireOpenCross: oc,
                costPerOz: 0.45
              };
              results.push(evaluate(bars, cfg));
            }
          }
        }
      }
    }
  }
  return results;
}
function stage2(bars, topStructural, topN = 3, grid) {
  const base = topStructural.slice(0, topN);
  const results = [];
  const targetModes = ["ch11", "fixed-r", "liquidity", "adr5"];
  const slAnchors = ["judas-extreme", "fvg-edge"];
  const buffers = grid?.buffers ?? [0, 0.5];
  const costs = grid?.costs ?? [0.3, 0.45, 0.6];
  const tp1s = grid?.tp1s ?? [15, 25, 35];
  const tp2s = grid?.tp2s ?? [35, 45];
  const targetRs = grid?.targetRs ?? [1.5, 2, 3];
  for (const baseCombo of base) {
    const baseCfg = baseCombo.config;
    for (const targetMode of targetModes) {
      for (const slAnchor of slAnchors) {
        for (const buf of buffers) {
          for (const cost of costs) {
            if (targetMode === "ch11") {
              for (const tp1 of tp1s) {
                for (const tp2 of tp2s) {
                  const cfg = {
                    ...baseCfg,
                    targetMode,
                    slAnchor,
                    stopBufferAtr: buf,
                    costPerOz: cost,
                    tp1Usd: tp1,
                    tp2Usd: tp2
                  };
                  results.push(evaluate(bars, cfg));
                }
              }
            } else if (targetMode === "fixed-r") {
              for (const r of targetRs) {
                const cfg = {
                  ...baseCfg,
                  targetMode,
                  slAnchor,
                  stopBufferAtr: buf,
                  costPerOz: cost,
                  targetR: r
                };
                results.push(evaluate(bars, cfg));
              }
            } else {
              const cfg = {
                ...baseCfg,
                targetMode,
                slAnchor,
                stopBufferAtr: buf,
                costPerOz: cost
              };
              results.push(evaluate(bars, cfg));
            }
          }
        }
      }
    }
  }
  return results;
}
function splitHalf(bars) {
  if (bars.length < 2) return { half1: bars, half2: bars };
  const mid = bars[Math.floor(bars.length / 2)].time;
  const half1 = bars.filter((b) => b.time < mid);
  const half2 = bars.filter((b) => b.time >= mid);
  return { half1, half2 };
}
function walkForward(bars, candidates, topN = 20) {
  const { half1, half2 } = splitHalf(bars);
  const out = [];
  for (const cand of candidates.slice(0, topN)) {
    const cfg = cand.config;
    const bt1 = backtestModule2(half1, cfg);
    const bt2 = backtestModule2(half2, cfg);
    const h1Profitable = bt1.tradesTaken >= 10 && bt1.avgNetR > 0 && (bt1.profitFactor ?? 0) > 1;
    const h2Profitable = bt2.tradesTaken >= 10 && bt2.avgNetR > 0 && (bt2.profitFactor ?? 0) > 1;
    out.push({
      label: cand.label,
      h1Trades: bt1.tradesTaken,
      h1AvgNetR: bt1.avgNetR,
      h1PF: bt1.profitFactor,
      h2Trades: bt2.tradesTaken,
      h2AvgNetR: bt2.avgNetR,
      h2PF: bt2.profitFactor,
      bothProfitable: h1Profitable && h2Profitable,
      robust: h1Profitable && h2Profitable
    });
  }
  return out;
}
function runSwarm(rawBars, config = {}) {
  const bars = prepareModule2Bars(rawBars);
  const firstDate = new Date(bars[0].time * 1e3).toISOString();
  const lastDate = new Date(bars[bars.length - 1].time * 1e3).toISOString();
  const s1 = stage1(bars);
  const s1Passing = s1.filter((r) => r.passesAll);
  const s1Ranked = [...s1].sort((a, b) => {
    if (a.passesAll !== b.passesAll) return a.passesAll ? -1 : 1;
    return b.trades - a.trades;
  });
  const topStructuralN = config.stage2TopN ?? 5;
  const topStructural = s1Ranked.slice(0, topStructuralN);
  const s2 = stage2(bars, topStructural, topStructuralN, config.stage2Grid);
  const s2Passing = s2.filter((r) => r.passesAll);
  const allPassing = [...s1Passing, ...s2Passing].sort((a, b) => b.avgNetR - a.avgNetR);
  const wfTopN = config.wfTopN ?? 20;
  const wf = walkForward(bars, allPassing, wfTopN);
  const robust = wf.filter((w) => w.robust);
  const finalRanked = [...allPassing].sort((a, b) => {
    const ra = robust.find((r) => r.label === a.label);
    const rb = robust.find((r) => r.label === b.label);
    if (ra && !rb) return -1;
    if (!ra && rb) return 1;
    return b.avgNetR - a.avgNetR;
  });
  return {
    meta: {
      bars: bars.length,
      firstDate: firstDate.slice(0, 10),
      lastDate: lastDate.slice(0, 10),
      s1Combos: s1.length,
      s2Combos: s2.length,
      passingAll: allPassing.length,
      robust: robust.length,
      generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
      honesty: "In-sample optimization. Walk-forward is a robustness screen, not a fresh OOS holdout. No promotion."
    },
    top10: finalRanked.slice(0, 10),
    robust,
    allPassing: allPassing.slice(0, 100)
  };
}
export {
  runSwarm,
  stage1,
  stage2,
  walkForward
};
