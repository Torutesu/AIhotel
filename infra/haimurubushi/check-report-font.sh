#!/bin/sh
# Run as the API service user against the staged backend before switching releases.
set -eu
cd "${1:-/opt/revest/backend}"
font=assets/fonts/NotoSansJP-Regular.ttf
test -s "$font" && test -r "$font" || { echo "Missing or unreadable: $font" >&2; exit 1; }
node --input-type=module <<'JS'
import PDFDocument from 'pdfkit'
import { once } from 'node:events'
const doc = new PDFDocument()
const done = once(doc, 'end')
doc.resume()
doc.font('assets/fonts/NotoSansJP-Regular.ttf').text('月次レポート 稼働率')
doc.end()
await done
JS
