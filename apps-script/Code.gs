/**
 * Transaction Logger — Google Apps Script backend.
 *
 * Bound to a Google Sheet. Use the "Receipt Logger" menu in the Sheet to set up,
 * add users and get invite links. Deploy as a Web App:
 *   Execute as: Me  ·  Who has access: Anyone
 *
 * Secrets live in Script Properties (never in this file):
 *   ANTHROPIC_API_KEY   set by "Set up / Repair"
 *   RECEIPTS_FOLDER_ID  set by "Set up / Repair"
 *   WEBAPP_URL          set the first time you create an invite
 *   APP_URL             optional override of DEFAULT_APP_URL
 *   SHEET_ID            the Sheet these settings belong to (copy protection)
 *
 * Copy protection: if this Sheet is copied, the copy notices that SHEET_ID doesn't
 * match and wipes the inherited API key, Drive folder link, Web App URL and user
 * tokens, so a copy can never spend the original owner's API credits.
 */

// Shared phone app (GitHub Pages). Change if you host your own copy.
const DEFAULT_APP_URL = 'https://joseplaysultimate.github.io/transaction_logger/';

const MODEL = 'claude-sonnet-5-5';
const ANTHROPIC_VERSION = '2026-10-21';
const FOLDER_NAME = 'RealEstate_Receipts';
const EXAMPLE_PREFIX = 'e.g.';

const TABS = {
  Log: ['Timestamp', 'Date', 'Time', 'Type', 'Amount', 'Property', 'Unit', 'Payee', 'Payer',
        'Reason', 'Other_People', 'Account', 'Receipt_URL', 'Raw_Note', 'Logged_By', 'Client_ID'],
  Properties: ['Nickname', 'Property', 'Units'],
  Lists: ['Accounts', 'Reasons'],
  Contacts: ['Name', 'Last_Used', 'Use_Count'],
  Users: ['Name', 'Token', 'Active', 'Created'],
};

/* ───────────────────────────── Menu ───────────────────────────── */

function onOpen() {
  try { checkCopy_(); } catch (e) { /* never block the menu */ }
  SpreadsheetApp.getUi()
    .createMenu('Receipt Logger')
    .addItem('Set up / Repair', 'menuSetup')
    .addSeparator()
    .addItem('Add user', 'menuAddUser')
    .addItem('Show invite link', 'menuShowInvite')
    .addItem('Deactivate user', 'menuDeactivateUser')
    .addSeparator()
    .addItem('Help', 'menuHelp')
    .addToUi();
}

function menuSetup() {
  const ui = SpreadsheetApp.getUi();
  checkCopy_();
  ensureStructure_();
  getReceiptsFolder_();

  const props = PropertiesService.getScriptProperties();
  const hasKey = !!props.getProperty('ANTHROPIC_API_KEY');
  const res = ui.prompt(
    'Anthropic API key',
    (hasKey ? 'A key is already saved. Paste a new one to replace it, or leave blank to keep it.\n\n'
            : 'Paste your Anthropic API key (starts with sk-ant-). Get one at console.anthropic.com.\n\n') +
      'Tip: set a monthly spending limit in the Anthropic Console.',
    ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() === ui.Button.OK) {
    const key = res.getResponseText().trim();
    if (key) props.setProperty('ANTHROPIC_API_KEY', key);
  }

  ui.alert('Set up complete',
    'Tabs and the "' + FOLDER_NAME + '" Drive folder are ready.\n\n' +
    'Next:\n' +
    '1. Fill in the Properties and Lists tabs (replace the grey "e.g." rows).\n' +
    '2. Deploy → New deployment → Web app (Execute as: Me, Who has access: Anyone).\n' +
    '3. Receipt Logger → Add user, once per person.',
    ui.ButtonSet.OK);
}

