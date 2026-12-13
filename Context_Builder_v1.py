#! python3
# -*- coding: utf-8 -*-
"""
Context Builder v1 - Rhino 8
----------------------------
Type an address (or "lat, lon"), pick a radius, and this script builds site
context from public data on MGA zone 56 coordinates (GDA2020):

  - Buildings  : OpenStreetMap footprints extruded to height
                 (sorted into layers by how reliable the height is)
  - Roads      : centrelines, carriageway outline/surface, footpaths, rail
  - Trees      : OSM-mapped trees as crown circles
  - Lots       : NSW Spatial Services cadastre (official lot boundaries)
  - Site       : marker + the lot containing the address

Run it: Rhino 8 > ScriptEditor > open this file > Run   (or the command
_-ScriptEditor _Run "path\\to\\Context_Builder_v1.py")

Coordinates
  "Offset"  (default, recommended): geometry sits near 0,0 and the true MGA56
            base point is stored in the file and printed. Rhino displays
            cleanly and Revit can link it (Revit dislikes geometry tens of
            km from its origin). In Revit, set the Survey Point to the
            printed Easting/Northing to get real MGA coordinates.
  "TrueMGA" : geometry at real Easting/Northing.

Heights are above local ground (z = 0); terrain and AHD levels come in v2
with LiDAR.

Data: (c) OpenStreetMap contributors (ODbL); NSW Cadastre (c) NSW Spatial
Services (CC BY 4.0).
"""

import json
import math
import re
import urllib.parse
import urllib.request

# ----------------------------------------------------------------------------
# Settings
# ----------------------------------------------------------------------------
DEFAULT_RADIUS_M = 200.0
MGA_ZONE = 56                  # GDA2020 MGA zone 56 (EPSG:7856)
OFFSET_ROUND_M = 100.0         # base point rounded to this, for tidy numbers
STOREY_HEIGHT_M = 3.2          # used when only building:levels is known
DEFAULT_LEVELS = {             # used when nothing is known (marked "Estimated")
    "house": 2, "detached": 2, "semidetached_house": 2, "terrace": 2,
    "residential": 2, "garage": 1, "garages": 1, "shed": 1, "roof": 1,
    "carport": 1, "apartments": 4, "commercial": 3, "retail": 2,
    "office": 5, "industrial": 2, "warehouse": 2, "school": 2,
    "church": 2, "hospital": 4, "university": 4, "hotel": 6,
}
FALLBACK_LEVELS = 2
TREE_CROWN_RADIUS_M = 3.0

# Total carriageway width (m) by OSM highway type, when no width/lanes tag
ROAD_WIDTHS = {
    "motorway": 14.0, "trunk": 12.0, "primary": 11.0, "secondary": 9.5,
    "tertiary": 8.0, "unclassified": 6.5, "residential": 7.0,
    "living_street": 5.5, "service": 4.0, "motorway_link": 6.0,
    "trunk_link": 6.0, "primary_link": 6.0, "secondary_link": 6.0,
    "tertiary_link": 5.5, "busway": 7.0, "road": 6.5,
}
PATH_WIDTHS = {
    "footway": 2.0, "pedestrian": 4.0, "path": 1.5, "cycleway": 2.0,
    "steps": 1.5, "bridleway": 2.0, "track": 3.0,
}
LANE_WIDTH_M = 3.3

USER_AGENT = "ContextBuilder-Rhino/1.0 (personal design tool)"
NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"
OVERPASS_URLS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]
CADASTRE_URL = ("https://maps.six.nsw.gov.au/arcgis/rest/services/public/"
                "NSW_Cadastre/MapServer/9/query")


