// Your Apps Script web app URL. If you set the API_TOKEN script property,
// append it: ".../exec?Token=YOUR_TOKEN"
const url = "https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec"
const PREVIEW = "medium" // what running the script in Scriptable shows: "medium" or "large"
const CACHE_FILE = "expense-tracker-cache.json"
const REFRESH_MINUTES = 30
const FAST_MARGIN = 0.1 // how far spending can run ahead of the month before the warning

// Each colour is light mode first, then dark mode.
const themed = (light, dark) => Color.dynamic(new Color(light), new Color(dark))
const GROUND = themed("#FAFAF7", "#121416")
const TEXT = themed("#17191B", "#F4F5F3")
const MUTED = themed("#5C6267", "#9BA1A6")
const SPENT = themed("#2A2E31", "#DDE0DC")
const TRACK = themed("#D3D6CF", "#3A4045")
const OVER = themed("#C2341A", "#FF8A6B")

// The coloured block: background, text, and the word after the amount.
const STATUS = {
  over: { back: new Color("#B93419"), text: new Color("#FFFFFF"), word: "over" },
  fast: { back: new Color("#FFC54D"), text: new Color("#241A02"), word: "left, going fast" },
  ok: { back: new Color("#7BDDBE"), text: new Color("#0E1F1A"), word: "left" },
  noBudget: { back: new Color("#C9CED2"), text: new Color("#17191B"), word: "spent" }
}

// Widget sizes in points by iPhone screen width. Scriptable doesn't report them.
const WIDGET_SIZES = [
  { screen: 428, width: 364, medium: 170, large: 382 },
  { screen: 414, width: 348, medium: 157, large: 357 },
  { screen: 390, width: 338, medium: 158, large: 354 },
  { screen: 360, width: 321, medium: 148, large: 324 },
  { screen: 0, width: 292, medium: 141, large: 311 }
]

// In Shortcuts, pass the Apps Script response as the Run Script parameter.
const state = await loadSummary(args.shortcutParameter)
const widget = createWidget(state, config.widgetFamily || PREVIEW)
Script.setWidget(widget)
if (config.runsInApp) {
  if (PREVIEW === "large") await widget.presentLarge()
  else await widget.presentMedium()
}
Script.complete()


// Returns { summary, stale, error }. Falls back to the last good summary when offline.
async function loadSummary(input) {
  try {
    const raw = input == null ? await fetchData() : input
    const summary = parseSummary(raw)
    writeCache(raw)
    return { summary, stale: false }
  } catch (error) {
    const cached = readCache()
    if (cached) {
      try {
        return { summary: parseSummary(cached.raw, cached.savedAt), stale: true, error }
      } catch (_) { /* fall through */ }
    }
    console.warn(error.message)
    return { summary: null, stale: true, error }
  }
}

async function fetchData() {
  const request = new Request(url)
  request.timeoutInterval = 20
  return await request.loadJSON()
}

function cachePath() {
  const fm = FileManager.local()
  return fm.joinPath(fm.cacheDirectory(), CACHE_FILE)
}

function writeCache(raw) {
  try {
    FileManager.local().writeString(cachePath(), JSON.stringify({ savedAt: new Date().toISOString(), raw }))
  } catch (_) { /* caching is best effort */ }
}

function readCache() {
  try {
    const fm = FileManager.local()
    const path = cachePath()
    return fm.fileExists(path) ? JSON.parse(fm.readString(path)) : null
  } catch (_) {
    return null
  }
}