function menuAddUser() {
  const ui = SpreadsheetApp.getUi();
  ensureStructure_();
  const res = ui.prompt('Add user', 'Name of the person (as it should appear in the Log):', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  const name = cleanName_(res.getResponseText());
  if (!name) return ui.alert('Name is required.');

  const sh = sheet_('Users');
  const rows = dataRows_(sh);
  if (rows.some(r => norm_(r[0]) === norm_(name) && isActive_(r[2]))) {
    return ui.alert('An active user named "' + name + '" already exists. Use "Show invite link" instead.');
  }
  const token = Utilities.getUuid().replace(/-/g, '');
  sh.appendRow([name, token, true, new Date()]);
  showInvite_(name, token);
}

function menuShowInvite() {
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt('Show invite link', 'Name of the user:', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  const name = res.getResponseText();
  const row = dataRows_(sheet_('Users')).find(r => norm_(r[0]) === norm_(name) && isActive_(r[2]));
  if (!row) return ui.alert('No active user named "' + name + '".');
  showInvite_(String(row[0]), String(row[1]));
}

function menuDeactivateUser() {
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt('Deactivate user', 'Name of the user to deactivate:', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  const name = res.getResponseText();
  const sh = sheet_('Users');
  const rows = dataRows_(sh);
  let count = 0;
  rows.forEach((r, i) => {
    if (norm_(r[0]) === norm_(name) && isActive_(r[2])) {
      sh.getRange(i + 2, 3).setValue(false);
      count++;
    }
  });
  ui.alert(count ? 'Deactivated "' + name + '". Their phone can no longer read or save.' : 'No active user named "' + name + '".');
}

function menuHelp() {
  SpreadsheetApp.getUi().alert('Receipt Logger help',
    '• Set up / Repair: creates tabs, the Drive folder and saves your Anthropic key. Safe to re-run.\n' +
    '• Deploy → New deployment → Web app (Execute as: Me, Who has access: Anyone).\n' +
    '• After ANY code change: Deploy → Manage deployments → Edit → Version: New version.\n' +
    '• Add user: creates a personal token and invite link for one person.\n' +
    '• Deactivate user: turns off one person\'s access immediately.\n\n' +
    'Full guide: INSTALL.md in the GitHub repository.',
    SpreadsheetApp.getUi().ButtonSet.OK);
}

function showInvite_(name, token) {
  const ui = SpreadsheetApp.getUi();
  const props = PropertiesService.getScriptProperties();
  let webapp = props.getProperty('WEBAPP_URL') || '';
  if (!/\/exec$/.test(webapp)) {
    let guess = '';
    try { guess = ScriptApp.getService().getUrl() || ''; } catch (e) { /* not deployed yet */ }
    const res = ui.prompt('Web App URL needed (one time)',
      'Deploy → Manage deployments → copy the Web app URL (ends in /exec) and paste it here.' +
      (/\/exec$/.test(guess) ? '\n\nDetected: ' + guess + '\n(leave blank to use it)' : ''),
      ui.ButtonSet.OK_CANCEL);
    if (res.getSelectedButton() !== ui.Button.OK) return;
    webapp = res.getResponseText().trim() || guess;
    if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(webapp)) {
      return ui.alert('That doesn\'t look like a Web App URL. It should start with https://script.google.com/ and end with /exec.');
    }
    props.setProperty('WEBAPP_URL', webapp);
  }
  const appUrl = props.getProperty('APP_URL') || DEFAULT_APP_URL;
  const code = Utilities.base64EncodeWebSafe(JSON.stringify({ u: webapp, t: token }), Utilities.Charset.UTF_8)
    .replace(/=+$/, '');
  const link = appUrl + '#join=' + code;

  const t = HtmlService.createTemplate(INVITE_HTML_);
  t.name = name;
  t.link = link;
  ui.showModalDialog(t.evaluate().setWidth(460).setHeight(560), 'Invite for ' + name);
}

const INVITE_HTML_ = `<!doctype html><html><head><base target="_top">
<script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"></script>
<style>
 body{font-family:-apple-system,Segoe UI,Roboto,sans-serif;margin:12px;color:#111}
 textarea{width:100%;height:84px;font-size:12px;box-sizing:border-box}
 button{font-size:15px;padding:8px 14px;margin:8px 0;cursor:pointer}
 #qr{display:flex;justify-content:center;margin:10px 0}
 .warn{background:#fff4d6;border:1px solid #f0c36d;padding:8px;border-radius:6px;font-size:13px}
 ol{padding-left:20px;font-size:13px}
</style></head><body>
<div class="warn">This link signs in as <b><?= name ?></b>. Share it like a password.</div>
<p><b>Invite link</b></p>
<textarea id="l" readonly><?= link ?></textarea>
<button onclick="copyLink()">Copy link</button> <span id="ok"></span>
<div id="qr"></div>
<ol>
 <li>Send the link to <?= name ?> (text/email), or have them scan the QR with the iPhone camera.</li>
 <li>They open it in <b>Safari</b>, tap <b>Copy setup code</b>, then Share → <b>Add to Home Screen</b>.</li>
 <li>They open the app from the Home Screen and tap <b>Paste setup code</b>.</li>
</ol>
<script>
 var link = document.getElementById('l').value;
 try { new QRCode(document.getElementById('qr'), {text: link, width: 220, height: 220, correctLevel: QRCode.CorrectLevel.L}); } catch (e) {}
 function copyLink(){
   var ta = document.getElementById('l'); ta.select();
   var done = function(){ document.getElementById('ok').textContent = 'Copied!'; };
   if (navigator.clipboard) navigator.clipboard.writeText(link).then(done, function(){ document.execCommand('copy'); done(); });
   else { document.execCommand('copy'); done(); }
 }
</script></body></html>`;

/* ───────────────────────────── Web endpoints ───────────────────────────── */

function doGet(e) {
  try {
    const user = auth_(e && e.parameter && e.parameter.token);
    const cfg = getConfig_();
    cfg.user = user;
    cfg.setupComplete = cfg.properties.length > 0;
    cfg.ok = true;
    return json_(cfg);
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err) });
  }
}

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const user = auth_(body.token);
    if (body.action === 'parse') return json_(Object.assign({ ok: true }, parse_(body)));
    if (body.action === 'save') return json_(save_(body.record || {}, user));
    throw new Error('Unknown action');
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function auth_(token) {
  checkCopy_();
  token = String(token || '').trim();
  if (!token) throw new Error('Missing token');
  const sh = SpreadsheetApp.getActive().getSheetByName('Users');
  if (!sh) throw new Error('Not set up yet: run Receipt Logger → Set up');
  const row = dataRows_(sh).find(r => String(r[1]) === token);
  if (!row || !isActive_(row[2])) throw new Error('Invalid or deactivated token');
  return String(row[0]);
}

