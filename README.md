# Google Sheets Expense Tracker

Turn Wallet notifications into expense entries in Google Sheets. An iPhone automation reads the notification, formats it into a prompt for ChatGPT, and extracts the expense **name, amount, and category**. The shortcut then sends those fields to Google Apps Script, which records the expense in the current month's sheet.

View your spending in Google Sheets or in an optional Scriptable home screen widget.

![The Scriptable widget on track, spending too fast and over budget, plus its large and small sizes](./Images/widget.png)

*This is a drawing with example amounts, so the text looks slightly different on an iPhone.*

## How it works

```mermaid
flowchart LR
    A[Wallet notification] --> B[Shortcuts automation]
    B --> C[Format a prompt]
    C --> D[ChatGPT extracts name, amount, category]
    D --> E[Shortcut sends an HTTP POST]
    E --> F[Google Apps Script]
    F --> G[Current month's Google Sheet]
    G --> H[Scriptable widget via HTTP GET]
```

The automation passes Wallet notification text to ChatGPT for extraction. Any notification supplied by the automation can be processed, but only a notification containing an identifiable expense should produce a new row. ChatGPT runs as part of the shortcut; the Apps Script backend receives the extracted fields.

**iOS trigger support:** Receiving notification text depends on the automation configured on your device. Apple's documented Wallet **Transaction** trigger runs when a selected card is tapped; it does not establish that every Wallet notification is available as shortcut input. Use your existing notification automation if it already supplies the text, or configure a supported transaction trigger and inspect the input it provides. See [Apple's transaction trigger guide](https://support.apple.com/guide/shortcuts/apd65c67538a/ios).

## What you need

- An iPhone running **iOS 27 or later** for the automated shortcut, with Wallet and Shortcuts and an automation that supplies notification text or transaction details.
- ChatGPT configured for use from your shortcut.
- A Google account with access to Google Sheets and Apps Script.
- An internet connection to process and save expenses.
- [Scriptable](https://apps.apple.com/us/app/scriptable/id1405459188), if you want the widget.

## Repository files

| File | Purpose |
| --- | --- |
| [Code.gs](./Code.gs) | Receives expenses, serves summary data, creates monthly tabs, and builds yearly summaries. |
| [AutomatedTracker.shortcut](./AutomatedTracker.shortcut) | Shortcut for the automated Wallet expense workflow. |
| [ExpenseTracker.shortcut](./ExpenseTracker.shortcut) | Shortcut for entering expenses manually. |
| [scriptable.js](./scriptable.js) | Displays what's left of the month's budget and the spending in each category in a widget. |
| [Images](./Images/) | Setup screenshots and widget previews. |

## Setup

### 1. Copy the spreadsheet

1. Open the [Google Sheets template](https://docs.google.com/spreadsheets/d/1ubyK8wVEwTyb_m3H7Mx2PJsOFY4h2O8FcVruWHgczRc/edit?usp=sharing) and make your own copy.
2. Keep the `Template` tab: the script copies it to create each month's sheet.
3. Copy your spreadsheet ID from its URL:

   ```text
   https://docs.google.com/spreadsheets/d/YOUR_SPREADSHEET_ID/edit
   ```

`setupTemplate()` (step 2) builds this layout in the `Template` tab, so you don't need to create it by hand:

| Columns | Contents |
| --- | --- |
| A | **Date**: written automatically when an expense is saved |
| B | **Name** |
| C | **Category**: a dropdown limited to the categories in column I |
| D | **Amount Paid** |
| E | **Split**: how many people share the cost. Leave blank if it's just you |
| F | **My Share**: `Amount Paid ÷ Split` (one formula in F2; don't type in this column) |
| G | **Type**: `Fixed` for recurring costs, blank for everything else |
| I–N | **Category · Spent · Budget · Left · Spillover · Carried over**, followed by **Total**, **Fixed**, **Variable** and **Previous month** rows |

Category totals add up **My Share**, so split bills only count your part. Type a monthly budget for any category in column K of `Template`, and the **Left** column turns red when you overspend. Leave a budget blank to skip it.

The default categories are **F&B, Bills, Shopping, Gift, Transport, Health, Rent, Entertainment, Driving, Education and Other**. You can rename, add or remove categories in column I of `Template`. Keep the ChatGPT prompt's list identical to it: an expense whose category isn't in the sheet is saved as **Other**, and the response includes a `warning`.

#### Spillover

Tick **Spillover** (column M) for a category to bring last month's **Left** into this month. Unspent budget is added and overspending is taken off, so **Left** = Budget + Carried over − Spent. Unticked categories start fresh every month, and nothing is ticked by default. Ticks in `Template` apply to every new month, and you can change them in any month's tab.

**Previous month**, below the summary, is the tab the amounts come from. It's worked out from the dates in column A, so new months link up by themselves. The cell next to it shows:

- `OK`: the tab was found.
- `No carry-over`: the cell is blank, because no entry has a date yet or you cleared it.
- `Tab not found`: there's no tab for that month, so nothing is carried over.

To start a month fresh, clear the **Previous month** cell. If a month's entries have no dates, type the month instead, such as `November 2026`.

#### Recurring costs

Put fixed monthly costs (rent, subscriptions, phone plan, transport pass) in the `Recurring` tab: **Name · Category · Amount · Split**. Each new month's tab starts with these rows already added and marked `Fixed`, so the summary can show your **Variable** (day-to-day) spending separately from fixed costs.

### 2. Configure Google Apps Script

1. Create a project in [Google Apps Script](https://script.google.com/home/projects/create).
2. Replace the default `Code.gs` contents with [Code.gs](./Code.gs) from this repository.
3. Replace `<SHEET_ID>` with your copied spreadsheet ID:

   ```javascript
   var SHEET_ID = "YOUR_SPREADSHEET_ID"
   ```

4. Open **Project Settings** (gear icon) and set **Time zone** to your own, for example `(GMT+08:00) Singapore`. Month names, the `Total YYYY` tab and time-driven triggers all use this time zone.
5. Optional but recommended: in **Project Settings → Script properties**, add a property named `API_TOKEN` with a long random value. Once it's set, every request must include that value as `Token` (see steps 4 and 6).
6. Save the project, select `setupTemplate`, and run it. Authorize access when prompted.
7. Select `createNewSheet` and run it. Confirm that a tab named for the current month, such as `September 2026`, appears with your recurring rows.

`setupTemplate` rebuilds `Template` in the layout above, creates the `Recurring` tab, and converts the current month's tab if it already exists. Before converting an existing tab, it saves a copy named `<tab name> (backup)`. It keeps your categories, budgets, spillover choices and entries, so it's safe to run again.

Both `doPost` and `doGet` create the current month's tab from `Template` if it is missing, then continue processing the request.

### 3. Deploy the web app

1. Select **Deploy → New deployment → Web app**.
2. Set **Execute as** to yourself and **Who has access** to **Anyone** so the shortcut can call the endpoint without a Google sign-in step.
3. Deploy and copy the web app URL ending in `/exec`.

Use that URL in both the shortcut and the widget. The `/dev` test URL is limited to script editors; see [Google's web app deployment guide](https://developers.google.com/apps-script/guides/web).

Without an `API_TOKEN` script property, anyone with your deployment URL can submit expenses and read your category summary. Set a token (step 2) and keep both the URL and the token private.

### 4. Configure the shortcut and Wallet automation

**AutomatedTracker requires iOS 27 or later.**

1. Download [AutomatedTracker.shortcut](./AutomatedTracker.shortcut) to your iPhone, open it in Shortcuts, and add it.
2. Open the imported shortcut and replace the Apps Script URL in **Get Contents of URL** with your own deployed `/exec` URL. Use method **POST** and request body **Form**, with the field mapping below.
3. Connect your Wallet automation to **AutomatedTracker**. Check the imported actions and place the extraction steps below before the POST, either in the automation or in the shortcut. Pass the extracted dictionary to the shortcut if the automation performs the extraction.
4. In the **Text** action, insert the notification's **Subtitle** for the merchant name and **Body** for the amount, using the prompt below.
5. Pass **Text** to **Use ChatGPT**, then pass its **Response** to **Get Dictionary from**. Read `name`, `amount`, and `category` from the resulting dictionary and map them to the POST fields. If you set `API_TOKEN`, add a `Token` form field containing it.
6. After **Get Contents of URL**, add **Get Dictionary Value** for the key `error`, then **If** it *has any value*: **Show Notification** `Not tracked` with that error. **Otherwise**: **Show Notification** `Tracked` with body `name : amount`. The backend always replies with JSON, and a rejected expense (for example, an amount that isn't a number) comes back with an `error` field.
7. Test the flow with sample notification values, then test it through the Wallet automation on your device.

The notification fields used by the prompt are:

| Notification field | Prompt field | Extracted result |
| --- | --- | --- |
| **Subtitle** | `name` | Merchant name only |
| **Body** | `amount` | Transaction amount with currency symbols and surrounding text removed |
| Both fields, interpreted by ChatGPT | `category` | One of the allowed categories |

If you use Apple's **Transaction** trigger, select the relevant card and inspect the input it provides before mapping it to the prompt. The notification-based setup above requires access to **Subtitle** and **Body**.

For manual entry, use [ExpenseTracker.shortcut](./ExpenseTracker.shortcut) and configure its deployment URL separately. The bundled shortcuts are signed exports; verify their input variables and any **Run Shortcut** actions in Shortcuts, especially if you renamed an imported shortcut.

#### Wallet extraction prompt

Use this prompt in the **Text** action. `Notification (Subtitle)` and `Notification (Body)` below represent notification variables: insert the actual variables in Shortcuts instead of leaving them as literal text. Keep the category names identical to those in your spreadsheet.

```text
Categorise this expense into exactly one of these categories:
F&B
Bills
Shopping
Gift
Transport
Health
Rent
Entertainment
Driving
Education
Other

name: Notification (Subtitle)
amount: Notification (Body)

For the name, return just the merchant name.
For the amount, extract the transaction amount, remove currency symbols and
other surrounding text, and format it with two decimal places (e.g. 12.50).

Return only a JSON dictionary with name, amount and category.
Do not include Markdown fences or any additional text.
```

For example, a subtitle of `Example Cafe` and a body of `You spent S$12.50` could return:

```json
{"name":"Example Cafe","amount":12.50,"category":"F&B"}
```

The extraction flow is **Text → Use ChatGPT → Get Dictionary from Response**. Use the resulting dictionary values in **Get Contents of URL** to save the expense, then display the `Tracked` notification.

The backend also checks every request: it rejects a missing name or an amount that isn't a positive number, matches categories case-insensitively, and saves unknown categories as **Other**. Still stop the shortcut if ChatGPT's response cannot be parsed. A numeric value may display as `12.5` after parsing even if ChatGPT returns `12.50`; use number formatting wherever two decimal places need to be displayed.

#### Fields sent to Apps Script

| Extracted value | POST form field | Example | Sheet column |
| --- | --- | --- | --- |
| `name` | `Expense` | `Example Cafe` | B |
| `amount` | `Amount` | `12.50` | D |
| `category` | `Category` | `F&B` | C |
| *(optional)* number of people | `Split` | `2` | E |
| *(if `API_TOKEN` is set)* your token | `Token` | `your-token` | – |

Field names are case-sensitive. Send **form fields**, not a raw JSON body: `doPost(e)` reads `e.parameter`. The JSON object above is the intermediate ChatGPT response, which the shortcut maps to those form fields.

The backend title-cases the expense name, writes the date and time it received the request into column A, and saves the row in that month's tab. It does not store the notification's original timestamp or currency, or detect duplicate submissions.

### 5. Schedule monthly sheet creation

In Apps Script, open **Triggers → Add Trigger** and configure:

| Setting | Value |
| --- | --- |
| Function | `createNewSheet` |
| Deployment | Head |
| Event source | Time-driven |
| Trigger type | Month timer |
| Day | 1st |
| Time | Midnight–1 a.m., using the project's time zone |

Run `createNewSheet` manually once during setup to verify the template can be copied. The scheduled trigger then prepares future months; requests arriving before the trigger runs create the missing tab automatically.

`updateSheetNamesRow` rebuilds a `Total YYYY` tab with one block per month of the current year, in calendar order, including the **Fixed** and **Variable** rows for months in the current layout. The amounts are links to the monthly tabs, so they update as you add expenses; run it again to pick up a new month or category. (Months in the old layout are copied as values.) It only reads monthly tabs and never deletes or changes them, so you can safely run it manually or schedule it with a daily time-driven trigger.

### 6. Add the optional widget

1. Install Scriptable and create a new script.
2. Paste in [scriptable.js](./scriptable.js).
3. Replace the existing `url` value at the top with **your own** deployment URL. If you set `API_TOKEN`, add it as `?Token=`:

   ```javascript
   const url = "https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec?Token=YOUR_TOKEN"
   ```

4. Optionally, change these settings at the top of the script:
   - `SHEET_URL`: your Google Sheet link, opened when you tap the widget.
   - `UPDATE_URL`: where to get new versions, so the script [updates itself](#automatic-widget-updates).
   - `FIXED_COSTS`: categories that always use their full budget, such as `["Rent"]`, so they don't get a "nearly used up" note.
   - `PREVIEW`: `"medium"` or `"large"`, the size shown when you run the script.
5. Run the script once in Scriptable to see a preview.
6. Add a **medium or large Scriptable widget** to your home screen and select that script in the widget's settings.

The widget shows:

- **Coloured block**: the month, days left, the amount left or over, and the total spent. The amount left includes last month's spillover and is rounded to whole dollars.
- **Categories**: what you spent in each one, largest first, with $0 categories hidden. A category over its budget, including anything carried over, says by how much, such as `$30 over`. Once 90% of a budget is used (`NEARLY_USED`), it says what's left, such as `$5 left`.

The block's colour and wording show how the month is going:

| Colour | Wording | Meaning |
| --- | --- | --- |
| Green | `left` | On track. |
| Amber | `left` and `Going fast` | Day-to-day spending is more than 10 percentage points ahead of the month (`FAST_MARGIN`). Costs marked `Fixed` don't count. It's also amber, with just `left`, when exactly $0 remains. |
| Red | `over` | Over the total budget. |
| Grey | `spent` | No budgets are set. |

The sizes differ in how much they show:

- **Medium**: up to nine categories. With more, it lists eight and adds up the rest as `N more`. `Going fast` takes the place of the total spent.
- **Large**: up to 11 categories, when the data was last updated, and what you've spent of your budget including spillover, such as `$320 of $860`. If a category's overspending from last month is more than its whole budget, a note such as `Dec −$20` says so.
- **Small**: the coloured block only.

If a category's overspending from last month is more than its whole budget, only this month's spending counts as over.

It refreshes about every 30 minutes (`REFRESH_MINUTES`). If a refresh fails, it keeps showing the last data it loaded, with the time or date it's from. `Offline` means there was no connection, and `Can't update` means the web app replied with an error. It uses a fixed dollar label and does not convert currencies.

To update the widget right after saving an expense, add Scriptable's **Run Script** action after **Get Contents of URL**, select your widget script, and set its **Parameter** to the response from **Get Contents of URL**. The script reads it through [`args.shortcutParameter`](https://docs.scriptable.app/args/#shortcutparameter) instead of making another request and saves it for the next widget refresh. The response looks like this (shortened):

```json
{"month":"December 2026","data":[["F&B",120],["Bills",71.7],["Total",302.7]],"budgets":{"F&B":100},"carriedOver":{"F&B":-15},"total":302.7,"budget":500,"left":182.3,"fixed":290,"variable":12.7,"lastMonthTotal":410.2,"daysLeft":21,"dailyAverage":1.27,"updated":"2026-12-10T06:05:00.000Z"}
```

`data` is a list of `[category, amount]` pairs with the total as the last row. The widget also accepts the older `{"data": [...]}` format or just the `data` list.

![Scriptable widget configuration](./Images/scriptable.jpg)

#### Automatic widget updates

Set `UPDATE_URL` to the raw address of `scriptable.js`, preferably in your own fork so you decide what gets installed:

```javascript
const UPDATE_URL = "https://raw.githubusercontent.com/YOUR_USERNAME/Google-Sheet-Expense-Tracker/main/scriptable.js"
```

The widget then looks for a new version every 30 days (`UPDATE_DAYS`), or whenever you run the script in Scriptable. It installs the new version for the next refresh.

- **Kept**: `url`, `SHEET_URL`, `UPDATE_URL`, `FIXED_COSTS`, `PREVIEW` and the script's icon. Any other changes you've made to the script are replaced.
- **Backup**: the previous version is saved in Scriptable with `(backup)` after its name.
- **If something goes wrong**: a failed download or a version with a code error isn't installed, and the widget keeps working. After a failed update, or while the widget can't load your expenses, it looks again every hour (`RETRY_HOURS`) until it works. If a new version stops before it can do that, run the `(backup)` script instead, or paste in a working version.

Only use an address you trust, because the script runs whatever code is there.

## Check the complete flow

1. Confirm that the current month's spreadsheet tab exists.
2. Open your `/exec` URL in a browser. It should return JSON with a `data` array of category/amount pairs and a total as the final row.
3. Feed a sample notification into the shortcut and inspect the three extracted fields.
4. Submit it once and confirm that exactly one row appears in columns A–E (with today's date) and the category summary updates.
5. Test the Wallet automation with a real transaction, then check the sheet and widget. Remove the sample row when finished.

After saving an expense, `doPost` returns the same summary JSON as `doGet`. Check the sheet before retrying a request that reported an error, since the row may already have been saved and a retry can create a duplicate.

## Updating an existing setup

1. Replace your Apps Script code with the current [Code.gs](./Code.gs), keeping your spreadsheet ID. Set the project time zone in **Project Settings** (the code no longer hard-codes `SGT`).
2. **Coming from the old layout** (entries in A–D, totals in E–F): run `setupTemplate` once. It backs up `Template` and the current month, then converts them. Rows that were in the old `Template` move to the new `Recurring` tab, and matching rows in the current month are marked `Fixed`. Older months still work in `Total YYYY` without changes. To convert them as well, run `migrateAllMonths`, which backs up each tab first. When you're happy with the result, delete the `(backup)` tabs.

   **Adding spillover to the current layout**: run `setupTemplate` to add the new columns to `Template` and the current month, then tick the categories you want in both.
3. Select **Deploy → Manage deployments → Edit → Version → New version → Deploy** to update the existing deployment.
4. If you create a different deployment instead, replace the URL in both the shortcut and Scriptable.
5. Update **AutomatedTracker** and its Wallet automation together: update the prompt's category list to match column I, add the `Token` field if you set `API_TOKEN`, and add the `error` check from step 4. Check any **Run Shortcut** references after renaming or importing. Keep the POST field names `Expense`, `Amount`, and `Category` unchanged. Do the same in **ExpenseTracker**.
6. Replace the widget script with the current [scriptable.js](./scriptable.js), then restore your own deployment URL (and `?Token=`) and any settings you changed. Skip this step if you use [automatic widget updates](#automatic-widget-updates).
7. Repeat the checks above after updating.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Automation does not run or receives empty input | Check the selected Wallet trigger/card and inspect the input on your device. A card-tap trigger does not guarantee access to every Wallet notification. |
| ChatGPT output cannot be parsed | Check the response before posting; align the prompt's output format with the parser and handle `null` or invalid results. |
| No expense appears | Verify the `/exec` URL, access settings, POST form fields, spreadsheet ID, and Apps Script execution logs. |
| A request fails at the start of a month | Confirm the `Template` tab exists and inspect the Apps Script execution logs; both endpoints create missing monthly tabs automatically. |
| An expense appears twice | Check for overlapping automations or a retried request. The backend does not deduplicate entries. |
| Category total is wrong | Check whether expenses landed in **Other** (the response includes a `warning`), and match the ChatGPT prompt to column I. Split rows count only **My Share**. |
| Response says `Unauthorized` | The `Token` form field or `?Token=` doesn't match the `API_TOKEN` script property. |
| Response says the sheet uses the old layout | Run `setupTemplate` in Apps Script. |
| Widget cannot load data | Open the endpoint (with `?Token=` if set) and check for a `data` array; confirm Scriptable uses your URL. While a refresh fails, the widget shows its last saved data with `Offline` (no connection) or `Can't update` (a problem with the web app), or `Couldn't load expenses` if nothing was saved yet. |
| Code changes have no effect | Deploy a new version of the existing web app after saving. |