// Accepts the full response, its JSON text, or just the data list
// ([category, amount] pairs with the total as the last row).
function parseSummary(input, savedAt) {
  if (typeof input === "string") {
    try {
      input = JSON.parse(input)
    } catch (error) {
      throw new Error('Shortcut input must be valid JSON containing a "data" array.')
    }
  }
  if (input && !Array.isArray(input) && input.error) {
    const refused = new Error(input.error)
    refused.fromWebApp = true
    throw refused
  }

  const rows = Array.isArray(input) ? input : input && input.data
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('Summary must contain a non-empty "data" array with the total as the last row.')
  }
  const pairs = rows.map((row, index) => {
    if (!Array.isArray(row) || row.length < 2 || typeof row[0] !== "string") {
      throw new Error(`Summary row ${index + 1} must be a [category, amount] pair.`)
    }
    const amount = toNumber(row[1])
    if (amount === null) throw new Error(`Summary row ${index + 1} must have a numeric amount.`)
    return [row[0], amount]
  })

  const meta = Array.isArray(input) ? {} : input
  const budgets = meta.budgets || {}
  const carriedOver = meta.carriedOver || {}
  const total = pairs.pop()[1]
  const budget = toNumber(meta.budget)
  const sentLeft = toNumber(meta.left)
  // Older backends don't send "left".
  const left = budget === null ? null : sentLeft === null ? round2(budget - total) : sentLeft
  const summary = {
    month: meta.month || null,
    total,
    budget,
    left,
    carried: budget === null ? 0 : round2(left + total - budget),
    fixed: toNumber(meta.fixed) || 0,
    daysLeft: toNumber(meta.daysLeft),
    daysInMonth: toNumber(meta.daysInMonth),
    updated: meta.updated || savedAt || new Date().toISOString(),
    categories: pairs
      .filter(([, spent]) => spent !== 0) // $0 categories are hidden
      .map(([name, spent]) => {
        const base = toNumber(budgets[name])
        const limit = base === null ? null : base + (toNumber(carriedOver[name]) || 0)
        // Overspent last month by more than this month's budget: only this month's spending counts as over.
        const over = limit === null ? 0 : Math.max(0, round2(spent - Math.max(0, limit)))
        return { name, spent, limit, over }
      })
      .sort((a, b) => b.spent - a.spent)
  }
  summary.status = statusOf(summary)
  return summary
}

// "fast" compares day-to-day spending with how much of the month has passed.
function statusOf(s) {
  if (s.left === null) return STATUS.noBudget
  if (s.left < 0) return STATUS.over
  if (s.left === 0) return { ...STATUS.fast, word: "left" }
  if (s.daysLeft === null || !s.daysInMonth) return STATUS.ok
  const spentShare = (s.total - s.fixed) / (s.budget + s.carried - s.fixed)
  const monthShare = (s.daysInMonth - s.daysLeft) / s.daysInMonth
  return spentShare > monthShare + FAST_MARGIN ? STATUS.fast : STATUS.ok
}