/* ───────────────────────────── Config ───────────────────────────── */

function getConfig_() {
  // name = Nickname (what people pick and what the Log records); address = full Property name.
  const props = dataRows_(sheet_('Properties'))
    .filter(r => isRealValue_(r[0]) || isRealValue_(r[1]))
    .map(r => ({
      name: String(isRealValue_(r[0]) ? r[0] : r[1]).trim(),
      address: isRealValue_(r[1]) ? String(r[1]).trim() : '',
      totalUnits: Math.max(0, parseInt(r[2], 10) || 0),
    }));

  const listSh = sheet_('Lists');
  const header = listSh.getRange(1, 1, 1, listSh.getLastColumn()).getValues()[0];
  const listRows = dataRows_(listSh);
  const col = name => {
    const i = header.indexOf(name);
    if (i < 0) return [];
    const seen = {};
    return listRows.map(r => r[i]).filter(isRealValue_).map(v => String(v).trim())
      .filter(v => (seen[norm_(v)] ? false : (seen[norm_(v)] = true)));
  };

  const contacts = dataRows_(sheet_('Contacts'))
    .filter(r => isRealValue_(r[0]))
    .map(r => ({
      name: String(r[0]).trim(),
      lastUsed: r[1] instanceof Date ? r[1].toISOString() : (r[1] ? String(r[1]) : ''),
      useCount: Number(r[2]) || 0,
    }))
    .sort((a, b) => (b.lastUsed || '').localeCompare(a.lastUsed || '') || b.useCount - a.useCount);

  return { properties: props, accounts: col('Accounts'), reasons: col('Reasons'), contacts: contacts };
}

/* ───────────────────────────── AI parsing ───────────────────────────── */