# ----------------------------------------------------------------------------
# Pure helpers (no Rhino) - projection, parsing, offsets
# ----------------------------------------------------------------------------
def ll_to_mga(lat, lon, zone=MGA_ZONE):
    """GDA2020/GRS80 lat/lon -> MGA Easting, Northing (Krueger n-series).
    Sub-millimetre agreement with standard tools inside the zone."""
    a = 6378137.0
    f = 1.0 / 298.257222101
    k0 = 0.9996
    lon0 = math.radians(zone * 6 - 183)
    n = f / (2 - f)
    A = a / (1 + n) * (1 + n ** 2 / 4 + n ** 4 / 64)
    alpha = (
        n / 2 - 2 * n ** 2 / 3 + 5 * n ** 3 / 16 + 41 * n ** 4 / 180,
        13 * n ** 2 / 48 - 3 * n ** 3 / 5 + 557 * n ** 4 / 1440,
        61 * n ** 3 / 240 - 103 * n ** 4 / 140,
        49561 * n ** 4 / 161280,
    )
    e = math.sqrt(f * (2 - f))
    phi = math.radians(lat)
    lam = math.radians(lon) - lon0
    t = math.sinh(math.atanh(math.sin(phi)) - e * math.atanh(e * math.sin(phi)))
    xi_ = math.atan2(t, math.cos(lam))
    eta_ = math.atanh(math.sin(lam) / math.sqrt(1 + t * t))
    xi, eta = xi_, eta_
    for j, al in enumerate(alpha, start=1):
        xi += al * math.sin(2 * j * xi_) * math.cosh(2 * j * eta_)
        eta += al * math.cos(2 * j * xi_) * math.sinh(2 * j * eta_)
    return 500000.0 + k0 * A * eta, 10000000.0 + k0 * A * xi


def parse_length(value):
    """'12', '12 m', '12.5m', '40 ft' -> metres (float) or None."""
    if not value:
        return None
    v = value.strip().lower().replace(",", ".")
    m = re.match(r"^([0-9]*\.?[0-9]+)\s*(m|metres|meters|ft|')?$", v)
    if not m:
        return None
    num = float(m.group(1))
    if m.group(2) in ("ft", "'"):
        num *= 0.3048
    return num


def parse_number(value):
    try:
        return float(str(value).split(";")[0].strip())
    except (TypeError, ValueError):
        return None


def building_heights(tags):
    """Return (base_z, top_z, source). source: Tagged | FromLevels | Estimated."""
    base = parse_length(tags.get("min_height"))
    if base is None:
        ml = parse_number(tags.get("building:min_level"))
        base = ml * STOREY_HEIGHT_M if ml is not None else 0.0

    h = parse_length(tags.get("height")) or parse_length(tags.get("building:height"))
    if h is not None and h > base:
        return base, h, "Tagged"

    lv = parse_number(tags.get("building:levels"))
    if lv is not None and lv > 0:
        rl = parse_number(tags.get("roof:levels")) or 0.0
        top = (lv + 0.5 * rl) * STOREY_HEIGHT_M
        if top > base:
            return base, top, "FromLevels"

    btype = tags.get("building") or tags.get("building:part") or "yes"
    levels = DEFAULT_LEVELS.get(btype, FALLBACK_LEVELS)
    top = max(levels * STOREY_HEIGHT_M, base + STOREY_HEIGHT_M)
    return base, top, "Estimated"


def road_width(tags):
    """Return (width_m, kind) kind in 'road'|'path'|None."""
    hw = tags.get("highway")
    w = parse_length(tags.get("width")) or parse_length(tags.get("est_width"))
    if hw in PATH_WIDTHS:
        return (w or PATH_WIDTHS[hw]), "path"
    if hw in ROAD_WIDTHS:
        if w:
            return w, "road"
        lanes = parse_number(tags.get("lanes"))
        if lanes and lanes > 0:
            return max(lanes * LANE_WIDTH_M, 3.0), "road"
        return ROAD_WIDTHS[hw], "road"
    return None, None


def offset_polyline(pts, d):
    """Offset an open 2D polyline [(x,y),...] by d (left positive), mitred."""
    out = []
    nseg = len(pts) - 1
    if nseg < 1:
        return out
    normals = []
    for i in range(nseg):
        dx = pts[i + 1][0] - pts[i][0]
        dy = pts[i + 1][1] - pts[i][1]
        L = math.hypot(dx, dy) or 1e-9
        normals.append((-dy / L, dx / L))
    for i, p in enumerate(pts):
        if i == 0:
            nx, ny = normals[0]
            out.append((p[0] + nx * d, p[1] + ny * d))
        elif i == nseg:
            nx, ny = normals[-1]
            out.append((p[0] + nx * d, p[1] + ny * d))
        else:
            n1, n2 = normals[i - 1], normals[i]
            mx, my = n1[0] + n2[0], n1[1] + n2[1]
            ml = math.hypot(mx, my)
            if ml < 1e-6:  # hairpin
                mx, my, ml = n1[0], n1[1], 1.0
            mx, my = mx / ml, my / ml
            cos_half = mx * n1[0] + my * n1[1]
            scale = d / max(cos_half, 0.35)  # clamp spikes on sharp corners
            out.append((p[0] + mx * scale, p[1] + my * scale))
    return out


