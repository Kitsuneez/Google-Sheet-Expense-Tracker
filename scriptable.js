// Your Apps Script web app URL. If you set the API_TOKEN script property,
// append it: ".../exec?Token=YOUR_TOKEN"
const url = "https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec"
const SHEET_URL = "" // optional: your Google Sheet link, opened when you tap the widget
const UPDATE_URL = "" // optional: where to get new versions of this script, so it updates itself
const FIXED_COSTS = ["Rent"] // always use their full budget, so they get no "$5 left" warning
const PREVIEW = "medium" // what running the script in Scriptable shows: "medium" or "large"
const CACHE_FILE = "expense-tracker-cache.json"
const REFRESH_MINUTES = 30
const UPDATE_DAYS = 30 // how often to look for a new version
const RETRY_HOURS = 1 // how often to look after a failed update, or while the widget isn't working
const SETTINGS = ["url", "SHEET_URL", "UPDATE_URL", "FIXED_COSTS", "PREVIEW"] // yours are kept in an update
const NEARLY_USED = 0.9 // share of a category budget that brings up "$5 left"
const FAST_MARGIN = 0.1 // how far spending can run ahead of the month before the warning

// Each colour is light mode first, then dark mode.
const themed = (light, dark) => Color.dynamic(new Color(light), new Color(dark))
const GROUND = themed("#FAFAF7", "#121416")
const TEXT = themed("#17191B", "#F4F5F3")
const MUTED = themed("#5C6267", "#9BA1A6")
const LINE = themed("#E3E5DF", "#282C30")
const OVER = themed("#C2341A", "#FF8A6B")