const PARSE_SCHEMA_ = (function () {
  const str = { anyOf: [{ type: 'string' }, { type: 'null' }] };
  return {
    type: 'object',
    additionalProperties: false,
    required: ['date', 'time', 'type', 'amount', 'property', 'unit', 'payee', 'payer',
               'reason', 'other_people', 'account'],
    properties: {
      date: { type: 'string', description: 'YYYY-MM-DD' },
      time: { type: 'string', description: 'HH:MM, 24-hour' },
      type: { anyOf: [{ type: 'string', enum: ['Expense', 'Income'] }, { type: 'null' }] },
      amount: { anyOf: [{ type: 'number' }, { type: 'null' }] },
      property: str,
      unit: { anyOf: [{ type: 'integer' }, { type: 'string', enum: ['None'] }, { type: 'null' }] },
      payee: str,
      payer: str,
      reason: str,
      other_people: { anyOf: [{ type: 'array', items: { type: 'string' } }, { type: 'null' }] },
      account: str,
    },
  };
})();

function parse_(body) {
  checkCopy_();
  const key = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
  if (!key) throw new Error('Anthropic API key not set: run Receipt Logger → Set up');
  const cfg = getConfig_();
  const today = String(body.today || Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'));
  const now = String(body.now || Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'HH:mm'));

  const system = [
    'You extract one real estate business transaction from a receipt photo and/or a short note.',
    'Today is ' + today + ' and the current time is ' + now + '.',
    'Rules:',
    '- date: the transaction date as YYYY-MM-DD. Resolve relative dates ("yesterday") from today. If no date is given, use today.',
    '- time: HH:MM 24-hour. If no time is given, use the current time.',
    '- type: "Expense" if money was paid out, "Income" if money was received. null if unclear.',
    '- amount: the total as a positive number (include tax and tip). null if unknown.',
    '- property: must be EXACTLY one of the known property nicknames below, or null.',
    '- unit: an integer unit number within that property\'s unit count; "None" if the note clearly applies to the whole property; null if unknown.',
    '- payee: who received the money. payer: who paid. Prefer the exact spelling from the known contacts when it is the same person or business.',
    '- reason / account: prefer EXACTLY one of the known values below; otherwise a short value, or null.',
    '- other_people: other people involved (e.g. "lunch with Bob"), using known contact spellings; null if none.',
    '- Use null for anything missing or uncertain. Do not guess.',
    '',
    'Known properties as "nickname" (full name/address): number of units. A receipt usually shows the address; ' +
      'a note usually uses the nickname. Always answer with the NICKNAME: ' +
      (cfg.properties.map(p => '"' + p.name + '"' + (p.address ? ' (' + p.address + ')' : '') + ': ' + p.totalUnits)
        .join('; ') || '(none)'),
    'Known accounts: ' + (cfg.accounts.join('; ') || '(none)'),
    'Known reasons: ' + (cfg.reasons.join('; ') || '(none)'),
    'Known contacts: ' + (cfg.contacts.slice(0, 300).map(c => c.name).join('; ') || '(none)'),
  ].join('\n');

  const content = [];
  if (body.imageBase64) {
    content.push({ type: 'image', source: { type: 'base64', media_type: body.imageMime || 'image/jpeg', data: body.imageBase64 } });
  }
  content.push({ type: 'text', text: 'Note from the user: ' + (body.text ? String(body.text) : '(no note)') });

  const req = {
    model: MODEL,
    max_tokens: 4000,
    system: system,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: PARSE_SCHEMA_ } },
    fallbacks: 'default',
    messages: [{ role: 'user', content: content }],
  };

  const resp = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post',
    contentType: 'application/json',
    headers: {
      'x-api-key': key,
      'anthropic-version': ANTHROPIC_VERSION,
      'anthropic-beta': 'server-side-fallback-2026-07-01',
    },
    payload: JSON.stringify(req),
    muteHttpExceptions: true,
  });
  const code = resp.getResponseCode();
  const data = JSON.parse(resp.getContentText() || '{}');
  if (code !== 200) {
    const msg = (data.error && data.error.message) || ('HTTP ' + code);
    throw new Error('AI service error: ' + msg);
  }
  if (data.stop_reason === 'refusal') throw new Error('The AI declined this request. Fill in the fields manually.');
  const textBlocks = (data.content || []).filter(b => b.type === 'text');
  if (!textBlocks.length) throw new Error('AI returned no result. Fill in the fields manually.');
  let parsed;
  try {
    parsed = JSON.parse(textBlocks[textBlocks.length - 1].text);
  } catch (err) {
    throw new Error('AI returned unreadable output. Fill in the fields manually.');
  }
  return { fields: cleanParsed_(parsed, cfg, today, now) };
}

