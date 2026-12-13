// Context Builder - web app (v2)
import * as THREE from "./lib/three.module.min.js";
import { OrbitControls } from "./lib/OrbitControls.js";
import { earcut, union, intersection, difference, Delaunator } from "./lib/geomlibs.js?v=21";
import { readPoints, parseHeader } from "./lidar.js?v=21";
import { processData, build3dm, buildingHeights, llToMga, terrainSamplePlan, makeTerrain, terrainFromCloud, applyLidar, LIDAR_LAYER, SETTINGS } from "./core.js?v=23";

const NOMINATIM = "https://nominatim.openstreetmap.org/search";
const OVERPASS = [
  "https://overpass-api.de/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];
const SIX = ["https://maps.six.nsw.gov.au", "https://maps1.six.nsw.gov.au"];
const CADASTRE = "/arcgis/rest/services/public/NSW_Cadastre/MapServer/9/query";
const NSW_BUILDINGS = "/arcgis/rest/services/sixmaps/LPIMap/MapServer/66/query";
const DEM = "/arcgis/rest/services/public/NSW_5M_Elevation/ImageServer/getSamples";
const NSW_ADDR = "https://portal.spatial.nsw.gov.au/server/rest/services/NSW_Geocoded_Addressing_Theme/FeatureServer/1/query";
// Overture Maps buildings (GeoParquet on public S3). Australia sits in these files of the release;
// the app reads only their summaries, then only the chunks that cover the site.
const OVERTURE = {
  base: "https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/release/2026-11-18.0/theme=buildings/type=building/",
  files: [
    ["part-00329-176d73e4-59c8-5366-8095-9b062b24675c-c000.zstd.parquet", 686415170],
    ["part-00331-1f8a73ae-ed0c-585e-b8eb-c2bdc7b3007a-c000.zstd.parquet", 608478823],
    ["part-00330-2f91d62b-13ca-58f1-99f2-d572aedbc628-c000.zstd.parquet", 559275147],
    ["part-00328-6f883c16-ff93-581c-b5a0-6bcb84e35741-c000.zstd.parquet", 600051437],
    ["part-00320-d6b15a0a-5be0-5ff3-b551-fe6c71e76d1f-c000.zstd.parquet", 499798411],
  ],
};
const ABBR = { ST: "STREET", RD: "ROAD", AVE: "AVENUE", AV: "AVENUE", PDE: "PARADE", HWY: "HIGHWAY", LN: "LANE", PL: "PLACE",
  CRES: "CRESCENT", CR: "CRESCENT", DR: "DRIVE", TCE: "TERRACE", CT: "COURT", CCT: "CIRCUIT", BVD: "BOULEVARD", BLVD: "BOULEVARD",
  CL: "CLOSE", SQ: "SQUARE", ESP: "ESPLANADE", GR: "GROVE", HTS: "HEIGHTS", WY: "WAY", PKWY: "PARKWAY", MWY: "MOTORWAY" };

const $ = (id) => document.getElementById(id);
// every request gets a timeout so a stalled server can never freeze the app
const _fetch = window.fetch.bind(window);
const fetch = (url, opts = {}, ms = 45000) => {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms);
  return _fetch(url, { ...opts, signal: ctl.signal })
    .catch((e) => { throw e.name === "AbortError" ? new Error(`timed out after ${ms / 1000} s (${new URL(url).host})`) : e; })
    .finally(() => clearTimeout(t));
};
const state = { site: null, radius: 200, mode: "Offset", osm: null, cad: null, nswb: null, terrain: null, model: null };

// ------------------------------------------------------------------ logging
function log(msg, err = false) {
  const el = $("log");
  if (el.textContent === "Ready.") el.textContent = "";
  const line = document.createElement("div");
  line.textContent = msg;
  if (err) line.className = "err";
  el.appendChild(line);
  el.scrollTop = el.scrollHeight;
}
// -------------------------------------------------------------------- theme
const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  $("themeBtn").textContent = t === "dark" ? "Light" : "Dark";
  try { localStorage.setItem("cb-theme", t); } catch (e) { /* storage unavailable */ }
  themeMaterials();
  if (state.model) { renderPreview(); drawOverlay(); }
}
$("themeBtn").addEventListener("click", () => applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"));

// ---------------------------------------------------------- progress panel
// steps: [{key, label, weight}] ; status: wait | run | ok | fail
const progress = {
  steps: [], t0: 0, timer: null,
  start(title, steps) {
    this.steps = steps.map((s) => ({ ...s, status: "wait", frac: 0, note: "" }));
    this.t0 = performance.now();
    $("ptext").textContent = title;
    $("busy").classList.add("on");
    clearInterval(this.timer);
    this.timer = setInterval(() => this.render(), 250);
    this.render();
  },
  set(key, status, note = "", frac) {
    const s = this.steps.find((x) => x.key === key); if (!s) return;
    s.status = status; s.note = note;
    s.frac = frac ?? (status === "ok" || status === "fail" ? 1 : s.frac);
    this.render();
  },
  render() {
    const total = this.steps.reduce((a, s) => a + s.weight, 0) || 1;
    const done = this.steps.reduce((a, s) => a + s.weight * s.frac, 0);
    $("pfill").style.width = `${Math.max(4, Math.round(100 * done / total))}%`;
    $("ptime").textContent = `${((performance.now() - this.t0) / 1000).toFixed(0)} s`;
    const icon = { wait: "○", run: "⟳", ok: "✓", fail: "✕" };
    $("psteps").innerHTML = this.steps.map((s) =>
      `<div class="${s.status}"><span>${icon[s.status]} ${s.label}</span><span>${s.note}</span></div>`).join("");
  },
  stop() { clearInterval(this.timer); $("busy").classList.remove("on"); },
};
const nextFrame = () => new Promise((r) => setTimeout(r, 30));
// simple one-line busy state (search, download)
const busy = (on, text = "Working…") => on ? progress.start(text, []) : progress.stop();

// ---------------------------------------------------------------------- map
const map = L.map("map", { zoomControl: true }).setView([-33.8688, 151.2093], 15);
const basemaps = {
  "Street map": L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 20, maxNativeZoom: 19, attribution: "© OpenStreetMap contributors" }),
  "NSW aerial": L.tileLayer("https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_Imagery/MapServer/tile/{z}/{y}/{x}", {
    maxZoom: 21, maxNativeZoom: 20, attribution: "Imagery © NSW Spatial Services" }),
  "World aerial (Esri)": L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
    maxZoom: 20, maxNativeZoom: 19, attribution: "Imagery © Esri, Maxar, Earthstar Geographics" }),
};
basemaps["Street map"].addTo(map);
const overlay = L.layerGroup().addTo(map);
L.control.layers(basemaps, { "Built context": overlay }, { position: "topright" }).addTo(map);
let marker = null, circle = null;

