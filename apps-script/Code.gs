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

// Bump SCRIPT_VERSION on every change to this file. The phone app compares it with its
// MIN_SCRIPT_VERSION (oldest script it works with) and LATEST_SCRIPT_VERSION (newest available).
const SCRIPT_VERSION = 14;

// Where "Update & deploy" fetches the latest Code.gs and appsscript.json from.
const UPDATE_BASE_URL = 'https://raw.githubusercontent.com/joseplaysultimate/transaction_logger/main/apps-script/';

const MODEL = 'claude-sonnet-5-5';
const ANTHROPIC_VERSION = '2026-10-21';
const FOLDER_NAME = 'RealEstate_Receipts';
const EXAMPLE_PREFIX = 'e.g.';

const TABS = {
  Log: ['Timestamp', 'Date', 'Time', 'Type', 'Amount', 'Property', 'Unit', 'Payee', 'Payer',
        'Category', 'Volant_Category', 'Details', 'Other_People', 'Account', 'Receipt_URL',
        'Raw_Note', 'Logged_By', 'Client_ID', 'Scope', 'Reimburse_From', 'Reimbursed_On'],
  Properties: ['Nickname', 'Property', 'Units', 'Type', 'Property_Type'],
  Categories: ['Category', 'Type', 'Schedule'],
  Accounts: ['Account', 'Last_4'],
  Contacts: ['Name', 'Last_Used', 'Use_Count'],
  Users: ['Name', 'Token', 'Active', 'Created', 'Role'],
};

const OVERHEAD_NAME = 'Overhead';
const PROPERTY_TYPES = ['Single Family Residence', 'Multi-Family Residence', 'Condo / Townhouse',
  'Vacation/Short-Term Rental', 'Commercial', 'Land', 'Royalties', 'Other'];

/** Rental/Business keep their canonical spelling; any other value is a user-defined Type. */
function canonType_(v, fallback) {
  const s = cleanName_(v);
  if (!s) return fallback;
  if (/^rental$/i.test(s)) return 'Rental';
  if (/^business$/i.test(s)) return 'Business';
  if (/^personal$/i.test(s)) return 'Personal';
  if (/^income$/i.test(s)) return 'Income';
  if (/^expense$/i.test(s)) return 'Expense';
  return s;
}

const PERSONAL = 'Personal';

/** Business categories for a property's Type (all business categories if none are tagged with it);
 *  Personal entries use the categories tagged "Personal". */
function categoriesFor_(cfg, kind, scope) {
  if (scope === PERSONAL) return cfg.categories.filter(c => c.schedule === PERSONAL);
  const biz = cfg.categories.filter(c => c.schedule !== PERSONAL);
  const own = biz.filter(c => c.schedule === kind);
  return own.length ? own : biz;
}

const canonScope_ = v => (/^personal$/i.test(String(v || '').trim()) ? PERSONAL : 'Business');

/** Personal budget categories (based on Monarch Money's defaults), "Main: Detail". */
const DEFAULT_PERSONAL_CATEGORIES_ = (function () {
  const rows = [];
  const add = (type, main, details) => details.forEach(d => rows.push([main + ': ' + d, type, PERSONAL]));
  add('Income', 'Income', ['Paychecks', 'Interest', 'Dividends', 'Refunds & Reimbursements', 'Other Income']);
  add('Expense', 'Housing', ['Mortgage', 'Rent', 'HOA Dues', 'Home Insurance', 'Property Tax', 'Home Improvement', 'Home Maintenance']);
  add('Expense', 'Bills & Utilities', ['Electric', 'Gas', 'Water & Sewer', 'Garbage', 'Internet & Cable', 'Phone', 'Subscriptions & Streaming']);
  add('Expense', 'Food & Dining', ['Groceries', 'Restaurants & Bars', 'Coffee Shops', 'Fast Food', 'Alcohol']);
  add('Expense', 'Auto & Transport', ['Car Payment', 'Gas & Fuel', 'Auto Insurance', 'Auto Maintenance', 'Parking & Tolls',
    'Public Transit', 'Rideshare & Taxi', 'Registration & DMV']);
  add('Expense', 'Health & Wellness', ['Doctor', 'Dentist', 'Vision', 'Pharmacy', 'Health Insurance', 'Fitness & Gym']);
  add('Expense', 'Shopping', ['Clothing', 'Electronics', 'Household Supplies', 'Furniture & Housewares', 'Hobbies', 'General Shopping']);
  add('Expense', 'Travel', ['Airfare', 'Hotels & Lodging', 'Rental Car & Transportation', 'Travel Meals', 'Activities & Tours', 'Other Travel']);
  add('Expense', 'Entertainment', ['Movies & Shows', 'Events & Tickets', 'Recreation & Activities', 'Other Entertainment']);
  add('Expense', 'Personal Care', ['Hair & Beauty', 'Laundry & Dry Cleaning']);
  add('Expense', 'Children', ['Childcare', "Kids' Activities", 'School Supplies', 'Allowance']);
  add('Expense', 'Pets', ['Pet Food & Supplies', 'Vet', 'Pet Grooming']);
  add('Expense', 'Education', ['Tuition', 'Books & Supplies', 'Student Loans']);
  add('Expense', 'Gifts & Donations', ['Gifts', 'Charity']);
  add('Expense', 'Financial', ['Taxes', 'Financial & Legal Fees', 'Bank Fees', 'Life Insurance', 'Loan Payments', 'Cash & ATM']);
  add('Expense', 'Other', ['Miscellaneous', 'Uncategorized']);
  return rows;
})();

/** A category matches a transaction type if it is tagged with it, or tagged with something custom. */
function typeMatches_(catType, txType) {
  return !txType || catType === txType || (catType !== 'Income' && catType !== 'Expense');
}

/**
 * Default categories: "<Volant general category>: <detail>".
 * Rental = Volant RRE (Schedule E) + CapEx; Business = Volant Schedule C.
 * The text before the first ": " is what Volant's workbooks call the General Account.
 */
