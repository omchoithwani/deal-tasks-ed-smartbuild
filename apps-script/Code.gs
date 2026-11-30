/**
 * Ed SmartBuild – Weekly Deal Task Digest (Google Sheet)
 *
 * Every Friday ~4:30pm ET this adds a tab named "Week of <next Monday>" listing
 * Ed's open HubSpot tasks that are associated with deals.
 * Tasks with no linked deal are skipped.
 *
 * Columns: Status · Due · Days Overdue · Task · Deal · Deal Owner · Salesperson ·
 *          Contact · Company · Deal Description · Amount · Proposal Submitted ·
 *          Latest Note · Ed's Note
 *
 * Setup (once):
 *   1. Update PORTAL_ID and OWNER_IDS in CONFIG below.
 *   2. HubSpot Tasks menu → "Set HubSpot token"
 *   3. HubSpot Tasks menu → "Install weekly schedule"
 */

var CONFIG = {
  OWNER_IDS: ['1517615118'],            // Ed's HubSpot owner ID(s) — comma-separate for multiple
  PORTAL_ID: 'YOUR_PORTAL_ID',         // e.g. 47530880 — found in any HubSpot URL
  UI_DOMAIN: 'app.hubspot.com',
  PROPOSAL_PROPERTY: 'proposal_submission_date',
  SALESPERSON_PROPERTY: '',             // Internal name of salesperson custom deal property (optional)
  ED_NOTE_REGEX: /ed'?s\s*note/i,
  NOTE_MAX_CHARS: 1500,
  INCLUDE_OVERDUE: true,
  TIME_ZONE: 'America/New_York',
};

var HEADERS = [
  'Status', 'Due', 'Days Overdue', 'Task', 'Deal', 'Deal Owner', 'Salesperson',
  'Contact', 'Company', 'Deal Description', 'Amount', 'Proposal Submitted',
  'Latest Note', "Ed's Note",
];
var COL_WIDTHS = [80, 150, 70, 260, 200, 130, 130, 150, 150, 220, 100, 130, 340, 340];
var HEADER_ROW = 4;

/* ------------------------------------------------------------------ menu */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('HubSpot Tasks')
    .addItem('Update now', 'updateWeeklyTasks')
    .addSeparator()
    .addItem('Set HubSpot token', 'setHubSpotToken')
    .addItem('Install weekly schedule (Fri 4:30pm ET)', 'installWeeklyTrigger')
    .addToUi();
}

function setHubSpotToken() {
  var ui = SpreadsheetApp.getUi();
  var res = ui.prompt(
    'HubSpot private app token',
    'Paste the Ed SmartBuild private app token.\n' +
    'Required scopes: crm.objects.deals.read, crm.objects.contacts.read, crm.objects.owners.read, ' +
    'crm.objects.notes.read (or CRM read-all).',
    ui.ButtonSet.OK_CANCEL
  );
  if (res.getSelectedButton() !== ui.Button.OK) return;
  var token = res.getResponseText().replace(/^\s*(bearer\s+)?/i, '').replace(/["'\s]/g, '');
  if (!token) return;

  if (!/^pat-/.test(token)) {
    ui.alert(
      "That doesn't look like a private app token",
      'Private app tokens start with "pat-".\n\n' +
      'In HubSpot: Settings → Integrations → Private Apps → open the app → ' +
      'Auth tab → Access token → Show → Copy.\n\n' +
      'Nothing was saved.',
      ui.ButtonSet.OK
    );
    return;
  }

  var check = UrlFetchApp.fetch('https://api.hubapi.com/crm/v3/objects/tasks/search', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify({ limit: 1, properties: ['hs_task_subject'] }),
    muteHttpExceptions: true,
  });
  var code = check.getResponseCode();
  if (code === 401) {
    ui.alert('HubSpot rejected this token (401)',
      'The token is invalid or was rotated. Copy a fresh "Access token" from the private app and try again. Nothing was saved.',
      ui.ButtonSet.OK);
    return;
  }
  if (code === 403) {
    ui.alert('Token is missing permissions (403)',
      'Add these scopes to the private app, then try again:\n' +
      'crm.objects.deals.read, crm.objects.contacts.read, crm.objects.owners.read\n\n' +
      check.getContentText(), ui.ButtonSet.OK);
    return;
  }
  if (code < 200 || code >= 300) {
    ui.alert('HubSpot returned ' + code, check.getContentText(), ui.ButtonSet.OK);
    return;
  }

  PropertiesService.getScriptProperties().setProperty('HUBSPOT_ACCESS_TOKEN', token);
  ui.alert('Token works and is saved. Now run "Update now" to test.');
}

function installWeeklyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === 'updateWeeklyTasks') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('updateWeeklyTasks')
    .timeBased()
    .onWeekDay(ScriptApp.WeekDay.FRIDAY)
    .atHour(16)
    .nearMinute(30)
    .inTimezone(CONFIG.TIME_ZONE)
    .create();
  SpreadsheetApp.getUi().alert('Scheduled: every Friday around 4:30pm Eastern.');
}

