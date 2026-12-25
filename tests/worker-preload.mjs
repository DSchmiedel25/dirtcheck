/**
 * Preload for tests/worker.test.mjs. Pins the clock to FAKE_NOW and answers
 * the worker's network calls from fixtures, logging every URL it asked for.
 * Never touches the network.
 */
import { appendFileSync } from "node:fs";

const NOW = Date.parse(process.env.FAKE_NOW);
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...a) { a.length ? super(...a) : super(NOW); }
  static now() { return NOW; }
};

const pages = JSON.parse(process.env.MRP_PAGES || "{}");   // { "1549|2027": "<html>" }
const log = (u) => process.env.FETCH_LOG && appendFileSync(process.env.FETCH_LOG, u + "\n");

globalThis.fetch = async (url) => {
  url = String(url);
  log(url);
  if (url.startsWith("https://api.open-meteo.com/")) {
    const n = new URL(url).searchParams.get("latitude").split(",").length;
    const today = new RealDate(NOW).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    const time = [], precipitation = [], precipitation_probability = [];
    const d0 = new RealDate(today + "T00:00:00Z");
    for (let h = -24; h < 24 * 16; h++) {
      time.push(new RealDate(d0.getTime() + h * 3600e3).toISOString().slice(0, 16));
      precipitation.push(Number(process.env.WX_PRECIP_IN || 0));
      precipitation_probability.push(Number(process.env.WX_PROB || 10));
    }
    const one = { hourly: { time, precipitation, precipitation_probability } };
    return Response.json(Array.from({ length: n }, () => one));
  }
  const m = /myracepass\.com\/tracks\/(\d+)\/schedule\?year=(\d{4})/.exec(url);
  if (m) {
    if (process.env.MRP_HTTP_STATUS)               // e.g. 405, AWS WAF's CAPTCHA
      return new Response("<title>Let's confirm you are human</title>",
                          { status: Number(process.env.MRP_HTTP_STATUS) });
    const html = pages[`${m[1]}|${m[2]}`] ?? `<p>No events found for ${m[2]}</p>`;
    return new Response(html, { status: 200 });
  }
  if (url.startsWith("https://ntfy.sh/")) return new Response("ok");
  throw new Error(`unexpected fetch in test: ${url}`);
};