// The coloured block: background, text, the word after the amount, and a warning.
const STATUS = {
  over: { back: new Color("#B93419"), text: new Color("#FFFFFF"), word: "over" },
  fast: { back: new Color("#FFC54D"), text: new Color("#241A02"), word: "left", warning: "Going fast" },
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
const { widget, working } = await buildWidget()
Script.setWidget(widget)
if (UPDATE_URL) await updateScript(working)
if (config.runsInApp) {
  if (PREVIEW === "large") await widget.presentLarge()
  else await widget.presentMedium()
}
Script.complete()


async function buildWidget() {
  try {
    const state = await loadSummary(args.shortcutParameter)
    const widget = createWidget(state, config.widgetFamily || PREVIEW)
    return { widget, working: !state.stale }
  } catch (error) {
    const widget = new ListWidget()
    widget.addText(`Widget error: ${error.message}`)
    return { widget, working: false } // still looks for an update, which may fix it
  }
}

// Replaces this script with the version at UPDATE_URL, keeping your settings.
// The next run uses it. The old version is saved beside it as a backup.
async function updateScript(working) {
  try {
    const path = module.filename
    if (path.endsWith("(backup).js")) return
    const local = FileManager.local()
    const notePath = local.joinPath(local.cacheDirectory(), "expense-tracker-update.txt")
    const note = result => local.writeString(notePath, `${Date.now()} ${result}`)
    const [checked, result] = local.fileExists(notePath) ? local.readString(notePath).split(" ") : []
    const hours = working && result === "ok" ? UPDATE_DAYS * 24 : RETRY_HOURS
    if (!config.runsInApp && Date.now() - (Number(checked) || 0) < hours * 60 * 60 * 1000) return
    note("failed") // until the update finishes

    const request = new Request(UPDATE_URL)
    request.timeoutInterval = 8
    const latest = await request.loadString()
    if (request.response.statusCode !== 200) throw new Error(`the download failed with status ${request.response.statusCode}.`)

    const files = local.isFileStoredIniCloud(path) ? FileManager.iCloud() : local
    const current = files.readString(path)
    const updated = withSettings(latest.replace(/\r\n/g, "\n"), current)
    if (updated.trim() !== current.trim()) {
      checkCode(updated)
      files.writeString(path.replace(/\.js$/, " (backup).js"), current)
      files.writeString(path, updated)
      console.log("Updated to the latest version. Run the script again to see it.")
    }
    note("ok")
  } catch (error) {
    console.warn(`Couldn't update the widget: ${error.message}`)
  }
}

// Puts your settings, and the icon Scriptable saves at the top, into the new version.
function withSettings(latest, current) {
  for (const name of SETTINGS) {
    const line = new RegExp(`^const ${name} = .*$`, "m")
    const mine = current.match(line)
    if (line.test(latest)) latest = mine ? latest.replace(line, () => mine[0]) : latest
    else if (name === "url" || name === "UPDATE_URL") throw new Error(`the new version has no ${name} setting.`)
  }
  const icon = current.match(/^\/\/ Variables used by Scriptable\.\n\/\/.*\n\/\/.*\n/)
  return (icon ? icon[0] : "") + latest
}

// Stops an update whose code is broken or incomplete, without running it.
function checkCode(code) {
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  try {
    new AsyncFunction(code)
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error("the new version has a code error.")
  }
}

// Returns { summary, stale, error }. Falls back to the last good summary when offline.
async function loadSummary(input) {
  let replied = input != null // false until something answers, so a failure means no connection
  try {
    let raw = input
    if (!replied) {
      const text = await fetchText()
      replied = true
      raw = parseReply(text)
    }
    const summary = parseSummary(raw)
    writeCache(raw)
    return { summary, stale: false }
  } catch (error) {
    error.offline = !replied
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

async function fetchText() {
  const request = new Request(url)
  request.timeoutInterval = 20
  return await request.loadString()
}

function parseReply(text) {
  try {
    return JSON.parse(text)
  } catch (_) {
    throw new Error("The web app didn't send expense data. Check its address at the top of the script and that it's still deployed.")
  }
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
    throw new Error(`The web app replied: ${input.error}`)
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
  if (s.left === 0) return { ...STATUS.fast, warning: "" }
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

// "$30 over", "$1.2k over", or "" when it rounds to nothing.
function overText(n) {
  if (n < 0.5) return ""
  return (n < 999.5 ? money(n) : "$" + (n / 1000).toFixed(1).replace(/\.0$/, "") + "k") + " over"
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

// "14:05" today, or "28 Dec" for another day.
function timeOf(s) {
  const time = new Date(s.updated)
  const pad = n => String(n).padStart(2, "0")
  if (time.toDateString() === new Date().toDateString()) return `${pad(time.getHours())}:${pad(time.getMinutes())}`
  return `${time.getDate()} ${time.toDateString().slice(4, 7)}`
}

// Two short lines: the month and days left, or why the numbers are old.
function headingLines({ summary: s, stale, error }) {
  if (stale && !error.offline) return ["Can't update", `since ${timeOf(s)}`]
  if (stale) return [monthName(s), `Offline, ${timeOf(s)}`]
  if (s.daysLeft === null) return [monthName(s)]
  if (s.daysLeft === 0) return [monthName(s), "last day"]
  return [monthName(s), `${s.daysLeft} ${s.daysLeft === 1 ? "day" : "days"} left`]
}

// Whole dollars, with cents only below $1.
function headline(s) {
  const n = s.left === null ? s.total : s.left
  return money(n, n !== 0 && Math.abs(n) < 0.995 ? 2 : 0)
}

// "$320 of $860", where the second amount includes what last month carried over.
function spentOf(s) {
  const available = s.total + s.left
  return available > 0 ? `${money(s.total)} of ${money(available)}` : `${money(s.total)} spent`
}


function createWidget(state, family) {
  const w = new ListWidget()
  w.setPadding(0, 0, 0, 0) // the coloured block runs to the edges
  w.backgroundColor = GROUND
  if (SHEET_URL) w.url = SHEET_URL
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
    ? { block: 122, side: 15, gap: 13, right: 15, top: 14, hero: 37, font: 14 }
    : size.width >= 338
      ? { block: 114, side: 14, gap: 12, right: 14, top: 13, hero: 34, font: 13 }
      : { block: 108, side: 13, gap: 11, right: 13, top: 12, hero: 32, font: 12 }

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
  addCategories(list, s, { ...fit, width, rows: 9, height: size.medium - fit.top * 2, tallest: 22 })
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
  title.centerAlignContent()
  title.addSpacer(side)
  const heading = headingLines(state).join(state.stale && !state.error.offline ? " " : ", ")
  addText(title, heading, Font.semiboldSystemFont(13), s.status.text)
  title.addSpacer()
  if (!state.stale) addText(title, `Updated ${timeOf(s)}`, Font.mediumSystemFont(11), s.status.text)
  title.addSpacer(side)
  block.addSpacer()
  const line = block.addStack()
  line.bottomAlignContent()
  line.addSpacer(side)
  addAmount(line, s, 38)
  line.addSpacer(6)
  addRaised(line, [s.status.word, s.status.warning], Font.semiboldSystemFont(15), s.status.text)
  line.addSpacer()
  if (s.left !== null) addRaised(line, [spentOf(s)], Font.mediumSystemFont(13), s.status.text)
  line.addSpacer(side)
  block.addSpacer(12)

  const body = w.addStack()
  body.addSpacer(side)
  const list = body.addStack()
  list.layoutVertically()
  list.addSpacer(11)
  addCategories(list, s, {
    font: 15, rows: 11,
    width: size.width - side * 2,
    height: size.large - blockHeight - 22,
    tallest: 36,
    roomy: true
  })
  list.addSpacer()
  body.addSpacer()
}

// Just the coloured block.
function addSmall(w, state) {
  w.backgroundColor = state.summary.status.back
  const row = w.addStack()
  row.addSpacer(16)
  addStatus(row, state, { top: 15, hero: 42 })
  row.addSpacer()
}

function addStatus(parent, state, fit) {
  const s = state.summary
  const color = s.status.text
  const column = parent.addStack()
  column.layoutVertically()
  column.addSpacer(fit.top)
  const [first, second] = headingLines(state)
  addText(column, first, Font.semiboldSystemFont(13), color)
  if (second) addText(column, second, Font.mediumSystemFont(12), color)
  const { word, warning } = s.status
  column.addSpacer()
  addAmount(column, s, fit.hero)
  addText(column, word, Font.semiboldSystemFont(15), color)
  column.addSpacer()
  // The warning takes the place of the total, so the block never gets crowded.
  if (warning) addText(column, warning, Font.semiboldSystemFont(15), color)
  else if (s.left !== null) addText(column, `${money(s.total)} spent`, Font.mediumSystemFont(12), color)
  column.addSpacer(fit.top)
}

// Longer amounts use a smaller size so they fit.
function addAmount(parent, s, size) {
  const text = headline(s)
  const scale = text.length > 6 ? 0.65 : text.length > 4 ? 0.77 : 1
  addText(parent, text, Font.boldSystemFont(Math.round(size * scale)), s.status.text)
}

// Small text beside the large amount, lifted so they share a baseline.
function addRaised(parent, lines, font, color) {
  const column = parent.addStack()
  column.layoutVertically()
  for (const text of lines.filter(Boolean)) addText(column, text, font, color)
  column.addSpacer(5)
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
  const lines = fit.roomy && fit.height / rows.length >= 20 ? rows.length - 1 : 0 // faint lines between rows
  const height = Math.min(fit.tallest, (fit.height - lines) / rows.length)
  // Smaller text when there are many rows or a row is wide. Widths are estimates
  // in multiples of the text size; names over 14 letters are cut short instead.
  const lengthOf = c => Math.min(c.name.length, 14) * 0.53 + (overText(c.over) || leftText(c)).length * 0.56 + spentText(c.spent).length * 0.67
  const widest = Math.max(...rows.map(lengthOf))
  const size = Math.min(fit.font, height / 1.2, (fit.width - 22) / widest)
  const label = Font.mediumSystemFont(size)
  const amount = Font.semiboldSystemFont(size)

  rows.forEach((c, index) => {
    if (lines && index > 0) addLine(list, fit.width)
    const line = list.addStack()
    line.size = new Size(fit.width, height)
    line.centerAlignContent()
    const color = c.more ? MUTED : TEXT
    const over = overText(c.over)
    const status = over || leftText(c)
    const room = fit.width - 14 - (spentText(c.spent).length * 0.67 + status.length * 0.56) * size

    addText(line, shortName(c.name, room, size), label, color, 1, 0.8)
    if (status) {
      line.addSpacer(6)
      addText(line, status, label, over ? OVER : MUTED)
    }
    // Last month used up more than this month's budget. Only the large size has room to say so.
    if (fit.roomy && c.limit !== null && c.limit < 0) {
      line.addSpacer(8)
      addText(line, `${previousMonth(s)} \u2212${money(c.limit)}`, Font.mediumSystemFont(12), MUTED)
    }
    line.addSpacer()
    addText(line, spentText(c.spent), amount, color)
  })
}

// "$5 left" once most of a category's budget is used.
function leftText(c) {
  if (c.limit === null || c.limit <= 0 || c.over >= 0.5 || FIXED_COSTS.includes(c.name)) return ""
  return c.spent >= c.limit * NEARLY_USED ? `${money(Math.max(0, c.limit - c.spent))} left` : ""
}

// Cuts a very long name short, so its amount always has room.
function shortName(name, room, size) {
  const longest = Math.floor(room / (0.53 * 0.8 * size))
  return name.length > longest ? name.slice(0, longest - 1).trim() + "\u2026" : name
}

function addLine(list, width) {
  const line = list.addStack()
  line.size = new Size(width, 1)
  line.backgroundColor = LINE
  line.addSpacer(width)
}

function addError(w, error) {
  w.setPadding(16, 16, 16, 16)
  addText(w, "Couldn't load expenses", Font.semiboldSystemFont(15), TEXT)
  w.addSpacer(6)
  const help = error && !error.offline
    ? error.message
    : "Check your internet connection. If that's fine, check the web app address at the top of the script."
  addText(w, help, Font.mediumSystemFont(12), MUTED, 5)
  w.addSpacer()
}

function addText(parent, text, font, color, lines = 1, smallest = 0.6) {
  const t = parent.addText(text)
  t.font = font
  t.textColor = color
  t.lineLimit = lines
  t.minimumScaleFactor = smallest // shrink long text before cutting it off with "..."
  return t
}
