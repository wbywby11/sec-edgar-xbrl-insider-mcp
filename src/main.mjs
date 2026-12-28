import {
  extractXbrlMetrics,
  loadSecTickerMap,
  parseForm4Xml,
  resolveTarget,
  secFetch,
} from "./sec_helpers.mjs"

const CORE_FILING_FORMS = new Set(["10-K", "10-Q", "8-K", "20-F", "6-K"])

function fmtUsd(val) {
  if (val === null || val === undefined || Number.isNaN(val)) return "N/A"
  const abs = Math.abs(val)
  const sign = val < 0 ? "-" : ""
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`
  return `${sign}$${abs.toLocaleString("en-US")}`
}

function buildMarkdownBrief(rec) {
  const lines = [
    `### ${rec.ticker} — ${rec.companyName} (CIK ${rec.cik})`,
    `- **Industry (SIC)**: ${rec.sicDescription || "N/A"} | **Exchanges**: ${(rec.exchanges || []).join(", ") || "N/A"}`,
    `- **Latest FY (${rec.latestAnnualPeriodEnd || "N/A"})**: Revenue ${fmtUsd(rec.annualRevenueUsd)} (${rec.annualRevenueYoYPct !== null ? `${rec.annualRevenueYoYPct >= 0 ? "+" : ""}${rec.annualRevenueYoYPct}% YoY` : "YoY N/A"}) | Net Income ${fmtUsd(rec.annualNetIncomeUsd)} | FCF ${fmtUsd(rec.annualFreeCashFlowUsd)}`,
    `- **Latest Quarter (${rec.latestQuarterPeriodEnd || "N/A"})**: Revenue ${fmtUsd(rec.quarterlyRevenueUsd)} | Net Income ${fmtUsd(rec.quarterlyNetIncomeUsd)}`,
    `- **Balance Sheet**: Cash & ST Inv ${fmtUsd(rec.latestCashUsd)} | Long-Term Debt ${fmtUsd(rec.latestLongTermDebtUsd)}`,
    `- **Recent Form 4 Open-Market Flow**: ${rec.insiderOpenMarketBuys} Buys / ${rec.insiderOpenMarketSells} Sells (Net ${fmtUsd(rec.insiderNetOpenMarketUsd)})`,
  ]
  if (rec.recentFilings?.length) {
    lines.push(
      `- **Recent Core Filings**: ${rec.recentFilings
        .slice(0, 4)
        .map((f) => `${f.form} (${f.filingDate})`)
        .join(", ")}`,
    )
  }
  return lines.join("\n")
}

