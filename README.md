# Context Builder

Type an address in Sydney/NSW and get site context as a Rhino `.3dm` in **MGA zone 56 (GDA2020)**:
building massing (OpenStreetMap), roads, footpaths, trees and NSW cadastre lot boundaries.

- **Offset mode** (default): geometry near 0,0; the true MGA56 base point is stored in the file
  (Document User Text `ContextBuilder_BasePoint_E/N`) and shown in the app. In Revit, set the
  Survey Point to that Easting/Northing and link the .3dm (or export DWG from Rhino).
- **True MGA56**: geometry at real coordinates.
- Building colours: grey = height from data, light grey = from storey count, orange = estimated.

Runs entirely in the browser. Data © OpenStreetMap contributors (ODbL); NSW Cadastre © NSW Spatial Services (CC BY 4.0).

`Context_Builder_v1.py` is the same tool as a Rhino 8 script.