function setSite(lat, lon, label, points = null) {
  state.site = { lat, lon, label: label || `${lat.toFixed(6)}, ${lon.toFixed(6)}`, points };
  if (!marker) {
    marker = L.circleMarker([lat, lon], { radius: 7, color: cssVar("--red"), fillColor: cssVar("--red"), fillOpacity: 1 }).addTo(map);
    circle = L.circle([lat, lon], { radius: state.radius, color: cssVar("--red"), weight: 1.5, fillOpacity: 0.04, dashArray: "4 4" }).addTo(map);
  } else {
    marker.setLatLng([lat, lon]); circle.setLatLng([lat, lon]);
  }
  marker.bindTooltip(state.site.label.split(",").slice(0, 2).join(","));
  map.fitBounds(circle.getBounds(), { padding: [30, 30] });
  const [e, n] = llToMga(lat, lon);
  $("siteInfo").hidden = false;
  $("coords").innerHTML =
    `<div><span>Easting</span><span>${e.toFixed(2)}</span></div>` +
    `<div><span>Northing</span><span>${n.toFixed(2)}</span></div>` +
    `<div><span>Zone</span><span>MGA ${SETTINGS.MGA_ZONE} (GDA2020)</span></div>`;
  const ll = `${lat.toFixed(6)},${lon.toFixed(6)}`;
  $("refLinks").innerHTML = [
    ["Google Maps", `https://www.google.com/maps/search/?api=1&query=${ll}`],
    ["Street View", `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${ll}`],
    ["Google Earth", `https://earth.google.com/web/@${lat},${lon},60a,600d,35y,0h,55t,0r`],
    ["NSW Planning Portal", `https://www.planningportal.nsw.gov.au/spatialviewer/#/find-a-property/address`],
    ["SIX Maps", `https://maps.six.nsw.gov.au/?search=${ll}`],
  ].map(([t, u]) => `<a href="${u}" target="_blank" rel="noopener">${t} ↗</a>`).join("");
  $("build").disabled = false;
  invalidate();
}
map.on("click", (ev) => setSite(ev.latlng.lat, ev.latlng.lng));

// ------------------------------------------------------------------- inputs
$("radius").addEventListener("input", (e) => {
  state.radius = +e.target.value; $("rval").textContent = state.radius;
  if (circle) circle.setRadius(state.radius);
  invalidate();
});
$("mode").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  state.mode = b.dataset.v;
  [...$("mode").children].forEach((c) => c.classList.toggle("on", c === b));
  if (state.osm) rebuildModel();
});
document.querySelectorAll(".checks input").forEach((c) => c.addEventListener("change", () => state.model && renderPreview()));
$("xray").addEventListener("change", () => state.model && renderPreview());
$("fillLots").addEventListener("change", () => state.osm && rebuildModel());
const include = () => Object.fromEntries([...document.querySelectorAll(".checks input")].map((c) => [c.dataset.k, c.checked]));

function invalidate() {
  state.osm = state.cad = state.nswb = state.terrain = state.addrPts = state.ovt = state.model = null;
  state.cloud = null; setLidarText();
  overlay.clearLayers();
  $("download").disabled = true; $("statsBox").hidden = true; $("legend").hidden = true;
}