/* ------------------------------------------------------------- main job */

function updateWeeklyTasks(arg) {
  var now = arg instanceof Date ? arg : new Date();
  var win = digestWindow_(now);

  var upcoming = searchOpenTasks_([
    { propertyName: 'hs_timestamp', operator: 'GTE', value: String(win.start.getTime()) },
    { propertyName: 'hs_timestamp', operator: 'LTE', value: String(win.end.getTime()) },
  ]);
  var overdue = CONFIG.INCLUDE_OVERDUE
    ? searchOpenTasks_([{ propertyName: 'hs_timestamp', operator: 'LT', value: String(win.start.getTime()) }]).reverse()
    : [];

  var records = enrich_(upcoming, 'Upcoming', now).concat(enrich_(overdue, 'Overdue', now));
  writeWeekTab_(win, records, upcoming.length, overdue.length, now);
  console.log('Wrote ' + upcoming.length + ' upcoming and ' + overdue.length + ' overdue task(s).');
}

/* -------------------------------------------------------------- dates */

/** Window: now → next Sunday 23:59 ET. The Monday label names the tab. */
function digestWindow_(now) {
  var parts = Utilities.formatDate(now, CONFIG.TIME_ZONE, 'yyyy-MM-dd').split('-').map(Number);
  var y = parts[0], m = parts[1], d = parts[2];
  var dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun … 6=Sat
  var daysToMonday = dow === 1 ? 0 : (8 - dow) % 7;
  var end = new Date(Date.UTC(y, m - 1, d + daysToMonday + 6, 23, 59, 59, 999));
  var monday = new Date(Date.UTC(y, m - 1, d + daysToMonday));
  return {
    start: now,
    end: end,
    label: Utilities.formatDate(monday, 'UTC', 'MMM d, yyyy'),
  };
}

function isMidnightUtc_(d) {
  return d.getUTCHours() === 0 && d.getUTCMinutes() === 0;
}

/** A sheet-friendly Date: date-only tasks show as the calendar day, not the UTC midnight. */
function dueCellDate_(raw) {
  var d = new Date(raw);
  if (!isMidnightUtc_(d)) return { value: d, format: 'ddd, mmm d yyyy h:mm am/pm' };
  var local = Utilities.parseDate(Utilities.formatDate(d, 'UTC', 'yyyy-MM-dd'), CONFIG.TIME_ZONE, 'yyyy-MM-dd');
  return { value: local, format: 'ddd, mmm d yyyy' };
}

/* ------------------------------------------------------------ HubSpot */

function hubspot_(method, path, body) {
  var token = PropertiesService.getScriptProperties().getProperty('HUBSPOT_ACCESS_TOKEN');
  if (!token) throw new Error('No HubSpot token. Use "HubSpot Tasks → Set HubSpot token" first.');
  var opts = {
    method: method,
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token },
    muteHttpExceptions: true,
  };
  if (body) opts.payload = JSON.stringify(body);

  for (var attempt = 0; ; attempt++) {
    var res = UrlFetchApp.fetch('https://api.hubapi.com' + path, opts);
    var code = res.getResponseCode();
    if (code >= 200 && code < 300) return code === 204 ? null : JSON.parse(res.getContentText());
    if (code === 401) {
      throw new Error('HubSpot rejected the saved token (401). Use "HubSpot Tasks → Set HubSpot token" to re-enter it.');
    }
    var transient = [429, 500, 502, 503, 504].indexOf(code) !== -1;
    if (!transient || attempt >= 5) {
      throw new Error('HubSpot ' + method + ' ' + path + ' → ' + code + ': ' + res.getContentText());
    }
    Utilities.sleep(1000 * Math.pow(2, attempt));
  }
}