/** Snap AI output to known values; anything that doesn't validate becomes null. */
function cleanParsed_(p, cfg, today, now) {
  const out = {};
  out.date = /^\d{4}-\d{2}-\d{2}$/.test(p.date || '') ? p.date : today;
  out.time = /^\d{1,2}:\d{2}$/.test(p.time || '') ? p.time : now;
  out.type = p.type === 'Expense' || p.type === 'Income' ? p.type : null;
  out.amount = typeof p.amount === 'number' && p.amount > 0 ? Math.round(p.amount * 100) / 100 : null;

  const prop = p.property ? findProperty_(cfg, p.property) : null;
  out.property = prop ? prop.name : null;
  out.unit = null;
  if (prop) {
    if (prop.totalUnits <= 1 || p.unit === 'None') out.unit = 'None';
    else if (Number.isInteger(p.unit) && p.unit >= 1 && p.unit <= prop.totalUnits) out.unit = p.unit;
  }
  const snap = (v, list) => {
    if (!v) return null;
    const hit = list.find(x => norm_(x) === norm_(v));
    return hit || cleanName_(v) || null;
  };
  const names = cfg.contacts.map(c => c.name);
  out.payee = snap(p.payee, names);
  out.payer = snap(p.payer, names);
  out.reason = snap(p.reason, cfg.reasons);
  out.account = snap(p.account, cfg.accounts);
  out.other_people = Array.isArray(p.other_people) && p.other_people.length
    ? p.other_people.map(n => snap(n, names)).filter(Boolean) : null;
  if (out.other_people && !out.other_people.length) out.other_people = null;
  return out;
}

/** Find a property by nickname, or by its full name/address. */
function findProperty_(cfg, value) {
  const v = norm_(value);
  if (!v) return null;
  return cfg.properties.find(x => norm_(x.name) === v) ||
         cfg.properties.find(x => x.address && norm_(x.address) === v) || null;
}

/* ───────────────────────────── Save ───────────────────────────── */

function save_(r, user) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('Server busy, try again');
  try {
    const log = sheet_('Log');
    const clientId = String(r.clientId || '').trim();
    if (!clientId) throw new Error('Missing record ID');

    const idCol = TABS.Log.indexOf('Client_ID') + 1;
    if (log.getLastRow() > 1) {
      const found = log.getRange(2, idCol, log.getLastRow() - 1, 1)
        .createTextFinder(clientId).matchEntireCell(true).findNext();
      if (found) return { ok: true, duplicate: true, row: found.getRow() };
    }

    // Validate
    const cfg = getConfig_();
    if (r.type !== 'Expense' && r.type !== 'Income') throw new Error('Type must be Expense or Income');
    const amount = Number(r.amount);
    if (!(amount > 0)) throw new Error('Amount must be a positive number');
    const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(r.date || '');
    if (!dm) throw new Error('Date is required');
    const prop = findProperty_(cfg, r.property);
    if (!prop) throw new Error('Unknown property: ' + r.property);
    let unit = r.unit === undefined || r.unit === null || r.unit === '' ? 'None' : r.unit;
    if (unit !== 'None') {
      unit = parseInt(unit, 10);
      if (!(unit >= 1 && unit <= prop.totalUnits)) throw new Error('Unit must be 1–' + prop.totalUnits + ' or None');
    }

    // Contacts: snap to existing spelling, add new ones
    const contacts = upsertContacts_([].concat(r.payee || [], r.payer || [], r.other_people || []));
    const canon = n => (n ? contacts[norm_(n)] || cleanName_(n) : '');
    const payee = canon(r.payee);
    const payer = canon(r.payer);
    if (r.type === 'Expense' && !payee) throw new Error('Payee is required for an Expense');
    if (r.type === 'Income' && !payer) throw new Error('Payer is required for Income');
    const others = (r.other_people || []).map(canon).filter(Boolean);

    // Receipt image
    let receiptUrl = '';
    if (r.imageBase64) {
      const safe = s => String(s || '').replace(/[^\w.-]+/g, '_').slice(0, 40);
      const fname = [r.date, safe(prop.name), amount.toFixed(2), clientId.slice(0, 8)].join('_') + '.jpg';
      const blob = Utilities.newBlob(Utilities.base64Decode(r.imageBase64), r.imageMime || 'image/jpeg', fname);
      receiptUrl = getReceiptsFolder_().createFile(blob).getUrl();
    }

    const row = [
      new Date(), dm[0],  // date string: Sheets parses it in the spreadsheet's own timezone
      String(r.time || ''), r.type, amount, prop.name, unit,
      payee, payer, String(r.reason || ''), others.join(', '), String(r.account || ''),
      receiptUrl, String(r.raw_note || ''), user, clientId,
    ];
    log.appendRow(row);
    const rowNum = log.getLastRow();
    log.getRange(rowNum, 2).setNumberFormat('yyyy-mm-dd');
    log.getRange(rowNum, 3).setNumberFormat('@').setValue(String(r.time || ''));
    log.getRange(rowNum, 5).setNumberFormat('$#,##0.00');
    return { ok: true, row: rowNum, receiptUrl: receiptUrl };
  } finally {
    lock.releaseLock();
  }
}

