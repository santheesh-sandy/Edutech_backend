#!/usr/bin/env bash
# Updates the website's nginx settings on the server (safe to run again):
#   1. every page tells browsers to always use HTTPS (Strict-Transport-Security)
#   2. an address that does not exist answers 404 (still with the site's own "Page Not Found" page), not 200
# Usage:  sudo bash deploy/nginx-update.sh [domain or config file]      (default: ingageedutech.com)
# The old settings are kept next to the new ones; if nginx refuses the new ones they are put back by themselves.
set -euo pipefail
WHAT="${1:-ingageedutech.com}"
NGINX_DIR="${NGINX_DIR:-/etc/nginx}"
MAP="$NGINX_DIR/conf.d/ingage-pages.conf"
HSTS='add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;'

if [ -f "$WHAT" ]; then CONF="$WHAT"; else
  CONF="$(grep -lE "^[[:space:]]*server_name[^#;]*[[:space:]]${WHAT//./\\.}([[:space:];]|$)" "$NGINX_DIR"/sites-enabled/* "$NGINX_DIR"/conf.d/*.conf 2>/dev/null | head -n 1 || true)"
fi
[ -n "$CONF" ] || { echo "No nginx config found for $WHAT. Run: sudo bash $0 /path/to/the/config"; exit 1; }
CONF="$(readlink -f "$CONF")"
echo "Config: $CONF"

STAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_DIR="${BACKUP_DIR:-$NGINX_DIR/ingage-backups}"   # not in sites-enabled: nginx would load a copy there
mkdir -p "$BACKUP_DIR"; BACKUP="$BACKUP_DIR/$(basename "$CONF").$STAMP"
cp -p "$CONF" "$BACKUP"
MAP_OLD=""; if [ -f "$MAP" ]; then MAP_OLD="$BACKUP_DIR/ingage-pages.conf.$STAMP"; cp -p "$MAP" "$MAP_OLD"; fi
undo() { cp -p "$BACKUP" "$CONF"; if [ -n "$MAP_OLD" ]; then cp -p "$MAP_OLD" "$MAP"; else rm -f "$MAP"; fi; }

# the website's pages (ROUTE_KEYS in the frontend's src/App.jsx); every other address is a 404
cat > "$MAP" <<'PAGES'
# Written by ingage-backend/deploy/nginx-update.sh
map $uri $ingage_page {
  default /__not_found;
  "~*^/(login|center-of-excellence|careers|internships?|hackathons?|webinars?|workshop|mirp|manufacturing-industry-readiness-program|courses?|google-courses|(student|faculty)-ambassador|college-registration|fee-payment|set-password|admin|about(-us)?|contact(-us)?|apply|privacy(-policy)?|terms(-conditions|-and-conditions)?|(cancellation-and-refund|refund|cancellation|shipping-and-delivery|shipping|delivery)-policy|refunds|payment-(success|failed))/?$" /index.html;
  "~*^/courses/." /index.html;
}
PAGES

awk -v hsts="$HSTS" '
  { line[NR] = $0 }
  END {
    # does the file set HTTPS-only already?
    for (i = 1; i <= NR; i++) if (line[i] ~ /Strict-Transport-Security/) has = 1
    # pass 1: the page fallback lines; in front of which line their server block gets the 404 location
    depth = 0
    for (i = 1; i <= NR; i++) {
      l = line[i]; sub(/(^|[[:space:]])#.*/, "", l)
      if (l ~ /^[[:space:]]*try_files[[:space:]]+\$uri([[:space:]]+\$uri\/)?[[:space:]]+\/index\.html[[:space:]]*;/) {
        page[i] = 1
        if (!(server in done)) { done[server] = 1; before[(depth > sdepth) ? open[sdepth + 1] : i] = 1 }
      }
      if (l ~ /^[[:space:]]*server[[:space:]]*(\{|$)/) { server = i; sdepth = depth + 1 }
      o = gsub(/\{/, "{", l); c = gsub(/\}/, "}", l)
      if (o > c) { depth += o - c; open[depth] = i } else depth -= c - o
    }
    for (i = 1; i <= NR; i++) {
      l = line[i]
      if (i in before) {
        pad = l; sub(/[^[:space:]].*/, "", pad)
        print pad "# an address that does not exist: 404, with the site page that says so"
        print pad "location = /__not_found { internal; error_page 404 /index.html; return 404; }"
      }
      if (i in page) sub(/\/index\.html[[:space:]]*;/, "$ingage_page;", l)
      print l
      # next to each X-Content-Type-Options header (nginx uses only the headers of the innermost block)
      if (!has && l ~ /^[[:space:]]*add_header[[:space:]]+X-Content-Type-Options/) { pad = l; sub(/add_header.*/, "", pad); print pad hsts }
    }
  }' "$BACKUP" > "$CONF.new"
cat "$CONF.new" > "$CONF"; rm -f "$CONF.new"

if ! nginx -t; then undo; echo "nginx refused the new settings: the old ones are back, nothing changed."; exit 1; fi
if [ -z "${NO_RELOAD:-}" ]; then
  systemctl reload nginx; sleep 2
  # the pages must still open; if not, the old settings come back
  DOMAIN="$WHAT"; [ -f "$WHAT" ] && DOMAIN="$(sed -nE 's/^[[:space:]]*server_name[[:space:]]+([^[:space:];]+).*/\1/p' "$CONF" | head -n 1)"
  code() { curl -s -o /dev/null -m 15 -w '%{http_code}' --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN$1" || true; }
  for p in / /courses /about-us /mirp /courses/generative-ai /google-certified-career-programs/ /lms/index.html /robots.txt; do
    c="$(code "$p")"; echo "  $p $c"
    if [ "$c" != 200 ]; then undo; nginx -t && systemctl reload nginx; echo "$p does not open: the old settings are back, nothing changed."; exit 1; fi
  done
  echo "  /this-page-does-not-exist $(code /this-page-does-not-exist) (should be 404)"
fi
echo "Done. Old settings: $BACKUP"
diff "$BACKUP" "$CONF" || true
if ! grep -q 'ingage_page' "$CONF"; then echo "Note: no 'try_files … /index.html;' line found, so the 404 part was not added."; fi
if ! grep -rqs 'Strict-Transport-Security' "$CONF" "$NGINX_DIR/snippets"; then echo "Note: no X-Content-Type-Options header found in this file, so HTTPS-only was not added."; fi