// ------------------------------------------------------------------ search
// NSW address points first (exact house numbers, ranges like 169-173), then OpenStreetMap search
async function nswGeocode(q) {
  const clean = q.toUpperCase().replace(/,/g, " ").replace(/\b(NSW|NEW SOUTH WALES|AUSTRALIA)\b/g, " ").replace(/\b\d{4}\b\s*$/, " ")
    .replace(/\s+/g, " ").trim();
  const m = clean.match(/^(?:(?:UNIT|SHOP|SUITE|LEVEL)\s*\S+\s+|\d+[A-Z]?\s*\/\s*)?(\d+)([A-Z]?)(?:\s*[-–]\s*(\d+)[A-Z]?)?\s+(.+)$/);
  if (!m) return null;
  const words = m[4].split(" ").map((w) => ABBR[w.replace(/\./g, "")] || w).join(" ").replace(/'/g, "''");
  const a = +m[1], b = m[3] ? Math.min(+m[3], a + 40) : a;
  const nums = [];
  for (let n = a; n <= b; n += a === b ? 1 : (b - a) % 2 === 0 ? 2 : 1) nums.push(n);
  // exact matches are fast even when an address doesn't exist; "starts with" searches can stall, so they're a last resort
  const query = (where, ms) => fetch(NSW_ADDR + "?" + new URLSearchParams({ where, outFields: "address", returnGeometry: "true",
    outSR: 4326, f: "json", resultRecordCount: 3 }), {}, ms).then((r) => r.json()).then((j) => (j.features || [])[0] || null).catch(() => null);
  const exact = await Promise.all(nums.slice(0, 12).map((n) => query(`address = '${n}${n === a ? m[2] : ""} ${words}'`, 8000)));
  const hits = exact.filter(Boolean).map((f) => ({ lat: f.geometry.y, lon: f.geometry.x, address: f.attributes.address }));
  if (!hits.length) {
    const f = await query(`address LIKE '${a}${m[2]} ${words}%'`, 10000);
    if (f) hits.push({ lat: f.geometry.y, lon: f.geometry.x, address: f.attributes.address });
  }
  if (!hits.length) return null;
  const lat = hits.reduce((s, h) => s + h.lat, 0) / hits.length, lon = hits.reduce((s, h) => s + h.lon, 0) / hits.length;
  const label = hits.length > 1 ? `${hits[0].address.replace(/^\d+\S*/, `${a}-${b}`)} (NSW address points)` : `${hits[0].address} (NSW address point)`;
  return { lat, lon, label, points: hits.map((h) => [h.lat, h.lon]) };
}

async function find() {
  const q = $("addr").value.trim();
  if (!q) return;
  const m = q.match(/^\s*(-?\d+\.\d+)\s*[, ]\s*(-?\d+\.\d+)\s*$/);
  if (m) return setSite(+m[1], +m[2], q);
  busy(true, "Finding address…");
  try {
    let hit = null;
    try { hit = await nswGeocode(q); } catch (e) { log("  NSW address search unavailable: " + e.message); }
    if (hit) {
      setSite(hit.lat, hit.lon, hit.label, hit.points);
      log("Found: " + hit.label);
    } else {
      const url = `${NOMINATIM}?` + new URLSearchParams({ q, format: "json", limit: 1, countrycodes: "au" });
      const res = await (await fetch(url, { headers: { "Accept-Language": "en" } })).json();
      if (!res.length) throw new Error("Address not found. Try a simpler form, or click the map.");
      setSite(+res[0].lat, +res[0].lon, res[0].display_name);
      log("Found (approximate, OpenStreetMap): " + res[0].display_name);
      if (!/\d/.test(res[0].display_name.split(",")[0])) log("  House number not matched - click the map on the exact lot if needed.", true);
    }
  } catch (e) { log(e.message, true); }
  busy(false);
}
$("find").addEventListener("click", find);
$("addr").addEventListener("keydown", (e) => e.key === "Enter" && find());

// -------------------------------------------------------------------- fetch
async function sixFetch(path, params, method = "GET") {
  let last;
  for (const host of SIX) {
    try {
      const body = new URLSearchParams(params);
      const resp = method === "POST" ? await fetch(host + path, { method, body }) : await fetch(host + path + "?" + body);
      const json = await resp.json();
      if (json.error) throw new Error(json.error.message || "service error");
      return json;
    } catch (e) { last = e; }
  }
  throw last;
}

async function fetchOsm({ lat, lon }, radius) {
  const r = Math.round(radius), rr = Math.round(radius * 1.25);
  const q = `[out:json][timeout:120];
(
  way["building"](around:${r},${lat},${lon});
  relation["building"](around:${r},${lat},${lon});
  way["building:part"](around:${r},${lat},${lon});
  way["highway"](around:${rr},${lat},${lon});
  way["railway"~"^(rail|light_rail|tram|subway|narrow_gauge|monorail|funicular)$"](around:${rr},${lat},${lon});
  node["natural"="tree"](around:${r},${lat},${lon});
);
out body geom;`;
  let last;
  // two rounds through the mirrors; busy servers (429/502/504) get a short pause before the next round
  for (let round = 0; round < 2; round++) {
    for (const url of OVERPASS) {
      const host = new URL(url).host;
      try {
        progress.set("osm", "run", round ? `retrying ${host}…` : `trying ${host}…`);
        const resp = await fetch(url, { method: "POST", body: new URLSearchParams({ data: q }) });
        const text = await resp.text();
        if (!resp.ok) throw new Error(resp.status === 429 || resp.status >= 502 ? `busy (${resp.status})` : `error ${resp.status}`);
        if (!text.trim().startsWith("{")) throw new Error("returned an error page instead of data");
        const json = JSON.parse(text);
        if (json.remark && /error|timed out|runtime/i.test(json.remark) && !(json.elements || []).length) throw new Error(json.remark.slice(0, 80));
        return json;
      } catch (e) { last = e; log(`  OpenStreetMap ${host}: ${e.message}`); }
    }
    if (round === 0) { progress.set("osm", "run", "all busy, waiting 5 s…"); await new Promise((r) => setTimeout(r, 5000)); }
  }
  throw new Error("OpenStreetMap servers are all busy right now. Wait a minute and click Build again. (" + last.message + ")");
}

function envelope({ lat, lon }, radius) {
  const dlat = radius / 111320, dlon = radius / (111320 * Math.cos(lat * Math.PI / 180));
  return [lon - dlon, lat - dlat, lon + dlon, lat + dlat].join(",");
}
const fetchCadastre = (site, radius) => sixFetch(CADASTRE, {
  geometry: envelope(site, radius), geometryType: "esriGeometryEnvelope", inSR: 4326, outSR: 4326,
  spatialRel: "esriSpatialRelIntersects", outFields: "*", returnGeometry: "true", f: "json" });
const fetchNswBuildings = (site, radius) => sixFetch(NSW_BUILDINGS, {
  geometry: envelope(site, radius), geometryType: "esriGeometryEnvelope", inSR: 4326, outSR: 4326,
  spatialRel: "esriSpatialRelIntersects", outFields: "generalname", returnGeometry: "true", f: "json" });

async function fetchAddressPoints(site, radius) {
  const pts = [];
  for (let page = 0; page < 5; page++) {
    const res = await (await fetch(NSW_ADDR + "?" + new URLSearchParams({
      geometry: envelope(site, Math.min(radius, 250)), geometryType: "esriGeometryEnvelope", inSR: 4326, outSR: 4326,
      spatialRel: "esriSpatialRelIntersects", outFields: "rid", returnGeometry: "true", f: "json",
      resultOffset: page * 2000, resultRecordCount: 2000 }), {}, 20000)).json();
    if (res.error) throw new Error(res.error.message || "address service error");
    for (const f of res.features || []) pts.push([f.geometry.y, f.geometry.x]);
    if (!res.exceededTransferLimit && (res.features || []).length < 2000) break;
  }
  return pts;
}

let PQ = null;
const ovtMeta = new Map();
async function fetchOverture({ lat, lon }, radius) {
  PQ ||= await import("./lib/parquet.js");
  const dl = radius / 111320, dn = radius / (111320 * Math.cos(lat * Math.PI / 180));
  const bb = [lon - dn, lon + dn, lat - dl, lat + dl];
  const out = [];
  await Promise.all(OVERTURE.files.map(async ([name, size]) => {
    const url = OVERTURE.base + name;
    if (!ovtMeta.has(url)) {
      const buf = await PQ.asyncBufferFromUrl({ url, byteLength: size });
      ovtMeta.set(url, { buf, md: await PQ.parquetMetadataAsync(buf) });
    }
    const { buf, md } = ovtMeta.get(url);
    const cols = md.row_groups[0].columns.map((c) => c.meta_data.path_in_schema.join("."));
    const ix = ["bbox.xmin", "bbox.xmax", "bbox.ymin", "bbox.ymax"].map((n) => cols.indexOf(n));
    let start = 0;
    for (const rg of md.row_groups) {
      const n = Number(rg.num_rows);
      const st = ix.map((j) => rg.columns[j].meta_data.statistics || {});
      const v = (s, k) => Number(s[k + "_value"] ?? s[k]);
      if (v(st[1], "max") >= bb[0] && v(st[0], "min") <= bb[1] && v(st[3], "max") >= bb[2] && v(st[2], "min") <= bb[3]) {
        const rows = await PQ.parquetReadObjects({ file: buf, metadata: md, compressors: PQ.compressors,
          columns: ["id", "bbox", "geometry", "height", "min_height", "num_floors", "roof_shape", "is_underground", "sources"],
          rowStart: start, rowEnd: start + n });
        for (const r of rows) {
          const b = r.bbox;
          if (b.xmax < bb[0] || b.xmin > bb[1] || b.ymax < bb[2] || b.ymin > bb[3]) continue;
          out.push({ id: r.id, geometry: r.geometry, height: r.height, min_height: r.min_height, num_floors: r.num_floors,
            roof_shape: r.roof_shape, is_underground: r.is_underground, dataset: (r.sources || [])[0]?.dataset || "" });
        }
      }
      start += n;
    }
  }));
  return out;
}

async function fetchTerrain(site, radius) {
  const plan = terrainSamplePlan(site, radius);
  const values = new Array(plan.points.length).fill(null);
  const BATCH = 800, batches = [];
  for (let s = 0; s < plan.points.length; s += BATCH) batches.push(s);
  let done = 0;
  const worker = async () => {
    while (batches.length) {
      const s = batches.shift();
      const pts = plan.points.slice(s, s + BATCH);
      const res = await sixFetch(DEM, {
        geometry: JSON.stringify({ points: pts, spatialReference: { wkid: 4326 } }),
        geometryType: "esriGeometryMultipoint", returnFirstValueOnly: "true",
        interpolation: "RSP_BilinearInterpolation", f: "json" }, "POST");
      for (const smp of res.samples || []) {
        const v = parseFloat(smp.value);
        if (Number.isFinite(v) && v > -100 && v < 3000) values[s + smp.locationId] = v;
      }
      done++;
      const total = Math.ceil(plan.points.length / BATCH);
      progress.set("terrain", "run", `${Math.round(100 * done / total)}%`, done / total);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  const t = makeTerrain(plan, values);
  if (!t) throw new Error("no elevation values returned");
  return t;
}

async function build() {
  if (!state.site) return;
  progress.start("Building context…", [
    { key: "osm", label: "OpenStreetMap buildings, roads, rail", weight: 35 },
    { key: "terrain", label: "Terrain (NSW elevation)", weight: 30 },
    { key: "cad", label: "Lot boundaries (NSW cadastre)", weight: 10 },
    { key: "nswb", label: "Extra NSW building outlines", weight: 10 },
    { key: "ovt", label: "Overture footprints (aerial ML)", weight: 15 },
    { key: "addr", label: "NSW address points (for gap filling)", weight: 5 },
    { key: "geom", label: "Building geometry", weight: 10 },
    { key: "preview", label: "3D preview", weight: 5 },
  ]);
  log(`Building ${state.radius} m around ${state.site.label.split(",")[0]}…`);
  const track = (key, p, soft = true, describe = () => "") => {
    progress.set(key, "run", "loading…");
    const t = performance.now();
    return p.then((v) => { progress.set(key, "ok", describe(v) || `${((performance.now() - t) / 1000).toFixed(1)} s`); return v; },
      (e) => { progress.set(key, "fail", "skipped"); log(`  ${key} failed: ${e.message}`, true); if (!soft) throw e; return null; });
  };
  try {
    const [osm, terrain, cad, nswb, addrPts, ovt] = await Promise.all([
      track("osm", fetchOsm(state.site, state.radius), false, (v) => `${v.elements.length} features`),
      track("terrain", fetchTerrain(state.site, state.radius)),
      track("cad", fetchCadastre(state.site, state.radius), true, (v) => `${v.features?.length || 0} lots`),
      track("nswb", fetchNswBuildings(state.site, state.radius), true, (v) => `${v.features?.length || 0} outlines`),
      track("addr", fetchAddressPoints(state.site, state.radius), true, (v) => `${v.length} addresses`),
      track("ovt", fetchOverture(state.site, state.radius), true, (v) => `${v.length} footprints`),
    ]);
    Object.assign(state, { osm, cad, nswb, terrain, addrPts, ovt });
    log(`  OpenStreetMap: ${osm.elements.length} features` + (cad ? ` · Lots: ${cad.features?.length || 0}` : "") +
      (nswb ? ` · NSW outlines: ${nswb.features?.length || 0}` : "") + (terrain ? ` · Terrain: ${terrain.nx}×${terrain.ny} @ ${terrain.step} m` : ""));
    progress.set("geom", "run", "working…"); await nextFrame();
    rebuildModel(false);
    progress.set("geom", "ok", `${state.model.buildings.length} buildings`);
    progress.set("preview", "run", "drawing…"); await nextFrame();
    renderPreview(); drawOverlay();
    progress.set("preview", "ok");
    $("download").disabled = false;
    await new Promise((r) => setTimeout(r, 600));
  } catch (e) { log(e.message, true); await new Promise((r) => setTimeout(r, 1500)); }
  progress.stop();
}
$("build").addEventListener("click", build);

function rebuildModel(draw = true) {
  state.model = processData(state.osm, state.cad, state.site,
    { mode: state.mode, radius: state.radius, fillFromLots: $("fillLots").checked, addrPts: state.addrPts },
    { union, intersection, difference, earcut }, state.terrain, state.nswb, state.ovt);
  state.model.warnings.forEach((w) => log("  " + w, true));
  if (state.cloud) applyLidar(state.model, state.cloud, { Delaunator, earcut, union, intersection, difference });
  showStats();
  if (draw) renderPreview();
}

function showStats() {
  const s = state.model.stats, m = state.model.meta;
  let measured = 0, mapped = 0, est = 0;
  for (const b of state.model.buildings) {
    if (b.hasParts) continue;
    if (b.lidar) measured++;
    else if (b.source === "Tagged" || b.source === "FromLevels") mapped++;
    else est++;
  }
  const rows = [
    ['<span class="sw" style="background:var(--b-measured)"></span>Measured (LiDAR)', measured],
    ['<span class="sw" style="background:var(--b-mapped)"></span>From map data', mapped],
    ['<span class="sw" style="background:var(--b-est);outline:1px solid var(--red);outline-offset:-1px"></span>Estimated height', est],
    ["Roads", s.roads], ["Footpaths", s.paths], ["Rail lines", s.rail],
    ["Tunnels", s.tunnels], ["Bridges", s.bridges], ["Trees", s.trees], ["Lots", s.lots],
    ["Site lot", state.model.siteLot || "not found"],
    ["Ground at site", m.hasTerrain ? `RL ${m.siteZ.toFixed(1)} AHD` : "flat (no terrain)"],
  ];
  if (m.mode === "Offset") rows.push(["Model 0,0 = E", m.baseE.toFixed(0)], ["Model 0,0 = N", m.baseN.toFixed(0)]);
  $("stats").innerHTML = rows.map(([a, b]) => `<span>${a}</span><span>${b}</span>`).join("");
  $("statsBox").hidden = false; $("legend").hidden = false;
}

function drawOverlay() {
  overlay.clearLayers();
  const col = { Tagged: cssVar("--b-measured"), FromLevels: cssVar("--b-mapped"), Estimated: cssVar("--red") };
  for (const el of state.osm.elements) {
    const t = el.tags || {};
    if (el.type === "way" && el.geometry && t.building) {
      const h = buildingHeights(t);
      L.polygon(el.geometry.map((g) => [g.lat, g.lon]), { color: col[h.source], weight: 1, fillOpacity: 0.45 })
        .bindTooltip(`${t.name || t.building} · ${h.top.toFixed(1)} m (${h.source})`).addTo(overlay);
    }
    if (el.type === "way" && el.geometry && t.railway && (t.tunnel === "yes" || t.railway === "subway")) {
      L.polyline(el.geometry.map((g) => [g.lat, g.lon]), { color: cssVar("--red"), weight: 2, dashArray: "6 6" })
        .bindTooltip(`${t.name || t.railway} (tunnel)`).addTo(overlay);
    }
  }
  if (state.cad?.features) for (const f of state.cad.features)
    for (const r of f.geometry?.rings || [])
      L.polyline(r.map(([x, y]) => [y, x]), { color: cssVar("--line-strong"), weight: 1, opacity: 0.9 }).addTo(overlay);
}

// --------------------------------------------------------------- 3D preview
let renderer, scene, camera, controls, group;
function initThree() {
  const host = $("three");
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  host.appendChild(renderer.domElement);
  scene = new THREE.Scene();
  scene.background = new THREE.Color(cssVar("--surface-sunken"));
  camera = new THREE.PerspectiveCamera(35, 1, 1, 20000);
  camera.up.set(0, 0, 1);
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb0aca0, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(-300, -500, 700);
  scene.add(sun);
  group = new THREE.Group(); scene.add(group);
  new ResizeObserver(resize).observe(host);
  (function loop() { requestAnimationFrame(loop); controls.update(); renderer.render(scene, camera); })();
}
function resize() {
  const host = $("three"), w = host.clientWidth, h = host.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
}

const lam = (color, extra = {}) => new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide, ...extra });
const MAT = {};
// preview colours per theme, all derived from the Harris Workspace palette
const PALETTE = {
  light: { bg: "#ebe6de", ground: "#e4ddd1", road: "#b5ada2", walk: "#d2cbbf", measured: "#d9d5ce", mapped: "#e6e1d9", est: "#f0cfc9",
    bridge: "#9c9389", rtun: "#a9a197", railg: "#a8a094", railb: "#8c8378", railt: "#8c8378",
    tree: "#a9b39d", edge: "#5e5750", lotline: "#b5ada2", site: "#c4271c", path: "#a8a094", kerb: "#7d756b" },
  dark: { bg: "#110f0e", ground: "#2a2622", road: "#4a443e", walk: "#3a3530", measured: "#77726b", mapped: "#5a554e", est: "#6a3a35",
    bridge: "#585149", rtun: "#6b645b", railg: "#5e574e", railb: "#6b645b", railt: "#7a7369",
    tree: "#4d5546", edge: "#14110f", lotline: "#4a443e", site: "#ff5c50", path: "#7a7369", kerb: "#918a80" },
};
function themeMaterials() {
  const P = PALETTE[document.documentElement.dataset.theme === "dark" ? "dark" : "light"];
  const set = (k, c, extra = {}) => { if (MAT[k]) { MAT[k].color.set(c); } else { MAT[k] = lam(c, extra); } };
  set("Context::Buildings::Height tagged", P.mapped);
  set("Context::Buildings::Height from levels", P.mapped);
  set("Context::Buildings::Height estimated", P.est);
  set("Context::Buildings::NSW footprint, height estimated", P.est);
  set("Context::Buildings::Lot-based estimate (no footprint data)", P.est);
  set("Context::Buildings::Overture footprint (aerial ML), height estimated", P.est);
  set(LIDAR_LAYER, P.measured);
  set("Context::Buildings::Parts (3D detail)", P.mapped);
  set("Context::Terrain", P.ground);
  set("Context::Roads::Road surface", P.road, { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  set("Context::Roads::Bridges", P.bridge);
  set("Context::Roads::Footpath surface", P.walk, { polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  set("Context::Roads::Tunnels", P.rtun);
  set("Context::Rail::At grade", P.railg);
  set("Context::Rail::Bridges", P.railb);
  set("Context::Rail::Tunnels", P.railt);
  set("tree", P.tree);
  for (const [k, c] of [["edge", P.edge], ["lot", P.lotline], ["site", P.site], ["path", P.path], ["kerb", P.kerb]]) {
    if (MAT[k]) MAT[k].color.set(c); else MAT[k] = new THREE.LineBasicMaterial({ color: c });
  }
  MAT.groundFlat = MAT.groundFlat || lam(P.ground); MAT.groundFlat.color.set(P.ground);
  if (scene) scene.background = new THREE.Color(P.bg);
}
themeMaterials();
const groupOf = (layer) =>
  layer.includes("Buildings") ? "buildings" : layer.includes("Terrain") ? "terrain" :
  layer.includes("Rail") ? "rail" : layer.includes("Roads") ? "roads" : "other";

function meshGeometry(data, o) {
  const pos = new Float32Array(data.v.length);
  for (let i = 0; i < data.v.length; i += 3) { pos[i] = data.v[i] - o[0]; pos[i + 1] = data.v[i + 1] - o[1]; pos[i + 2] = data.v[i + 2] - o[2]; }
  const index = [];
  for (const f of data.f) { index.push(f[0], f[1], f[2]); if (f.length === 4) index.push(f[0], f[2], f[3]); }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setIndex(index); g.computeVertexNormals();
  return g;
}
const line3 = (pts3, o, mat, closed = false) => {
  const g = new THREE.BufferGeometry().setFromPoints(pts3.map((p) => new THREE.Vector3(p[0] - o[0], p[1] - o[1], (p[2] || 0) - o[2])));
  return closed ? new THREE.LineLoop(g, mat) : new THREE.Line(g, mat);
};

function renderPreview() {
  if (!renderer) initThree();
  group.traverse((x) => x.geometry && x.geometry.dispose());
  group.clear();
  const m = state.model, inc = include();
  const o = [m.meta.site[0], m.meta.site[1], m.meta.siteZ];
  const xray = $("xray").checked;
  MAT["Context::Terrain"].transparent = MAT["Context::Roads::Road surface"].transparent = xray;
  MAT["Context::Terrain"].opacity = MAT["Context::Roads::Road surface"].opacity = xray ? 0.35 : 1;
  MAT["Context::Terrain"].depthWrite = MAT["Context::Roads::Road surface"].depthWrite = !xray;

  if (inc.buildings) for (const b of m.buildings) {
    if (b.hasParts) continue;
    if (b.mesh) {
      const geo = meshGeometry(b.mesh, o);
      group.add(new THREE.Mesh(geo, MAT[b.layer]));
      group.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo, b.roofForm === "surface" ? 45 : 20), MAT.edge));
      continue;
    }
    const shape = new THREE.Shape(b.ring.slice(0, -1).map((p) => new THREE.Vector2(p[0] - o[0], p[1] - o[1])));
    const geo = new THREE.ExtrudeGeometry(shape, { depth: b.z1 - b.z0, bevelEnabled: false });
    const mesh = new THREE.Mesh(geo, MAT[b.layer] || MAT["Context::Buildings::Height tagged"]);
    mesh.position.z = b.z0 - o[2]; group.add(mesh);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 20), MAT.edge);
    edges.position.z = b.z0 - o[2]; group.add(edges);
  }
  for (const mm of m.meshes) {
    const g = groupOf(mm.layer);
    if ((g === "roads" && !inc.roads) || (g === "rail" && !inc.rail) || (g === "terrain" && !inc.terrain)) continue;
    const mesh = new THREE.Mesh(meshGeometry(mm.mesh, o), MAT[mm.layer] || MAT["Context::Terrain"]);
    if (g === "terrain" || mm.layer.endsWith("Road surface")) mesh.renderOrder = 2;
    group.add(mesh);
  }
  if (inc.roads) {
    for (const p of m.paths) group.add(line3(p.pts3, o, MAT.path));
    for (const k of m.kerbs) group.add(line3(k, o, MAT.kerb));
  }
  if (inc.trees) for (const t of m.trees) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(t.r, 10, 8), MAT.tree);
    s.position.set(t.pt[0] - o[0], t.pt[1] - o[1], t.pt[2] - o[2] + Math.max((t.h || 7) - t.r, t.r));
    group.add(s);
  }
  if (inc.lots) for (const l of m.lots) group.add(line3(l.pts3, o, l.isSite ? MAT.site : MAT.lot));
  const pin = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 60)]);
  group.add(new THREE.Line(pin, MAT.site));
  if (!m.meta.hasTerrain || !inc.terrain) {
    MAT.groundFlat.transparent = xray; MAT.groundFlat.opacity = xray ? 0.35 : 1;
    const ground = new THREE.Mesh(new THREE.CircleGeometry(state.radius * 1.3, 64), MAT.groundFlat);
    ground.position.z = -0.05; group.add(ground);
  }
  const R = state.radius;
  camera.position.set(-R * 1.1, -R * 1.6, R * 1.2);
  controls.target.set(0, 0, 0);
  resize();
}