const DEFAULT_CATEGORIES_ = (function () {
  const rows = [];
  const add = (schedule, type, volant, details) =>
    details.forEach(d => rows.push([volant + ': ' + d, type, schedule]));
  const R = 'Rental', B = 'Business', I = 'Income', E = 'Expense';
  add(R, I, 'Gross Rental Income', ['Rents', 'Section 8 Rents', 'Short Term Rents']);
  add(R, I, 'Other Income', ['Application Fees', 'Late Fees', 'Pet Fees', 'Laundry', 'Storage', 'Parking',
    'Tenant Pass-Throughs', 'Cleaning & Other Upsells', 'Insurance Proceeds', 'Misc Interest Received']);
  add(R, E, 'Advertising', ['Advertising', 'Background & Credit Checks']);
  add(R, E, 'Auto Expenses', ['Mileage']);
  add(R, E, 'Travel', ['Travel']);
  add(R, E, 'Cleaning and Maintenance', ['Cleaning & Janitorial', 'Painting', 'Pest', 'Pool & Spa', 'Snow Removal',
    'Linens, Soaps, & Other Consumables']);
  add(R, E, 'Repairs', ['Electrical Repairs', 'Plumbing Repairs', 'HVAC Repairs', 'Appliance Repairs', 'Roof Repairs',
    'Door & Window Repairs', 'Security, Locks & Keys', 'Labor', 'Other Repairs']);
  add(R, E, 'Gardening', ['Gardening & Landscaping']);
  add(R, E, 'Supplies', ['R&M Supplies', 'Office Supplies']);
  add(R, E, 'Lease Commissions', ['Leasing Commissions']);
  add(R, E, 'Insurance', ['Rental Dwelling', 'Rental Condo', 'Flood', 'Hurricane', 'Earthquake', 'Liability', 'Umbrella']);
  add(R, E, 'Legal and Other Professional Fees', ['Legal', 'Accounting', 'Court Fees', 'Eviction Fees', 'Inspections',
    'Surveys', 'Appraisals']);
  add(R, E, 'Management Fees', ['Property Management', 'Service Calls', 'Booking & Platform Fees', 'Fund Management']);
  add(R, E, 'Mortgage Interest', ['Mortgage Interest']);
  add(R, E, 'Other Interest', ['Other Interest', 'Security Deposit Interest']);
  add(R, E, 'Mortgage Insurance Premiums', ['Private Mortgage Insurance (PMI)']);
  add(R, E, 'Property Taxes', ['Property Taxes', 'Special Assessments']);
  add(R, E, 'State Taxes (Franchise Tax and Gross Receipts Fees)', ['City, State, & Local Taxes',
    'Short Term Occupancy Taxes', 'Tax Licenses & Registrations']);
  add(R, E, 'Utilities', ['Gas', 'Electric', 'Gas & Electric', 'Garbage & Recycling', 'Telephone, Cable & Internet',
    'Water & Sewer', 'Heating Oil']);
  add(R, E, 'Association Dues', ['HOA Dues']);
  add(R, E, 'Bank Charges', ['Bank Fees']);
  add(R, E, 'Dues and Subscriptions', ['Software Subscriptions']);
  add(R, E, 'Licenses and Permits', ['Licenses', 'R&M Permits & Inspections']);
  add(R, E, 'Meals', ['Meals']);
  add(R, E, 'Entertainment', ['Entertainment']);
  add(R, E, 'Postage and Shipping', ['Postage']);
  add(R, E, 'Professional Development Fees', ['Education']);
  add(R, E, 'Other', ['Gifts', 'Rent Concessions', 'Other']);
  add(R, E, 'CapEx', ['New Roof', 'New Acquisitions', 'New Appliances', 'New HVAC', 'New Flooring & Carpet',
    'New Doors & Windows', 'New Landscaping', 'New Plumbing & Electrical', 'New Furniture & Equipment', 'Remodeling',
    'Closing Costs', 'Loan Costs']);
  add(B, I, 'Gross Revenue', ['Consulting Fees', 'Commissions Earned', 'Other Business Income']);
  add(B, E, 'Advertising', ['Marketing & Ads', 'Website']);
  add(B, E, 'Auto & Travel', ['Mileage', 'Fuel', 'Parking & Tolls']);
  add(B, E, 'Maintenance', ['Equipment Maintenance']);
  add(B, E, 'Commissions', ['Commissions Paid']);
  add(B, E, 'Wages', ['Payroll']);
  add(B, E, 'Contract Labor', ['Contractors & Virtual Assistants']);
  add(B, E, 'Insurance', ['Business Liability', 'Errors & Omissions']);
  add(B, E, 'Professional Fees', ['Legal', 'Accounting', 'Consulting']);
  add(B, E, 'Management Fees', ['Management']);
  add(B, E, 'Interest Exp', ['Business Loan Interest']);
  add(B, E, 'Other Interest Exp', ['Credit Card Interest']);
  add(B, E, 'Office Exp', ['Office Supplies', 'Software Subscriptions', 'Postage']);
  add(B, E, 'Rent/Lease Exp', ['Office Rent', 'Equipment Lease']);
  add(B, E, 'Travel', ['Airfare', 'Lodging', 'Ground Transportation']);
  add(B, E, 'Meals', ['Business Meals']);
  add(B, E, 'Entertainment', ['Entertainment']);
  add(B, E, 'Repairs', ['Equipment Repairs']);
  add(B, E, 'Supplies', ['Business Supplies']);
  add(B, E, 'Taxes', ['Business Licenses & Taxes']);
  add(B, E, 'Utilities', ['Phone', 'Internet', 'Electric']);
  add(B, E, 'Other Expense', ['Bank Fees', 'Education', 'Dues & Memberships']);
  return rows;
})();

/** "Repairs: Plumbing Repairs" → "Repairs" */
function volantOf_(category) {
  const s = String(category || '');
  const i = s.indexOf(': ');
  return i < 0 ? s.trim() : s.slice(0, i).trim();
}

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
    '1. Fill in the Properties and Accounts tabs (replace the grey "e.g." rows). Categories are pre-filled.\n' +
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
  const hasAdmin = rows.some(r => isActive_(r[2]) && /^admin$/i.test(String(r[4] || '')));
  sh.appendRow([name, token, true, new Date(), hasAdmin ? 'User' : 'Admin']);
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

function inviteLink_(webapp, token) {
  const appUrl = PropertiesService.getScriptProperties().getProperty('APP_URL') || DEFAULT_APP_URL;
  const code = Utilities.base64EncodeWebSafe(JSON.stringify({ u: webapp, t: token }), Utilities.Charset.UTF_8)
    .replace(/=+$/, '');
  return appUrl + '#join=' + code;
}

