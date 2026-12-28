# SEC EDGAR XBRL Financials & Form 4 Insider Trading (MCP-Ready)

Zero-proxy, official-feed financial intelligence Actor built for **AI Research Agents (MCP)**, **quant equity screens**, and **automated earnings / insider-buying monitors**.

Pulls directly from official **SEC EDGAR (`data.sec.gov`)** endpoints with built-in SEC rate-limit throttling (`<= 5 req/s`) and emits clean JSON plus an **LLM-ready `markdownBrief`** per company:

1. **Standardized XBRL Fundamentals (`10-K` / `10-Q` / `20-F`)** — resolves multi-tag US-GAAP accounting hierarchies into comparable **Annual & Latest Quarterly Revenue, Revenue YoY %, Net Income, Operating Cash Flow, CapEx, Free Cash Flow (FCF), Cash & Short-Term Investments, and Long-Term Debt**.
2. **True Open-Market Form 4 Insider Signal Parser** — fetches raw Form 4 XML (`<ownershipDocument>`) filings and separates high-signal **Open-Market Purchases (`Code P`)** and **Open-Market Sales (`Code S`)** from routine tax withholding (`F`), awards (`A`), and option conversions (`M`), computing net open-market dollar flow and listing officer/director trades.
3. **Direct SEC Archives Filing Links** — returns recent `10-K`, `10-Q`, `8-K`, and `20-F` filing dates, report periods, and direct SEC EDGAR document URLs.

---

## Example Input

```json
{
  "tickers": ["NVDA", "AAPL", "MSFT"],
  "includeXbrlFinancials": true,
  "includeInsiderForm4": true,
  "maxForm4FilingsPerCompany": 5,
  "maxRecentFilings": 6
}
```

## MCP Server Integration (`mcp.apify.com`)

Connect directly from Claude Desktop, Cursor, Windsurf, or any MCP client via Apify's hosted MCP endpoint (`Copy setup for AI` above) to give your AI assistant deterministic, hallucination-free SEC XBRL accounting numbers and Form 4 insider trade verification.
