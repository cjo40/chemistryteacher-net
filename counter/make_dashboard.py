#!/usr/bin/env python3
"""Turns counter/dashboard.html into lib/dashboard_html.js (the private stats page is served by a Function,
so it is not a public file). Run this after editing dashboard.html, then commit both files."""
import json
from pathlib import Path
here = Path(__file__).resolve().parent
html = (here / "dashboard.html").read_text(encoding="utf-8")
html = html.replace("/*GEO_TABLES*/", (here / "geo_tables.js").read_text(encoding="utf-8"))
out = here.parent / "lib" / "dashboard_html.js"
out.write_text("// Made by counter/make_dashboard.py from counter/dashboard.html. Edit that file, not this one.\n"
               "export const DASHBOARD_HTML = " + json.dumps(html, ensure_ascii=False) + ";\n", encoding="utf-8")
print("wrote", out, len(html), "chars")
