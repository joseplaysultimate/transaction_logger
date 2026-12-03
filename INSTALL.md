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
- **Lists** tab: `Accounts` (bank accounts or cards) and `Reasons` (Repairs, Rent, Utilities, Meals…). The columns can have different lengths.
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
3. Tap the **Share** button → **Add to Home Screen** → **Add**.
4. Open **Tx Logger** from the Home Screen → tap **Paste** → **Connect**.

> Why the extra copy/paste step? iPhone keeps Safari and Home Screen apps separate, so the app can't carry over the invite by itself.

---

## Updating the script

When a new version of `apps-script/Code.gs` is released:
1. Sheet → **Extensions → Apps Script** → select all the code in `Code.gs`, delete it, and paste in the new version → 💾 **Save**.
2. **Deploy → Manage deployments → ✏️ Edit → Version: New version → Deploy.** The URL stays the same.
3. Your API key, users and data are kept.

## Managing users

| Task | How |
|---|---|
| Show someone's link again | Receipt Logger → **Show invite link** |
| Remove someone's access | Receipt Logger → **Deactivate user**. Takes effect immediately. |
| Give someone a new link (e.g. lost phone) | Deactivate them, then **Add user** again with the same name |

Treat invite links like passwords: anyone with one can add entries to your log.

---

## Using the app

1. **Take Photo**, **Choose Existing**, or **Text Only**.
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
| New property doesn't appear | App → ⚙️ Settings → **Refresh lists**. |
| App looks out of date | Close it fully and reopen it twice (updates download in the background). If that fails, delete it from the Home Screen and add it again; you'll need to paste the setup code again. |
| Receipt link won't open for others | Receipt images are private to the Sheet owner. Share the RealEstate_Receipts folder in Drive if others need them. |