def road_outline(pts, width):
    """Closed outline (list of (x,y), first==last) around a centreline."""
    left = offset_polyline(pts, width / 2.0)
    right = offset_polyline(pts, -width / 2.0)
    ring = left + list(reversed(right))
    if ring:
        ring.append(ring[0])
    return ring


def dedupe(pts, tol=0.01):
    out = []
    for p in pts:
        if not out or math.hypot(p[0] - out[-1][0], p[1] - out[-1][1]) > tol:
            out.append(p)
    return out


# ----------------------------------------------------------------------------
# Web requests
# ----------------------------------------------------------------------------
def http_get_json(url, params=None, data=None, timeout=120):
    if params:
        url = url + "?" + urllib.parse.urlencode(params)
    body = urllib.parse.urlencode(data).encode("utf-8") if data else None
    req = urllib.request.Request(url, data=body, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def geocode(text):
    """Address -> (lat, lon, display_name). Accepts 'lat, lon' directly."""
    m = re.match(r"^\s*(-?\d+\.\d+)\s*[, ]\s*(-?\d+\.\d+)\s*$", text)
    if m:
        return float(m.group(1)), float(m.group(2)), text.strip()
    res = http_get_json(NOMINATIM_URL, {
        "q": text, "format": "json", "limit": 1, "countrycodes": "au",
        "addressdetails": 0,
    }, timeout=30)
    if not res:
        raise RuntimeError("Address not found. Try a simpler form, or paste "
                           "'lat, lon' (right-click the spot in Google Maps).")
    return float(res[0]["lat"]), float(res[0]["lon"]), res[0].get("display_name", text)


def fetch_osm(lat, lon, radius):
    r = int(radius)
    r_road = int(radius * 1.25)  # roads a bit wider so the edges read
    q = f"""
[out:json][timeout:120];
(
  way["building"](around:{r},{lat},{lon});
  relation["building"](around:{r},{lat},{lon});
  way["building:part"](around:{r},{lat},{lon});
  way["highway"](around:{r_road},{lat},{lon});
  way["railway"~"rail|light_rail|tram|subway"](around:{r_road},{lat},{lon});
  node["natural"="tree"](around:{r},{lat},{lon});
);
out body geom;
"""
    last = None
    for url in OVERPASS_URLS:
        try:
            return http_get_json(url, data={"data": q}, timeout=180)
        except Exception as ex:  # try the next mirror
            last = ex
    raise RuntimeError("OpenStreetMap (Overpass) request failed: %s" % last)


def fetch_cadastre(lat, lon, radius):
    dlat = radius / 111320.0
    dlon = radius / (111320.0 * math.cos(math.radians(lat)))
    return http_get_json(CADASTRE_URL, {
        "geometry": "%f,%f,%f,%f" % (lon - dlon, lat - dlat, lon + dlon, lat + dlat),
        "geometryType": "esriGeometryEnvelope", "inSR": 4326, "outSR": 4326,
        "spatialRel": "esriSpatialRelIntersects", "outFields": "*",
        "returnGeometry": "true", "f": "json",
    }, timeout=60)


# ----------------------------------------------------------------------------
# Rhino side
# ----------------------------------------------------------------------------
def run():
    import System
    import Rhino
    import Rhino.Geometry as rg
    import rhinoscriptsyntax as rs
    import scriptcontext as sc
    from System.Collections.Generic import List
    from System.Drawing import Color

    doc = sc.doc
    tol = doc.ModelAbsoluteTolerance
    unit = Rhino.RhinoMath.UnitScale(Rhino.UnitSystem.Meters, doc.ModelUnitSystem)

    address = rs.StringBox("Address (or 'lat, lon'):", "", "Context Builder")
    if not address:
        return
    radius = rs.GetReal("Radius in metres", DEFAULT_RADIUS_M, 25, 1500)
    if not radius:
        return
    mode = rs.GetString("Coordinates", "Offset", ["Offset", "TrueMGA"]) or "Offset"

    Rhino.RhinoApp.WriteLine("Context Builder: finding address...")
    lat, lon, label = geocode(address)
    site_e, site_n = ll_to_mga(lat, lon)
    if mode == "TrueMGA":
        base_e, base_n = 0.0, 0.0
    else:
        base_e = math.floor(site_e / OFFSET_ROUND_M) * OFFSET_ROUND_M
        base_n = math.floor(site_n / OFFSET_ROUND_M) * OFFSET_ROUND_M

    def P(lat_, lon_, z=0.0):
        e, n = ll_to_mga(lat_, lon_)
        return rg.Point3d((e - base_e) * unit, (n - base_n) * unit, z * unit)

    # --- layers -------------------------------------------------------------
    ROOT = "Context"
    layer_defs = [
        ("Site", Color.FromArgb(220, 40, 40)),
        ("Buildings::Height tagged", Color.FromArgb(120, 120, 120)),
        ("Buildings::Height from levels", Color.FromArgb(160, 160, 160)),
        ("Buildings::Height estimated", Color.FromArgb(230, 150, 60)),
        ("Buildings::Parts (3D detail)", Color.FromArgb(140, 140, 150)),
        ("Buildings::Outlines replaced by parts", Color.FromArgb(200, 200, 200)),
        ("Roads::Centrelines", Color.FromArgb(180, 180, 180)),
        ("Roads::Carriageway", Color.FromArgb(90, 90, 90)),
        ("Roads::Footpaths", Color.FromArgb(150, 130, 100)),
        ("Roads::Rail", Color.FromArgb(110, 60, 60)),
        ("Trees", Color.FromArgb(80, 150, 80)),
        ("Lots::Cadastre", Color.FromArgb(60, 110, 200)),
        ("Lots::Site lot", Color.FromArgb(220, 40, 40)),
    ]
    rs.AddLayer(ROOT)
    layer_idx = {}
    for name, col in layer_defs:
        full = ROOT + "::" + name
        if not rs.IsLayer(full):
            rs.AddLayer(full, col)
        layer_idx[name] = doc.Layers.FindByFullPath(full, -1)
    rs.LayerVisible(ROOT + "::Buildings::Outlines replaced by parts", False)

    def attrs(layer, **user):
        a = Rhino.DocObjects.ObjectAttributes()
        a.LayerIndex = layer_idx[layer]
        for k, v in user.items():
            if v is not None:
                a.SetUserString(k, str(v))
        return a

    def closed_curve(coords):
        """coords: list of Point3d. Returns a closed, CCW PolylineCurve or None."""
        pl = rg.Polyline()
        for p in coords:
            if pl.Count == 0 or p.DistanceTo(pl[pl.Count - 1]) > tol:
                pl.Add(p)
        if pl.Count < 3:
            return None
        if pl[0].DistanceTo(pl[pl.Count - 1]) > tol:
            pl.Add(pl[0])
        if pl.Count < 4:
            return None
        crv = rg.PolylineCurve(pl)
        if crv.ClosedCurveOrientation(rg.Vector3d.ZAxis) == rg.CurveOrientation.Clockwise:
            crv.Reverse()
        return crv

    def extrude(crv, base, top):
        c = crv.DuplicateCurve()
        c.Translate(0, 0, base * unit)
        return rg.Extrusion.Create(c, (top - base) * unit, True)

    # --- fetch data --------------------------------------------------------
    Rhino.RhinoApp.WriteLine("Context Builder: downloading OpenStreetMap data...")
    osm = fetch_osm(lat, lon, radius)
    elements = osm.get("elements", [])

    cad = None
    try:
        Rhino.RhinoApp.WriteLine("Context Builder: downloading NSW cadastre...")
        cad = fetch_cadastre(lat, lon, radius)
    except Exception as ex:
        Rhino.RhinoApp.WriteLine("  Cadastre skipped (%s)" % ex)

    stats = {"Tagged": 0, "FromLevels": 0, "Estimated": 0, "parts": 0,
             "roads": 0, "paths": 0, "trees": 0, "lots": 0}

    # --- buildings ---------------------------------------------------------
    outlines, parts = [], []
    for el in elements:
        tags = el.get("tags", {})
        if el["type"] == "way" and "geometry" in el and ("building" in tags or "building:part" in tags):
            crv = closed_curve([P(g["lat"], g["lon"]) for g in el["geometry"]])
            if crv:
                (parts if "building:part" in tags and "building" not in tags else outlines).append(
                    (crv, tags, "way/%d" % el["id"]))
        elif el["type"] == "relation" and "building" in tags:
            segs = List[rg.Curve]()
            for m in el.get("members", []):
                if m.get("role") == "outer" and "geometry" in m:
                    pl = rg.Polyline()
                    for g in m["geometry"]:
                        pl.Add(P(g["lat"], g["lon"]))
                    if pl.Count > 1:
                        segs.Add(rg.PolylineCurve(pl))
            for joined in rg.Curve.JoinCurves(segs, tol * 10):
                if joined.IsClosed:
                    if joined.ClosedCurveOrientation(rg.Vector3d.ZAxis) == rg.CurveOrientation.Clockwise:
                        joined.Reverse()
                    outlines.append((joined, tags, "relation/%d" % el["id"]))

    part_centres = []
    for crv, tags, oid in parts:
        amp = rg.AreaMassProperties.Compute(crv)
        part_centres.append(amp.Centroid if amp else crv.PointAtStart)
        base, top, src = building_heights(tags)
        ext = extrude(crv, base, top)
        if ext:
            doc.Objects.AddExtrusion(ext, attrs("Buildings::Parts (3D detail)", osm_id=oid,
                                                 height_m=round(top, 2), base_m=round(base, 2),
                                                 height_source=src, name=tags.get("name")))
            stats["parts"] += 1

    layer_for = {"Tagged": "Buildings::Height tagged",
                 "FromLevels": "Buildings::Height from levels",
                 "Estimated": "Buildings::Height estimated"}
    for crv, tags, oid in outlines:
        base, top, src = building_heights(tags)
        has_parts = any(crv.Contains(c, rg.Plane.WorldXY, tol) == rg.PointContainment.Inside
                        for c in part_centres)
        layer = "Buildings::Outlines replaced by parts" if has_parts else layer_for[src]
        ext = extrude(crv, base, top)
        if ext:
            doc.Objects.AddExtrusion(ext, attrs(layer, osm_id=oid, height_m=round(top, 2),
                                                 base_m=round(base, 2), height_source=src,
                                                 building=tags.get("building"),
                                                 levels=tags.get("building:levels"),
                                                 name=tags.get("name"),
                                                 address=" ".join(filter(None, [
                                                     tags.get("addr:housenumber"),
                                                     tags.get("addr:street")])) or None))
            if not has_parts:
                stats[src] += 1

    # --- roads, paths, rail ---------------------------------------------------
    road_rings = List[rg.Curve]()
    for el in elements:
        tags = el.get("tags", {})
        if el["type"] != "way" or "geometry" not in el:
            continue
        if "highway" in tags:
            if tags.get("area") == "yes":
                continue
            width, kind = road_width(tags)
            if not kind:
                continue
            pts3 = [P(g["lat"], g["lon"]) for g in el["geometry"]]
            pts2 = dedupe([(p.X / unit, p.Y / unit) for p in pts3])
            if len(pts2) < 2:
                continue
            cl = rg.Polyline()
            for x, y in pts2:
                cl.Add(rg.Point3d(x * unit, y * unit, 0))
            info = dict(osm_id="way/%d" % el["id"], highway=tags["highway"],
                        name=tags.get("name"), width_m=round(width, 2))
            if kind == "road":
                doc.Objects.AddCurve(rg.PolylineCurve(cl), attrs("Roads::Centrelines", **info))
                ring = rg.Polyline()
                for x, y in road_outline(pts2, width):
                    ring.Add(rg.Point3d(x * unit, y * unit, 0))
                if ring.Count >= 4:
                    road_rings.Add(rg.PolylineCurve(ring))
                stats["roads"] += 1
            else:
                doc.Objects.AddCurve(rg.PolylineCurve(cl), attrs("Roads::Footpaths", **info))
                stats["paths"] += 1
        elif "railway" in tags:
            pl = rg.Polyline()
            for g in el["geometry"]:
                pl.Add(P(g["lat"], g["lon"]))
            if pl.Count > 1:
                doc.Objects.AddCurve(rg.PolylineCurve(pl), attrs(
                    "Roads::Rail", osm_id="way/%d" % el["id"], railway=tags["railway"]))

    # merge road outlines into clean kerb lines + surface
    if road_rings.Count:
        Rhino.RhinoApp.WriteLine("Context Builder: merging %d road outlines..." % road_rings.Count)
        merged = None
        try:
            merged = rg.Curve.CreateBooleanUnion(road_rings, tol)
        except Exception:
            merged = None
        if merged and len(merged):
            for c in merged:
                doc.Objects.AddCurve(c, attrs("Roads::Carriageway", note="kerb line (approx.)"))
            breps = rg.Brep.CreatePlanarBreps(merged, tol)
            if breps:
                for b in breps:
                    doc.Objects.AddBrep(b, attrs("Roads::Carriageway", note="road surface (approx.)"))
        else:
            Rhino.RhinoApp.WriteLine("  Road union failed - keeping individual outlines.")
            for c in road_rings:
                doc.Objects.AddCurve(c, attrs("Roads::Carriageway", note="road outline (approx.)"))

    # --- trees -------------------------------------------------------------
    for el in elements:
        tags = el.get("tags", {})
        if el["type"] == "node" and tags.get("natural") == "tree":
            p = P(el["lat"], el["lon"])
            r = (parse_length(tags.get("diameter_crown")) or TREE_CROWN_RADIUS_M * 2) / 2.0
            a = attrs("Trees", osm_id="node/%d" % el["id"], species=tags.get("species"),
                      height_m=tags.get("height"))
            doc.Objects.AddPoint(p, a)
            doc.Objects.AddCircle(rg.Circle(p, r * unit), a)
            stats["trees"] += 1

    # --- cadastre ------------------------------------------------------------
    site_pt = P(lat, lon)
    site_lot_label = None
    if cad and cad.get("features"):
        for ft in cad["features"]:
            at = ft.get("attributes", {})
            label_txt = at.get("lotidstring") or at.get("planlabel")
            for ring in (ft.get("geometry") or {}).get("rings", []):
                crv = closed_curve([P(y, x) for x, y in ring])
                if not crv:
                    continue
                is_site = crv.Contains(site_pt, rg.Plane.WorldXY, tol) == rg.PointContainment.Inside
                layer = "Lots::Site lot" if is_site else "Lots::Cadastre"
                doc.Objects.AddCurve(crv, attrs(layer, lot=label_txt,
                                                cadid=at.get("cadid"),
                                                plan=at.get("planlabel")))
                stats["lots"] += 1
                if is_site:
                    site_lot_label = label_txt

    # --- site marker + base point record --------------------------------------
    doc.Objects.AddTextDot(rg.TextDot(address, site_pt), attrs("Site", geocoded_as=label))
    doc.Strings.SetString("ContextBuilder_MGA_Zone", str(MGA_ZONE))
    doc.Strings.SetString("ContextBuilder_BasePoint_E", "%.3f" % base_e)
    doc.Strings.SetString("ContextBuilder_BasePoint_N", "%.3f" % base_n)
    doc.Strings.SetString("ContextBuilder_Site_E", "%.3f" % site_e)
    doc.Strings.SetString("ContextBuilder_Site_N", "%.3f" % site_n)
    doc.Strings.SetString("ContextBuilder_Address", label)

    doc.Views.Redraw()
    msg = [
        "",
        "Context Builder done: %s" % label,
        "  Site MGA56 (GDA2020): E %.2f  N %.2f" % (site_e, site_n),
    ]
    if mode == "Offset":
        msg.append("  Model 0,0 = MGA56 E %.0f  N %.0f  <- use as Revit Survey Point" % (base_e, base_n))
    else:
        msg.append("  Geometry is at true MGA56 coordinates.")
    msg += [
        "  Site lot: %s" % (site_lot_label or "not found"),
        "  Buildings: %d tagged height, %d from levels, %d ESTIMATED, %d 3D parts" % (
            stats["Tagged"], stats["FromLevels"], stats["Estimated"], stats["parts"]),
        "  Roads: %d   Footpaths: %d   Trees: %d   Lots: %d" % (
            stats["roads"], stats["paths"], stats["trees"], stats["lots"]),
        "  Orange buildings = guessed heights. Check them before relying on them.",
    ]
    for line in msg:
        Rhino.RhinoApp.WriteLine(line)
    rs.MessageBox("\n".join(msg[1:]), 0, "Context Builder")


if __name__ == "__main__":
    try:
        run()
    except Exception as ex:
        import Rhino
        Rhino.RhinoApp.WriteLine("Context Builder error: %s" % ex)
        raise