/** The deployed /exec URL, from the running web app or the saved WEBAPP_URL. */
function webappUrl_() {
  let url = '';
  try { url = ScriptApp.getService().getUrl() || ''; } catch (e) { /* not deployed */ }
  const props = PropertiesService.getScriptProperties();
  if (/\/exec$/.test(url)) { props.setProperty('WEBAPP_URL', url); return url; }
  return props.getProperty('WEBAPP_URL') || '';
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
  const link = inviteLink_(webapp, token);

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
    const who = authUser_(e && e.parameter && e.parameter.token);
    autoRepair_();
    const cfg = getConfig_();
    cfg.user = who.name;
    cfg.role = who.role;
    cfg.setupComplete = cfg.properties.length > 0;
    cfg.ok = true;
    cfg.scriptVersion = SCRIPT_VERSION;
    return json_(cfg);
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err), scriptVersion: SCRIPT_VERSION });
  }
}

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const who = authUser_(body.token);
    autoRepair_();
    const user = who.name;
    if (body.action === 'manage') return json_(Object.assign({ scriptVersion: SCRIPT_VERSION }, manage_(body, who)));
    if (body.action === 'parse') return json_(Object.assign({ ok: true, scriptVersion: SCRIPT_VERSION }, parse_(body)));
    if (body.action === 'save') return json_(Object.assign({ scriptVersion: SCRIPT_VERSION }, save_(body.record || {}, user)));
    throw new Error('Unknown action');
  } catch (err) {
    return json_({ ok: false, error: String(err.message || err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function auth_(token) { return authUser_(token).name; }

/** After an update, run Set up / Repair once automatically (new columns, tabs, default lists). */
function autoRepair_() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('SCHEMA_VERSION') === String(SCRIPT_VERSION)) return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    if (props.getProperty('SCHEMA_VERSION') === String(SCRIPT_VERSION)) return;
    ensureStructure_();
    props.setProperty('SCHEMA_VERSION', String(SCRIPT_VERSION));
  } catch (e) {
    console.error('autoRepair_ failed: ' + (e && e.stack || e));
  } finally {
    lock.releaseLock();
  }
}

/** Returns {name, role}. If nobody is an Admin yet, the first active user becomes Admin. */
function authUser_(token) {
  checkCopy_();
  token = String(token || '').trim();
  if (!token) throw new Error('Missing token');
  const sh = SpreadsheetApp.getActive().getSheetByName('Users');
  if (!sh) throw new Error('Not set up yet: run Receipt Logger → Set up');
  ensureAdmin_(sh);
  const row = dataRows_(sh).find(r => String(r[1]) === token);
  if (!row || !isActive_(row[2])) throw new Error('Invalid or deactivated token');
  return { name: String(row[0]), role: /^admin$/i.test(String(row[4] || '')) ? 'Admin' : 'User' };
}

function ensureAdmin_(sh) {
  if (sh.getRange(1, 5).getValue() !== 'Role') sh.getRange(1, 5).setValue('Role').setFontWeight('bold').setBackground('#e8eaed');
  const rows = dataRows_(sh);
  if (rows.some(r => isActive_(r[2]) && /^admin$/i.test(String(r[4] || '')))) return;
  const i = rows.findIndex(r => isActive_(r[2]) && String(r[0]).trim());
  if (i >= 0) sh.getRange(i + 2, 5).setValue('Admin');
}

/* ───────────────────────────── Manage (in-app admin) ───────────────────────────── */

const EDITABLE_TABS_ = ['Properties', 'Accounts', 'Categories'];

function manage_(body, who) {
  const isAdmin = who.role === 'Admin';
  const needAdmin = () => { if (!isAdmin) throw new Error('Only an Admin can do this'); };
  switch (body.op) {
    case 'info': {
      let latest = null, latestError = '';
      try { latest = latestRemote_().version; } catch (e) { latestError = String(e.message || e); }
      let ownerEmail = '';
      try { ownerEmail = Session.getEffectiveUser().getEmail(); } catch (e) { /* not available */ }
      return { ok: true, role: who.role, user: who.name, latestVersion: latest, latestError: latestError, ownerEmail: ownerEmail };
    }
    case 'update': needAdmin(); return update_(!!body.force);
    case 'repair': needAdmin(); ensureStructure_(); return { ok: true };
    case 'users': needAdmin(); return { ok: true, users: listUsers_() };
    case 'addUser': needAdmin(); return withLock_(() => addUser_(body.name, body.role));
    case 'invite': needAdmin(); return inviteFor_(body.name);
    case 'setUser': needAdmin(); return withLock_(() => setUser_(body.name, body.active, body.role));
    case 'rows': return rowsOf_(body.tab);
    case 'saveRow':
      if (body.row) needAdmin();   // editing an existing row is Admin-only; adding is open to everyone
      return withLock_(() => saveRow_(body.tab, body.row, body.key, body.values));
    case 'deleteRow': needAdmin(); return withLock_(() => deleteRow_(body.tab, body.row, body.key));
    case 'report': return report_(body.year, body.to);
    case 'reimbursements': return reimbursements_();
    case 'markReimbursed': needAdmin(); return withLock_(() => markReimbursed_(body.items || [], body.date));
  }
  throw new Error('Unknown manage operation');
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('Server busy, try again');
  try { return fn(); } finally { lock.releaseLock(); }
}

/* Users */
function listUsers_() {
  return dataRows_(sheet_('Users')).filter(r => String(r[0]).trim()).map(r => ({
    name: String(r[0]), active: isActive_(r[2]), role: /^admin$/i.test(String(r[4] || '')) ? 'Admin' : 'User',
    created: r[3] instanceof Date ? r[3].toISOString().slice(0, 10) : String(r[3] || ''),
  }));
}

function addUser_(name, role) {
  name = cleanName_(name);
  if (!name) throw new Error('Name is required');
  const sh = sheet_('Users');
  if (dataRows_(sh).some(r => norm_(r[0]) === norm_(name) && isActive_(r[2]))) {
    throw new Error('An active user named "' + name + '" already exists');
  }
  const token = Utilities.getUuid().replace(/-/g, '');
  sh.appendRow([name, token, true, new Date(), role === 'Admin' ? 'Admin' : 'User']);
  return inviteFor_(name);
}

function inviteFor_(name) {
  const row = dataRows_(sheet_('Users')).find(r => norm_(r[0]) === norm_(name) && isActive_(r[2]));
  if (!row) throw new Error('No active user named "' + name + '"');
  const webapp = webappUrl_();
  if (!webapp) throw new Error('Web app URL unknown. Deploy the script first.');
  return { ok: true, name: String(row[0]), inviteLink: inviteLink_(webapp, String(row[1])) };
}

function setUser_(name, active, role) {
  const sh = sheet_('Users');
  const rows = dataRows_(sh);
  const i = rows.findIndex(r => norm_(r[0]) === norm_(name) && (active === true ? true : isActive_(r[2])));
  if (i < 0) throw new Error('No user named "' + name + '"');
  const after = rows.map(r => r.slice());
  if (active !== undefined && active !== null) after[i][2] = !!active;
  if (role) after[i][4] = role === 'Admin' ? 'Admin' : 'User';
  if (!after.some(r => isActive_(r[2]) && /^admin$/i.test(String(r[4] || '')))) {
    throw new Error('There must be at least one active Admin');
  }
  sh.getRange(i + 2, 3).setValue(after[i][2]);
  sh.getRange(i + 2, 5).setValue(after[i][4] || 'User');
  return { ok: true, users: listUsers_() };
}

/* Properties / Accounts / Categories */
function rowsOf_(tab) {
  if (EDITABLE_TABS_.indexOf(tab) < 0) throw new Error('Unknown list');
  const sh = sheet_(tab);
  const headers = TABS[tab];
  const n = sh.getLastRow() - 1;
  const values = n > 0 ? sh.getRange(2, 1, n, headers.length).getDisplayValues() : [];
  const rows = [];
  values.forEach((v, i) => { if (isRealValue_(v[0])) rows.push({ row: i + 2, values: v }); });
  return { ok: true, tab: tab, headers: headers, rows: rows };
}

function saveRow_(tab, row, key, values) {
  if (EDITABLE_TABS_.indexOf(tab) < 0) throw new Error('Unknown list');
  const sh = sheet_(tab);
  const headers = TABS[tab];
  const v = headers.map((h, j) => cleanName_(values && values[j] !== undefined ? values[j] : ''));
  if (!v[0]) throw new Error(headers[0] + ' is required');
  if (tab === 'Properties') { v[2] = Math.max(0, parseInt(v[2], 10) || 0); v[3] = canonType_(v[3], 'Rental'); }
  if (tab === 'Accounts') v[1] = String(v[1]).replace(/\D/g, '').slice(-4);
  if (tab === 'Categories') { v[1] = canonType_(v[1], 'Expense'); v[2] = canonType_(v[2], 'Rental'); }
  const rows = dataRows_(sh);
  // Accounts: the same name may appear with different last 4 digits (a replacement card for the same account).
  const dupAt = rows.findIndex((r, i) => (i + 2) !== row && norm_(r[0]) === norm_(v[0]) &&
    (tab !== 'Categories' || canonType_(r[2], 'Rental') === v[2]) &&
    (tab !== 'Accounts' || String(r[1] || '').replace(/\D/g, '').slice(-4) === v[1]));
  if (dupAt >= 0) throw new Error('"' + v[0] + '" already exists');
  let target;
  if (row) {
    if (row < 2 || row > sh.getLastRow() || norm_(sh.getRange(row, 1).getValue()) !== norm_(key)) {
      throw new Error('The list changed. Reload and try again.');
    }
    target = row;
  } else {
    sh.appendRow(v);
    target = sh.getLastRow();
  }
  if (tab === 'Accounts') sh.getRange(target, 2).setNumberFormat('@');
  sh.getRange(target, 1, 1, headers.length).setValues([v]).setFontColor(null).setFontStyle(null);
  sortListTab_(tab);
  return rowsOf_(tab);
}

function deleteRow_(tab, row, key) {
  if (EDITABLE_TABS_.indexOf(tab) < 0) throw new Error('Unknown list');
  const sh = sheet_(tab);
  if (!row || row < 2 || row > sh.getLastRow() || norm_(sh.getRange(row, 1).getValue()) !== norm_(key)) {
    throw new Error('The list changed. Reload and try again.');
  }
  sh.deleteRow(row);
  return rowsOf_(tab);
}

/* Reports */
function report_(year, to) {
  year = parseInt(year, 10) || new Date().getFullYear();
  to = String(to || '').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new Error('Enter a valid email address');
  const ss = SpreadsheetApp.getActive();
  const tz = ss.getSpreadsheetTimeZone();
  const H = TABS.Log, ix = name => H.indexOf(name);
  const fmtDate = v => (v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : String(v || '').slice(0, 10));
  // Volant gets business only: Personal entries are left out of the report.
  const rows = dataRows_(sheet_('Log')).filter(r => String(r[ix('Client_ID')] || r[ix('Amount')]).trim() &&
    parseInt(fmtDate(r[ix('Date')]).slice(0, 4), 10) === year && canonScope_(r[ix('Scope')]) !== PERSONAL);
  const cfg = getConfig_();

  // Totals: Volant category × property
  const catType = {};
  cfg.categories.forEach(c => { const g = volantOf_(c.name); if (!catType[g]) catType[g] = c.type; });
  const groupOrder = [];
  cfg.categories.forEach(c => { const g = volantOf_(c.name); if (groupOrder.indexOf(g) < 0) groupOrder.push(g); });
  const propOrder = cfg.properties.map(p => p.name);
  const totals = {}, used = {};
  rows.forEach(r => {
    const g = String(r[ix('Volant_Category')] || volantOf_(r[ix('Category')])) || '(uncategorized)';
    const p = String(r[ix('Property')]);
    totals[g] = totals[g] || {};
    totals[g][p] = (totals[g][p] || 0) + (Number(r[ix('Amount')]) || 0);
    used[p] = true;
    if (groupOrder.indexOf(g) < 0) groupOrder.push(g);
    if (!catType[g]) catType[g] = String(r[ix('Type')]);
    if (propOrder.indexOf(p) < 0) propOrder.push(p);
  });
  const props = propOrder.filter(p => used[p]);
  const money = n => '$' + (Math.round(n * 100) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const td = 'style="border:1px solid #ddd;padding:4px 8px;text-align:right"';
  const th = 'style="border:1px solid #ddd;padding:4px 8px;background:#f1f3f4;text-align:left"';
  const section = type => {
    const groups = groupOrder.filter(g => totals[g] && catType[g] === type);
    if (!groups.length) return '';
    let html = '<tr><th ' + th + ' colspan="' + (props.length + 2) + '">' + type + '</th></tr>';
    const colSum = {}; let grand = 0;
    groups.forEach(g => {
      let rowSum = 0;
      html += '<tr><td style="border:1px solid #ddd;padding:4px 8px">' + esc(g) + '</td>' + props.map(p => {
        const v = totals[g][p] || 0; rowSum += v; colSum[p] = (colSum[p] || 0) + v; return '<td ' + td + '>' + (v ? money(v) : '') + '</td>';
      }).join('') + '<td ' + td + '><b>' + money(rowSum) + '</b></td></tr>';
      grand += rowSum;
    });
    html += '<tr><td style="border:1px solid #ddd;padding:4px 8px"><b>Total ' + type + '</b></td>' +
      props.map(p => '<td ' + td + '><b>' + money(colSum[p] || 0) + '</b></td>').join('') + '<td ' + td + '><b>' + money(grand) + '</b></td></tr>';
    return html;
  };
  const otherTypes = [];
  groupOrder.forEach(g => { const t = catType[g]; if (totals[g] && t !== 'Income' && t !== 'Expense' && otherTypes.indexOf(t) < 0) otherTypes.push(t); });
  const tableHtml = !rows.length ? '<p>No entries for ' + year + '.</p>'
    : '<table style="border-collapse:collapse;font-family:Arial,sans-serif;font-size:13px"><tr><th ' + th + '>Volant category</th>' +
      props.map(p => '<th ' + th + '>' + esc(p) + '</th>').join('') + '<th ' + th + '>Total</th></tr>' +
      section('Income') + section('Expense') + otherTypes.map(section).join('') + '</table>';

  // CSV attachments
  const csv = data => data.map(r => r.map(c => {
    const s2 = String(c === null || c === undefined ? '' : c);
    return /[",\n]/.test(s2) ? '"' + s2.replace(/"/g, '""') + '"' : s2;
  }).join(',')).join('\r\n');
  const attachments = [];
  props.forEach(p => {
    const data = [['Posting Date', 'Details', 'Description', 'Amount', 'Nature of Transaction', 'Category', 'Unit', 'Receipt']];
    rows.filter(r => String(r[ix('Property')]) === p)
      .sort((a, b) => fmtDate(a[ix('Date')]).localeCompare(fmtDate(b[ix('Date')])))
      .forEach(r => {
        const income = r[ix('Type')] === 'Income';
        const who = income ? r[ix('Payer')] : r[ix('Payee')];
        const desc = String(who || '') + (r[ix('Details')] ? ' - ' + r[ix('Details')] : '');
        data.push([fmtDate(r[ix('Date')]), income ? 'Credit' : 'Debit', desc, Number(r[ix('Amount')]) || 0,
          r[ix('Volant_Category')] || volantOf_(r[ix('Category')]), r[ix('Category')], r[ix('Unit')], r[ix('Receipt_URL')]]);
      });
    attachments.push(Utilities.newBlob(csv(data), 'text/csv', year + ' Volant - ' + p.replace(/[^\w .-]+/g, '_') + '.csv'));
  });
  const all = [H.slice(0, ix('Client_ID'))].concat(rows.map(r => r.slice(0, ix('Client_ID')).map((c, j) =>
    j === ix('Date') ? fmtDate(c) : (c instanceof Date ? Utilities.formatDate(c, tz, 'yyyy-MM-dd HH:mm') : c))));
  attachments.push(Utilities.newBlob(csv(all), 'text/csv', year + ' Transaction Log.csv'));

  MailApp.sendEmail({
    to: to,
    subject: 'Receipt Logger report ' + year + ' (' + ss.getName() + ')',
    htmlBody: '<p>Totals by Volant category and property for ' + year + ' (' + rows.length + ' entries).</p>' + tableHtml +
      '<p>Attached: one CSV per property in Volant\'s transaction layout (Posting Date, Details, Description, Amount, Nature of Transaction), plus the full year\'s log.</p>',
    attachments: attachments,
  });
  return { ok: true, count: rows.length, to: to, year: year };
}

/* Reimbursements: entries paid by you that someone (e.g. the Bank of America account) pays back */
function reimbursements_() {
  const sh = sheet_('Log'), H = TABS.Log, ix = n => H.indexOf(n);
  const tz = SpreadsheetApp.getActive().getSpreadsheetTimeZone();
  const n = sh.getLastRow() - 1;
  if (n < 1) return { ok: true, items: [] };
  const vals = sh.getRange(2, 1, n, H.length).getValues();
  const items = [];
  vals.forEach((r, i) => {
    if (!cleanName_(r[ix('Reimburse_From')]) || String(r[ix('Reimbursed_On')]).trim()) return;
    const d = r[ix('Date')];
    items.push({ row: i + 2, clientId: String(r[ix('Client_ID')]), date: d instanceof Date ? Utilities.formatDate(d, tz, 'yyyy-MM-dd') : String(d).slice(0, 10),
      from: cleanName_(r[ix('Reimburse_From')]), amount: Number(r[ix('Amount')]) || 0, property: String(r[ix('Property')]),
      unit: String(r[ix('Unit')]), payee: String(r[ix('Payee')]), category: String(r[ix('Category')]), details: String(r[ix('Details')]),
      receipt: String(r[ix('Receipt_URL')]) });
  });
  return { ok: true, items: items };
}

function markReimbursed_(items, date) {
  const sh = sheet_('Log'), H = TABS.Log;
  const idCol = H.indexOf('Client_ID') + 1, onCol = H.indexOf('Reimbursed_On') + 1;
  const d = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? String(date) : Utilities.formatDate(new Date(), SpreadsheetApp.getActive().getSpreadsheetTimeZone(), 'yyyy-MM-dd');
  let done = 0;
  items.forEach(it => {
    const row = Number(it.row);
    if (row >= 2 && row <= sh.getLastRow() && String(sh.getRange(row, idCol).getValue()) === String(it.clientId)) {
      sh.getRange(row, onCol).setValue(d).setNumberFormat('yyyy-mm-dd'); done++;
    }
  });
  return Object.assign(reimbursements_(), { marked: done });
}

/* Self-update: fetch latest code from GitHub, install it, version it, move the deployment to it */
function latestRemote_() {
  const get = name => {
    const r = UrlFetchApp.fetch(UPDATE_BASE_URL + name + '?t=' + Date.now(), { muteHttpExceptions: true });
    if (r.getResponseCode() !== 200) throw new Error('Could not download ' + name + ' (HTTP ' + r.getResponseCode() + ')');
    return r.getContentText();
  };
  const src = get('Code.gs');
  const m = /const SCRIPT_VERSION = (\d+);/.exec(src);
  if (!m) throw new Error('Downloaded code has no version number');
  return { src: src, manifest: get('appsscript.json'), version: Number(m[1]) };
}

function scriptApi_(method, path, body) {
  const resp = UrlFetchApp.fetch('https://script.googleapis.com/v1/projects/' + ScriptApp.getScriptId() + path, {
    method: method, contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    payload: body ? JSON.stringify(body) : undefined,
  });
  const code = resp.getResponseCode();
  let data = {};
  try { data = JSON.parse(resp.getContentText() || '{}'); } catch (e) { /* non-JSON */ }
  if (code >= 300) {
    const msg = (data.error && data.error.message) || ('HTTP ' + code);
    if (/Apps Script API|has not been used|is disabled|not enabled/i.test(msg)) {
      const err = new Error('API_DISABLED'); err.detail = msg; throw err;
    }
    if (code === 401 || code === 403) {
      const err = new Error('NEEDS_AUTH'); err.detail = msg; throw err;
    }
    throw new Error('Google update error: ' + msg);
  }
  return data;
}

function update_(force) {
  const remote = latestRemote_();
  if (!force && remote.version <= SCRIPT_VERSION) return { ok: true, upToDate: true, version: SCRIPT_VERSION };
  try {
    const cur = scriptApi_('get', '/content');
    const files = cur.files || [];
    const curManifestFile = files.find(f => f.name === 'appsscript');
    const curManifest = curManifestFile ? JSON.parse(curManifestFile.source) : {};
    const newManifest = JSON.parse(remote.manifest);
    const added = (newManifest.oauthScopes || []).filter(sc => (curManifest.oauthScopes || []).indexOf(sc) < 0);
    if (added.length) {
      return { ok: true, needsAuth: true, version: remote.version,
        error: 'This update needs new Google permissions, so the Sheet owner must install it once by hand (INSTALL.md → Updating the script).' };
    }
    if (curManifest.timeZone) newManifest.timeZone = curManifest.timeZone;   // keep the household's time zone
    const codeName = (files.find(f => f.type === 'SERVER_JS' && /SCRIPT_VERSION/.test(f.source || '')) || { name: 'Code' }).name;
    const keep = files.filter(f => f.name !== codeName && f.name !== 'appsscript');
    keep.push({ name: codeName, type: 'SERVER_JS', source: remote.src });
    keep.push({ name: 'appsscript', type: 'JSON', source: JSON.stringify(newManifest, null, 2) });
    scriptApi_('put', '/content', { files: keep });
    const ver = scriptApi_('post', '/versions', { description: 'Receipt Logger v' + remote.version });
    const m = /\/macros\/s\/([^/]+)\/exec/.exec(webappUrl_());
    if (!m) throw new Error('Could not find this web app\'s deployment');
    scriptApi_('put', '/deployments/' + m[1], { deploymentConfig: {
      scriptId: ScriptApp.getScriptId(), versionNumber: ver.versionNumber, manifestFileName: 'appsscript',
      description: 'Receipt Logger v' + remote.version } });
    return { ok: true, updated: true, from: SCRIPT_VERSION, to: remote.version };
  } catch (e) {
    if (e.message === 'API_DISABLED') {
      return { ok: true, apiDisabled: true, detail: e.detail || '', error: 'The Sheet owner needs to turn on "Google Apps Script API" once at https://script.google.com/home/usersettings, then try again.' };
    }
    if (e.message === 'NEEDS_AUTH') {
      return { ok: true, needsAuth: true, detail: e.detail || '', error: 'Google refused the update (' + (e.detail || 'permission') + '). The Sheet owner must install this update once by hand.' };
    }
    throw e;
  }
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
      kind: canonType_(r[3], 'Rental'),
      propertyType: cleanName_(r[4]),
    }));

  const seenCat = {};
  const categories = dataRows_(sheet_('Categories'))
    .filter(r => isRealValue_(r[0]))
    .map(r => ({
      name: String(r[0]).trim(),
      type: canonType_(r[1], 'Expense'),
      schedule: canonType_(r[2], 'Rental'),
    }))
    .filter(c => { const k = norm_(c.name) + '|' + c.schedule; return seenCat[k] ? false : (seenCat[k] = true); });

  const accounts = dataRows_(sheet_('Accounts'))
    .filter(r => isRealValue_(r[0]))
    .map(r => ({ name: String(r[0]).trim(), last4: String(r[1] || '').replace(/\D/g, '').slice(-4) }));

  const contacts = dataRows_(sheet_('Contacts'))
    .filter(r => isRealValue_(r[0]))
    .map(r => ({
      name: String(r[0]).trim(),
      lastUsed: r[1] instanceof Date ? r[1].toISOString() : (r[1] ? String(r[1]) : ''),
      useCount: Number(r[2]) || 0,
    }))
    .sort((a, b) => (b.lastUsed || '').localeCompare(a.lastUsed || '') || b.useCount - a.useCount);

  // Who has reimbursed before (for the app's list), most used first
  const counts = {};
  const logSh = sheet_('Log'), rfCol = TABS.Log.indexOf('Reimburse_From') + 1;
  if (logSh.getLastRow() > 1 && logSh.getLastColumn() >= rfCol) {
    logSh.getRange(2, rfCol, logSh.getLastRow() - 1, 1).getValues()
      .forEach(r => { const v = cleanName_(r[0]); if (v) counts[v] = (counts[v] || 0) + 1; });
  }
  const reimbursers = Object.keys(counts).sort((a, b) => counts[b] - counts[a]);

  return { properties: props, categories: categories, accounts: accounts, contacts: contacts, reimbursers: reimbursers };
}

