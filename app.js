// Context Builder - web app
import * as THREE from "./lib/three.module.min.js";
import { OrbitControls } from "./lib/OrbitControls.js";
import { earcut, union } from "./lib/geomlibs.js";
import { processData, build3dm, buildingHeights, llToMga, SETTINGS } from "./core.js";

const NOMINATIM = "https://nominatim.openstreetmap.org/search";
const OVERPASS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
const CADASTRE = "https://maps.six.nsw.gov.au/arcgis/rest/services/public/NSW_Cadastre/MapServer/9/query";

const $ = (id) => document.getElementById(id);
const state = { site: null, radius: 200, mode: "Offset", osm: null, cad: null, model: null };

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
const busy = (on, text = "Working…") => { $("busy").textContent = text; $("busy").classList.toggle("on", on); };

// ---------------------------------------------------------------------- map
const map = L.map("map", { zoomControl: true }).setView([-33.8688, 151.2093], 15);
L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 20, maxNativeZoom: 19, attribution: "© OpenStreetMap contributors",
}).addTo(map);
let marker = null, circle = null, overlay = L.layerGroup().addTo(map);

function setSite(lat, lon, label) {
  state.site = { lat, lon, label: label || `${lat.toFixed(6)}, ${lon.toFixed(6)}` };
  if (!marker) {
    marker = L.circleMarker([lat, lon], { radius: 7, color: "#d2452b", fillColor: "#d2452b", fillOpacity: 1 }).addTo(map);
    circle = L.circle([lat, lon], { radius: state.radius, color: "#d2452b", weight: 1.5, fillOpacity: 0.04, dashArray: "4 4" }).addTo(map);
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
const include = () => Object.fromEntries([...document.querySelectorAll(".checks input")].map((c) => [c.dataset.k, c.checked]));

function invalidate() {
  state.osm = state.cad = state.model = null;
  overlay.clearLayers();
  $("download").disabled = true; $("statsBox").hidden = true; $("legend").hidden = true;
}

// ------------------------------------------------------------------ search
async function find() {
  const q = $("addr").value.trim();
  if (!q) return;
  const m = q.match(/^\s*(-?\d+\.\d+)\s*[, ]\s*(-?\d+\.\d+)\s*$/);
  if (m) return setSite(+m[1], +m[2], q);
  busy(true, "Finding address…");
  try {
    const url = `${NOMINATIM}?` + new URLSearchParams({ q, format: "json", limit: 1, countrycodes: "au" });
    const res = await (await fetch(url, { headers: { "Accept-Language": "en" } })).json();
    if (!res.length) throw new Error("Address not found. Try a simpler form, or click the map.");
    setSite(+res[0].lat, +res[0].lon, res[0].display_name);
    log("Found: " + res[0].display_name);
  } catch (e) { log(e.message, true); }
  busy(false);
}
$("find").addEventListener("click", find);
$("addr").addEventListener("keydown", (e) => e.key === "Enter" && find());

// -------------------------------------------------------------------- fetch
async function fetchOsm({ lat, lon }, radius) {
  const r = Math.round(radius), rr = Math.round(radius * 1.25);
  const q = `[out:json][timeout:120];
(
  way["building"](around:${r},${lat},${lon});
  relation["building"](around:${r},${lat},${lon});
  way["building:part"](around:${r},${lat},${lon});
  way["highway"](around:${rr},${lat},${lon});
  way["railway"~"rail|light_rail|tram|subway"](around:${rr},${lat},${lon});
  node["natural"="tree"](around:${r},${lat},${lon});
);
out body geom;`;
  let last;
  for (const url of OVERPASS) {
    try {
      const resp = await fetch(url, { method: "POST", body: new URLSearchParams({ data: q }) });
      if (!resp.ok) throw new Error(`${resp.status} ${resp.statusText}`);
      return await resp.json();
    } catch (e) { last = e; log(`  ${new URL(url).host} failed (${e.message}), trying next…`); }
  }
  throw new Error("OpenStreetMap request failed: " + last.message);
}

async function fetchCadastre({ lat, lon }, radius) {
  const dlat = radius / 111320, dlon = radius / (111320 * Math.cos(lat * Math.PI / 180));
  const url = CADASTRE + "?" + new URLSearchParams({
    geometry: [lon - dlon, lat - dlat, lon + dlon, lat + dlat].join(","),
    geometryType: "esriGeometryEnvelope", inSR: 4326, outSR: 4326,
    spatialRel: "esriSpatialRelIntersects", outFields: "*", returnGeometry: "true", f: "json",
  });
  const res = await (await fetch(url)).json();
  if (res.error) throw new Error(res.error.message || "cadastre error");
  return res;
}

async function build() {
  if (!state.site) return;
  busy(true, "Downloading map data…");
  log(`Building ${state.radius} m around ${state.site.label.split(",")[0]}…`);
  try {
    const [osm, cad] = await Promise.all([
      fetchOsm(state.site, state.radius),
      fetchCadastre(state.site, state.radius).catch((e) => { log("  Lot boundaries skipped: " + e.message, true); return null; }),
    ]);
    state.osm = osm; state.cad = cad;
    log(`  OpenStreetMap: ${osm.elements.length} features` + (cad ? ` · Lots: ${cad.features?.length || 0}` : ""));
    rebuildModel();
    drawOverlay();
    $("download").disabled = false;
  } catch (e) { log(e.message, true); }
  busy(false);
}
$("build").addEventListener("click", build);

function rebuildModel() {
  state.model = processData(state.osm, state.cad, state.site, { mode: state.mode }, { union });
  (state.model.warnings || []).forEach((w) => log("  " + w, true));
  showStats();
  renderPreview();
}

function showStats() {
  const s = state.model.stats, m = state.model.meta;
  const rows = [
    ['<span class="sw" style="background:var(--tag)"></span>Buildings, height tagged', s.Tagged],
    ['<span class="sw" style="background:var(--lev)"></span>Buildings, from levels', s.FromLevels],
    ['<span class="sw" style="background:var(--est)"></span>Buildings, estimated', s.Estimated],
    ["3D building parts", s.parts], ["Roads", s.roads], ["Footpaths", s.paths],
    ["Trees", s.trees], ["Lots", s.lots], ["Site lot", state.model.siteLot || "not found"],
  ];
  if (m.mode === "Offset") rows.push(["Model 0,0 = E", m.baseE.toFixed(0)], ["Model 0,0 = N", m.baseN.toFixed(0)]);
  $("stats").innerHTML = rows.map(([a, b]) => `<span>${a}</span><span>${b}</span>`).join("");
  $("statsBox").hidden = false; $("legend").hidden = false;
}

function drawOverlay() {
  overlay.clearLayers();
  const col = { Tagged: "#787878", FromLevels: "#a5a5a5", Estimated: "#e6963c" };
  for (const el of state.osm.elements) {
    const t = el.tags || {};
    if (el.type === "way" && el.geometry && t.building) {
      const src = buildingHeights(t).source;
      L.polygon(el.geometry.map((g) => [g.lat, g.lon]), { color: col[src], weight: 1, fillOpacity: 0.45 })
        .bindTooltip(`${t.name || t.building} · ${buildingHeights(t).top.toFixed(1)} m (${src})`)
        .addTo(overlay);
    }
  }
  if (state.cad?.features) for (const f of state.cad.features)
    for (const r of f.geometry?.rings || [])
      L.polyline(r.map(([x, y]) => [y, x]), { color: "#3c6ec8", weight: 1, opacity: 0.8 }).addTo(overlay);
}

// --------------------------------------------------------------- 3D preview
let renderer, scene, camera, controls, group;
function initThree() {
  const host = $("three");
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  host.appendChild(renderer.domElement);
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0xeeede8);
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

const MAT = {
  "Context::Buildings::Height tagged": new THREE.MeshLambertMaterial({ color: 0xbdbcb6 }),
  "Context::Buildings::Height from levels": new THREE.MeshLambertMaterial({ color: 0xd8d7d1 }),
  "Context::Buildings::Height estimated": new THREE.MeshLambertMaterial({ color: 0xf0b674 }),
  "Context::Buildings::Parts (3D detail)": new THREE.MeshLambertMaterial({ color: 0xc8c8d0 }),
  road: new THREE.MeshLambertMaterial({ color: 0x9a9892, side: THREE.DoubleSide }),
  tree: new THREE.MeshLambertMaterial({ color: 0x86a876 }),
  edge: new THREE.LineBasicMaterial({ color: 0x3a3936 }),
  lot: new THREE.LineBasicMaterial({ color: 0x3c6ec8 }),
  site: new THREE.LineBasicMaterial({ color: 0xd2452b }),
  path: new THREE.LineBasicMaterial({ color: 0x9a8566 }),
};

function shapeFrom(rings, o) {
  const sh = new THREE.Shape(rings[0].slice(0, -1).map((p) => new THREE.Vector2(p[0] - o[0], p[1] - o[1])));
  for (const h of rings.slice(1)) sh.holes.push(new THREE.Path(h.slice(0, -1).map((p) => new THREE.Vector2(p[0] - o[0], p[1] - o[1]))));
  return sh;
}
const line = (pts, o, z, mat, closed = false) => {
  const g = new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(p[0] - o[0], p[1] - o[1], z)));
  return closed ? new THREE.LineLoop(g, mat) : new THREE.Line(g, mat);
};