// ------------------------------------------------------------------- tabs
document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("on", x === b));
  const v = b.dataset.view;
  $("map").style.display = v === "map" ? "block" : "none";
  $("three").style.display = v === "three" ? "block" : "none";
  $("xrayBox").style.display = v === "three" ? "flex" : "none";
  if (v === "map") map.invalidateSize();
  else { if (!renderer) initThree(); resize(); }
}));

// --------------------------------------------------------------- download
let rhinoPromise = null;
async function download() {
  if (!state.model) return;
  busy(true, "Writing .3dm…");
  try {
    await nextFrame();
    rhinoPromise ||= import("./lib/rhino3dm.module.min.js").then((mod) => mod.default());
    const rhino = await rhinoPromise;
    const inc = include(), m = state.model;
    const keepMesh = (mm) => { const g = groupOf(mm.layer); return !((g === "roads" && !inc.roads) || (g === "rail" && !inc.rail) || (g === "terrain" && !inc.terrain)); };
    const filtered = {
      ...m,
      buildings: inc.buildings ? m.buildings : [],
      centrelines: inc.roads ? m.centrelines : [], paths: inc.roads ? m.paths : [], kerbs: inc.roads ? m.kerbs : [],
      railLines: inc.rail ? m.railLines : [], meshes: m.meshes.filter(keepMesh),
      trees: inc.trees ? m.trees : [], lots: inc.lots ? m.lots : [],
    };
    const { bytes } = build3dm(rhino, filtered);
    const name = (m.meta.label.split(",").slice(0, 2).join(" ").replace(/[^A-Za-z0-9 _-]/g, "").trim().replace(/\s+/g, "_") || "site")
      + `_${state.radius}m_${m.meta.mode === "Offset" ? "MGA56-offset" : "MGA56"}.3dm`;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
    a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    log(`Saved ${name} (${(bytes.length / 1e6).toFixed(1)} MB)`);
    if (m.meta.mode === "Offset") log(`  In Revit, set Survey Point to E ${m.meta.baseE.toFixed(0)}, N ${m.meta.baseN.toFixed(0)}` +
      (m.meta.hasTerrain ? ", elevation 0 (heights are AHD)" : ""));
  } catch (e) { log("Download failed: " + e.message, true); console.error(e); }
  busy(false);
}
$("download").addEventListener("click", download);

