const DEFAULT_SEC_UA = "SecEdgarXbrlInsiderMcp/1.0 (opensource-research@apify-intel.org)"
const VALID_FORMS = new Set(["10-K", "10-Q", "20-F", "10-K/A", "10-Q/A"])

let lastSecReqAt = 0

export async function secFetch(url, { ua, asText = false } = {}) {
  const waitMs = Math.max(0, 220 - (Date.now() - lastSecReqAt))
  if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs))
  lastSecReqAt = Date.now()

  const res = await fetch(url, {
    headers: {
      "User-Agent": (ua || "").trim() || DEFAULT_SEC_UA,
      Accept: asText ? "application/xml,text/xml,*/*" : "application/json",
    },
    signal: AbortSignal.timeout(25000),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`)
  return asText ? res.text() : res.json()
}

export async function loadSecTickerMap(ua) {
  const data = await secFetch("https://www.sec.gov/files/company_tickers.json", { ua })
  const byTicker = new Map()
  const byCik = new Map()
  for (const item of Object.values(data || {})) {
    if (!item?.cik_str) continue
    const cik10 = String(item.cik_str).padStart(10, "0")
    const ticker = String(item.ticker || "").toUpperCase()
    const entry = { cik10, ticker, title: item.title || ticker }
    if (ticker && !byTicker.has(ticker)) byTicker.set(ticker, entry)
    if (!byCik.has(cik10)) byCik.set(cik10, entry)
  }
  return { byTicker, byCik }
}

export function resolveTarget(raw, tickerMap) {
  const clean = String(raw || "").trim().toUpperCase()
  if (!clean) return null
  if (/^(CIK)?\d{1,10}$/.test(clean)) {
    const cik10 = clean.replace(/\D/g, "").padStart(10, "0")
    return tickerMap.byCik.get(cik10) || { cik10, ticker: `CIK${cik10}`, title: `CIK ${cik10}` }
  }
  return tickerMap.byTicker.get(clean) || null
}

function pickFlowSeries(gaap, tags, minDays, maxDays) {
  const byEnd = new Map()
  for (let prio = 0; prio < tags.length; prio++) {
    const items = gaap?.[tags[prio]]?.units?.USD || []
    for (const row of items) {
      if (!row?.start || !row?.end || typeof row.val !== "number") continue
      if (!VALID_FORMS.has(row.form)) continue
      const days = (Date.parse(row.end) - Date.parse(row.start)) / 86400000
      if (days < minDays || days > maxDays) continue
      const prev = byEnd.get(row.end)
      if (!prev || (prio === prev.prio && String(row.filed) > String(prev.filed))) {
        byEnd.set(row.end, { ...row, prio })
      }
    }
  }
  return [...byEnd.values()].sort((a, b) => String(b.end).localeCompare(String(a.end)))
}

function pickInstantLatest(gaap, tags) {
  const candidates = []
  for (let prio = 0; prio < tags.length; prio++) {
    const items = gaap?.[tags[prio]]?.units?.USD || []
    for (const row of items) {
      if (row?.start || !row?.end || typeof row.val !== "number") continue
      if (!VALID_FORMS.has(row.form)) continue
      candidates.push({ ...row, prio })
    }
  }
  candidates.sort(
    (a, b) => String(b.end).localeCompare(String(a.end)) || a.prio - b.prio || String(b.filed).localeCompare(String(a.filed)),
  )
  return candidates[0] || null
}

export function extractXbrlMetrics(factsJson) {
  const gaap = factsJson?.facts?.["us-gaap"] || factsJson?.facts?.["ifrs-full"] || {}
  const revTags = [
    "RevenueFromContractWithCustomerExcludingAssessedTax",
    "Revenues",
    "SalesRevenueNet",
    "RevenueFromContractWithCustomerIncludingAssessedTax",
    "RevenuesNetOfInterestExpense",
  ]
  const niTags = ["NetIncomeLoss", "ProfitLoss"]
  const ocfTags = [
    "NetCashProvidedByUsedInOperatingActivities",
    "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations",
  ]
  const capexTags = ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"]

  const annualRev = pickFlowSeries(gaap, revTags, 345, 385)
  const annualNi = pickFlowSeries(gaap, niTags, 345, 385)
  const annualOcf = pickFlowSeries(gaap, ocfTags, 345, 385)
  const annualCapex = pickFlowSeries(gaap, capexTags, 345, 385)
  const qtrRev = pickFlowSeries(gaap, revTags, 75, 105)
  const qtrNi = pickFlowSeries(gaap, niTags, 75, 105)

  const latestRev = annualRev[0] || null
  let yoyPct = null
  if (latestRev && latestRev.val !== 0) {
    const t0 = Date.parse(latestRev.end)
    const prior = annualRev.find((r) => {
      const diff = (t0 - Date.parse(r.end)) / 86400000
      return diff >= 330 && diff <= 400 && r.val !== 0
    })
    if (prior) yoyPct = Number((((latestRev.val - prior.val) / Math.abs(prior.val)) * 100).toFixed(2))
  }

  const latestOcf = annualOcf[0] || null
  const matchCapex = latestOcf ? annualCapex.find((c) => c.end === latestOcf.end) : null
  const fcf = latestOcf ? latestOcf.val - (matchCapex ? matchCapex.val : 0) : null
  const cash = pickInstantLatest(gaap, [
    "CashCashEquivalentsAndShortTermInvestments",
    "CashAndCashEquivalentsAtCarryingValue",
  ])
  const debt = pickInstantLatest(gaap, [
    "LongTermDebtNoncurrent",
    "LongTermDebt",
    "LongTermDebtAndCapitalLeaseObligations",
  ])

  return {
    latestAnnualPeriodEnd: latestRev?.end || annualNi[0]?.end || null,
    annualRevenueUsd: latestRev?.val ?? null,
    annualRevenueYoYPct: yoyPct,
    annualNetIncomeUsd: annualNi[0]?.val ?? null,
    annualOperatingCashFlowUsd: latestOcf?.val ?? null,
    annualCapexUsd: matchCapex?.val ?? null,
    annualFreeCashFlowUsd: fcf,
    latestQuarterPeriodEnd: qtrRev[0]?.end || qtrNi[0]?.end || null,
    quarterlyRevenueUsd: qtrRev[0]?.val ?? null,
    quarterlyNetIncomeUsd: qtrNi[0]?.val ?? null,
    latestCashUsd: cash?.val ?? null,
    latestLongTermDebtUsd: debt?.val ?? null,
  }
}

function decodeXml(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
}

function xmlTag(block, tag) {
  const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"))
  return m ? decodeXml(m[1].replace(/<[^>]+>/g, "").trim()) : ""
}

export function parseForm4Xml(xml, filingDate, filingUrl) {
  const ownerNames = [...xml.matchAll(/<rptOwnerName>([^<]+)<\/rptOwnerName>/gi)].map((m) => decodeXml(m[1].trim()))
  const owner = ownerNames.join(" / ") || "Unknown Insider"
  const title = xmlTag(xml, "officerTitle") || (xmlTag(xml, "isDirector") === "1" || /true/i.test(xmlTag(xml, "isDirector")) ? "Director" : "Insider")
  const txBlocks = [...xml.matchAll(/<nonDerivativeTransaction>([\s\S]*?)<\/nonDerivativeTransaction>/gi)]
  return txBlocks.map((m) => {
    const b = m[1]
    const code = xmlTag(b, "transactionCode").toUpperCase()
    const shares = Number(xmlTag(xmlTag(b, "transactionShares") ? `<x>${b}</x>` : b, "value")) || 0
    const sharesVal = Number((b.match(/<transactionShares>[\s\S]*?<value>([^<]+)<\/value>/i) || [])[1]) || shares
    const priceVal = Number((b.match(/<transactionPricePerShare>[\s\S]*?<value>([^<]+)<\/value>/i) || [])[1]) || 0
    const txDate = (b.match(/<transactionDate>[\s\S]*?<value>([^<]+)<\/value>/i) || [])[1]?.trim() || filingDate
    const adCode = (b.match(/<transactionAcquiredDisposedCode>[\s\S]*?<value>([^<]+)<\/value>/i) || [])[1]?.trim().toUpperCase() || ""
    return {
      filingDate,
      transactionDate: txDate,
      owner,
      role: title,
      code,
      acquiredDisposed: adCode,
      shares: sharesVal,
      priceUsd: priceVal,
      estimatedUsd: Math.round(sharesVal * priceVal),
      filingUrl,
    }
  })
}
