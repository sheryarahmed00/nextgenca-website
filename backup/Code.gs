// NextGen portal backup. Runs every hour on Google's servers and makes one backup a night (after 1am, London).
// It can only see Drive files it made itself. Everything from the portal arrives already encrypted.
// To start: run setUp once and allow the permissions.
const SITE = 'https://nextgenca.co.uk';
const REPO_ZIP = 'https://codeload.github.com/sheryarahmed00/nextgenca-website/zip/refs/heads/main';
const FOLDER = 'NextGen Backup (do not delete)';
const DAYS = 30, MONTHS = 12, SITE_COPIES = 8;
const STOP_AT = 4.5 * 60 * 1000; // Google stops a run at 6 minutes

function setUp() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('nightly').timeBased().everyHours(1).create();
  PropertiesService.getScriptProperties().deleteProperty('done');
  run_(true);
}
function nightly() { run_(false); }

function run_(now) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  const props = PropertiesService.getScriptProperties(), t0 = Date.now(), tz = 'Europe/London';
  const today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd'), hour = Number(Utilities.formatDate(new Date(), tz, 'H'));
  try {
    // a first backup that is still filling up goes on in any hour; otherwise once a night
    if (!now && (props.getProperty('done') === today || (hour < 1 && !props.getProperty('filling')))) return;
    const report = { op: 'done', ok: false };
    try {
      const s = JSON.parse(call_({ op: 'start' }).getContentText());
      const root = folder_(FOLDER, null, 'root'), base = folder_('Backup ' + s.keyId, root, 'key-' + s.keyId);
      const dbF = folder_('Database', base, 'db-' + s.keyId), fileF = folder_('Files', base, 'files-' + s.keyId), siteF = folder_('Website code', root, 'site');
      once_('backup-key.json', base, () => Utilities.newBlob(JSON.stringify(s.keyFile, null, 1), 'application/json', 'backup-key.json'));
      put_('Open backup.html', root, UrlFetchApp.fetch(SITE + '/backup-open').getBlob().setName('Open backup.html'));

      // 1. database: one file a day
      const dbName = 'Database ' + today + '.ngb';
      if (!find_(dbName, dbF).length) {
        let bytes = [], cur = '';
        do {
          const r = call_({ op: 'db', cursor: cur });
          bytes = bytes.concat(r.getContent());
          const h = r.getHeaders(); cur = h['x-next'] || h['X-Next'] || '';
        } while (cur);
        create_(dbName, dbF, Utilities.newBlob(bytes, 'application/octet-stream', dbName));
        report.db_bytes = bytes.length;
      }
      tidyDatabases_(dbF);

      // 2. client files: only the ones not in Drive yet
      const have = {}; list_(fileF).forEach(f => { have[f.name.replace('.ngb', '')] = f; });
      const want = []; let c = '';
      do { const l = JSON.parse(call_({ op: 'list', cursor: c }).getContentText()); want.push.apply(want, l.files); c = l.next; } while (c);
      const missing = want.filter(f => !have[f.id]);
      let added = 0, gone404 = 0;
      while (missing.length && Date.now() - t0 < STOP_AT) {
        const f = missing.shift(), r = call_({ op: 'file', k: f.k }, true);
        if (r.getResponseCode() === 404) { gone404++; continue; }
        if (r.getResponseCode() !== 200) throw new Error('A file could not be read (' + r.getResponseCode() + ')');
        create_(f.id + '.ngb', fileF, r.getBlob().setName(f.id + '.ngb').setContentType('application/octet-stream'));
        added++;
      }
      report.files = want.length - missing.length - gone404; report.added = added; report.left = missing.length;
      if (!missing.length) report.warn = removeDeleted_(want, have);

      // 3. website code, once a week. Never spoils the backup: GitHub also keeps the full history.
      try { report.site = website_(siteF, today, tz); } catch (e) { report.site = 'not copied'; }

      report.ok = !missing.length;
      if (report.ok) { props.setProperty('done', today); props.deleteProperty('filling'); }
      else { props.setProperty('filling', '1'); report.note = missing.length + ' files still to copy'; }
    } catch (e) { report.ok = false; report.note = String(e && e.message || e).slice(0, 180); }
    console.log(JSON.stringify(report));
    call_(report);
  } finally { lock.releaseLock(); }
}

