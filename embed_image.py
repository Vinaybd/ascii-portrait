"""Optional helper: embed assets/MYPIC.jpeg into js/portrait-data.js.

Browsers block reading pixels from a local file when a page is opened by double-clicking
index.html (file://). The page tries assets/MYPIC.jpeg first and falls back to this embedded
copy, so it works either way. If you serve the folder with `python serve.py`, this file is
not needed, but it does no harm.

Run again whenever you replace assets/MYPIC.jpeg:
    python embed_image.py
"""
import base64
from pathlib import Path

root = Path(__file__).parent
raw = (root / "assets" / "MYPIC.jpeg").read_bytes()
uri = "data:image/jpeg;base64," + base64.b64encode(raw).decode("ascii")
(root / "js" / "portrait-data.js").write_text('window.PORTRAIT_DATA_URI="' + uri + '";\n', encoding="utf-8")
print("Wrote js/portrait-data.js (%d KB)" % (len(uri) // 1024))
