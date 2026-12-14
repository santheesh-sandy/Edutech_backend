#!/usr/bin/env bash
# InGage EduTech: install or update everything on an Ubuntu AWS server (EC2), from this folder.
#   bash install.sh                                     first install, and every update (safe to run again)
#   ADMIN_EMAIL=you@ingageedutech.com bash install.sh   also make that account an admin
#   CERT_EMAIL=you@ingageedutech.com bash install.sh    HTTPS certificate without questions
#   DOMAIN=example.com bash install.sh                  another domain
# deploy.env (written by npm run package:qa / package:prod) says which environment this is: QA or Production.
# Installs the parts that are in this folder: backend/ (from ingage-edutech-backend.zip) and/or website/ + nginx/
# (from ingage-edutech-frontend.zip). Unzip both into the same folder for a first install.
set -euo pipefail

APP="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# QA and Production can run on the same server side by side: each has its own name, port, web folder and nginx site
[ -f "$APP/deploy.env" ] && . "$APP/deploy.env"
ENV_NAME="${ENV_NAME:-production}"
APP_NAME="${APP_NAME:-ingage}"
PORT="${PORT:-8787}"
DOMAIN="${DOMAIN:-ingageedutech.com}"
WWW="${WWW:-1}"
WEBROOT="${WEBROOT:-/var/www/ingage}"
export APP_NAME PORT
echo "Environment: $ENV_NAME  ($DOMAIN, pm2 app $APP_NAME, port $PORT)"
step() { echo; echo "==> $*"; }
fail() { echo; echo "!! $*"; exit 1; }
HAS_BACKEND=0; [ -f "$APP/backend/package.json" ] && [ -f "$APP/ecosystem.config.cjs" ] && HAS_BACKEND=1
HAS_FRONTEND=0; [ -f "$APP/website/index.html" ] && [ -f "$APP/nginx/ingage.conf.template" ] && HAS_FRONTEND=1
[ "$HAS_BACKEND$HAS_FRONTEND" != "00" ] || fail "Neither backend/ nor website/ is here: unzip ingage-edutech-backend.zip and/or ingage-edutech-frontend.zip into this folder."
echo "Installing:$([ $HAS_BACKEND = 1 ] && echo " backend")$([ $HAS_FRONTEND = 1 ] && echo " website")"

[ "$(id -u)" -ne 0 ] || fail "Run as the normal user (ubuntu), not root:  bash install.sh"
command -v apt-get >/dev/null || fail "This script is for Ubuntu/Debian. On Amazon Linux follow README.md by hand."

step "1/8 System packages (Node.js 20, nginx, pm2, certbot)"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
sudo apt-get install -y nginx certbot python3-certbot-nginx rsync curl
command -v pm2 >/dev/null || sudo npm install -g pm2
echo "node $(node -v), pm2 $(pm2 -v)"
# firewall: only SSH, HTTP and HTTPS from the internet (the backend port stays private behind nginx)
sudo apt-get install -y ufw unattended-upgrades
sudo ufw allow OpenSSH >/dev/null
sudo ufw allow 'Nginx Full' >/dev/null
sudo ufw --force enable >/dev/null && echo "Firewall on: SSH, 80, 443"
# security updates for Ubuntu install themselves
sudo dpkg-reconfigure -f noninteractive unattended-upgrades >/dev/null 2>&1 || true

if [ "$HAS_BACKEND" = 1 ]; then
step "2/8 Backend settings (backend/.env)"
if [ ! -f "$APP/backend/.env" ]; then
  cp "$APP/backend/.env.production" "$APP/backend/.env"
  echo "Created backend/.env from .env.production"
else
  echo "Keeping your existing backend/.env"
fi
# the live site takes real payments: CCAvenue live mode (QA stays in test mode)
if [ "$ENV_NAME" = "production" ] && ! grep -q "^CCAVENUE_ENV=live" "$APP/backend/.env"; then
  cp "$APP/backend/.env" "$APP/backend/.env.bak-ccav"
  if grep -qE "^#?[[:space:]]*CCAVENUE_ENV=" "$APP/backend/.env"; then sed -i -E "s/^#?[[:space:]]*CCAVENUE_ENV=.*/CCAVENUE_ENV=live/" "$APP/backend/.env"; else printf "\nCCAVENUE_ENV=live\n" >> "$APP/backend/.env"; fi
  echo "CCAvenue set to live payments (CCAVENUE_ENV=live; backup: backend/.env.bak-ccav)"
fi
chmod 600 "$APP/backend/.env"

step "3/8 Backend packages"
cd "$APP/backend"
npm ci --omit=dev --no-audit --no-fund

step "4/8 Database check (MongoDB Atlas): indexes, courses, programs${ADMIN_EMAIL:+, admin $ADMIN_EMAIL}"
if ! node scripts/setup-db.js ${ADMIN_EMAIL:+--admin "$ADMIN_EMAIL"}; then
  echo "This server's public IP: $(curl -fsS https://checkip.amazonaws.com || echo unknown)"
  fail "Database setup failed (see above). Usually: add this server's IP in Atlas -> Network Access, then run bash install.sh again."
fi

else
  echo; echo "==> 2-4/8 Backend: skipped (backend/ not here)"
fi

if [ "$HAS_FRONTEND" = 1 ]; then
step "5/8 Website files -> $WEBROOT"
sudo mkdir -p "$WEBROOT"
sudo rsync -a --delete "$APP/website/" "$WEBROOT/"
sudo chmod -R a+rX "$WEBROOT"
else
  echo; echo "==> 5/8 Website: skipped (website/ not here)"
fi

