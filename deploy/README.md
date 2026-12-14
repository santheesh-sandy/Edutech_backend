# InGage EduTech: complete package for the AWS server

Everything runs on one AWS server under one address, **https://ingageedutech.com**:

- the website,
- the learning portal (`/lms/`),
- the backend API (`/api`, `/auth/v1`, `/rest/v1`, `/storage/v1`, `/health`).

The database stays in MongoDB Atlas.

```
ingage-edutech/
├── README.md              ← this file
├── install.sh             ← installs / updates everything (run it on the server)
├── ecosystem.config.cjs   ← pm2: keeps the backend running (name "ingage")
├── backend/               ← Node.js + Express API
│   ├── .env.production    ← settings WITH PASSWORDS (copied to backend/.env on first install)
│   ├── src/               ← code: routes → controllers → services → models
│   │   └── models/           ← database schema, one file per collection (see backend/STRUCTURE.md)
│   ├── data/              ← 25 courses + 5 programs loaded into MongoDB
│   ├── scripts/           ← setup-db, seed, make-admin, postman
│   ├── postman/           ← API tests for Postman
│   ├── API.md · API-KEYS.md · MONGODB-SETUP.md · InGage-API-Reference.xlsx
├── website/               ← built website + learning portal (lms/), goes to /var/www/ingage
└── nginx/                 ← web server config + security headers
```

**This package contains your database password and AI key** (`backend/.env.production`). Don't share it, email it or put it on GitHub.

## Before you start (AWS console and DNS)

1. **Elastic IP:** in EC2, go to **Elastic IPs → Allocate**, then **Associate** it with your instance.
2. **Security group, inbound rules:**
   - allow **22** (SSH, your IP only), **80** and **443** (anywhere);
   - do not open 8787.
3. **MongoDB Atlas → Network Access:** add the Elastic IP.
4. **Domain DNS** (where ingageedutech.com is registered):
   - set the `A` records for **@** and **www** to the Elastic IP;
   - the domain then opens this AWS server;
   - you can do this last, since step 8 of the installer waits for it.

## Upload with FileZilla

1. **Connect:** FileZilla → **File → Site Manager → New site**:
   - Protocol **SFTP**
   - Host = Elastic IP
   - Logon type **Key file**
   - User **ubuntu**
   - Key file = your `.pem`
2. **Upload:** put both zips in `/home/ubuntu/`:
   - `ingage-edutech-frontend.zip`: website + learning portal + nginx settings (no passwords)
   - `ingage-edutech-backend.zip`: the Node.js backend + its settings (**contains passwords**: never share it)

   Both unzip into the same `ingage-edutech` folder.

## Install (SSH into the server once)

```bash
ssh -i your-key.pem ubuntu@YOUR_ELASTIC_IP
sudo apt-get update && sudo apt-get install -y unzip
cd ~ && unzip -o ingage-edutech-frontend.zip && unzip -o ingage-edutech-backend.zip
cd ingage-edutech
ADMIN_EMAIL=you@ingageedutech.com CERT_EMAIL=you@ingageedutech.com bash install.sh
```

The installer:
1. installs Node.js 20, nginx, pm2 and certbot;
2. checks the database;
3. copies the website;
4. starts the backend;
5. sets up nginx;
6. adds the free HTTPS certificate, once DNS points to the server.

It is safe to run again.

`ADMIN_EMAIL` makes that account an admin. Sign up on the site with that email first, or put `ADMIN_PASSWORD=YourPassw0rd ` in front of the command to create it during install.

## Check
- Health check: `https://ingageedutech.com/health` → `{"ok":true}`.
- On the website:
  - send the contact form;
  - sign up and log in on `/courses`;
  - open a course video;
  - make a payment (once CCAvenue keys are set).

## Update later
1. On your PC: in **ingage-frontend** run `npm run package:prod` → `release/ingage-edutech-frontend.zip`; in **ingage-backend** run `npm run package:prod` → `release/ingage-edutech-backend.zip` (QA: `npm run package:qa` in each → `ingage-edutech-qa-…zip`, folder `ingage-edutech-qa`).
2. Upload the one that changed (website / portal changes → frontend; server changes → backend), or both, with FileZilla.
3. On the server, unzip what you uploaded and run the installer; it updates only the parts in the folder:
```bash
cd ~ && unzip -o ingage-edutech-frontend.zip && cd ingage-edutech && bash install.sh   # website only
cd ~ && unzip -o ingage-edutech-backend.zip && cd ingage-edutech && bash install.sh    # backend only
```
The installer also refreshes the part you did not upload, from the copy already on the server (harmless). Never delete `~/ingage-edutech/backend`: the running backend and its `.env` live there.
Your server's `backend/.env` is kept, and so is the HTTPS setup.

## Change settings (keys)
```bash
nano ~/ingage-edutech/backend/.env
pm2 restart ingage
```

Still empty, fill in when you have them:

| Setting | What for |
|---|---|
| `CCAVENUE_MERCHANT_ID`, `CCAVENUE_ACCESS_CODE`, `CCAVENUE_WORKING_KEY` | Online payments. In CCAvenue, register the redirect/cancel URL `https://ingageedutech.com/api/payments/ccavenue/response`. Set `CCAVENUE_ENV=live` after a test payment. |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_S3_BUCKET` | Course videos. Create an IAM user with read-only access to the bucket. Then S3 → **Block all public access**. |
| `SMTP_URL`, `FORM_NOTIFY_EMAIL` | Password-reset emails and alerts for new website enquiries |

## Useful commands
| Command | Does |
|---|---|
| `pm2 status` / `pm2 logs ingage` | Is the backend running / its log |
| `pm2 restart ingage` | Restart after changing `.env` |
| `cd ~/ingage-edutech/backend && npm run setup` | Check settings + database, add missing courses and website content (**needed once after updating to the version with website content in MongoDB**) |
| `cd ~/ingage-edutech/backend && npm run make-admin -- someone@x.com mentor` | Give someone Admin (or mentor) access |
| `sudo nginx -t && sudo systemctl reload nginx` | Reload the web server |
| `sudo certbot renew --dry-run` | Check HTTPS auto-renewal |
