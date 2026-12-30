/**
 * Google Sheets Expense Tracker backend.
 *
 * One-time setup (see README):
 *   1. Replace <SHEET_ID> below with your spreadsheet ID.
 *   2. Project Settings → Time zone: pick your zone (e.g. Asia/Singapore).
 *   3. Optional: Project Settings → Script properties → add API_TOKEN.
 *   4. Run setupTemplate() once.
 */

// replace <SHEET_ID> with your own
// https://docs.google.com/spreadsheets/d/<SHEET_ID>/edit?gid=0#gid=0
var SHEET_ID = "<SHEET_ID>"
const SHEET = SpreadsheetApp.openById(SHEET_ID)

// Month names, "Total YYYY" and the monthly trigger all use the project's time zone.
const TIME_ZONE = Session.getScriptTimeZone()

const TEMPLATE_NAME = "Template"
const RECURRING_NAME = "Recurring"
const MONEY_FORMAT = "$#,##0.00"
const FIXED = "Fixed"
const OTHER = "Other"

// Used when the template has no categories yet. Keep this list identical to
// the categories in your ChatGPT prompt.
const DEFAULT_CATEGORIES = [
  "F&B", "Bills", "Shopping", "Gift", "Transport", "Health",
  "Rent", "Entertainment", "Driving", "Education", OTHER
]

// Sheet layout. Entries live in A:G, the category summary in I:N.
const COL = {
  date: 1,      // A
  name: 2,      // B
  category: 3,  // C
  amount: 4,    // D  Amount Paid
  split: 5,     // E  Number of people sharing (blank = just you)
  share: 6,     // F  My Share = Amount / Split (formula, never written by the script)
  type: 7,      // G  "Fixed" for recurring rows, blank otherwise
  summary: 9    // I  Category | Spent | Budget | Left | Spillover | Carried over
}
const ENTRY_HEADERS = ["Date", "Name", "Category", "Amount Paid", "Split", "My Share", "Type"]
const SUMMARY_HEADERS = ["Category", "Spent", "Budget", "Left", "Spillover", "Carried over"]
const PREVIOUS_MONTH = "Previous month"
const FIRST_ROW = 2

const MONTHS = ["January", "February", "March", "April", "May", "June", "July",
  "August", "September", "October", "November", "December"]


// ---------------------------------------------------------------------------
// Web app endpoints
// ---------------------------------------------------------------------------

function doPost(e) {
  const params = (e && e.parameter) || {}
  const denied = checkToken(params)
  if (denied) return denied

  const name = String(params["Expense"] || "").trim()
  const amount = parseAmount(params["Amount"])
  const split = parseSplit(params["Split"])
  if (!name) return jsonResponse({ error: 'Missing "Expense" (the expense name).' })
  if (amount === null) return jsonResponse({ error: `"Amount" must be a positive number, got "${params["Amount"]}".` })

  const sheet = getOrCreateMonthSheet()
  if (!isNewLayout(sheet)) {
    return jsonResponse({ error: `Sheet "${sheet.getName()}" uses the old layout. Run setupTemplate() in Apps Script.` })
  }

  const resolved = resolveCategory(params["Category"], readCategories(sheet))
  if (!resolved.category) return jsonResponse({ error: resolved.warning })

  const lock = LockService.getScriptLock()
  lock.waitLock(15000)
  try {
    const row = lastEntryRow(sheet) + 1
    ensureRows(sheet, row)
    sheet.getRange(row, COL.date, 1, 5).setValues([[new Date(), toTitleCase(name), resolved.category, amount, split]])
    SpreadsheetApp.flush()
  } finally {
    lock.releaseLock()
  }
  return jsonResponse(buildPayload(sheet, resolved.warning))
}

function doGet(e) {
  const params = (e && e.parameter) || {}
  const denied = checkToken(params)
  if (denied) return denied
  return jsonResponse(buildPayload(getOrCreateMonthSheet()))
}

// If the API_TOKEN script property is set, every request must send a matching
// "Token" parameter (form field for POST, ?Token= for GET).
function checkToken(params) {
  const token = PropertiesService.getScriptProperties().getProperty("API_TOKEN")
  if (!token || params["Token"] === token) return null
  return jsonResponse({ error: "Unauthorized: missing or wrong Token." })
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON)
}