export async function runSecPipeline(input) {
  const ua = input.secUserAgent || ""
  const includeXbrl = input.includeXbrlFinancials !== false
  const includeForm4 = input.includeInsiderForm4 !== false
  const maxForm4 = Math.min(Math.max(Number(input.maxForm4FilingsPerCompany) || 5, 1), 25)
  const maxFilings = Math.min(Math.max(Number(input.maxRecentFilings) || 6, 1), 30)
  const rawTargets = Array.isArray(input.tickers) && input.tickers.length ? input.tickers : ["NVDA", "AAPL"]

  const tickerMap = await loadSecTickerMap(ua)
  const results = []

  for (const raw of rawTargets) {
    const resolved = resolveTarget(raw, tickerMap)
    if (!resolved) continue
    const { cik10 } = resolved
    const cikNum = Number(cik10)
    const sub = await secFetch(`https://data.sec.gov/submissions/CIK${cik10}.json`, { ua })
    const recent = sub?.filings?.recent || {}
    const forms = recent.form || []
    const accns = recent.accessionNumber || []
    const fDates = recent.filingDate || []
    const rDates = recent.reportDate || []
    const docs = recent.primaryDocument || []

    const recentFilings = []
    const form4Targets = []
    for (let i = 0; i < forms.length; i++) {
      const form = forms[i]
      const accNoHyphen = String(accns[i] || "").replace(/-/g, "")
      const doc = String(docs[i] || "")
      if (CORE_FILING_FORMS.has(form) && recentFilings.length < maxFilings) {
        recentFilings.push({
          form,
          filingDate: fDates[i] || null,
          reportDate: rDates[i] || null,
          accessionNumber: accns[i] || null,
          url: `https://www.sec.gov/Archives/edgar/data/${cikNum}/${accNoHyphen}/${doc}`,
        })
      }
      if (includeForm4 && form === "4" && form4Targets.length < maxForm4 && doc) {
        const rawXmlDoc = doc.replace(/^xsl[^/]+\//i, "")
        form4Targets.push({
          filingDate: fDates[i] || null,
          xmlUrl: `https://www.sec.gov/Archives/edgar/data/${cikNum}/${accNoHyphen}/${rawXmlDoc}`,
        })
      }
      if (recentFilings.length >= maxFilings && (!includeForm4 || form4Targets.length >= maxForm4)) break
    }

    let xbrl = {
      latestAnnualPeriodEnd: null,
      annualRevenueUsd: null,
      annualRevenueYoYPct: null,
      annualNetIncomeUsd: null,
      annualOperatingCashFlowUsd: null,
      annualCapexUsd: null,
      annualFreeCashFlowUsd: null,
      latestQuarterPeriodEnd: null,
      quarterlyRevenueUsd: null,
      quarterlyNetIncomeUsd: null,
      latestCashUsd: null,
      latestLongTermDebtUsd: null,
    }
    if (includeXbrl) {
      const facts = await secFetch(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik10}.json`, { ua }).catch(() => null)
      if (facts) xbrl = extractXbrlMetrics(facts)
    }

    const insiderTransactions = []
    for (const f4 of form4Targets) {
      const xml = await secFetch(f4.xmlUrl, { ua, asText: true }).catch(() => "")
      if (xml && xml.includes("<ownershipDocument")) {
        insiderTransactions.push(...parseForm4Xml(xml, f4.filingDate, f4.xmlUrl))
      }
    }

    let openBuys = 0
    let openSells = 0
    let netOpenUsd = 0
    for (const tx of insiderTransactions) {
      if (tx.code === "P") {
        openBuys += 1
        netOpenUsd += tx.estimatedUsd
      } else if (tx.code === "S") {
        openSells += 1
        netOpenUsd -= tx.estimatedUsd
      }
    }

    const rec = {
      ticker: (sub?.tickers && sub.tickers[0]) || resolved.ticker,
      cik: cik10,
      companyName: sub?.name || resolved.title,
      sic: sub?.sic || null,
      sicDescription: sub?.sicDescription || null,
      exchanges: sub?.exchanges || [],
      ...xbrl,
      insiderOpenMarketBuys: openBuys,
      insiderOpenMarketSells: openSells,
      insiderNetOpenMarketUsd: netOpenUsd,
      insiderTransactions: insiderTransactions.slice(0, 25),
      recentFilings,
    }
    results.push({ ...rec, markdownBrief: buildMarkdownBrief(rec) })
  }
  return results
}

async function main() {
  if (process.argv.includes("--smoke")) {
    const out = await runSecPipeline({ tickers: ["NVDA", "AAPL"], maxForm4FilingsPerCompany: 3, maxRecentFilings: 4 })
    console.log(JSON.stringify(out, null, 2))
    return
  }

  const { Actor } = await import("apify")
  await Actor.init()
  try {
    const input = (await Actor.getInput()) || { tickers: ["NVDA", "AAPL"] }
    const records = await runSecPipeline(input)
    for (const record of records) {
      await Actor.pushData(record)
      if (typeof Actor.charge === "function") {
        await Actor.charge({ eventName: "filing-extracted", count: 1 }).catch(() => {})
      }
    }
    await Actor.setStatusMessage(`Extracted SEC XBRL & Form 4 intelligence for ${records.length} companies.`)
  } finally {
    await Actor.exit()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