function call_(body, soft) {
  const opt = { method: 'post', contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + ScriptApp.getIdentityToken() } };
  let r;
  for (let i = 0; i < 3; i++) {
    r = UrlFetchApp.fetch(SITE + '/api/backup', opt);
    if (r.getResponseCode() < 500) break;
    Utilities.sleep(2000 * (i + 1));
  }
  if (r.getResponseCode() !== 200 && !soft) throw new Error('Portal answered ' + r.getResponseCode() + ': ' + r.getContentText().slice(0, 120));
  return r;
}

// ---- Drive (only files made by this script are visible to it)
const q_ = s => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
function list_(folderId, extra) {
  const out = []; let p;
  do {
    const r = Drive.Files.list({ q: "'" + folderId + "' in parents and trashed = false" + (extra || ''), pageSize: 1000, pageToken: p, fields: 'nextPageToken, files(id, name, createdTime, appProperties)' });
    out.push.apply(out, r.files || []); p = r.nextPageToken;
  } while (p);
  return out;
}
const find_ = (name, folderId) => list_(folderId, " and name = '" + q_(name) + "'");
const create_ = (name, folderId, blob) => Drive.Files.create({ name: name, parents: [folderId] }, blob);
function once_(name, folderId, make) { if (!find_(name, folderId).length) create_(name, folderId, make()); }
function put_(name, folderId, blob) { const f = find_(name, folderId)[0]; if (f) Drive.Files.update({}, f.id, blob); else create_(name, folderId, blob); }
function folder_(name, parent, prop) {
  const props = PropertiesService.getScriptProperties(), saved = props.getProperty('folder-' + prop);
  if (saved) { try { const f = Drive.Files.get(saved, { fields: 'id, trashed' }); if (!f.trashed) return f.id; } catch (e) { /* removed: make it again */ } }
  const f = Drive.Files.create({ name: name, mimeType: 'application/vnd.google-apps.folder', parents: parent ? [parent] : undefined });
  props.setProperty('folder-' + prop, f.id);
  return f.id;
}

// 30 daily copies, and the first copy of each month for 12 months
function tidyDatabases_(folderId) {
  const all = list_(folderId).filter(f => /^Database \d{4}-\d\d-\d\d\.ngb$/.test(f.name)).sort((a, b) => a.name < b.name ? -1 : 1);
  const daily = all.slice(-DAYS), first = {};
  all.forEach(f => { const m = f.name.slice(9, 16); if (!first[m]) first[m] = f; });
  const months = Object.keys(first).sort().slice(-MONTHS).map(m => first[m]);
  all.forEach(f => { if (daily.indexOf(f) < 0 && months.indexOf(f) < 0) Drive.Files.remove(f.id); });
}
// A file deleted in the portal stays 30 days in the backup, then goes. If many vanish at once nothing is removed and Sheryar is told.
function removeDeleted_(want, have) {
  const now = Date.now(), wanted = {}; want.forEach(f => { wanted[f.id] = 1; });
  const ids = Object.keys(have), gone = ids.filter(id => !wanted[id]), fresh = gone.filter(id => !(have[id].appProperties || {}).gone);
  if (fresh.length > 20 && fresh.length > ids.length * 0.2) return fresh.length + ' files disappeared from the portal at once. They are still safe in the backup. Please check.';
  fresh.forEach(id => Drive.Files.update({ appProperties: { gone: String(now) } }, have[id].id));
  gone.forEach(id => { const g = Number((have[id].appProperties || {}).gone); if (g && now - g > DAYS * 864e5) Drive.Files.remove(have[id].id); });
  ids.forEach(id => { if (wanted[id] && (have[id].appProperties || {}).gone) Drive.Files.update({ appProperties: { gone: null } }, have[id].id); });
  return '';
}
function website_(folderId, today, tz) {
  const all = list_(folderId).sort((a, b) => a.name < b.name ? 1 : -1);
  const week = Utilities.formatDate(new Date(Date.now() - 6.5 * 864e5), tz, 'yyyy-MM-dd');
  if (all.length && all[0].name.slice(13, 23) > week) return 'copied ' + all[0].name.slice(13, 23);
  const opt = { muteHttpExceptions: true }, r = UrlFetchApp.fetch(REPO_ZIP, opt);
  if (r.getResponseCode() !== 200) return 'not copied (GitHub ' + r.getResponseCode() + ')';
  const name = 'Website code ' + today + '.zip';
  create_(name, folderId, r.getBlob().setName(name));
  all.slice(SITE_COPIES - 1).forEach(f => Drive.Files.remove(f.id));
  return 'copied ' + today;
}