/** Returns map normalizedName → canonical spelling, after adding/updating every name. */
function upsertContacts_(names) {
  const sh = sheet_('Contacts');
  const rows = dataRows_(sh);
  const index = {};
  rows.forEach((r, i) => { if (isRealValue_(r[0])) index[norm_(r[0])] = { row: i + 2, name: String(r[0]).trim(), count: Number(r[2]) || 0 }; });
  const now = new Date();
  const map = {};
  names.map(cleanName_).filter(Boolean).forEach(n => {
    const k = norm_(n);
    if (map[k]) return;
    if (index[k]) {
      sh.getRange(index[k].row, 2, 1, 2).setValues([[now, index[k].count + 1]]);
      map[k] = index[k].name;
    } else {
      sh.appendRow([n, now, 1]);
      index[k] = { row: sh.getLastRow(), name: n, count: 1 };
      map[k] = n;
    }
  });
  return map;
}

/* ───────────────────────────── Copy protection ───────────────────────────── */

/**
 * Script Properties travel with a copied Sheet. If SHEET_ID doesn't match this Sheet,
 * this is a copy: remove everything that belongs to the original owner.
 * Returns true if a copy was detected and cleaned.
 */
function checkCopy_() {
  const props = PropertiesService.getScriptProperties();
  const ss = SpreadsheetApp.getActive();
  if (!ss) return false;
  const here = ss.getId();
  const owner = props.getProperty('SHEET_ID');
  if (owner === here) return false;
  if (!owner) {             // first run of this code in this Sheet: claim it
    props.setProperty('SHEET_ID', here);
    return false;
  }
  ['ANTHROPIC_API_KEY', 'RECEIPTS_FOLDER_ID', 'WEBAPP_URL'].forEach(k => props.deleteProperty(k));
  props.setProperty('SHEET_ID', here);
  const users = ss.getSheetByName('Users');
  if (users && users.getLastRow() > 1) {
    users.getRange(2, 1, users.getLastRow() - 1, Math.max(users.getLastColumn(), 1)).clearContent();
  }
  try {
    ss.toast('This is a copy. Inherited API key, users and links were removed. Run Receipt Logger → Set up / Repair.',
      'Receipt Logger', 15);
  } catch (e) { /* no UI when called from the web app */ }
  return true;
}

/* ───────────────────────────── Sheet helpers ───────────────────────────── */

