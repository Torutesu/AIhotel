"""Render against the operator-reviewed live config. Never rewrite IP directives."""
from pathlib import Path
import sys

src = Path(sys.argv[1]).read_text()
web = "    location / {\n"
if src.count(web) != 1 or "server_name haimurubushi.revenewstream.com;" not in src or "error_page 403" in src:
    raise SystemExit("Unexpected Web configuration")
snippet = Path(__file__).with_name("web-denied.conf").read_text()
prefix = """map $uri $revest_denied {
    default @web_denied;
    ~^/api/ @api_denied;
}
"""
out = prefix + src.replace(web, snippet + web + "      error_page 403 = $revest_denied;\n")
assert [l for l in src.splitlines() if l.strip().startswith(('allow ', 'deny '))] == [
    l for l in out.splitlines() if l.strip().startswith(('allow ', 'deny '))]
Path(sys.argv[2]).write_text(out)