function chunk_(arr, n) {
  var out = [];
  for (var i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

function unique_(arr) {
  var seen = {};
  return arr.map(String).filter(function(x) { return seen[x] ? false : (seen[x] = true); });
}

function searchOpenTasks_(timestampFilters) {
  var tasks = [];
  var after;
  do {
    var body = {
      filterGroups: [{
        filters: [
          { propertyName: 'hs_task_status', operator: 'NOT_IN', values: ['COMPLETED', 'DEFERRED'] },
          { propertyName: 'hubspot_owner_id', operator: 'IN', values: CONFIG.OWNER_IDS },
        ].concat(timestampFilters),
      }],
      properties: ['hs_task_subject', 'hs_task_status', 'hs_timestamp', 'hubspot_owner_id'],
      sorts: [{ propertyName: 'hs_timestamp', direction: 'ASCENDING' }],
      limit: 100,
    };
    if (after) body.after = after;
    var data = hubspot_('post', '/crm/v3/objects/tasks/search', body);
    tasks = tasks.concat(data.results || []);
    after = data.paging && data.paging.next && data.paging.next.after;
  } while (after);
  return tasks;
}

/** { fromId: [toId, …] } via v4 batch associations API. */
function batchAssociations_(fromType, toType, ids) {
  var map = {};
  chunk_(unique_(ids), 1000).forEach(function(part) {
    var data = hubspot_('post', '/crm/v4/associations/' + fromType + '/' + toType + '/batch/read',
      { inputs: part.map(function(id) { return { id: id }; }) });
    (data.results || []).forEach(function(r) {
      map[String(r.from.id)] = (r.to || []).map(function(t) { return String(t.toObjectId); });
    });
  });
  return map;
}

/** { id: properties } via batch read. */
function batchRead_(objectType, ids, properties) {
  var map = {};
  chunk_(unique_(ids.filter(Boolean)), 100).forEach(function(part) {
    var data = hubspot_('post', '/crm/v3/objects/' + objectType + '/batch/read', {
      inputs: part.map(function(id) { return { id: id }; }),
      properties: properties,
    });
    (data.results || []).forEach(function(r) { map[String(r.id)] = r.properties; });
  });
  return map;
}

/** All associated object IDs (paginated). */
function associatedIds_(fromType, fromId, toType) {
  var ids = [];
  var after;
  do {
    var data = hubspot_('get', '/crm/v4/objects/' + fromType + '/' + fromId + '/associations/' + toType +
      '?limit=500' + (after ? '&after=' + encodeURIComponent(after) : ''));
    (data.results || []).forEach(function(r) { ids.push(String(r.toObjectId)); });
    after = data.paging && data.paging.next && data.paging.next.after;
  } while (after);
  return ids;
}

var ownerCache_ = {};
function ownerName_(ownerId) {
  if (!ownerId) return '';
  if (ownerId in ownerCache_) return ownerCache_[ownerId];
  var name = '';
  try {
    var o = hubspot_('get', '/crm/v3/owners/' + ownerId);
    name = [o.firstName, o.lastName].filter(Boolean).join(' ') || o.email || '';
  } catch (e) {
    // deactivated or missing owner — leave blank
  }
  ownerCache_[ownerId] = name;
  return name;
}

function noteText_(html) {
  var text = String(html || '')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
  return text.length > CONFIG.NOTE_MAX_CHARS ? text.slice(0, CONFIG.NOTE_MAX_CHARS) + '…' : text;
}

function formatNote_(note) {
  if (!note) return '';
  var when = note.hs_createdate;
  var header = (when ? Utilities.formatDate(new Date(when), CONFIG.TIME_ZONE, 'MMM d, yyyy') : '') +
    (note.hubspot_owner_id ? ' — ' + ownerName_(note.hubspot_owner_id) : '');
  return (header + '\n' + noteText_(note.hs_note_body)).trim();
}

function formatAmount_(raw) {
  var num = parseFloat(raw);
  if (isNaN(num)) return '';
  return '$' + num.toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function formatDate_(raw) {
  if (!raw) return '';
  var d = new Date(raw);
  if (isNaN(d.getTime())) return raw;
  return Utilities.formatDate(d, CONFIG.TIME_ZONE, 'MMM d, yyyy');
}

function link_(kind, id) {
  var base = 'https://' + CONFIG.UI_DOMAIN;
  if (kind === 'task')    return base + '/tasks/'    + CONFIG.PORTAL_ID + '/view/all/task/' + id;
  if (kind === 'deal')    return base + '/contacts/' + CONFIG.PORTAL_ID + '/record/0-3/' + id;
  if (kind === 'contact') return base + '/contacts/' + CONFIG.PORTAL_ID + '/record/0-1/' + id;
  return base;
}

function fullName_(c) {
  return [c.firstname, c.lastname].map(function(s) { return (s || '').trim(); }).filter(Boolean).join(' ') ||
    c.email || '(unnamed)';
}

/* ------------------------------------------------- enrichment */

function enrich_(tasks, status, now) {
  if (!tasks.length) return [];
  var taskIds = tasks.map(function(t) { return t.id; });

  // Batch: tasks → deals
  var taskDeals = batchAssociations_('tasks', 'deals', taskIds);
  var dealIdForTask = {};
  var allDealIds = [];
  taskIds.forEach(function(id) {
    var dealId = (taskDeals[id] || [])[0] || null;
    dealIdForTask[id] = dealId;
    if (dealId) allDealIds.push(String(dealId));
  });
  if (!allDealIds.length) return [];

  // Batch: read deal properties
  var dealProps = ['dealname', 'description', 'amount', 'account_company_name',
    CONFIG.PROPOSAL_PROPERTY, 'hubspot_owner_id'];
  if (CONFIG.SALESPERSON_PROPERTY) dealProps.push(CONFIG.SALESPERSON_PROPERTY);
  var deals = batchRead_('deals', allDealIds, dealProps);

  // Batch: deals → contacts, then read contacts
  var dealContacts = batchAssociations_('deals', 'contacts', allDealIds);
  var contactIds = allDealIds.map(function(id) { return (dealContacts[id] || [])[0]; }).filter(Boolean);
  var contacts = batchRead_('contacts', contactIds, ['firstname', 'lastname', 'email']);

  // Per deal: get note associations then batch read notes, find latest + Ed's
  var dealNotes = {};
  allDealIds.forEach(function(dealId) {
    var noteIds = [];
    try { noteIds = associatedIds_('deals', dealId, 'notes'); } catch (e) {}
    if (!noteIds.length) { dealNotes[dealId] = { latestNote: null, edNote: null }; return; }

    var noteMap = batchRead_('notes', noteIds, ['hs_note_body', 'hs_createdate', 'hubspot_owner_id']);
    var sorted = Object.keys(noteMap)
      .map(function(k) { return noteMap[k]; })
      .sort(function(a, b) { return new Date(b.hs_createdate) - new Date(a.hs_createdate); });

    var edNote = null, latestNote = null;
    sorted.forEach(function(n) {
      if (!edNote && CONFIG.ED_NOTE_REGEX.test(n.hs_note_body || '')) edNote = n;
      if (!latestNote && !CONFIG.ED_NOTE_REGEX.test(n.hs_note_body || '')) latestNote = n;
    });
    // Fallback: if every note is an Ed's note, use the most recent as the latest too
    if (!latestNote && sorted.length) latestNote = sorted[0];
    dealNotes[dealId] = { latestNote: latestNote, edNote: edNote };
  });

  return tasks.map(function(t) {
    var dealId = dealIdForTask[t.id];
    if (!dealId) return null;
    var deal = deals[String(dealId)];
    if (!deal) return null;

    var contactId = (dealContacts[String(dealId)] || [])[0] || null;
    var contact = contactId ? contacts[String(contactId)] : null;
    var p = t.properties;
    var due = p.hs_timestamp ? new Date(p.hs_timestamp) : null;
    var notes = dealNotes[String(dealId)] || { latestNote: null, edNote: null };

    return {
      status: status,
      due: due,
      daysOverdue: status === 'Overdue' && due ? Math.max(0, Math.floor((now - due) / 86400000)) : '',
      task:    { text: (p.hs_task_subject || '(no subject)').trim(), url: link_('task', t.id) },
      deal:    { text: deal.dealname || '(unnamed)', url: link_('deal', dealId) },
      dealOwner:   ownerName_(deal.hubspot_owner_id),
      salesperson: CONFIG.SALESPERSON_PROPERTY ? (deal[CONFIG.SALESPERSON_PROPERTY] || '') : '',
      contact: contact ? { text: fullName_(contact), url: link_('contact', contactId) } : null,
      company:           deal.account_company_name || '',
      description:       deal.description || '',
      amount:            formatAmount_(deal.amount),
      proposalSubmitted: formatDate_(deal[CONFIG.PROPOSAL_PROPERTY]),
      latestNote: formatNote_(notes.latestNote),
      edNote:     formatNote_(notes.edNote),
    };
  }).filter(Boolean);
}

/* -------------------------------------------------------------- sheet */

function writeWeekTab_(win, records, nUpcoming, nOverdue, now) {
  var ss = SpreadsheetApp.getActive();
  ss.setSpreadsheetTimeZone(CONFIG.TIME_ZONE);
  var name = 'Week of ' + win.label;

  // Insert the new tab first (avoids "can't remove all sheets" if this is the only tab).
  // Use a temp name, delete the old tab, then rename.
  var sheet = ss.insertSheet(name + '_new', 0);
  var existing = ss.getSheetByName(name);
  if (existing) ss.deleteSheet(existing);
  sheet.setName(name);

  // Remove the blank starter tab once there's real data.
  var starter = ss.getSheetByName('Sheet1');
  if (starter && starter.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(starter);

  var owners = CONFIG.OWNER_IDS.map(ownerName_).filter(Boolean).join(', ') || CONFIG.OWNER_IDS.join(', ');
  sheet.getRange(1, 1).setValue('Weekly Tasks — ' + owners + ' — Week of ' + win.label)
    .setFontSize(14).setFontWeight('bold');
  sheet.getRange(2, 1).setValue(
    'Updated ' + Utilities.formatDate(now, CONFIG.TIME_ZONE, 'EEE MMM d, yyyy h:mm a z') +
    '  ·  ' + nUpcoming + ' upcoming  ·  ' + nOverdue + ' overdue'
  ).setFontColor('#666666');

  var nCols = HEADERS.length;
  sheet.getRange(HEADER_ROW, 1, 1, nCols).setValues([HEADERS])
    .setFontWeight('bold').setBackground('#1f3b57').setFontColor('#ffffff').setVerticalAlignment('middle');

  if (!records.length) {
    sheet.getRange(HEADER_ROW + 1, 1).setValue('No open tasks due this week and nothing overdue.');
  } else {
    var values = [], formats = [];
    var richTask = [], richDeal = [], richContact = [];

    records.forEach(function(r) {
      var due = r.due ? dueCellDate_(r.due.toISOString()) : { value: '', format: '@' };
      // Columns: Status Due DaysOverdue Task Deal DealOwner Salesperson Contact Company Description Amount Proposal LatestNote EdNote
      values.push([
        r.status, due.value, r.daysOverdue,
        /* Task(4)    */ '',
        /* Deal(5)    */ '',
        r.dealOwner, r.salesperson,
        /* Contact(8) */ '',
        r.company, r.description, r.amount, r.proposalSubmitted,
        r.latestNote, r.edNote,
      ].map(safeCell_));
      var f = HEADERS.map(function() { return '@'; });
      f[1] = due.format;
      f[2] = '0';
      formats.push(f);
      richTask.push(richLink_(r.task));
      richDeal.push(richLink_(r.deal));
      richContact.push(richLink_(r.contact));
    });

    var n = records.length;
    var body = sheet.getRange(HEADER_ROW + 1, 1, n, nCols);
    body.setNumberFormats(formats).setValues(values).setVerticalAlignment('top').setWrap(true);

    // Apply rich text hyperlinks: Task=col4, Deal=col5, Contact=col8
    sheet.getRange(HEADER_ROW + 1, 4, n, 1).setRichTextValues(richTask.map(function(v) { return [v]; }));
    sheet.getRange(HEADER_ROW + 1, 5, n, 1).setRichTextValues(richDeal.map(function(v) { return [v]; }));
    sheet.getRange(HEADER_ROW + 1, 8, n, 1).setRichTextValues(richContact.map(function(v) { return [v]; }));

    // Shade overdue rows in light red
    records.forEach(function(r, i) {
      if (r.status === 'Overdue') sheet.getRange(HEADER_ROW + 1 + i, 1, 1, nCols).setBackground('#fdecea');
    });
    sheet.getRange(HEADER_ROW + 1, 1, n, 1).setFontWeight('bold');
    sheet.getRange(HEADER_ROW, 1, n + 1, nCols).createFilter();
  }

  sheet.setFrozenRows(HEADER_ROW);
  COL_WIDTHS.forEach(function(w, i) { sheet.setColumnWidth(i + 1, w); });
  sheet.activate();
}

/** Prevent text starting with =, +, -, @ from being parsed as a formula. */
function safeCell_(v) {
  return typeof v === 'string' && /^[=+\-@]/.test(v) ? "'" + v : v;
}

function richLink_(item) {
  var b = SpreadsheetApp.newRichTextValue().setText(item ? item.text : '');
  if (item && item.url) b = b.setLinkUrl(item.url);
  return b.build();
}