/* ───────────────────────────── AI parsing ───────────────────────────── */

const PARSE_SCHEMA_ = (function () {
  const str = { anyOf: [{ type: 'string' }, { type: 'null' }] };
  return {
    type: 'object',
    additionalProperties: false,
    required: ['date', 'time', 'type', 'amount', 'property', 'unit', 'payee', 'payer',
               'category', 'details', 'other_people', 'account'],
    properties: {
      date: { type: 'string', description: 'YYYY-MM-DD' },
      time: { type: 'string', description: 'HH:MM, 24-hour' },
      type: { anyOf: [{ type: 'string', enum: ['Expense', 'Income'] }, { type: 'null' }] },
      amount: { anyOf: [{ type: 'number' }, { type: 'null' }] },
      property: str,
      unit: { anyOf: [{ type: 'integer' }, { type: 'string', enum: ['None'] }, { type: 'null' }] },
      payee: str,
      payer: str,
      category: str,
      details: str,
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
    'You extract one transaction from a receipt photo, a PDF and/or a short note.',
    'The user marked this as a ' + canonScope_(body.scope).toUpperCase() + ' transaction' +
      (canonScope_(body.scope) === PERSONAL ? ' (household spending, not the real estate business).' : ' (real estate business).'),
    'Today is ' + today + ' and the current time is ' + now + '.',
    'Rules:',
    '- date: the transaction date as YYYY-MM-DD. Resolve relative dates ("yesterday") from today. If no date is given, use today.',
    '- time: HH:MM 24-hour. If no time is given, use the current time.',
    '- type: "Expense" if money was paid out, "Income" if money was received. null if unclear.',
    '- amount: the total as a positive number (include tax and tip). null if unknown.',
    '- property: must be EXACTLY one of the known property nicknames below, or null.',
    '- unit: an integer unit number within that property\'s unit count; "None" if the note clearly applies to the whole property; null if unknown.',
    '- payee: who received the money. payer: who paid. Prefer the exact spelling from the known contacts when it is the same person or business.',
    (canonScope_(body.scope) === PERSONAL
      ? '- category: EXACTLY one of the known Personal categories below, matching the type. null if unsure.'
      : '- category: EXACTLY one of the known categories below, from the list for the property\'s Type, matching the type. null if unsure.'),
    '- details: a short plain description of what it was for, max 8 words, e.g. "Replaced kitchen faucet" or "March rent". null if unknown.',
    '- account: EXACTLY one of the known account names. If the receipt shows a card or account ending (e.g. ****7373), pick the account with those last 4 digits. null if unknown.',
    '- other_people: other people involved (e.g. "lunch with Bob"), using known contact spellings; null if none.',
    '- Use null for anything missing or uncertain. Do not guess.',
    '',
    'Known properties as "nickname" (full name/address): number of units. A receipt usually shows the address; ' +
      'a note usually uses the nickname. Always answer with the NICKNAME: ' +
      (cfg.properties.map(p => '"' + p.name + '"' + (p.address ? ' (' + p.address + ')' : '') + ': ' + p.totalUnits)
        .join('; ') || '(none)'),
    'Property schedules: ' + (cfg.properties.map(p => '"' + p.name + '" = ' + p.kind).join('; ') || '(none)'),
    'Known accounts (name: last 4): ' + (cfg.accounts.map(a => a.name + (a.last4 ? ': ' + a.last4 : '')).join('; ') || '(none)'),
    'Known categories by property Type (use the list for the property\'s Type; if a Type has no list, any category): ' +
      categoryList_({ categories: cfg.categories.filter(c => (c.schedule === PERSONAL) === (canonScope_(body.scope) === PERSONAL)) }),
    'Known contacts: ' + (cfg.contacts.slice(0, 300).map(c => c.name).join('; ') || '(none)'),
  ].join('\n');

  const content = [];
  if (body.imageBase64) {
    if (body.imageMime === 'application/pdf') {
      content.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: body.imageBase64 } });
    } else {
      content.push({ type: 'image', source: { type: 'base64', media_type: body.imageMime || 'image/jpeg', data: body.imageBase64 } });
    }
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
  return { fields: cleanParsed_(parsed, cfg, today, now, canonScope_(body.scope)) };
}

