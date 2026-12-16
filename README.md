# Transaction Logger

An iPhone web app for logging real estate receipts and notes into a Google Sheet.

**Snap a receipt or type a note → Claude reads it → tap to fill anything missing → saved to your Sheet** (with the receipt image in Google Drive).

- 📷 Take a photo, pick an existing one, or just type
- 🏠 Properties with numbered units (or "None" for the whole property)
- 🧾 Categories in Volant CPA's format (`Repairs: Plumbing Repairs`), with Volant Summary and Volant Export tabs ready for tax time
- 💳 Accounts matched from the card's last 4 digits on the receipt
- 👥 Shared payee/payer list, most recent first, with a "Did you mean…?" typo guard
- 📴 Works offline: drafts and unsent entries are kept on the phone and sync later
- 🏠 Manage properties, accounts, categories and users from the app; **Generate report & email** for Volant; one-tap **Update & deploy**
- 🔑 Each person signs in with a personal invite link; access can be turned off any time
- 🗂️ Every household runs its own copy: its own Sheet, Drive folder, API key and users

**App:** https://joseplaysultimate.github.io/transaction_logger/

**Template Sheet (Make a copy):** _add your template's copy link here_. See [INSTALL.md](INSTALL.md), Part A, step 3.

## Get started

- **Starting your own log:** follow [INSTALL.md](INSTALL.md), Part B (about 10 minutes).
- **Joining someone's log:** open the invite link they send you on your iPhone and follow the on-screen steps ([INSTALL.md](INSTALL.md), Part C).

## How it works

```
iPhone app (GitHub Pages)  ──►  Your Google Apps Script  ──►  Google Sheet + Drive
                                        │
                                        └──►  Claude API (key stored in your script, never on phones)
```

| File | Purpose |
|---|---|
| `index.html`, `app.js`, `styles.css` | The phone app (no build step) |
| `manifest.json`, `sw.js`, `icons/` | Home Screen install and offline support |
| `apps-script/Code.gs`, `apps-script/appsscript.json` | Google Sheet backend |
| `INSTALL.md` | Step-by-step setup |

## Privacy

This repository contains only code. Your transactions, receipts, property list, API key and tokens live in your own Google account and on your phones, never here.

## For the app owner: releasing changes

- Changed `apps-script/Code.gs`? Raise `SCRIPT_VERSION` at the top of it, and `LATEST_SCRIPT_VERSION` at the top of `app.js`.
- Does the phone app now *need* the new script (a new field or action)? Also raise `MIN_SCRIPT_VERSION` in `app.js`. Households on older scripts will see the update banner.
- Changed any phone-app file? Raise `VERSION` in `sw.js` and `APP_VERSION` at the top of `app.js` (same number) so phones download the update and show the new version.