function buildPayload(sheet, warning) {
  const summary = readSummary(sheet)
  const now = new Date()
  const year = Number(Utilities.formatDate(now, TIME_ZONE, "yyyy"))
  const month = Number(Utilities.formatDate(now, TIME_ZONE, "M"))
  const day = Number(Utilities.formatDate(now, TIME_ZONE, "d"))
  const daysInMonth = new Date(year, month, 0).getDate()

  const lastSheet = SHEET.getSheetByName(monthSheetName(-1))
  const lastMonthTotal = lastSheet ? readSummary(lastSheet).total : null

  // Daily average ignores fixed costs when the sheet tracks them.
  const dayToDaySpend = summary.variable != null ? summary.variable : summary.total
  const budgets = {}
  const carriedOver = {}
  summary.categories.forEach(c => {
    if (c.budget != null) budgets[c.name] = c.budget
    if (c.carried) carriedOver[c.name] = round2(c.carried)
  })

  const payload = {
    month: sheet.getName(),
    // [category, spent] pairs with the total as the last row (kept for older widgets/shortcuts).
    data: summary.categories.map(c => [c.name, c.spent]).concat([["Total", summary.total]]),
    budgets: budgets,
    total: summary.total,
    budget: summary.budget,
    // Unspent (or overspent, negative) budget brought in from last month.
    carriedOver: carriedOver,
    left: summary.budget == null ? null : round2(summary.budget + summary.carried - summary.total),
    fixed: summary.fixed,
    variable: summary.variable,
    lastMonthTotal: lastMonthTotal,
    day: day,
    daysInMonth: daysInMonth,
    daysLeft: daysInMonth - day,
    dailyAverage: round2(dayToDaySpend / day),
    updated: now.toISOString()
  }
  if (warning) payload.warning = warning
  return payload
}


// ---------------------------------------------------------------------------
// Monthly sheets
// ---------------------------------------------------------------------------

// Name of the monthly tab, e.g. "December 2026". offset -1 = last month.
function monthSheetName(offset) {
  const now = new Date()
  const year = Number(Utilities.formatDate(now, TIME_ZONE, "yyyy"))
  const month = Number(Utilities.formatDate(now, TIME_ZONE, "M"))
  // Mid-month at noon UTC, so formatting in any time zone stays in that month.
  const target = new Date(Date.UTC(year, month - 1 + (offset || 0), 15, 12))
  return Utilities.formatDate(target, TIME_ZONE, "MMMM yyyy")
}

function getSheetByDate() {
  return SHEET.getSheetByName(monthSheetName(0))
}

function getOrCreateMonthSheet() {
  return getSheetByDate() || createNewSheet()
}

// Copies Template into this month's tab and adds the rows from the Recurring tab.
// Safe to run on a schedule: it does nothing if the tab already exists.
function createNewSheet() {
  const name = monthSheetName(0)
  const lock = LockService.getScriptLock()
  lock.waitLock(15000)
  try {
    const existing = SHEET.getSheetByName(name)
    if (existing) return existing

    const template = SHEET.getSheetByName(TEMPLATE_NAME)
    if (!template) throw new Error(`Missing "${TEMPLATE_NAME}" tab.`)
    const sheet = template.copyTo(SHEET).setName(name)

    const recurring = readRecurring()
    if (recurring.length > 0 && isNewLayout(sheet)) {
      const now = new Date()
      ensureRows(sheet, FIRST_ROW + recurring.length)
      sheet.getRange(FIRST_ROW, COL.date, recurring.length, 5)
        .setValues(recurring.map(r => [now, r.name, r.category, r.amount, r.split]))
      sheet.getRange(FIRST_ROW, COL.type, recurring.length, 1)
        .setValues(recurring.map(() => [FIXED]))
    }
    SpreadsheetApp.flush()
    return sheet
  } finally {
    lock.releaseLock()
  }
}