/** Snap AI output to known values; anything that doesn't validate becomes null. */
function cleanParsed_(p, cfg, today, now, scope) {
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
  out.category = null;
  if (p.category) {
    const pool = scope === PERSONAL || prop ? categoriesFor_(cfg, prop ? prop.kind : '', scope) : cfg.categories.filter(c => c.schedule !== PERSONAL);
    const c = pool.find(x => norm_(x.name) === norm_(p.category) && typeMatches_(x.type, out.type));
    out.category = c ? c.name : null;
  }
  out.details = p.details ? cleanName_(p.details).slice(0, 120) : null;
  out.account = findAccount_(cfg, p.account);
  out.other_people = Array.isArray(p.other_people) && p.other_people.length
    ? p.other_people.map(n => snap(n, names)).filter(Boolean) : null;
  if (out.other_people && !out.other_people.length) out.other_people = null;
  return out;
}

function categoryList_(cfg) {
  const kinds = [];
  cfg.categories.forEach(c => { if (kinds.indexOf(c.schedule) < 0) kinds.push(c.schedule); });
  if (!kinds.length) return '(none)';
  return kinds.map(k => k + ': ' + cfg.categories.filter(c => c.schedule === k)
    .map(c => c.name + ' [' + c.type + ']').join('; ')).join(' || ');
}

