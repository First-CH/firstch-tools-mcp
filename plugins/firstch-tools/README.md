# First CH Tools (Claude plugin)

This plugin adds the **First CH Tools** MCP server to Claude. It exposes the same logic as the free browser tools at [tools.first-ch.com](https://tools.first-ch.com) as MCP tools, aimed at everyday web-production and development work.

## What it does

The server provides tools for, among others:

- **Web and accessibility checks** — WCAG 2.1 contrast ratio, px ⇄ rem/em conversion, HEX/RGB/HSL/OKLCH colour conversion, aspect-ratio sizing, Flexbox / CSS Grid CSS generation
- **SEO and AI-crawler files** — schema.org JSON-LD, `llms.txt`, `robots.txt` with AI-crawler presets, URL parameter editing, URL slugs from Japanese titles, FAQ structured data (FAQPage JSON-LD + Markdown), title/meta-description pixel-width checks for search results
- **Visitors from AI vs from search** — from a GA4 Traffic acquisition CSV, engagement rate, average engagement time and key event rate for the AI Assistant and Organic Search channels side by side, checked against the grand total row
- **Japanese text** — character and X (Twitter) post-weight counting, full-width ⇄ half-width conversion, Japanese era ⇄ Western date conversion, character size and line breaks that fit a long address into a printed box (e.g. gift envelopes, with kanji and formal numerals), encoding and line-ending detection/conversion (UTF-8 / Shift_JIS)
- **Images and documents** — PNG/JPEG → WebP conversion, Marp Markdown → slides (HTML, optional PDF), QR codes, HTML → Markdown, print size ⇄ pixels / DPI, OpenAPI → Markdown reference and TypeScript types
- **Freelance pricing (Japan)** — whether a client actually loses any input tax credit, period by period, when they ask a non-registered freelancer for a price cut under the qualified invoice system, plus a message that asks only the open points
- **Images you post or receive** — API key formats (Google, OpenAI-style, Anthropic, Hugging Face, Replicate) left in the prompt/workflow metadata of a ComfyUI PNG, located by node, with values masked, a heads-up message for the key owner and a copy with the text chunks removed
- **Before you send an AI-drafted reply** — dates, weekdays, times, amounts, quantities, phone numbers and names in the reply that are not in the email you received (or your own facts), plus leftover placeholders such as `[Customer 1]` or XX
- **Choosing an email address** — read-aloud text and length (morae or syllables) for up to five address options, with counts of symbols, repeated characters and digits, and a per-character phonetic-alphabet table
- **Before you send a redacted image** — whether data follows the end of a PNG or JPEG (and how many bytes), reading PNG chunks and JPEG markers in order so an EXIF thumbnail is not mistaken for the end
- **Before you book a flight or apply for ESTA** — compare the name as printed in a passport with up to six spellings letter by letter, and see each difference named and placed (swapped names, space or hyphen, O vs U, N vs M before B/M/P, look-alike characters, titles mixed in)
- **Before an AI reads an application or report** — phrases that read like instructions to an AI (46 English and Japanese phrases) with line numbers, invisible characters with code points, and text hidden in tag characters decoded, plus a check memo and a cleaned copy
- **Planning time off together** — how many days two people with different days off are both off in 2027 (by month), and up to three breaks made with paid leave within each person's leave and a shared limit
- **Reusing last year’s event notice** — every date in the text moved to the same nth weekday of the new year, with Japanese holidays, weekday mismatches and set-up days whose gap changes marked row by row, and the text with only the rows you choose replaced
- **Duty rotas that change after swaps** — a numbered rota (school crossing, rubbish duty) that never breaks the weekdays people cannot do and keeps counts within one, then a new version after each swap with only the changed slots, per-person added and removed days, a share link and .ics files
- **Notes that go with a quote** — assumptions, what is not included, open points, points you decide (discounts, dates) and the reasons, turned into an email body, an approval memo the client can pass to their manager, and Markdown for the client’s AI, with notes on what is missing
- **CSV that garbles in Excel** — detects UTF-8 / UTF-8 with BOM / Shift_JIS and line endings, re-saves as UTF-8 with BOM or Shift_JIS, and lists every character Shift_JIS cannot hold with its Excel cell address and replacement candidates
- **Japanese ad copy before it runs** — wording that often needs review under the PMD Act and the Premiums Act (guarantees, “no side effects”, No.1, “98% satisfied”, disease names, weight-loss and price claims) marked with a one-line reason and the MHLW / CAA source; marks are “to review”, not a legal judgement
- **Which post went far, for you** — from a Meta Business Suite or YouTube Studio export, each post’s number divided by the median of your own posts in the 30 days before, with the top 3
- **A pixel-art picture of your own shop** — a Showa-era shopfront with your shop name on the sign, a noren curtain (5 colours, 4 patterns), 3 buildings and day / dusk / night, as SVG for a social icon or post
- **Shift sheet to calendar** — paste the date row and your own row of a shift sheet (symbols such as 早, 遅, 夜) and get an `.ics` file where a night shift is one event that runs to the next morning
- **Talk share from meeting captions** — give the text of a Teams or Zoom `.vtt` transcript and get, for each speaker, the time spoken and the share of the meeting, of talk time and of characters (counted locally; not a score of how anyone speaks)
- **WordPress export list** — give the path of a WordPress export XML and get counts per status and per year last updated (posts not on the public site, trash excluded) plus the path of a CSV with character counts and empty alt per post (counted locally; no bodies or URLs come back; nothing is installed on the live site)
- **A year of bin days on one page** — collection days for each type from weekly, nth-week and every-other-week rules, with days-off ranges, extra collections and months not yet checked against the city table, plus an .ics with one event per day
- **Internal docs** — near-duplicate pages, orphan pages, inconsistent or outdated terms and broken links in a wiki exported from Notion, Confluence and the like, with suggested fixes
- **Developer utilities** — JSON ⇄ YAML, CSV/TSV ⇄ JSON, Markdown tables, SQL formatting, text/code diffing, cron explanation, Base64/data URIs, HTML escaping, hashing, JWT decoding, User-Agent parsing, UUID (v4/v7)/ULID, Unix time, IP/CIDR calculation, business-day date calculation, case conversion, line operations (dedupe, sort, number), htpasswd generation for Basic auth, test data generation

All of the above run on your machine. In addition:

- **Site checks via apps.first-ch.com (`app_*` tools)** — 49 web apps at [apps.first-ch.com](https://apps.first-ch.com): GEO/AI-search readiness, meta tags, security headers, SSL certificates, DNS, DNS propagation, email DNS (SPF/DKIM/DMARC), domain expiry and availability, lookalike-domain detection against your vendors, redirects, HTTP status, broken links, OGP, headings, structured data, AI-crawler access, robots.txt, sitemaps, hreflang, mixed content, images, photo location data, stock-photo names and photo credits, tech stack, third-party tag inventory, feeds, favicons, brand assets, Japanese readability, FAQ-vs-site and NAP consistency, plus AI-assisted Japanese business-tone and LP-copy checks. **These tools send their input (a URL, domain name or text) to apps.first-ch.com** — see Data handling below.

The full, current tool list with inputs is in the [repository README](https://github.com/First-CH/firstch-tools-mcp#tools).

## Installation

In Claude Code:

```
/plugin marketplace add First-CH/firstch-tools-mcp
/plugin install firstch-tools@first-ch
```

## Where it works

**Claude Code** (and Cowork on the desktop) only. The server is a local stdio process started with `npx`, and the Claude chat apps (claude.ai web, desktop chat and mobile) ignore local MCP servers, so installing the plugin there provides nothing.

## Requirements

- **Node.js 24 or later.** The plugin starts the server with `npx -y @first-ch/tools-mcp@<version>` (the version is pinned in this plugin's `.mcp.json`), so Node.js must be installed even if your Claude client itself does not need it. Older Node versions print an `EBADENGINE` warning, and refuse to start if npm's `engine-strict` is enabled.
- PDF output from `marp_render` additionally needs a locally installed Chrome/Chromium; without one, it returns HTML only.

## Limiting the tool list and workflow prompts

- The server registers every local tool by default. Set `FIRSTCH_TOOLSETS` (comma-separated: `web`, `seo`, `ja`, `image`, `doc`, `dev`, `data`, `apps`) in the server's environment to register only those categories and keep the tool list short. `apps` has an effect only together with `FIRSTCH_ENABLE_APPS=1`. The category list is in the [repository README](https://github.com/First-CH/firstch-tools-mcp#toolsets-firstch_toolsets).
- The server also offers MCP prompts (step-by-step recipes): `image_before_publish`, `reply_before_send`, `ja_copy_check`, and `prelaunch_site_check` (only with `FIRSTCH_ENABLE_APPS=1`). They hand the steps to Claude and run nothing by themselves.

## Example prompts

1. **Contrast check** — "Check whether #767676 text on a #ffffff background passes WCAG AA and AAA."
   Claude calls `contrast_check` and reports the ratio (4.54:1): AA passes for normal text, AAA fails for normal text (passes for large text).
2. **Structured data** — "Create FAQPage JSON-LD for these two questions: 'Do you build WordPress sites?' — 'Yes.' and 'How long does a site take?' — 'About a month.'"
   Claude calls `jsonld_generate` and returns the JSON-LD object plus a ready-to-paste `<script type="application/ld+json">` snippet.
3. **Image optimisation** — "Convert /Users/me/site/images/hero.png to WebP at quality 75."
   Claude calls `webp_convert`, writes `/Users/me/site/images/hero.webp` next to the original and reports the size saving. If `hero.webp` already exists it stops with an error instead of overwriting it, unless you ask it to overwrite.

## Data handling

- **Local tools (every tool without the `app_` prefix) send nothing to First CH or anyone else.** They process the input you give them on your machine and return the result to Claude.
- **The `app_*` tools are different: each call sends its input (the URL, domain name, DKIM selector or text) to First CH's server at apps.first-ch.com**, which processes it and returns the result. The apps store neither the input nor the result. Apps that check a site fetch that site from First CH's server; the two AI apps (`app_tone_check`, `app_lp_persona_check`) pass the text to Cloudflare Workers AI and are rate-limited (5 calls per 10 minutes per IP, 50 calls per day across both). Your public IP reaches apps.first-ch.com as with any web request and is used only for in-memory rate limiting. Do not pass confidential text or URLs to `app_*` tools.
- **Network access by the local tools** happens only (1) when `npx` downloads `@first-ch/tools-mcp` and its dependencies from the npm registry at startup, and (2) when you call `marp_render` with `allowRemote: true`, in which case your local Chrome/Chromium fetches the remote images and stylesheets that your own Markdown references (those URLs reach their hosts). By default `marp_render` loads no web fonts, keeps emoji as text, strips remote `@import`s from the built-in themes and starts Chrome with network access blocked. If you later open an HTML file it produced in a browser, that browser loads any remote images your Markdown links to.
- **Files**: tools read only the paths you pass (`path`, `inputPath`, `paths`, …), and only inside the allowed folders (by default your home, the OS temp directory and the working directory; set `FIRSTCH_TOOLS_MCP_ALLOWED_DIRS` to restrict this to exactly the folders you list — secret locations such as `~/.ssh` and `.env*` files are always refused, and shell start-up files are never written). Tools with `outputPath`/`outputDir`, plus `webp_convert` (next to the input by default) and `marp_render` (next to `inputPath`, or in `<OS temp dir>/firstch-tools-mcp/` when no path is given), write result files. **Existing files are never overwritten unless you pass `overwrite: true`.** Written files are yours; the server does not delete them. These tools are annotated `readOnlyHint: false`, `destructiveHint: true`; all others are `readOnlyHint: true`.
- **No usage data is collected by default.** Only if you set the `FIRSTCH_TOOLS_USAGE_LOG` environment variable to a file path does each tool call append one line (`{ ts, tool, source }` — timestamp, tool name and the fixed value `mcp`) to that local file. Tool inputs are not recorded, and nothing is transmitted.
- Chrome/Chromium for PDFs runs with its sandbox enabled. Only in environments where the sandbox cannot start (for example as root in a container) can you opt out with `MARP_CHROME_NO_SANDBOX=1`.

Details: [PRIVACY.md](./PRIVACY.md).

## Support

- Bugs and questions: [GitHub Issues](https://github.com/First-CH/firstch-tools-mcp/issues)
- Security concerns or anything you'd rather not post publicly: the contact form at [first-ch.com](https://first-ch.com/#contact)

## License

MIT. The bundled WebP codec carries its own licenses (Apache-2.0 and BSD-3-Clause); see the [repository README](https://github.com/First-CH/firstch-tools-mcp#license).

## Publisher

First CH LLC — [first-ch.com](https://first-ch.com)

> `app_*` tools are off by default and only appear when `FIRSTCH_ENABLE_APPS=1` is set; without it, nothing leaves your machine.