// Rows of the Recurring tab: Name | Category | Amount | Split
function readRecurring() {
  const sheet = SHEET.getSheetByName(RECURRING_NAME)
  if (!sheet || sheet.getLastRow() < FIRST_ROW) return []
  return sheet.getRange(FIRST_ROW, 1, sheet.getLastRow() - 1, 4).getValues()
    .filter(r => String(r[0]).trim() !== "" && parseAmount(r[2]) !== null)
    .map(r => ({ name: String(r[0]).trim(), category: String(r[1]).trim(), amount: parseAmount(r[2]), split: parseSplit(r[3]) }))
}


// ---------------------------------------------------------------------------
// Reading sheets
// ---------------------------------------------------------------------------

function isNewLayout(sheet) {
  return sheet.getRange(1, COL.summary).getValue() === SUMMARY_HEADERS[0]
}

// Last row that holds an entry (header row if none). Looks at the entry columns
// only, so the summary next to them and gaps from deleted rows don't matter.
function lastEntryRow(sheet) {
  const lastRow = sheet.getLastRow()
  if (lastRow < FIRST_ROW) return FIRST_ROW - 1
  const values = sheet.getRange(FIRST_ROW, COL.date, lastRow - FIRST_ROW + 1, 5).getValues()
  return FIRST_ROW - 1 + lastFilledIndex(values)
}

// 1-based index of the last row with any non-empty cell, 0 if none.
function lastFilledIndex(rows) {
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i].some(v => v !== "" && v !== null)) return i + 1
  }
  return 0
}

function ensureRows(sheet, row) {
  const max = sheet.getMaxRows()
  if (row > max) sheet.insertRowsAfter(max, row - max + 50)
}

function readCategories(sheet) {
  return readSummary(sheet).categories.map(c => c.name)
}

// Returns { categories: [{name, spent, budget, spillover, carried, row}], total,
// budget, carried, fixed, variable, rows: {total, fixed, variable} }.
// Understands the current layout (I:N, or I:L from before spillover) and the old
// one (E:F, total in the last row). Row numbers are only set for the current layout.
function readSummary(sheet) {
  const lastRow = Math.max(sheet.getLastRow(), 1)
  if (isNewLayout(sheet)) {
    const width = Math.min(SUMMARY_HEADERS.length, sheet.getMaxColumns() - COL.summary + 1)
    const values = sheet.getRange(1, COL.summary, lastRow, width).getValues()
    return parseSummaryRows(values)
  }
  const values = sheet.getRange(1, 5, lastRow, 2).getValues()
  return parseOldSummaryRows(values)
}

function parseSummaryRows(values) {
  const result = { categories: [], total: 0, budget: null, carried: 0, fixed: null, variable: null, rows: {} }
  const hasSpillover = values[0][4] === SUMMARY_HEADERS[4]
  for (let i = 1; i < values.length; i++) {
    const label = String(values[i][0]).trim()
    if (!label) break
    const spent = toNumber(values[i][1]) || 0
    const budget = toNumber(values[i][2])
    const carried = hasSpillover ? toNumber(values[i][5]) || 0 : 0
    const row = i + 1
    if (label === "Total") { result.total = spent; result.budget = budget; result.carried = carried; result.rows.total = row }
    else if (label === FIXED) { result.fixed = spent; result.rows.fixed = row }
    else if (label === "Variable") { result.variable = spent; result.rows.variable = row }
    else result.categories.push({
      name: label, spent: spent, budget: budget,
      spillover: hasSpillover && values[i][4] === true, carried: carried, row: row
    })
  }
  return result
}

function parseOldSummaryRows(values) {
  const rows = values.slice(0, lastFilledIndex(values))
  const result = { categories: [], total: 0, budget: null, carried: 0, fixed: null, variable: null, rows: {} }
  if (rows.length === 0) return result
  const totalRow = rows.pop()
  result.total = toNumber(totalRow[1]) || 0
  rows.forEach(r => {
    const label = String(r[0]).trim()
    if (label) result.categories.push({ name: label, spent: toNumber(r[1]) || 0, budget: null })
  })
  return result
}