function toNumber(value) {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function round2(n) {
  return Math.round(n * 100) / 100
}

function money(n, decimals = 0) {
  return "$" + Math.abs(n).toFixed(decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ",")
}

// "$120", "$0.40", or "−$12" after a refund.
function spentText(n) {
  return (n < 0 ? "\u2212" : "") + money(n, Math.abs(n) < 0.995 ? 2 : 0)
}

// "+$30", "+$1.2k", or "" when it rounds to nothing.
function overText(n) {
  if (n < 0.5) return ""
  return n < 999.5 ? "+" + money(n) : "+$" + (n / 1000).toFixed(1).replace(/\.0$/, "") + "k"
}

// "December 2026" -> "December"
function monthName(s) {
  return s.month ? s.month.split(" ")[0] : "This month"
}

// Short name of the month before, such as "Nov".
function previousMonth(s) {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
  const index = months.indexOf(monthName(s).slice(0, 3))
  return index < 0 ? "last month" : months[(index + 11) % 12]
}

// Days left, or when the numbers are from if they couldn't be refreshed.
function timeText(s, stale) {
  if (stale) {
    const saved = new Date(s.updated)
    const pad = n => String(n).padStart(2, "0")
    const today = saved.toDateString() === new Date().toDateString()
    const date = `${saved.getDate()} ${saved.toDateString().slice(4, 7)}`
    return "Offline, " + (today ? `${pad(saved.getHours())}:${pad(saved.getMinutes())}` : date)
  }
  if (s.daysLeft === null) return ""
  if (s.daysLeft === 0) return "last day"
  return `${s.daysLeft} ${s.daysLeft === 1 ? "day" : "days"} left`
}

// "$320 spent", "of $900", "−$40 from Dec"
function budgetLines(s) {
  if (s.budget === null) return []
  const lines = [`${money(s.total)} spent`, `of ${money(s.budget)}`]
  if (Math.abs(s.carried) >= 0.5) {
    lines.push(`${s.carried < 0 ? "\u2212" : "+"}${money(s.carried)} from ${previousMonth(s)}`)
  }
  return lines
}


function createWidget(state, family) {
  const w = new ListWidget()
  w.setPadding(0, 0, 0, 0) // the coloured block runs to the edges
  w.backgroundColor = GROUND
  w.refreshAfterDate = new Date(Date.now() + REFRESH_MINUTES * 60 * 1000)

  const screen = Device.screenSize()
  const screenWidth = Math.min(screen.width, screen.height)
  const size = WIDGET_SIZES.find(s => screenWidth >= s.screen)

  if (!state.summary) addError(w, state.error)
  else if (family === "small") addSmall(w, state)
  else if (family === "large") addLarge(w, state, size)
  else addMedium(w, state, size)
  return w
}

// Coloured block on the left, categories on the right.
function addMedium(w, state, size) {
  const s = state.summary
  const fit = size.width >= 360
    ? { block: 122, side: 16, gap: 12, right: 14, top: 13, hero: 28, font: 13, name: 90, spent: 36, over: 38 }
    : size.width >= 338
      ? { block: 112, side: 15, gap: 11, right: 13, top: 12, hero: 26, font: 12, name: 83, spent: 33, over: 35 }
      : { block: 108, side: 14, gap: 10, right: 12, top: 11, hero: 25, font: 11, name: 76, spent: 31, over: 33 }

  const row = w.addStack()
  const block = row.addStack()
  block.size = new Size(fit.block, 0)
  block.backgroundColor = s.status.back
  block.addSpacer(fit.side)
  addStatus(block, state, fit)
  block.addSpacer()

  row.addSpacer(fit.gap)
  const list = row.addStack()
  list.layoutVertically()
  list.addSpacer(fit.top)
  const width = size.width - fit.block - fit.gap - fit.right
  addCategories(list, s, { ...fit, width, rows: 8, height: (size.medium - fit.top * 2) / 8 })
  list.addSpacer()
  row.addSpacer()
}

// Coloured block across the top, up to 11 categories below.
function addLarge(w, state, size) {
  const s = state.summary
  const side = 16
  const blockHeight = 92
  const block = w.addStack()
  block.layoutVertically()
  block.size = new Size(0, blockHeight)
  block.backgroundColor = s.status.back
  block.addSpacer(14)
  const title = block.addStack()
  title.addSpacer(side)
  const heading = [monthName(s), timeText(s, state.stale)].filter(Boolean).join(", ")
  addText(title, heading, Font.semiboldSystemFont(13), s.status.text)
  title.addSpacer()
  block.addSpacer()
  const line = block.addStack()
  line.bottomAlignContent()
  line.addSpacer(side)
  addAmount(line, s, 34)
  line.addSpacer(6)
  const word = line.addStack()
  word.layoutVertically()
  addText(word, s.status.word, Font.semiboldSystemFont(14), s.status.text)
  word.addSpacer(4) // lines the word up with the amount
  line.addSpacer(8)
  const details = line.addStack()
  details.layoutVertically()
  for (const text of budgetLines(s)) {
    const detail = details.addStack()
    detail.addSpacer()
    addText(detail, text, Font.mediumSystemFont(11), s.status.text)
  }
  line.addSpacer(side)
  block.addSpacer(12)

  const body = w.addStack()
  body.addSpacer(side)
  const list = body.addStack()
  list.layoutVertically()
  list.addSpacer(11)
  addCategories(list, s, {
    font: 13, name: 100, spent: 40, over: 44, rows: 11,
    width: size.width - side * 2,
    height: (size.large - blockHeight - 22) / 11
  })
  list.addSpacer()
  body.addSpacer()
}

// Just the coloured block.
function addSmall(w, state) {
  w.backgroundColor = state.summary.status.back
  const row = w.addStack()
  row.addSpacer(16)
  addStatus(row, state, { top: 14, hero: 30 })
  row.addSpacer()
}

function addStatus(parent, state, fit) {
  const s = state.summary
  const color = s.status.text
  const column = parent.addStack()
  column.layoutVertically()
  column.addSpacer(fit.top)
  addText(column, monthName(s), Font.semiboldSystemFont(12), color)
  const time = timeText(s, state.stale)
  if (time) addText(column, time, Font.mediumSystemFont(11), color)
  column.addSpacer()
  addAmount(column, s, fit.hero)
  const word = s.status.word
  addText(column, word, Font.semiboldSystemFont(word.length > 5 ? 11.5 : 14), color)
  column.addSpacer()
  for (const text of budgetLines(s)) addText(column, text, Font.mediumSystemFont(11), color)
  column.addSpacer(fit.top)
}

// Dollars large, cents small. Longer amounts use a smaller size so they fit.
function addAmount(parent, s, size) {
  const [dollars, cents] = money(s.left === null ? s.total : s.left, 2).split(".")
  const font = dollars.length > 6 ? size - 9 : dollars.length > 4 ? size - 5 : size
  const line = parent.addStack()
  line.bottomAlignContent()
  addText(line, dollars, Font.boldSystemFont(font), s.status.text)
  const small = line.addStack()
  small.layoutVertically()
  addText(small, "." + cents, Font.boldSystemFont(Math.round(font * 0.55)), s.status.text)
  small.addSpacer(Math.round(font * 0.09)) // lines the cents up with the dollars
}

function addCategories(list, s, fit) {
  if (s.categories.length === 0) {
    addText(list, "Nothing spent yet", Font.mediumSystemFont(13), MUTED)
    return
  }
  let rows = s.categories
  if (rows.length > fit.rows) {
    const rest = rows.slice(fit.rows - 1)
    const sum = key => rest.reduce((total, c) => total + c[key], 0)
    rows = rows.slice(0, fit.rows - 1)
      .concat({ name: `${rest.length} more`, spent: sum("spent"), over: sum("over"), limit: null, more: true })
  }
  // Amounts of $1,000 or more need wider columns, which shortens the bars.
  const wide = key => rows.some(c => c[key] >= 999.5)
  const spentWidth = wide("spent") ? Math.round(fit.font * 3.6) : fit.spent
  const overWidth = wide("over") ? Math.round(fit.font * 3.5) : fit.over
  const barWidth = fit.width - fit.name - spentWidth - overWidth - 8

  for (const c of rows) {
    const line = list.addStack()
    line.size = new Size(fit.width, fit.height)
    line.centerAlignContent()
    const color = c.more ? MUTED : TEXT
    addCell(line, c.name, fit.name, Font.mediumSystemFont(fit.font), color, "left")
    addCell(line, spentText(c.spent), spentWidth, Font.semiboldSystemFont(fit.font), color, "right")
    addCell(line, overText(c.over), overWidth, Font.semiboldSystemFont(fit.font), OVER, "right")
    const usedUp = c.limit !== null && c.limit < 0
    line.addSpacer(usedUp ? 3 : 8)
    if (usedUp) {
      // Last month used up this budget, so there's no bar to fill.
      addCell(line, `${previousMonth(s)} \u2212${money(c.limit).slice(1)}`, barWidth + 5, Font.mediumSystemFont(11), MUTED, "right")
    } else if (c.limit !== null && barWidth >= 16) {
      addBar(line, c, barWidth)
    } else {
      line.addSpacer()
    }
  }
}

function addCell(parent, text, width, font, color, align) {
  const cell = parent.addStack()
  cell.size = new Size(width, 0)
  if (align === "right") cell.addSpacer()
  if (text) addText(cell, text, font, color)
  if (align === "left") cell.addSpacer()
}

// Within budget: filled in proportion to the budget. Over: the whole bar is the
// spending, split into the part the budget covered and the part beyond it.
function addBar(parent, c, width) {
  const height = 5
  const isOver = c.over >= 0.5
  const share = isOver ? c.limit / c.spent : c.limit > 0 ? Math.max(0, c.spent) / c.limit : 1
  const filled = Math.min(isOver ? width - 4 : width, Math.max(isOver ? 0 : 2, Math.round(width * share)))
  const bar = parent.addStack()
  bar.size = new Size(width, height)
  bar.cornerRadius = height / 2
  if (!isOver) bar.backgroundColor = TRACK
  addSegment(bar, filled, height, SPENT)
  if (isOver) {
    if (filled > 0) bar.addSpacer(1)
    addSegment(bar, width - filled - (filled > 0 ? 1 : 0), height, OVER)
  } else {
    bar.addSpacer()
  }
}

function addSegment(bar, width, height, color) {
  if (width <= 0) return
  const segment = bar.addStack()
  segment.size = new Size(width, height)
  segment.backgroundColor = color
  segment.addSpacer()
}

function addError(w, error) {
  w.setPadding(16, 16, 16, 16)
  addText(w, "Couldn't load expenses", Font.semiboldSystemFont(15), TEXT)
  w.addSpacer(6)
  const help = error && error.fromWebApp
    ? `The web app replied: ${error.message}`
    : "Check your internet connection. If that's fine, check the web app address at the top of the script."
  addText(w, help, Font.mediumSystemFont(12), MUTED, 5)
  w.addSpacer()
}

function addText(parent, text, font, color, lines = 1) {
  const t = parent.addText(text)
  t.font = font
  t.textColor = color
  t.lineLimit = lines
  t.minimumScaleFactor = 0.8
  return t
}