/** Find an account by name, or by its last 4 digits. */
function findAccount_(cfg, value) {
  if (!value) return null;
  const v = norm_(value);
  const digits = String(value).replace(/\D/g, '');
  const hit = cfg.accounts.find(a => norm_(a.name) === v) ||
              (digits.length >= 4 ? cfg.accounts.find(a => a.last4 && a.last4 === digits.slice(-4)) : null);
  return hit ? hit.name : null;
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

    // Items added from the app ("+ New") are written to the Sheet first
    addNewItems_(r.new || {});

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
      // Unit numbers 1..N are stored as numbers; anything else ("Garage", "Unit 11") is a user-defined unit.
      unit = /^\d+$/.test(String(unit).trim()) ? parseInt(unit, 10) : cleanName_(unit).slice(0, 40);
      if (unit === '' ) unit = 'None';
    }

    // Contacts: snap to existing spelling, add new ones
    const contacts = upsertContacts_([].concat(r.payee || [], r.payer || [], r.other_people || []));
    const canon = n => (n ? contacts[norm_(n)] || cleanName_(n) : '');
    const payee = canon(r.payee);
    const payer = canon(r.payer);
    if (r.type === 'Expense' && !payee) throw new Error('Payee is required for an Expense');
    if (r.type === 'Income' && !payer) throw new Error('Payer is required for Income');
    const others = (r.other_people || []).map(canon).filter(Boolean);

    const scope = canonScope_(r.scope);
    const cat = categoriesFor_(cfg, prop.kind, scope).find(c => norm_(c.name) === norm_(r.category));
    if (!cat) throw new Error('Choose a category from the ' + (scope === PERSONAL ? PERSONAL : prop.kind) + ' list, or add one with "+ New"');
    const reimburseFrom = r.type === 'Expense' ? cleanName_(r.reimburse_from).slice(0, 60) : '';
    if (!typeMatches_(cat.type, r.type)) throw new Error('"' + cat.name + '" is an ' + cat.type + ' category');
    const account = r.account ? findAccount_(cfg, r.account) : '';
    if (r.account && !account) throw new Error('Unknown account: ' + r.account);

    // Receipt image
    let receiptUrl = '';
    if (r.imageBase64) {
      const safe = s => String(s || '').replace(/[^\w.-]+/g, '_').slice(0, 40);
      const fname = [r.date, safe(prop.name), amount.toFixed(2), clientId.slice(0, 8)].join('_') + (r.imageMime === 'application/pdf' ? '.pdf' : '.jpg');
      const blob = Utilities.newBlob(Utilities.base64Decode(r.imageBase64), r.imageMime || 'image/jpeg', fname);
      receiptUrl = getReceiptsFolder_().createFile(blob).getUrl();
    }

    const row = [
      new Date(), dm[0],  // date string: Sheets parses it in the spreadsheet's own timezone
      String(r.time || ''), r.type, amount, prop.name, unit,
      payee, payer, cat.name, volantOf_(cat.name), cleanName_(r.details).slice(0, 200), others.join(', '),
      account || '', receiptUrl, String(r.raw_note || ''), user, clientId, scope, reimburseFrom, '',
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

/** Append a property / category / account created in the app, unless it already exists. Caller holds the lock. */
function addNewItems_(n) {
  const exists = (sh, col, value) => dataRows_(sh).some(r => norm_(r[col]) === norm_(value));
  if (n.property && cleanName_(n.property.name)) {
    const p = n.property, sh = sheet_('Properties');
    if (!exists(sh, 0, p.name)) {
      sh.appendRow([cleanName_(p.name), cleanName_(p.address), Math.max(0, parseInt(p.units, 10) || 0),
        canonType_(p.type, 'Rental'), cleanName_(p.propertyType)]);
    }
  }
  if (n.category && cleanName_(n.category.name)) {
    const c = n.category, sh = sheet_('Categories');
    const dup = dataRows_(sh).some(r => norm_(r[0]) === norm_(c.name) && canonType_(r[2], 'Rental') === canonType_(c.schedule, 'Rental'));
    if (!dup) sh.appendRow([cleanName_(c.name), canonType_(c.type, 'Expense'), canonType_(c.schedule, 'Rental')]);
  }
  if (n.account && cleanName_(n.account.name)) {
    const a = n.account, sh = sheet_('Accounts');
    const l4 = String(a.last4 || '').replace(/\D/g, '').slice(-4);
    const known = dataRows_(sh).some(r => norm_(r[0]) === norm_(a.name) &&
      (!l4 || String(r[1] || '').replace(/\D/g, '').slice(-4) === l4));
    if (!known) {   // new account, or a replacement card (same name, new last 4)
      sh.appendRow([cleanName_(a.name), String(a.last4 || '').replace(/\D/g, '').slice(-4)]);
      sh.getRange(sh.getLastRow(), 2).setNumberFormat('@').setValue(String(a.last4 || '').replace(/\D/g, '').slice(-4));
    }
  }
  if (n.category) sortListTab_('Categories');
  if (n.account) sortListTab_('Accounts');
}

/**
 * Keep lists tidy: Accounts A→Z by name; Categories grouped Income first, then Expense
 * (then any other Type), each A→Z by category name. Example ("e.g.") rows stay on top.
 */
function sortListTab_(tab) {
  if (tab !== 'Accounts' && tab !== 'Categories') return;
  const sh = SpreadsheetApp.getActive().getSheetByName(tab);
  if (!sh || sh.getLastRow() < 3) return;
  const width = TABS[tab].length, n = sh.getLastRow() - 1;
  const range = sh.getRange(2, 1, n, width);
  const rows = range.getValues();
  const real = rows.filter(r => String(r[0]).trim());
  const examples = real.filter(r => !isRealValue_(r[0]));
  const items = real.filter(r => isRealValue_(r[0]));
  const name = r => String(r[0]).trim().toLowerCase();
  const typeRank = r => { const t = canonType_(r[1], ''); return t === 'Income' ? 0 : t === 'Expense' ? 1 : 2; };
  items.sort(tab === 'Accounts'
    ? (a, b) => name(a).localeCompare(name(b))
    : (a, b) => typeRank(a) - typeRank(b) || name(a).localeCompare(name(b)) ||
        String(a[2]).localeCompare(String(b[2])));
  const sorted = examples.concat(items);
  while (sorted.length < n) sorted.push(new Array(width).fill(''));   // blank rows move to the bottom
  if (tab === 'Accounts') sh.getRange(2, 2, n, 1).setNumberFormat('@');   // keep leading zeros in Last_4
  range.setValues(sorted.map(r => r.map(v => (v === null || v === undefined ? '' : v))));
  range.setFontColor(null).setFontStyle(null);
  if (examples.length) sh.getRange(2, 1, examples.length, width).setFontColor('#9aa0a6').setFontStyle('italic');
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

/** Older Logs had "Reason"; rename to Category and add Volant_Category + Details after it. */
function migrateLog_(sh) {
  if (sh.getLastColumn() < 10) return;
  const h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const i = h.indexOf('Reason');
  if (i < 0 || h.indexOf('Category') >= 0) return;
  sh.getRange(1, i + 1).setValue('Category');
  sh.insertColumnsAfter(i + 1, 2);
  sh.getRange(1, i + 2, 1, 2).setValues([['Volant_Category', 'Details']]);
  const n = sh.getLastRow() - 1;
  if (n > 0) {
    const cats = sh.getRange(2, i + 1, n, 1).getValues();
    sh.getRange(2, i + 2, n, 1).setValues(cats.map(r => [volantOf_(r[0])]));
  }
}

/**
 * Dropdown choices live on a hidden "_Choices" tab, computed by formulas as
 * defaults + every value already used in the Sheet. So anything a person adds
 * (in the app or by typing in a cell) shows up in the dropdowns from then on,
 * and survives code updates and Set up / Repair.
 */
function ensureChoices_() {
  const ss = SpreadsheetApp.getActive();
  let ch = ss.getSheetByName('_Choices');
  if (!ch) ch = ss.insertSheet('_Choices');
  const lit = arr => '{' + arr.map(v => '"' + String(v).replace(/"/g, '""') + '"').join(';') + '}';
  const col = (defaults, ranges) =>
    '=LET(v, VSTACK(' + lit(defaults) + ', ' + ranges.join(', ') + '), ' +
    'UNIQUE(FILTER(v, LEN(TRIM(v)) > 0, LEFT(LOWER(v), 4) <> "e.g.")))';
  ch.getRange('A1:D1').setValues([['Type', 'Property_Type', 'Category_Type', 'Schedule']]).setFontWeight('bold');
  ch.getRange('A2').setFormula(col(['Rental', 'Business'], ['Properties!D2:D']));
  ch.getRange('B2').setFormula(col(PROPERTY_TYPES, ['Properties!E2:E']));
  ch.getRange('C2').setFormula(col(['Expense', 'Income'], ['Categories!B2:B']));
  ch.getRange('D2').setFormula(col(['Rental', 'Business'], ['Properties!D2:D', 'Categories!C2:C']));
  ch.getRange(1, 1).setNote('Managed by Receipt Logger. Dropdown choices = defaults + values already used. Do not edit.');
  ch.hideSheet();

  const props = ss.getSheetByName('Properties'), cats = ss.getSheetByName('Categories');
  const rows = sh => Math.max(sh.getMaxRows() - 1, 1);
  setRangeDropdown_(props.getRange(2, 4, rows(props), 1), ch.getRange('A2:A'));
  setRangeDropdown_(props.getRange(2, 5, rows(props), 1), ch.getRange('B2:B'));
  setRangeDropdown_(cats.getRange(2, 2, rows(cats), 1), ch.getRange('C2:C'));
  setRangeDropdown_(cats.getRange(2, 3, rows(cats), 1), ch.getRange('D2:D'));
}

function setRangeDropdown_(range, source) {
  // setAllowInvalid(true) = 'show a warning' instead of rejecting, so people can type their own values.
  range.setDataValidation(SpreadsheetApp.newDataValidation().requireValueInRange(source, true).setAllowInvalid(true).build());
}

/**
 * "Volant Export": pick a year + property → rows in Volant's transaction-tab layout
 *   (Posting Date | Details | Description | Amount | Nature of Transaction), ready to paste.
 * "Volant Summary": totals by Volant category (rows) × property (columns) for a year.
 */
function ensureVolantTabs_() {
  const ss = SpreadsheetApp.getActive();
  const year = new Date().getFullYear();

  let ex = ss.getSheetByName('Volant Export');
  if (!ex) {
    ex = ss.insertSheet('Volant Export');
    ex.getRange('A1:A2').setValues([['Year'], ['Property']]).setFontWeight('bold');
    ex.getRange('B1').setValue(year);
    ex.getRange('B2').setValue(OVERHEAD_NAME);
    ex.getRange('B1:B2').setBackground('#fff2a8');
    ex.getRange('D1').setValue('Pick a year and property, then copy rows 5+ into the matching Property tab of Volant\'s workbook.')
      .setFontStyle('italic').setFontColor('#5f6368');
    ex.getRange('A4:H4').setValues([['Posting Date', 'Details', 'Description', 'Amount', 'Nature of Transaction',
      'Category', 'Unit', 'Receipt']]).setFontWeight('bold').setBackground('#e8eaed');
    ex.setFrozenRows(4);
  }
  {
    // Log columns: B Date, D Type, E Amount, F Property, G Unit, H Payee, I Payer, J Category, K Volant, L Details, O Receipt, S Scope
    ex.getRange('A5').setFormula(
      '=IFERROR(LET(f, FILTER(Log!A2:U, Log!F2:F=$B$2, YEAR(Log!B2:B)=$B$1, Log!S2:S<>"Personal"),' +
      ' SORT(HSTACK(CHOOSECOLS(f,2), IF(CHOOSECOLS(f,4)="Income","Credit","Debit"),' +
      ' IF(CHOOSECOLS(f,4)="Income", CHOOSECOLS(f,9), CHOOSECOLS(f,8)) & IF(CHOOSECOLS(f,12)<>""," - "&CHOOSECOLS(f,12),""),' +
      ' CHOOSECOLS(f,5), CHOOSECOLS(f,11), CHOOSECOLS(f,10), CHOOSECOLS(f,7), CHOOSECOLS(f,15)), 1, TRUE)), "No entries")');
    ex.getRange('A5:A').setNumberFormat('yyyy-mm-dd');
    ex.getRange('D5:D').setNumberFormat('$#,##0.00');
  }
  ex.getRange('B2').setDataValidation(SpreadsheetApp.newDataValidation()
    .requireValueInRange(ss.getSheetByName('Properties').getRange('A2:A'), true).setAllowInvalid(true).build());

  let sm = ss.getSheetByName('Volant Summary');
  if (!sm) {
    sm = ss.insertSheet('Volant Summary');
    sm.getRange('A1').setValue('Year').setFontWeight('bold');
    sm.getRange('B1').setValue(year);
    sm.getRange('B1').setBackground('#fff2a8');
    sm.getRange('D1').setValue('Totals by Volant category (rows) and property (columns). Business entries only. Matches the RRE / Schedule C summary tabs.')
      .setFontStyle('italic').setFontColor('#5f6368');
  }
  {
    sm.getRange('A3').setFormula(
      '=IFERROR(QUERY(Log!A1:U, "select K, sum(E) where K is not null and K <> \'\' and (S is null or S <> \'Personal\') and year(B) = "&$B$1&" group by K pivot F label K \'Volant category\'", 1), "No entries for this year")');
    sm.getRange('B4:Z').setNumberFormat('$#,##0.00');
  }
}

function setPropertyNotes_(sh) {
  sh.getRange(1, 1).setNote('Short name people tap in the app and that the Log records, e.g. "Oak Plaza". Rows starting with "e.g." are ignored.');
  sh.getRange(1, 2).setNote('Full name or address, e.g. "1450 Oak St, Springfield". Helps match receipts that show the address.');
  sh.getRange(1, 3).setNote('Total number of units (whole number). Use 1 (or blank) for a single-unit property, 0 for Overhead.');
  sh.getRange(1, 4).setNote('Rental (Schedule E categories) or Business (Schedule C, e.g. Overhead). You can type your own; tag categories with the same Type on the Categories tab.');
  sh.getRange(1, 5).setNote('Kind of property, e.g. Single Family Residence. Pick from the list or type your own.');
}


function ensureStructure_() {
  const ss = SpreadsheetApp.getActive();
  Object.keys(TABS).forEach(name => {
    let sh = ss.getSheetByName(name);
    const isNew = !sh;
    if (!sh) sh = ss.insertSheet(name);
    const headers = TABS[name];
    if (name === 'Properties') migrateProperties_(sh);
    if (name === 'Log') migrateLog_(sh);
    const current = sh.getRange(1, 1, 1, headers.length).getValues()[0];
    if (current.join('|') !== headers.join('|')) {
      sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    }
    sh.getRange(1, 1, 1, headers.length).setFontWeight('bold').setBackground('#e8eaed');
    sh.setFrozenRows(1);
    if (isNew && name === 'Properties') {
      sh.getRange(2, 1, 1, 5).setValues([[EXAMPLE_PREFIX + ' Main St', EXAMPLE_PREFIX + ' 123 Main St, Springfield', 4, 'Rental', 'Multi-Family Residence']])
        .setFontColor('#9aa0a6').setFontStyle('italic');
    }
    if (name === 'Properties') {
      setPropertyNotes_(sh);
      const rows = dataRows_(sh);
      if (!rows.some(r => /^business/i.test(String(r[3] || '')))) {
        sh.appendRow([OVERHEAD_NAME, 'Business overhead (Schedule C)', 0, 'Business', '']);
      }
    }
    if (name === 'Categories') {
      if (!dataRows_(sh).some(r => String(r[0]).trim())) {
        sh.getRange(2, 1, DEFAULT_CATEGORIES_.length, 3).setValues(DEFAULT_CATEGORIES_);
      }
      // Add the default Personal categories once, filling in only the ones that are missing
      // (so a category someone already added with "+ New" doesn't block the whole list).
      const props = PropertiesService.getScriptProperties();
      if (props.getProperty('PERSONAL_SEEDED') !== '1') {
        const have = {};
        dataRows_(sh).forEach(r => { if (canonType_(r[2], '') === PERSONAL) have[norm_(r[0])] = true; });
        const missing = DEFAULT_PERSONAL_CATEGORIES_.filter(r => !have[norm_(r[0])]);
        if (missing.length) sh.getRange(sh.getLastRow() + 1, 1, missing.length, 3).setValues(missing);
        props.setProperty('PERSONAL_SEEDED', '1');
      }
      sh.getRange(1, 1).setNote('Format "<Volant category>: <detail>". The part before ": " is what Volant\'s workbooks call the General Account.');
      sh.getRange(1, 2).setNote('Income or Expense.');
      sh.getRange(1, 3).setNote('Rental (Schedule E + CapEx) or Business (Schedule C), shown based on the property\'s Type. "Personal" = household budget categories, used for Personal entries.');
    }
    if (isNew && name === 'Accounts') {
      sh.getRange(2, 1, 1, 2).setValues([[EXAMPLE_PREFIX + ' SW Business', '7373']])
        .setFontColor('#9aa0a6').setFontStyle('italic');
      sh.getRange(2, 2, sh.getMaxRows() - 1, 1).setNumberFormat('@');
      sh.getRange(1, 1).setNote('Bank account or card name as people should see it. Rows starting with "e.g." are ignored.');
      sh.getRange(1, 2).setNote('Last 4 digits of the card/account. Lets Claude pick the account from a receipt.');
    }
    if (name === 'Users') ensureAdmin_(sh);
    if (isNew && name === 'Users') {
      sh.getRange(1, 1).setNote('Managed by Receipt Logger → Add user / Deactivate user. Tokens are like passwords.');
    }
  });
  sortListTab_('Accounts');
  sortListTab_('Categories');
  ensureChoices_();
  ensureVolantTabs_();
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
