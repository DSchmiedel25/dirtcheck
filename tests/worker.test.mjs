/**
 * Forecast worker tests for the year boundary. Each case runs the real
 * scripts/update-status.mjs against a copy of data/ in a temp directory, with
 * the clock pinned and the network mocked by worker-preload.mjs.
 *
 *   node --test tests/
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, cpSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENDURO = "2027-01-01|FON";

function run(fakeNow, pages = {}, { mrpStatus = "", prev = { events: {} }, wet = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "dirtcheck-"));
  mkdirSync(join(dir, "data"));
  for (const f of ["events.json", "trend.json"]) cpSync(join(ROOT, "data", f), join(dir, "data", f));
  writeFileSync(join(dir, "data", "status.json"), JSON.stringify(prev));
  const fetchLog = join(dir, "fetch.log");
  writeFileSync(fetchLog, "");
  const out = execFileSync(process.execPath,
    ["--import", join(ROOT, "tests", "worker-preload.mjs"), join(ROOT, "scripts", "update-status.mjs")],
    { cwd: dir, encoding: "utf8",
      env: { ...process.env, FAKE_NOW: fakeNow, MRP_PAGES: JSON.stringify(pages),
             FETCH_LOG: fetchLog, NTFY_TOPIC: "", SUMMARY: "false",
             MRP_HTTP_STATUS: mrpStatus,
             WX_PROB: wet ? "90" : "", WX_PRECIP_IN: wet ? "0.1" : "" } });
  return {
    out,
    status: JSON.parse(readFileSync(join(dir, "data", "status.json"), "utf8")),
    urls: readFileSync(fetchLog, "utf8").trim().split("\n").filter(Boolean),
  };
}

test("Enduro carries only its published times", () => {
  const ev = JSON.parse(readFileSync(join(ROOT, "data", "events.json"), "utf8"))
    .events.find((e) => `${e.date}|${e.track}` === ENDURO);
  assert.deepEqual(ev.times, { pits: "10:00", gates: "11:00", race: "13:00" });
  assert.deepEqual(ev.timeSource, { pits: "published", gates: "published", race: "published" });
  assert.equal(ev.times.hotlaps, undefined);
});

test("Enduro is outside the window on Dec 16 Eastern, late evening", () => {
  // 11:30 pm EST Dec 16 is already Dec 17 in UTC; the window must use Eastern.
  const { status } = run("2026-12-17T04:30:00Z");
  assert.equal(status.today, "2026-12-16");
  assert.equal(status.events[ENDURO], undefined);
});

test("Enduro enters the 15-day window on Dec 17 Eastern", () => {
  const { status, out } = run("2026-12-17T14:00:00Z");
  assert.equal(status.today, "2026-12-17");
  assert.match(out, /window: 2026-12-17 through 2027-01-01/);
  assert.ok(status.events[ENDURO], "Enduro should have a forecast reading");
  assert.equal(status.events[ENDURO].prob, 10);
  assert.equal(status.events[ENDURO].flag, null); // flags only for today/tomorrow
});

const FONDA_2027 = `<div>Next Event</div><div>Friday, January 1, 2027</div>
  <h3>Chill Factor Enduro</h3><p>Pits Open: 10:00 AM Gates Open: 11:00 AM Racing Starts: 1:00 PM</p>
  <div>Friday, January 1, 2027</div><a>Chill Factor Enduro</a><a>Postponed</a>
  <div>Friday, March 19, 2027</div><a>Fonda Speedway Racecar Show</a><a>Details</a>`;

test("worker reads 2027 official status while it is still December 2026", () => {
  const { status, urls } = run("2026-12-28T15:00:00Z", { "1549|2027": FONDA_2027 });
  assert.equal(status.today, "2026-12-28");
  for (const mrp of [1549, 1837, 3084]) {
    assert.ok(urls.includes(`https://www.myracepass.com/tracks/${mrp}/schedule?year=2026`));
    assert.ok(urls.includes(`https://www.myracepass.com/tracks/${mrp}/schedule?year=2027`));
  }
  assert.equal(status.official[ENDURO], "postponed");
  assert.equal(status.events[ENDURO].official, "postponed");
  assert.deepEqual(status.published[ENDURO], { pits: "10:00", gates: "11:00", race: "13:00" });
});

test("only today's year is read when the window stays inside one year", () => {
  const { urls } = run("2027-06-01T15:00:00Z");
  const mrp = urls.filter((u) => u.includes("myracepass"));
  assert.equal(mrp.length, 3);
  assert.ok(mrp.every((u) => u.endsWith("year=2027")));
});

test("a MyRacePass CAPTCHA (405) is reported, not hidden", () => {
  // Dec 31: the Enduro is tomorrow, so it counts as near.
  const first = run("2026-12-31T15:00:00Z", {}, { mrpStatus: "405" });
  assert.match(first.status.officialUnavailable.FON, /CAPTCHA \(HTTP 405\)/);
  assert.deepEqual(first.status.official, {});
  assert.equal(first.status.events[ENDURO].official, null);
  assert.match(first.out, /would notify: Fonda: track status unavailable/);

  // Still blocked an hour later: no second alert.
  const again = run("2026-12-31T16:00:00Z", {}, { mrpStatus: "405", prev: first.status });
  assert.ok(again.status.officialUnavailable.FON);
  assert.doesNotMatch(again.out, /track status unavailable/);
});

test("a readable MyRacePass page leaves nothing marked unavailable", () => {
  const { status } = run("2026-12-31T15:00:00Z", { "1549|2027": FONDA_2027 });
  assert.deepEqual(status.officialUnavailable, {});
});

test("snow or rain doesn't flag the winter Enduro yellow", () => {
  const prev = { events: { [ENDURO]: { flag: "green" } } };
  const { status, out } = run("2026-12-31T15:00:00Z", {}, { wet: true, prev });
  const e = status.events[ENDURO];
  assert.equal(e.flag, "green");
  assert.equal(e.prob, 90);                       // the forecast is still there
  assert.match(e.why, /^Winter event · 90% chance of precipitation$/);
  assert.doesNotMatch(out, /YELLOW/);
});

test("the same weather still flags an ordinary race yellow", () => {
  // 2026 Firecracker 50 (Jul 1), which carries track default times.
  const { status } = run("2026-06-30T15:00:00Z", {}, { wet: true });
  assert.equal(status.events["2026-07-01|FON"].flag, "yellow");
});

test("a rainout the track posts for the Enduro still alerts", () => {
  const page = FONDA_2027.replace("Postponed", "Rain Out");
  const { status, out } = run("2026-12-31T15:00:00Z", { "1549|2027": page }, { wet: true });
  assert.equal(status.events[ENDURO].official, "rainout");
  assert.match(out, /would notify: Fonda: RAINOUT/);
});