// What is in the "Previous month" cell: null if a formula works it out (or the tab
// doesn't have the row yet), otherwise what was typed ("" = start fresh).
function readPreviousMonth(sheet) {
  const labels = sheet.getRange(1, COL.summary, Math.max(sheet.getLastRow(), 1), 1).getValues()
  const index = labels.findIndex(r => r[0] === PREVIOUS_MONTH)
  if (index === -1) return null
  const cell = sheet.getRange(index + 1, COL.summary + 1)
  return cell.getFormula() ? null : cell.getValue()
}


// ---------------------------------------------------------------------------
// Input helpers
// ---------------------------------------------------------------------------

function toTitleCase(name) {
  // Capitalises the first letter of every word.
  return name.replace(/\b[a-z]/ig, match => match.toUpperCase())
}

// "12.50", "$12.50", "S$1,234.5" → number; anything else → null.
function parseAmount(value) {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? round2(value) : null
  const cleaned = String(value == null ? "" : value).replace(/[^0-9.\-]/g, "")
  if (!/^(\d+\.?\d*|\.\d+)$/.test(cleaned)) return null
  const amount = Number(cleaned)
  return amount > 0 ? round2(amount) : null
}

// Number of people sharing the cost. Blank or invalid → "" (just you).
function parseSplit(value) {
  const n = Number(value)
  return Number.isInteger(n) && n > 1 ? n : ""
}

// Exact match, then case-insensitive match, then "Other" (with a warning).
function resolveCategory(input, categories) {
  const wanted = String(input == null ? "" : input).trim()
  if (categories.indexOf(wanted) !== -1) return { category: wanted }
  const match = categories.find(c => c.toLowerCase() === wanted.toLowerCase())
  if (match) return { category: match }
  const list = categories.join(", ")
  if (categories.indexOf(OTHER) !== -1) {
    return { category: OTHER, warning: `Unknown category "${wanted}", saved as ${OTHER}. Categories: ${list}` }
  }
  return { category: null, warning: `Unknown category "${wanted}". Categories: ${list}` }
}