if [ "$HAS_BACKEND" = 1 ]; then
step "6/8 Start the backend with pm2 (restarts on crash and after reboot)"
pm2 startOrReload "$APP/ecosystem.config.cjs" --update-env
pm2 save
sudo env PATH="$PATH" "$(command -v pm2)" startup systemd -u "$USER" --hp "$HOME" >/dev/null
for i in $(seq 1 20); do curl -fsS http://127.0.0.1:$PORT/health >/dev/null 2>&1 && break; sleep 1; done
curl -fsS http://127.0.0.1:$PORT/health >/dev/null || { pm2 logs "$APP_NAME" --lines 30 --nostream; fail "Backend did not start (log above)."; }
echo "Backend is running: $(curl -fsS http://127.0.0.1:$PORT/health)"
else
  echo; echo "==> 6/8 Backend: skipped (backend/ not here)"
  curl -fsS http://127.0.0.1:$PORT/health >/dev/null 2>&1 || echo "Note: no backend answers on port $PORT yet: upload and install ingage-edutech-backend.zip too."
fi

if [ "$HAS_FRONTEND" = 1 ]; then
step "7/8 nginx (website + /api on $DOMAIN)"
sudo cp "$APP/nginx/ingage-common-headers.conf" /etc/nginx/snippets/ingage-common-headers.conf
CONF="/etc/nginx/sites-available/$APP_NAME"
if [ ! -f "$CONF" ] || [ "${FORCE_NGINX:-}" = "1" ]; then
  # fill in the template; certbot later adds HTTPS to this file, so it is only written the first time
  node -e '
    const fs = require("fs"), [tpl, site, lms, domain, root, port, www] = process.argv.slice(1);
    process.stdout.write(fs.readFileSync(tpl, "utf8")
      .replaceAll("__CSP_SITE__", fs.readFileSync(site, "utf8").trim())
      .replaceAll("__CSP_LMS__", fs.readFileSync(lms, "utf8").trim())
      .replaceAll("__SERVER_NAMES__", www === "1" ? domain + " www." + domain : domain)
      .replaceAll("__DOMAIN__", domain).replaceAll("__WEBROOT__", root).replaceAll("__PORT__", port).replaceAll("__APP__", process.env.APP_NAME));
  ' "$APP/nginx/ingage.conf.template" "$APP/nginx/csp-site.txt" "$APP/nginx/csp-lms.txt" "$DOMAIN" "$WEBROOT" "$PORT" "$WWW" | sudo tee "$CONF" >/dev/null
  echo "Wrote $CONF"
else
  echo "Keeping $CONF (FORCE_NGINX=1 rewrites it; then run certbot again)"
  # newer template parts an older config lacks: Admin course video uploads through the server (large files)
  if ! sudo grep -q "api/admin/media" "$CONF"; then
    sudo cp "$CONF" "$CONF.bak-media"
    sudo cat "$CONF" | node -e '
      const fs = require("fs"), [conf, tpl, port] = process.argv.slice(1);
      const t = fs.readFileSync(tpl, "utf8"), a = t.indexOf("  # Admin course video upload"), b = t.indexOf("  location ~ ^/(api|auth/v1|rest/v1|storage/v1)(/|$) {");
      const block = t.slice(a, b).replaceAll("__PORT__", port);
      const c = fs.readFileSync(0, "utf8").split("  location ~ ^/(api|auth/v1|rest/v1|storage/v1)(/|$) {").join(block + "  location ~ ^/(api|auth/v1|rest/v1|storage/v1)(/|$) {");
      process.stdout.write(c);
    ' "$CONF" "$APP/nginx/ingage.conf.template" "$PORT" | sudo tee "$CONF.new" >/dev/null && sudo mv "$CONF.new" "$CONF"
    if sudo nginx -t 2>/dev/null; then echo "Added large Admin uploads to $CONF"; else sudo cp "$CONF.bak-media" "$CONF"; echo "Could not add the Admin upload block to $CONF (kept as it was)"; fi
  fi
fi
sudo ln -sf "$CONF" "/etc/nginx/sites-enabled/$APP_NAME"
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl enable --now nginx
sudo systemctl reload nginx

step "8/8 HTTPS certificate"
CERT_WWW=""; [ "$WWW" = "1" ] && CERT_WWW="-d www.$DOMAIN"
if sudo test -d "/etc/letsencrypt/live/$DOMAIN"; then
  echo "Certificate already installed (renews automatically)."
else
  MYIP="$(curl -fsS https://checkip.amazonaws.com || true)"
  DNSIP="$(getent ahostsv4 "$DOMAIN" | awk 'NR==1{print $1}')"
  if [ -n "$MYIP" ] && [ "$MYIP" = "$DNSIP" ]; then
    if [ -n "${CERT_EMAIL:-}" ]; then
      sudo certbot --nginx -d "$DOMAIN" $CERT_WWW --redirect --non-interactive --agree-tos -m "$CERT_EMAIL"
    else
      sudo certbot --nginx -d "$DOMAIN" $CERT_WWW --redirect
    fi
  else
    echo "Skipped: $DOMAIN points to ${DNSIP:-nothing}, this server is ${MYIP:-unknown}."
    echo "In your domain DNS set the A record for $DOMAIN$([ "$WWW" = "1" ] && echo " and www") to $MYIP, wait for it to update, then run bash install.sh again."
  fi
fi

else
  echo; echo "==> 7-8/8 nginx + HTTPS: skipped (nginx/ not here; they come with the frontend zip)"
fi

echo
echo "Done."
echo "  Site:    http://$DOMAIN  (https once the certificate is installed)"
echo "  Health:  http://$DOMAIN/health"
echo "  Logs:    pm2 logs $APP_NAME        Restart after editing backend/.env:  pm2 restart $APP_NAME"
