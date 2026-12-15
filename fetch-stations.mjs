// Downloads every fuel station in the Republic of Ireland from OpenStreetMap
// (via the Overpass API) and writes them to stations.json.
// Run with Node 18 or newer:  node scripts/fetch-stations.mjs
//
// OpenStreetMap's free servers are sometimes busy or send back only part of the
// list. This script tries several servers, waits and retries, and never replaces
// the current list with one that looks incomplete.
import { readFile, writeFile } from "node:fs/promises";

const ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter"
];
const QUERY = `[out:json][timeout:180];
area["ISO3166-1"="IE"][admin_level=2]->.ie;
(node["amenity"="fuel"](area.ie);way["amenity"="fuel"](area.ie););
out center tags;`;
const ROUNDS = 3;               // try every server up to 3 times
const WAIT_BETWEEN_ROUNDS = 90; // seconds
const MIN_SHARE_OF_OLD = 0.9;   // a new list must have at least 90% as many stations as the old one
const OUT = new URL("../stations.json", import.meta.url);

export function normalise(el) {
  const t = el.tags || {};
  const lat = el.lat ?? el.center?.lat;
  const lng = el.lon ?? el.center?.lon;
  if (lat == null || lng == null) return null;
  if (t["fuel:diesel"] === "no" && t["fuel:octane_95"] === "no") return null;
  if (t.access === "private") return null;
  const brand = t.brand || t.operator || "";
  return {
    id: el.type[0] + el.id,
    name: t.name || brand || "Fuel station",
    brand,
    lat: +lat.toFixed(6),
    lng: +lng.toFixed(6),
    street: [t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" "),
    town: t["addr:city"] || t["addr:town"] || t["addr:village"] || t["addr:place"] || t["addr:suburb"] || "",
    county: t["addr:county"] || ""
  };
}

const sleep = s => new Promise(r => setTimeout(r, s * 1000));

async function fetchFrom(url) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 200_000);
  try {
    const res = await fetch(url, {
      method: "POST",
      signal: ctl.signal,
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "PumpWatch-Ireland station list updater (weekly)"
      },
      body: "data=" + encodeURIComponent(QUERY)
    });
    if (!res.ok) throw new Error(`answered ${res.status}`);
    const data = await res.json();
    // Overpass sends a "remark" when it ran out of time or memory: the list is then incomplete.
    if (data.remark) throw new Error(`sent an incomplete list (${data.remark.slice(0, 120)})`);
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function oldCount() {
  try { return JSON.parse(await readFile(OUT, "utf8")).stations.length; }
  catch { return 0; }
}

async function main() {
  const before = await oldCount();
  const needed = Math.max(500, Math.floor(before * MIN_SHARE_OF_OLD));

  for (let round = 1; round <= ROUNDS; round++) {
    for (const url of ENDPOINTS) {
      try {
        const data = await fetchFrom(url);
        const stations = data.elements.map(normalise).filter(Boolean)
          .sort((a, b) => a.id.localeCompare(b.id));
        if (stations.length < needed) {
          throw new Error(`returned only ${stations.length} stations (need at least ${needed})`);
        }
        await writeFile(OUT, JSON.stringify({
          updated: new Date().toISOString(),
          source: "© OpenStreetMap contributors, ODbL. https://www.openstreetmap.org/copyright",
          count: stations.length,
          stations
        }) + "\n");
        console.log(`Saved ${stations.length} stations (was ${before}) from ${url}`);
        return;
      } catch (e) {
        console.warn(`Round ${round}: ${url} ${e.name === "AbortError" ? "took too long" : e.message}`);
      }
    }
    if (round < ROUNDS) {
      console.log(`All servers busy. Waiting ${WAIT_BETWEEN_ROUNDS}s before trying again…`);
      await sleep(WAIT_BETWEEN_ROUNDS);
    }
  }
  // Keep the current list: the website carries on working with it.
  console.log(`::warning::OpenStreetMap was busy, so the station list was not refreshed this time. The current list of ${before} stations is kept. It will try again next Monday.`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(e => { console.error(e.message); process.exit(1); });
}