function renderPreview() {
  if (!renderer) initThree();
  group.traverse((o) => o.geometry && o.geometry.dispose());
  group.clear();
  const m = state.model, o = m.meta.site, inc = include();
  if (inc.buildings) for (const b of m.buildings) {
    if (b.hasParts) continue;
    const geo = new THREE.ExtrudeGeometry(shapeFrom([b.ring], o), { depth: b.top - b.base, bevelEnabled: false });
    const mesh = new THREE.Mesh(geo, MAT[b.layer] || MAT["Context::Buildings::Height tagged"]);
    mesh.position.z = b.base;
    group.add(mesh);
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 20), MAT.edge);
    edges.position.z = b.base; group.add(edges);
  }
  if (inc.roads) {
    for (const rings of m.roadSurface) {
      const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shapeFrom(rings, o)), MAT.road);
      mesh.position.z = 0.02; group.add(mesh);
    }
    for (const p of m.paths) group.add(line(p.pts, o, 0.05, MAT.path));
  }
  if (inc.trees) for (const t of m.trees) {
    const s = new THREE.Mesh(new THREE.SphereGeometry(t.r, 10, 8), MAT.tree);
    s.position.set(t.pt[0] - o[0], t.pt[1] - o[1], Math.max((t.h || 7) - t.r, t.r));
    group.add(s);
  }
  if (inc.lots) for (const l of m.lots) group.add(line(l.ring, o, 0.08, l.isSite ? MAT.site : MAT.lot, true));
  const pin = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 60)]);
  group.add(new THREE.Line(pin, MAT.site));
  // ground
  const ground = new THREE.Mesh(new THREE.CircleGeometry(state.radius * 1.3, 64), new THREE.MeshLambertMaterial({ color: 0xe2e0d9 }));
  ground.position.z = -0.05; group.add(ground);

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
  if (v === "map") map.invalidateSize();
  else { if (!renderer) initThree(); resize(); }
}));