// restore the last theme used (dark sits better next to Rhino / Revit dark UIs)
try { const t = localStorage.getItem("cb-theme"); if (t === "dark") applyTheme("dark"); } catch (e) { /* storage unavailable */ }

// ------------------------------------------------------------------ LiDAR
let lazPromise = null;
const lazFactory = () => (lazPromise ||= import("./lib/lazperf.js").then((m) =>
  m.default({ locateFile: (f) => new URL("./lib/" + f, location.href).href })));

function setLidarText() {
  const t = $("lidarTiles");
  if (!state.site) { t.textContent = ""; return; }
  const [e, n] = llToMga(state.site.lat, state.site.lon);
  t.innerHTML = ` Your site is at <span class="data">E ${(e / 1000).toFixed(2)} km, N ${(n / 1000).toFixed(2)} km</span> (MGA56): pick the tile(s) covering the ${state.radius} m radius.`;
  if (!state.cloud) { $("lidarDrop").classList.remove("done"); $("lidarDropText").textContent = "Drop the ELVIS .zip (or .laz / .las tiles) here, or click to choose"; }
}

async function loadLidar(files) {
  if (!files.length) return;
  if (!state.model) { log("Build the context first, then add LiDAR.", true); return; }
  const [E, N] = llToMga(state.site.lat, state.site.lon);
  const R = state.radius * 1.25;
  const box = { xmin: E - R, xmax: E + R, ymin: N - R, ymax: N + R };
  progress.start("Reading LiDAR…", [
    ...[...files].map((f, i) => ({ key: "f" + i, label: f.name, weight: 80 / files.length })),
    { key: "fit", label: "Aligning and measuring buildings", weight: 15 },
    { key: "preview", label: "3D preview", weight: 5 },
  ]);
  const parts = [];
  try {
    for (const [i, f] of [...files].entries()) {
      progress.set("f" + i, "run", "reading file…");
      let buf = await f.arrayBuffer();
      if (/\.zip$/i.test(f.name)) {                       // ELVIS delivers tiles in a zip: take the .laz/.las inside
        progress.set("f" + i, "run", "unzipping…");
        const { unzip } = await import("./lib/fflate.js");
        const entries = await new Promise((res, rej) => unzip(new Uint8Array(buf), { filter: (e) => /\.(laz|las)$/i.test(e.name) }, (err, out) => err ? rej(err) : res(out)));
        const names = Object.keys(entries);
        if (!names.length) throw new Error(`${f.name} has no .laz or .las inside`);
        log(`  ${f.name}: ${names.join(", ")}`);
        const inner = names.map((n) => entries[n]);
        buf = null;
        for (const [j, u8] of inner.entries()) {
          const ab = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
          const cloud = await readPoints(ab, box, lazFactory, (p) => progress.set("f" + i, "run", `tile ${j + 1}/${inner.length}: ${Math.round(p * 100)}%`, (j + p) / inner.length));
          log(`    ${names[j]}: ${cloud.n.toLocaleString()} points near the site` + (cloud.header.datum !== "unknown" ? `, ${cloud.header.datum}` : ""));
          if (cloud.n) parts.push(cloud);
        }
        progress.set("f" + i, "ok", `${names.length} tile${names.length > 1 ? "s" : ""}`);
        continue;
      }
      const h = parseHeader(buf);
      const cloud = await readPoints(buf, box, lazFactory, (p) => progress.set("f" + i, "run", `${Math.round(p * 100)}%`, p));
      progress.set("f" + i, cloud.n ? "ok" : "fail", cloud.n ? `${(cloud.n / 1e6).toFixed(2)} M pts` : "outside site");
      log(`  ${f.name}: ${h.count.toLocaleString()} points, ${cloud.n.toLocaleString()} near the site` + (h.datum !== "unknown" ? `, ${h.datum}` : ""));
      if (cloud.n) parts.push(cloud);
    }
    if (!parts.length) throw new Error("None of these tiles cover the site. Check the E/N shown above.");
    const n = parts.reduce((s, c) => s + c.n, 0);
    const merged = { n, x: new Float64Array(n), y: new Float64Array(n), z: new Float32Array(n), c: new Uint8Array(n) };
    let k = 0;
    for (const c of parts) { merged.x.set(c.x, k); merged.y.set(c.y, k); merged.z.set(c.z, k); merged.c.set(c.c, k); k += c.n; }
    state.cloud = merged;
    // LiDAR ground is finer (2 m) than the 5 m elevation service and doesn't depend on it
    const lt = terrainFromCloud(merged);
    if (lt) { state.terrain = lt; log("  Terrain now from LiDAR ground points (2 m)"); }
    progress.set("fit", "run", "working…"); await nextFrame();
    rebuildModel(false);
    const s = state.model.stats.Lidar || 0;
    progress.set("fit", "ok", `${s} buildings measured`);
    progress.set("preview", "run", "drawing…"); await nextFrame();
    renderPreview(); progress.set("preview", "ok");
    $("lidarDrop").classList.add("done");
    $("lidarDropText").textContent = `${files.length} tile${files.length > 1 ? "s" : ""} loaded · ${s} buildings measured`;
    log(`LiDAR: ${s} buildings now have measured heights and roof shapes.`);
    await new Promise((r) => setTimeout(r, 600));
  } catch (e) { log("LiDAR: " + e.message, true); console.error(e); await new Promise((r) => setTimeout(r, 1500)); }
  progress.stop();
}
$("lidarFile").addEventListener("change", (e) => loadLidar(e.target.files));
const drop = $("lidarDrop");
drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); loadLidar(e.dataTransfer.files); });
