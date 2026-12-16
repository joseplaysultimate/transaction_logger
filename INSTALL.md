# Installation

Three parts. Most people only need **Part B** (start a log) or **Part C** (join a log).

- **Part A: App owner** (one time): host the app and create the template Sheet.
- **Part B: New household** (about 10 minutes): your own Sheet, Drive folder and users.
- **Part C: Joining a log** (about 1 minute per phone).

You will need a Google account and an Anthropic API key (from [console.anthropic.com](https://console.anthropic.com)).

---

## Part A: App owner (one time)

### 1. Turn on GitHub Pages
1. Open the repository on GitHub → **Settings** → **Pages**.
2. Under **Build and deployment**, set Source to **Deploy from a branch**, Branch to **main**, folder **/ (root)**. Click **Save**.
3. After about a minute the app is live at `https://<your-github-name>.github.io/<repo-name>/`.

> If you host it at a different address, change `DEFAULT_APP_URL` at the top of `apps-script/Code.gs`.

### 2. Build the template Sheet
1. Create a new Google Sheet named **Transaction Logger (Template)**.
2. **Extensions → Apps Script**. Delete the starter code and paste in the full contents of `apps-script/Code.gs`.
3. Click the ⚙️ **Project Settings** icon → tick **Show "appsscript.json" manifest file in editor**. Back in the editor, open `appsscript.json` and replace its contents with `apps-script/appsscript.json`.
4. Click 💾 **Save**. Close the Apps Script tab and **reload the Sheet**. A **Receipt Logger** menu appears.
5. **Receipt Logger → Set up / Repair**. Approve the permissions (see the note below). When asked for the API key, click **Cancel**: a template should not contain your key.
6. This creates the tabs. Leave the grey "e.g." example rows in place.

### 3. Get the "Make a copy" link
1. **Share** → General access: **Anyone with the link** → **Viewer**. Copy the link.
2. Change the end of the link from `/edit?usp=sharing` to **`/copy`**.
   Example: `https://docs.google.com/spreadsheets/d/ABC123/copy`
3. Paste it into `README.md` where it says "add your template's copy link here".

Anyone who opens that link gets their own private copy of the Sheet and its script. They never see your data.

> **Only ever share the template's link, never your working Sheet's.** As a safety net, the script detects when it's running in a copy and automatically removes the inherited API key, user tokens, Drive folder link and Web App URL, so a copy can never spend your API credits. It can't remove copied *data* (transactions, properties), which is why the template should stay empty.

> **Permissions note:** Google shows "Google hasn't verified this app" because it's your own script. Click **Advanced → Go to (project name) → Allow**. The script asks for: this spreadsheet, Google Drive (to save receipt images), external requests (to call Claude), and showing dialogs.

---

## Part B: New household (about 10 minutes)

### 1. Make your copy
Open the template's **/copy** link → **Make a copy**. Rename it, e.g. "Smith Rentals Log".

### 2. Run setup
1. Reload the Sheet if the **Receipt Logger** menu isn't showing.
2. **Receipt Logger → Set up / Repair** → approve permissions (see the note above).
3. Paste your **Anthropic API key** when asked.
   - Tip: in the Anthropic Console, set a **monthly spending limit**. Each receipt costs roughly a cent.

This creates a Drive folder named **RealEstate_Receipts** for receipt images.

### 3. Deploy the web app
1. **Extensions → Apps Script** → **Deploy** (top right) → **New deployment**.
2. Click ⚙️ next to "Select type" → **Web app**.
3. Execute as: **Me**. Who has access: **Anyone**.
4. **Deploy** → copy the **Web app URL** (ends in `/exec`).

> "Anyone" is required so phones can reach it without a Google sign-in. Every request still needs a valid personal token.
>
> **After any code change**, you must publish a new version: **Deploy → Manage deployments → ✏️ Edit → Version: New version → Deploy**. The URL stays the same.

### 4. Fill in your lists
- **Properties** tab: one row per property. Replace the grey "e.g." row.
  - `Nickname`: the short name people tap in the app and that the Log records, e.g. "Oak Plaza".
  - `Property`: the full name or address, e.g. "1450 Oak St, Springfield". It helps Claude match receipts that show the address.
  - `Units`: the **total number of units** (use 1 for a single-family home).
  - `Type`: **Rental** (rental categories) or **Business** (Schedule C categories). You can type your own Type, e.g. "Flip". A property shows the categories tagged with its Type on the Categories tab, or all categories if none are tagged yet.
  - `Property_Type`: the kind of rental, e.g. Single Family Residence or Multi-Family Residence. Pick one or type your own.
- **Properties** also gets an **Overhead** row automatically (Type = Business) for business costs that aren't tied to a property. Its entries use Volant's Schedule C categories; rental properties use Volant's rental (Schedule E) categories plus CapEx. You can add more Business rows (e.g. one per company).
- **Accounts** tab: one row per bank account or card, with its **last 4 digits** (e.g. `SW Business` | `7373`). Claude uses the last 4 on a receipt to pick the account.
- **Categories** tab: **pre-filled**. Each category is `<Volant category>: <detail>`, e.g. `Repairs: Plumbing Repairs`. The part before the colon is the General Account name in Volant's workbooks. You can add, rename or remove rows; keep that pattern so the Volant tabs keep working.
- **Contacts** fills itself as you log payees and payers. You can pre-load names in the `Name` column.

### 5. Add users
**Receipt Logger → Add user** → enter a name (e.g. "Jose").
- The first time, it asks for the Web app URL from step 3. Paste it.
- A dialog shows that person's **invite link** and a **QR code**. Send it to them, or scan it with their iPhone camera.

Repeat for each person. Their name is recorded automatically in the Log's `Logged_By` column.

---

## Part C: Joining a log (each iPhone)

1. Open the invite link on the iPhone in **Safari** (scan the QR code, or tap the link in a message).
   - If it opens in another app's browser, choose **Open in Safari**.
2. Tap **1. Copy setup code**.
3. Tap **Share** (square with an up arrow). On newer iPhones, first tap the **≡** or **•••** button next to the address bar, then **Share**. Scroll down → **Add to Home Screen** → **Add**.
4. Open **Tx Logger** from the Home Screen → tap **Paste** → **Connect**.

> Why the extra copy/paste step? iPhone keeps Safari and Home Screen apps separate, so the app can't carry over the invite by itself.

---

## Adding new values

- **In the Sheet:** every dropdown also accepts a value you type yourself. Sheets shows a small warning triangle; that's expected. Once a value is used anywhere, it's added to that dropdown's choices automatically (a hidden `_Choices` tab keeps the lists; don't edit it).
- **In the app:** Property, Unit, Category, Account, Payee and Payer each have **+ New** (Unit has **Other…**). Anything added this way is written to the Sheet when the entry is saved, including entries saved offline. Before adding, the app checks for a similar existing name to avoid duplicates.

## Business vs Personal, and reimbursements

- **Business / Personal switch** (on the Details and Review screens): starts wherever your previous receipt left it.
  - **Business** uses Volant's categories and goes to Volant (Volant Summary, Volant Export and emailed reports). Home-office costs are Business.
  - **Personal** uses household budget categories (tagged `Personal` on the Categories tab, based on Monarch Money's defaults) and is never included in anything for Volant. Property defaults to the property whose Type is **Primary Residence**.
- **Reimbursed by** (expenses only): set to **Bank of America** automatically for properties whose Property_Type is **Co-Living**. Change it to No or another payer, or add a new one.
- **🏠 → Reimbursements** lists what's still owed, with totals per payer. Admins tick items and tap **Mark as reimbursed**, which records the date.
- The Log's last three columns are **Scope**, **Reimburse_From** and **Reimbursed_On**.

## Sending numbers to Volant

Two tabs in your Sheet do this for you. Neither needs editing; just change the yellow cells.

- **Volant Summary:** set the **Year** in B1. It shows totals by Volant category (rows) and property (columns), matching the summary tabs of Volant's RRE and Schedule C workbooks.
- **Volant Export:** set the **Year** (B1) and pick a **Property** (B2). Rows 5 and below list that property's transactions in Volant's layout: Posting Date, Details (Debit/Credit), Description, Amount, Nature of Transaction. Copy them into the matching Property tab of Volant's workbook. Category, Unit and Receipt link are included for reference.

Volant asks for receipts or invoices for repairs, maintenance and improvements of **$2,500 or more**. The app reminds you to attach a photo for those.

## Updating the script

**Normally (one tap):** in the app, open **🏠 Properties, users & reports → Update & deploy** and tap **Update & deploy** (Admins only). It downloads the latest script from this repository, installs it, creates a new version and moves the existing deployment to it. Your data, users and settings are kept, and the web address doesn't change.

**One-time setup for one-tap updates (Sheet owner):**
1. Turn on **Google Apps Script API** for your Google account at [script.google.com/home/usersettings](https://script.google.com/home/usersettings). The app shows a button for this if it's off.
2. Install script **version 7** by hand once (steps below). Version 7 adds the permissions needed for self-updating and emailing reports, and Google requires the owner to approve new permissions.

**If Google says the API "has not been used in project … or it is disabled"** (and that project page says "You need additional access"): Google won't let you change the hidden project it made for your script. Connect the script to your own (free) Google Cloud project once:
1. [console.cloud.google.com/projectcreate](https://console.cloud.google.com/projectcreate): name it `Transaction Logger`, then **Create**. Select it at the top, and copy the **Project number** from [IAM & Admin → Settings](https://console.cloud.google.com/iam-admin/settings).
2. For that project, enable the [Apps Script API](https://console.cloud.google.com/apis/library/script.googleapis.com), the [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com) (for saving receipts) and the [Google Sheets API](https://console.cloud.google.com/apis/library/sheets.googleapis.com).
3. [Google Auth Platform](https://console.cloud.google.com/auth/overview) → **Get started**: app name, support email, Audience **Internal** (Google Workspace accounts) or **External** (regular Gmail; then add your own address as a test user), contact email, then **Create**. Don't create an OAuth client; Apps Script makes its own.
4. Apps Script editor → ⚙️ **Project Settings** → **Change project** → paste the project number → **Set project**.
5. Run **menuSetup** once and approve the permissions, then **Deploy → Manage deployments → ✏️ → New version → Deploy**.
6. In the app: **Update & deploy → Reinstall latest version**. A green "Updated" means one-tap updates work.

Household members (who sign in with invite links) are not affected by the Audience setting; only the Sheet owner approves permissions.

**By hand** (first time, or when an update needs new Google permissions; the app will say so):
1. Sheet → **Extensions → Apps Script**. Replace all of `Code.gs` with the new version, and replace `appsscript.json` too → 💾 **Save**.
2. Select the function **menuSetup** and click **Run**. Approve the new permissions when Google asks. (Or reload the Sheet and use **Receipt Logger → Set up / Repair**.)
3. **Deploy → Manage deployments → ✏️ Edit → Version: New version → Deploy.** The URL stays the same.
4. Your API key, users and data are kept.

**How the app knows:** the script has a version number, shown in the app under ⚙️ Settings. If a household's script is older than the app needs, the app shows a red **"Sheet script needs updating"** banner. Processing and saving are paused, drafts still work, and nothing is lost. After updating, tap **Check again**. If the script works but a newer one exists, Settings and the Manage page show "Update available".

## Managing everything from the app

Tap **🏠 Properties, users & reports** on the app's home screen.

| Section | What you can do | Who |
|---|---|---|
| Properties, Accounts, Categories | View and add; edit or delete | Everyone can add; Admins edit and delete |
| Users | Add a person (gets an invite link to copy or share), show someone's invite link again, make Admin or User, deactivate or reactivate | Admins |
| Reports | **Generate report & email**: a summary table by Volant category and property for a tax year, plus one CSV per property in Volant's layout and the full year's log | Everyone |
| Update & deploy | Install the latest script in one tap | Admins |

**Roles:** if nobody is an Admin yet, the first active user automatically becomes Admin. There must always be at least one active Admin. Invite links work like passwords; deactivating a user stops their phone immediately.

The Sheet's **Receipt Logger** menu still works too, but you shouldn't need it after setup.

## Using the app

1. **Scan Receipt** (the app finds the receipt's edges and straightens it; drag the corners if needed, and choose Scan, Black & white or Color), **Choose Existing** (a photo or a PDF, e.g. an emailed invoice saved to Files), or **Text Only**.
2. Add details, e.g. "lunch with plumber for unit 2", then tap **Process**.
3. Claude fills in what it can. Tap the cards to fill in the rest; tap anything in the summary to change it.
4. **Save to Log**.

**Required:** Type, Amount, Date, Property, plus **Payee** for an expense or **Payer** for income. Unit defaults to "None (whole property)".

**Offline:** tap **Save draft** to keep a photo and note for later (Home → Drafts). If you save a completed entry with no signal, it's stored on the phone and sent automatically when you're back online (or tap **Sync now**).

---

## Troubleshooting

| Problem | Fix |
|---|---|
| "Unexpected response from the server" | The deployment's access isn't **Anyone**, or the URL isn't the `/exec` one. Redeploy (Part B, step 3). |
| "Invalid or deactivated token" | The user was deactivated or the link is wrong. Make a new invite. |
| "Anthropic API key not set" | Receipt Logger → Set up / Repair → paste the key. |
| "AI service error…" | Check the API key, its billing, and the spending limit in the Anthropic Console. You can still tap **Fill in manually**. |
| Code changes don't take effect | Publish a **new version** of the deployment (Part B, step 3 note). |
| "Choose a category from the … list" | The category must match the property's Type (Rental or Business) and the transaction type. Pick it from the list in the app. |
| New property doesn't appear | App → ⚙️ Settings → **Refresh lists**. |
| App looks out of date | Close it fully and reopen it twice (updates download in the background). If that fails, delete it from the Home Screen and add it again; you'll need to paste the setup code again. |
| Receipt link won't open for others | Receipt images are private to the Sheet owner. Share the RealEstate_Receipts folder in Drive if others need them. |