// --------------------------------------------------------------- download
let rhinoPromise = null;
async function download() {
  if (!state.model) return;
  busy(true, "Writing .3dm…");
  try {
    rhinoPromise ||= import("./lib/rhino3dm.module.min.js").then((mod) => mod.default());
    const rhino = await rhinoPromise;
    const inc = include(), m = state.model;
    const filtered = {
      ...m,
      buildings: inc.buildings ? m.buildings : [],
      centrelines: inc.roads ? m.centrelines : [], paths: inc.roads ? m.paths : [],
      rail: inc.roads ? m.rail : [], kerbs: inc.roads ? m.kerbs : [], roadSurface: inc.roads ? m.roadSurface : [],
      trees: inc.trees ? m.trees : [], lots: inc.lots ? m.lots : [],
    };
    const { bytes } = build3dm(rhino, filtered, earcut);
    const name = (m.meta.label.split(",").slice(0, 2).join(" ").replace(/[^A-Za-z0-9 _-]/g, "").trim().replace(/\s+/g, "_") || "site")
      + `_${state.radius}m_${m.meta.mode === "Offset" ? "MGA56-offset" : "MGA56"}.3dm`;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
    a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    log("Saved " + name);
    if (m.meta.mode === "Offset") log(`  In Revit, set Survey Point to E ${m.meta.baseE.toFixed(0)}, N ${m.meta.baseN.toFixed(0)}`);
  } catch (e) { log("Download failed: " + e.message, true); console.error(e); }
  busy(false);
}
$("download").addEventListener("click", download);