function toNumber(value) {
  if (value === "" || value === null || value === undefined) return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function round2(n) {
  return Math.round(n * 100) / 100
}


// ---------------------------------------------------------------------------
// Setup and migration (run manually from the Apps Script editor)
// ---------------------------------------------------------------------------

// Builds the Template tab in the current layout, creates the Recurring tab and
// migrates this month's tab. Old-layout tabs are backed up first as "<name> (backup)".
// Safe to re-run: it keeps your categories, budgets, spillover choices, recurring rows and entries.
function setupTemplate() {
  let template = SHEET.getSheetByName(TEMPLATE_NAME)
  if (!template) template = SHEET.insertSheet(TEMPLATE_NAME)

  const recurring = SHEET.getSheetByName(RECURRING_NAME) || createRecurringSheet()
  const old = readEntries(template)
  // Rows kept in the old template were recurring costs: move them to the Recurring tab.
  if (old.entries.length > 0 && recurring.getLastRow() < FIRST_ROW) {
    recurring.getRange(FIRST_ROW, 1, old.entries.length, 4)
      .setValues(old.entries.map(r => [r.name, r.category, r.amount, r.split]))
  }

  rebuildSheet(template, { keepEntries: false })
  const current = getSheetByDate()
  if (current) rebuildSheet(current, { keepEntries: true })
  SpreadsheetApp.flush()
}

// Optional: converts every old-layout monthly tab (each backed up first).
function migrateAllMonths() {
  SHEET.getSheets()
    .filter(s => parseMonthName(s.getName()) && !isNewLayout(s))
    .forEach(s => rebuildSheet(s, { keepEntries: true }))
}

function createRecurringSheet() {
  const sheet = SHEET.insertSheet(RECURRING_NAME)
  sheet.getRange(1, 1, 1, 4).setValues([["Name", "Category", "Amount", "Split"]])
    .setFontWeight("bold").setBackground("#545454").setFontColor("white")
  sheet.getRange("C2:C").setNumberFormat(MONEY_FORMAT)
  sheet.setFrozenRows(1)
  return sheet
}

// Reads entries and summary settings from a sheet in either layout.
function readEntries(sheet) {
  const newLayout = isNewLayout(sheet)
  const summary = readSummary(sheet)
  const lastRow = sheet.getLastRow()
  let entries = []
  if (lastRow >= FIRST_ROW) {
    if (newLayout) {
      entries = sheet.getRange(FIRST_ROW, 1, lastRow - 1, COL.type).getValues()
        .map(r => ({ date: r[0], name: r[1], category: r[2], amount: r[3], split: r[4], type: r[6] }))
    } else {
      // Old layout: Name | Category | Amount Paid | Split, header in row 1.
      entries = sheet.getRange(FIRST_ROW, 1, lastRow - 1, 4).getValues()
        .map(r => ({ date: "", name: r[0], category: r[1], amount: r[2], split: r[3], type: "" }))
    }
    entries = entries.filter(r => String(r.name).trim() !== "" || r.amount !== "")
  }
  return {
    newLayout: newLayout, summary: summary, entries: entries,
    previousMonth: newLayout ? readPreviousMonth(sheet) : null
  }
}

function rebuildSheet(sheet, options) {
  const old = readEntries(sheet)
  if (!old.newLayout) {
    SHEET.getSheetByName(sheet.getName() + " (backup)") ||
      sheet.copyTo(SHEET).setName(sheet.getName() + " (backup)")
  }

  // Keep existing categories (old or new layout); add any missing defaults when migrating.
  let categories = old.summary.categories.map(c => c.name)
  if (!old.newLayout || categories.length === 0) {
    DEFAULT_CATEGORIES.forEach(c => { if (categories.indexOf(c) === -1) categories.push(c) })
  }
  const budgets = {}
  const spillover = {}
  old.summary.categories.forEach(c => { budgets[c.name] = c.budget; spillover[c.name] = c.spillover })

  sheet.getDataRange().breakApart()
  sheet.clear()
  sheet.clearConditionalFormatRules()
  sheet.getRange(1, 1, sheet.getMaxRows(), sheet.getMaxColumns()).clearDataValidations()
  writeLayout(sheet, categories, budgets, spillover, old.previousMonth)

  if (options.keepEntries && old.entries.length > 0) {
    const fixedNames = readRecurring().map(r => r.name + "|" + r.category)
    const rows = old.entries
    ensureRows(sheet, FIRST_ROW + rows.length)
    sheet.getRange(FIRST_ROW, COL.date, rows.length, 5)
      .setValues(rows.map(r => [r.date, r.name, r.category, r.amount, r.split]))
    sheet.getRange(FIRST_ROW, COL.type, rows.length, 1).setValues(rows.map(r =>
      [r.type || (fixedNames.indexOf(r.name + "|" + r.category) !== -1 ? FIXED : "")]))
  }
}

function writeLayout(sheet, categories, budgets, spillover, previousMonth) {
  const n = categories.length
  const firstCat = FIRST_ROW
  const lastCat = FIRST_ROW + n - 1
  const totalRow = lastCat + 1
  const previousRow = totalRow + 4 // after Total, Fixed, Variable and a blank row
  ensureRows(sheet, previousRow)
  const lastCol = COL.summary + SUMMARY_HEADERS.length - 1
  const maxCols = sheet.getMaxColumns()
  if (lastCol > maxCols) sheet.insertColumnsAfter(maxCols, lastCol - maxCols)
  const header = (range) => range.setFontWeight("bold").setBackground("#545454").setFontColor("white")
  const col = (c) => String.fromCharCode(64 + c) // 1 → "A"
  const S = col(COL.summary), SP = col(COL.summary + 1), B = col(COL.summary + 2)
  const L = col(COL.summary + 3), SO = col(COL.summary + 4), CO = col(COL.summary + 5)
  const DATE = col(COL.date)
  const CAT = col(COL.category), SHARE = col(COL.share), AMT = col(COL.amount), SPL = col(COL.split), TYPE = col(COL.type)

  // Entries
  header(sheet.getRange(1, 1, 1, ENTRY_HEADERS.length).setValues([ENTRY_HEADERS]))
  sheet.getRange(FIRST_ROW, COL.share).setFormula(
    `=ARRAYFORMULA(IF(${AMT}${FIRST_ROW}:${AMT}="",,${AMT}${FIRST_ROW}:${AMT}/IF(${SPL}${FIRST_ROW}:${SPL}="",1,${SPL}${FIRST_ROW}:${SPL})))`)
  sheet.getRange(`${col(COL.date)}${FIRST_ROW}:${col(COL.date)}`).setNumberFormat("d mmm yyyy")
  sheet.getRange(`${AMT}${FIRST_ROW}:${AMT}`).setNumberFormat(MONEY_FORMAT)
  sheet.getRange(`${SHARE}${FIRST_ROW}:${SHARE}`).setNumberFormat(MONEY_FORMAT)

  // Category dropdown and Type dropdown
  sheet.getRange(`${CAT}${FIRST_ROW}:${CAT}`).setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInRange(sheet.getRange(`${S}${firstCat}:${S}${lastCat}`), true)
    .setAllowInvalid(false).build())
  sheet.getRange(`${TYPE}${FIRST_ROW}:${TYPE}`).setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInList([FIXED], true).setAllowInvalid(false).build())

  // A typed "November 2026" is stored as a date, so turn it back into the tab's name.
  const tabRef = (cell, range) =>
    `INDIRECT("'"&IF(ISNUMBER(${cell}),TEXT(${cell},"mmmm yyyy"),${cell})&"'!${range}")`
  const PREV = `$${SP}$${previousRow}`

  // Summary: Category | Spent | Budget | Left | Spillover | Carried over
  header(sheet.getRange(1, COL.summary, 1, SUMMARY_HEADERS.length).setValues([SUMMARY_HEADERS]))
  const rows = categories.map((c, i) => {
    const r = firstCat + i
    const budget = budgets[c] == null ? "" : budgets[c]
    return [c,
      `=SUMIF($${CAT}$${FIRST_ROW}:$${CAT},${S}${r},$${SHARE}$${FIRST_ROW}:$${SHARE})`,
      budget,
      `=IF(${B}${r}="","",${B}${r}+${CO}${r}-${SP}${r})`]
  })
  sheet.getRange(firstCat, COL.summary, n, 4).setValues(rows)

  // Ticked categories bring in last month's Left, whether it's unspent or overspent.
  // insertCheckboxes() resets the cells to unticked, so set the ticks after it.
  const ticks = sheet.getRange(firstCat, COL.summary + 4, n, 1)
  ticks.insertCheckboxes()
  ticks.setValues(categories.map(c => [spillover[c] === true])).setHorizontalAlignment("center")
  sheet.getRange(firstCat, COL.summary + 5, n, 1).setValues(categories.map((c, i) => {
    const r = firstCat + i
    return [`=IF(AND(${SO}${r},${PREV}<>""),IFERROR(N(VLOOKUP(${S}${r},${tabRef(PREV, `${S}:${L}`)},4,FALSE)),0),0)`]
  }))
  sheet.getRange(totalRow, COL.summary, 3, 4).setValues([
    ["Total", `=SUM(${SHARE}${FIRST_ROW}:${SHARE})`,
      `=IF(COUNT(${B}${firstCat}:${B}${lastCat})=0,"",SUM(${B}${firstCat}:${B}${lastCat}))`,
      `=IF(${B}${totalRow}="","",${B}${totalRow}+${CO}${totalRow}-${SP}${totalRow})`],
    [FIXED, `=SUMIF(${TYPE}${FIRST_ROW}:${TYPE},"${FIXED}",${SHARE}${FIRST_ROW}:${SHARE})`, "", ""],
    ["Variable", `=${SP}${totalRow}-${SP}${totalRow + 1}`, "", ""]
  ])
  sheet.getRange(totalRow, COL.summary + 5).setFormula(`=SUM(${CO}${firstCat}:${CO}${lastCat})`)
  sheet.getRange(FIRST_ROW, COL.summary + 1, n + 3, 3).setNumberFormat(MONEY_FORMAT)
  sheet.getRange(FIRST_ROW, COL.summary + 5, n + 1, 1).setNumberFormat(MONEY_FORMAT)
  sheet.getRange(totalRow, COL.summary, 1, SUMMARY_HEADERS.length).setFontWeight("bold").setBackground("#72F3FF")
  sheet.getRange(totalRow + 1, COL.summary, 2, 4).setFontStyle("italic").setFontColor("#666666")

  // Previous month: worked out from the entry dates (the median, so one stray date
  // doesn't matter) unless it was typed in or cleared by hand.
  const previous = sheet.getRange(previousRow, COL.summary + 1)
  sheet.getRange(previousRow, COL.summary).setValue(PREVIOUS_MONTH)
  previous.setNumberFormat("mmmm yyyy")
  if (previousMonth === null) {
    const dates = `${DATE}${FIRST_ROW}:${DATE}`
    previous.setFormula(`=IF(COUNT(${dates})=0,"",TEXT(EDATE(MEDIAN(${dates}),-1),"mmmm yyyy"))`)
  } else {
    previous.setValue(previousMonth)
  }
  const cell = `${SP}${previousRow}`
  sheet.getRange(previousRow, COL.summary + 2).setFormula(
    `=IF(${cell}="","No carry-over",IF(ISERROR(${tabRef(cell, `${S}1`)}),"Tab not found","OK"))`)

  // Highlight categories over budget.
  const left = sheet.getRange(firstCat, COL.summary + 3, n + 1, 1)
  sheet.setConditionalFormatRules([SpreadsheetApp.newConditionalFormatRule()
    .whenNumberLessThan(0).setBackground("#F4C7C3").setFontColor("#B71C1C").setRanges([left]).build()])

  sheet.setFrozenRows(1)
}


