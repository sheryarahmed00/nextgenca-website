// UK working time for the CRM: summer time, weekends and the bank holidays of England and Wales, worked out by rule.
const D = 864e5, H = 36e5;
const lastSun = (y, m) => { const d = new Date(Date.UTC(y, m + 1, 0)); return Date.UTC(y, m, d.getUTCDate() - d.getUTCDay(), 1); };
const off = t => { const y = new Date(t).getUTCFullYear(); return t >= lastSun(y, 2) && t < lastSun(y, 9) ? H : 0; };
const local = t => new Date(t + off(t));                                  // read it with getUTC…
const utc = l => (off(l - H) ? l - H : l);                                // the other way round
const iso = l => new Date(l).toISOString().slice(0, 10);
export const ukDate = t => iso(local(typeof t === "number" ? t : Date.parse(t)));
export const ukDayStart = day => utc(Date.parse(day + "T00:00:00Z"));

const cache = {};
export function bankHolidays(y) {
  if (cache[y]) return cache[y];
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30,
    i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), mo = Math.floor((h + l - 7 * m + 114) / 31), da = ((h + l - 7 * m + 114) % 31) + 1;
  const easter = Date.UTC(y, mo - 1, da), day = (mm, dd) => Date.UTC(y, mm, dd), wd = t => new Date(t).getUTCDay(), firstMon = mm => { const t = day(mm, 1); return t + ((8 - wd(t)) % 7) * D; };
  const lastMon = mm => { const t = Date.UTC(y, mm + 1, 0); return t - ((wd(t) + 6) % 7) * D; };
  const ny = day(0, 1), x = day(11, 25), w = wd(x);
  // Christmas and Boxing Day move to the next free weekdays when they fall on a weekend
  const xmas = w === 5 ? [x, x + 3 * D] : w === 6 ? [x + 2 * D, x + 3 * D] : w === 0 ? [x + D, x + 2 * D] : [x, x + D];
  return cache[y] = new Set([ny + (wd(ny) === 6 ? 2 : wd(ny) === 0 ? 1 : 0) * D, easter - 2 * D, easter + D, firstMon(4), lastMon(4), lastMon(7), ...xmas].map(iso));
}
// cfg: { from: 9, to: 18, days: [1,2,3,4,5], bank: true (closed on bank holidays), closed: ["2027-01-02"] }
const works = (l, cfg) => { const d = new Date(l), day = iso(l); return cfg.days.includes(d.getUTCDay()) && (cfg.bank === false || !bankHolidays(d.getUTCFullYear()).has(day)) && !(cfg.closed || []).includes(day); };
export const isWorkDay = (t, cfg) => works(local(t).getTime(), cfg);
// the same moment if we are open, otherwise the next opening time
export function nextOpen(t, cfg) {
  let l = local(t).getTime();
  for (let i = 0; i < 40; i++) {
    const day = Math.floor(l / D) * D;
    if (works(l, cfg)) { if (l < day + cfg.from * H) return utc(day + cfg.from * H); if (l < day + cfg.to * H) return utc(l); }
    l = day + D;
  }
  return t;
}
export const isOpen = (t, cfg) => nextOpen(t, cfg) <= t + 1;
// minutes we were open between two moments (stops counting at `max`)
export function openMinutes(a, b, cfg, max = 6000) {
  let l = local(a).getTime(), end = local(b).getTime(), n = 0;
  for (let i = 0; i < 60 && l < end && n < max; i++) {
    const day = Math.floor(l / D) * D;
    if (works(l, cfg)) n += Math.max(0, Math.min(end, day + cfg.to * H) - Math.max(l, day + cfg.from * H)) / 60000;
    l = day + D;
  }
  return n;
}
