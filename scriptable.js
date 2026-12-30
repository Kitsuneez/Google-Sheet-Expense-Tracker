// Your Apps Script web app URL. If you set the API_TOKEN script property,
// append it: ".../exec?Token=YOUR_TOKEN"
const url = "https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec"
const CACHE_FILE = "expense-tracker-cache.json"
const REFRESH_MINUTES = 30
const MAX_CATEGORIES = 8 // four rows of two fit a medium widget

var monokaiPro = [
  '#F8F8F2',
  '#FDFDFD',
  '#FCFCFA',
  '#E0E0E0',
  '#BEBEBE',
  '#A0A0A0',
  '#F5E6CC',
  '#FFD700',
  '#FFEA00',
  '#FFFF33',
  '#ADFF2F',
  '#BFFF80',
  '#98FB98',
  '#66D9EF',
  '#87CEEB',
  '#ADD8E6',
  '#F92672',
  '#FF69B4',
  '#FFB6C1',
  '#E6DB74'
];
const OVER_BUDGET = new Color("#FF5555")
const MUTED = new Color("#8A8F98")
const STALE = new Color("#FFB86C")
const font = new Font("Menlo", 11)
const smallFont = new Font("Menlo", 9)

// In Shortcuts, pass the Apps Script response as the Run Script parameter.
const state = await loadSummary(args.shortcutParameter)
const widget = createWidget(state)
Script.setWidget(widget)
if (config.runsInApp) await widget.presentMedium()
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
        return { summary: parseSummary(cached.raw, cached.savedAt), stale: true, error: error.message }
      } catch (_) { /* fall through */ }
    }
    return { summary: null, stale: true, error: error.message }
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
  if (input && !Array.isArray(input) && input.error) throw new Error(input.error)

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
  return {
    month: meta.month || null,
    categories: pairs.map(([name, spent]) => ({ name, spent, budget: toNumber(budgets[name]), carried: toNumber(carriedOver[name]) || 0 })),
    total,
    budget: toNumber(meta.budget),
    left: toNumber(meta.left),
    fixed: toNumber(meta.fixed),
    lastMonthTotal: toNumber(meta.lastMonthTotal),
    daysLeft: toNumber(meta.daysLeft),
    dailyAverage: toNumber(meta.dailyAverage),
    updated: meta.updated || savedAt || new Date().toISOString()
  }
}

function toNumber(value) {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function money(n) {
  return `~$ ${n.toFixed(2)}`
}

function createWidget(state) {
  const w = new ListWidget()
  const bgColor = new LinearGradient()
  bgColor.colors = [new Color("#29323c"), new Color("#1c1c1c")]
  bgColor.locations = [0.0, 1.0]
  w.backgroundGradient = bgColor
  w.setPadding(12, 10, 10, 12)
  w.spacing = 5
  w.refreshAfterDate = new Date(Date.now() + REFRESH_MINUTES * 60 * 1000)

  const s = state.summary
  if (!s) {
    addLine(w, "Couldn't load expenses", OVER_BUDGET, font)
    addLine(w, state.error || "Unknown error", MUTED, smallFont)
    return w
  }

  // Header: month, days left, and when the data is from.
  const time = new Date(s.updated)
  const stamp = `${state.stale ? "offline" : "updated"} ${time.getHours()}:${String(time.getMinutes()).padStart(2, "0")}`
  const title = [s.month, s.daysLeft != null ? `${s.daysLeft}d left` : null].filter(Boolean).join(" · ")
  const header = w.addStack()
  const left = header.addText(title)
  left.font = smallFont
  left.textColor = MUTED
  header.addSpacer()
  const right = header.addText(stamp)
  right.font = smallFont
  right.textColor = state.stale ? STALE : MUTED

  // Categories: skip $0, biggest first, two per row.
  let cells = s.categories
    .filter(c => c.spent !== 0)
    .sort((a, b) => b.spent - a.spent)
    .map(c => ({ text: pad(c.name, money(c.spent)), over: c.budget != null && c.spent > c.budget + c.carried }))
  if (cells.length > MAX_CATEGORIES) {
    const hidden = cells.length - (MAX_CATEGORIES - 1)
    cells = cells.slice(0, MAX_CATEGORIES - 1).concat([{ text: `+${hidden} more`, over: false }])
  }
  for (let i = 0; i < cells.length; i += 2) addRow(w, cells[i], cells[i + 1])

  w.addSpacer()

  // Footer: up to four figures, most useful first.
  const footer = [{ text: pad("Total", money(s.total)), over: false }]
  if (s.budget != null) {
    const left = s.left != null ? s.left : s.budget - s.total // older backends don't send "left"
    footer.push({ text: pad("Left", money(left)), over: left < 0 })
  }
  if (s.dailyAverage != null) footer.push({ text: pad("Per day", money(s.dailyAverage)), over: false })
  if (s.lastMonthTotal != null) footer.push({ text: pad("Last month", money(s.lastMonthTotal)), over: false })
  if (s.fixed != null) footer.push({ text: pad("Fixed", money(s.fixed)), over: false })
  const shown = footer.slice(0, 4)
  for (let i = 0; i < shown.length; i += 2) addRow(w, shown[i], shown[i + 1])

  return w
}

function pad(first, second){
  let mpad = ' '.repeat(Math.max(1, 14 - first.length))
  let rpad = ' '.repeat(Math.max(1, 18 - second.length))
  return (first + mpad + second + rpad)
}

function addLine(parent, text, color, f) {
  const t = parent.addText(text)
  t.textColor = color
  t.font = f
  return t
}

function nextColor() {
  return new Color(monokaiPro.length > 0 ? monokaiPro.pop() : '#F8F8F2')
}

function addRow(parent, first, second){
  let row = parent.addStack()
  row.spacing = 0;
  for (const cell of [first, second]) {
    if (!cell) continue
    const color = nextColor() // keep the colour sequence even when overriding it
    const text = row.addText(cell.text)
    text.textColor = cell.over ? OVER_BUDGET : color
    text.font = font
  }
}