// ---------------------------------------------------------------------------
// Yearly summary
// ---------------------------------------------------------------------------

// "December 2026" → { month: 11, year: 2026 }, anything else → null.
function parseMonthName(name) {
  const m = /^([A-Za-z]+) (\d{4})$/.exec(name)
  if (!m || MONTHS.indexOf(m[1]) === -1) return null
  return { month: MONTHS.indexOf(m[1]), year: Number(m[2]) }
}

// Rebuilds the "Total YYYY" tab from this year's monthly tabs. It only reads
// the monthly tabs; it never deletes or changes them. Amounts are links to the
// monthly tabs, so they stay current; run it again when a month or category is added.
function updateSheetNamesRow() {
  const year = Number(Utilities.formatDate(new Date(), TIME_ZONE, "yyyy"))
  const totalName = "Total " + year
  const sheet = SHEET.getSheetByName(totalName) || SHEET.insertSheet(totalName)
  sheet.getDataRange().breakApart()
  sheet.clear()

  const months = SHEET.getSheets()
    .map(s => ({ sheet: s, date: parseMonthName(s.getName()) }))
    .filter(m => m.date && m.date.year === year)
    .sort((a, b) => a.date.month - b.date.month)

  const spentColumn = String.fromCharCode(64 + COL.summary + 1)
  let col = 1   // cursor column
  let row = 1   // cursor row
  let tallest = 0
  months.forEach(m => {
    const summary = readSummary(m.sheet)
    // Old-layout tabs have no row numbers, so their amounts are written as values.
    const spent = (row, value) => row ? `='${m.sheet.getName()}'!${spentColumn}${row}` : value
    const values = summary.categories.map(c => [c.name, spent(c.row, c.spent)])
    values.push(["Overall", spent(summary.rows.total, summary.total)])
    if (summary.fixed != null) {
      values.push([FIXED, spent(summary.rows.fixed, summary.fixed)],
        ["Variable", spent(summary.rows.variable, summary.variable)])
    }

    sheet.getRange(row, col, 1, 2).mergeAcross().setHorizontalAlignment("center")
      .setValue(m.sheet.getName()).setFontWeight("bold").setBackground("#545454").setFontColor("white")
    sheet.getRange(row + 1, col, values.length, 2).setValues(values)
      .setBackground("#D7FCD4").setBorder(true, true, true, true, true, true)
    sheet.getRange(row + 1, col + 1, values.length, 1).setNumberFormat(MONEY_FORMAT)
    sheet.getRange(row + 1 + summary.categories.length, col, 1, 2).setBackground("#72F3FF").setFontWeight("bold")

    tallest = Math.max(tallest, values.length + 1)
    col += 3 // one empty column between months
    if (col > 18) { // six months per band
      col = 1
      row += tallest + 1
      tallest = 0
    }
  })
}