/** Older versions had [Property, Units]; insert a Nickname column in front. */
function migrateProperties_(sh) {
  const h = sh.getRange(1, 1, 1, 3).getValues()[0];
  if (String(h[0]).trim() !== 'Property' || String(h[1]).trim() !== 'Units') return;
  sh.insertColumnBefore(1);
  sh.getRange(1, 1, 1, 3).setValues([['Nickname', 'Property', 'Units']]);
  const n = sh.getLastRow() - 1;
  if (n > 0) {
    const rows = sh.getRange(2, 1, n, 2).getValues();
    rows.forEach((r, i) => {   // default each nickname to the existing name
      if (String(r[1]).toLowerCase().indexOf(EXAMPLE_PREFIX) === 0) {
        sh.getRange(i + 2, 1).setValue(EXAMPLE_PREFIX + ' Main St').setFontColor('#9aa0a6').setFontStyle('italic');
        sh.getRange(i + 2, 2).setValue(EXAMPLE_PREFIX + ' 123 Main St, Springfield');
      } else if (String(r[1]).trim()) {
        sh.getRange(i + 2, 1).setValue(r[1]);
      }
    });
  }
  setPropertyNotes_(sh);
}

function setPropertyNotes_(sh) {
  sh.getRange(1, 1).setNote('Short name people tap in the app and that the Log records, e.g. "Oak Plaza". Rows starting with "e.g." are ignored.');
  sh.getRange(1, 2).setNote('Full name or address, e.g. "1450 Oak St, Springfield". Helps match receipts that show the address.');
  sh.getRange(1, 3).setNote('Total number of units (whole number). Use 1 (or blank) for a single-unit property.');
}


function ensureStructure_() {
  const ss = SpreadsheetApp.getActive();
  Object.keys(TABS).forEach(name => {
    let sh = ss.getSheetByName(name);
    const isNew = !sh;
    if (!sh) sh = ss.insertSheet(name);
    const headers = TABS[name];
    if (name === 'Properties') migrateProperties_(sh);
    const current = sh.getRange(1, 1, 1, headers.length).getValues()[0];
    if (current.join('|') !== headers.join('|')) {
      sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    }
    sh.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#e8eaed');
    sh.setFrozenRows(1);
    if (isNew && name === 'Properties') {
      sh.getRange(2, 1, 1, 3).setValues([[EXAMPLE_PREFIX + ' Main St', EXAMPLE_PREFIX + ' 123 Main St, Springfield', 4]])
        .setFontColor('#9aa0a6').setFontStyle('italic');
      setPropertyNotes_(sh);
    }
    if (isNew && name === 'Lists') {
      sh.getRange(2, 1, 1, 2).setValues([[EXAMPLE_PREFIX + ' Business Checking', EXAMPLE_PREFIX + ' Repairs']])
        .setFontColor('#9aa0a6').setFontStyle('italic');
      sh.getRange(1, 1).setNote('Bank accounts / cards. Columns can have different lengths. Rows starting with "e.g." are ignored.');
      sh.getRange(1, 2).setNote('Categories for transactions, e.g. Repairs, Rent, Utilities, Meals.');
    }
    if (isNew && name === 'Users') {
      sh.getRange(1, 1).setNote('Managed by Receipt Logger → Add user / Deactivate user. Tokens are like passwords.');
    }
  });
  const def = ss.getSheetByName('Sheet1');
  if (def && ss.getSheets().length > 1 && def.getLastRow() === 0) ss.deleteSheet(def);
}

function getReceiptsFolder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('RECEIPTS_FOLDER_ID');
  if (id) {
    try {
      const f = DriveApp.getFolderById(id);
      if (!f.isTrashed()) return f;
    } catch (e) { /* recreate below */ }
  }
  const f = DriveApp.createFolder(FOLDER_NAME);
  props.setProperty('RECEIPTS_FOLDER_ID', f.getId());
  return f;
}

function sheet_(name) {
  const sh = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sh) throw new Error('Missing "' + name + '" tab: run Receipt Logger → Set up / Repair');
  return sh;
}

function dataRows_(sh) {
  const n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, Math.max(sh.getLastColumn(), 1)).getValues();
}

function isRealValue_(v) {
  const s = String(v === null || v === undefined ? '' : v).trim();
  return s !== '' && s.toLowerCase().indexOf(EXAMPLE_PREFIX) !== 0;
}

function isActive_(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }

function cleanName_(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }

function norm_(s) { return cleanName_(s).toLowerCase().replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim(); }
