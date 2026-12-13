# Context Builder

Type an address in Sydney/NSW and get site context as a Rhino `.3dm` in **MGA zone 56 (GDA2020)**:
building massing (OpenStreetMap, gaps filled with NSW large-building outlines), terrain in AHD (NSW 5 m DEM),
roads, footpaths, rail (at grade, bridges, and tunnels as tubes below the ground), trees and NSW cadastre lot boundaries.
The map can switch to NSW or Esri aerial imagery, with links to Google Maps, Street View, Google Earth and the NSW Planning Portal for checking.

- **Offset mode** (default): geometry near 0,0; the true MGA56 base point is stored in the file
  (Document User Text `ContextBuilder_BasePoint_E/N`) and shown in the app. In Revit, set the
  Survey Point to that Easting/Northing and link the .3dm (or export DWG from Rhino).
- **True MGA56**: geometry at real coordinates.
- Building colours: grey = height from data, light grey = from storey count, orange = estimated.

Runs entirely in the browser. Data © OpenStreetMap contributors (ODbL); NSW Cadastre © NSW Spatial Services (CC BY 4.0).

**LiDAR (optional, most detail):** drop the classified point cloud tile(s) (.laz) from ELVIS (elevation.fsdf.org.au) onto the app. It aligns the points to the footprints, measures every building's real height and builds its roof surface from the points (exported as meshes on the "LiDAR measured" layer). Everything runs in your browser.

`Context_Builder_v1.py` is the earlier v1 as a Rhino 8 script (no terrain or tunnels yet).

`samples/LordSt_600m.laz`: 600 m crop of NSW Spatial Services LiDAR (Sydney202005-LID1-C3-AHD_3306246, GDA2020 / MGA56, AHD), © State of NSW (Spatial Services), CC BY 4.0. Used for testing.
