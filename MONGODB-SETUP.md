# Set up a new MongoDB Atlas database for InGage

Follow these steps once. They take about 15 minutes.

## Step 1 – Create the cluster (skip if you already have one)

1. Go to https://cloud.mongodb.com and sign in.
2. **Create** → choose a plan:
   - **M0 Free** is fine for testing. It has no automatic backups.
   - **M10 or higher** for the live site. It includes backups.
3. Provider: **AWS**, region: **Mumbai (ap-south-1)**. It's closest to your users and to the S3 videos.
4. Name it, for example `Cluster0`, then click **Create Deployment**.

## Step 2 – Create the database user

1. Left menu → **Security → Database Access** → **Add New Database User**.
2. Authentication method: **Password**.
3. User name: for example `ingage_app`.
4. Password: click **Autogenerate Secure Password** and **copy it somewhere safe**.
   - Letters and numbers only is easiest. If the password has `@ : / ? # %`, they must be encoded in the
     connection string (`@` becomes `%40`, `#` becomes `%23`, `:` becomes `%3A`, `/` becomes `%2F`).
5. Database user privileges: **Read and write to any database**.
6. Click **Add User**.

## Step 3 – Allow your computer and server to connect

1. Left menu → **Security → Network Access** → **Add IP Address**.
2. Click **Add Current IP Address** (this computer) → **Confirm**.
3. Once the backend is hosted, add that server's IP the same way.
4. Wait 1–2 minutes until the status shows **Active**.

> Home internet IPs often change. If setup later says "IP that isn't whitelisted", add the new IP again.
> "Allow access from anywhere" (0.0.0.0/0) also works, but only use it with a strong password.

## Step 4 – Copy the connection string

1. Left menu → **Database → Clusters** → **Connect** → **Drivers**.
2. Driver: **Node.js**. Copy the string. It looks like:
   `mongodb+srv://ingage_app:<db_password>@cluster0.xxxxx.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0`
3. Replace `<db_password>` with the password from Step 2. Remove the `<` `>` too.

## Step 5 – Put it in the backend settings

1. Open `Edutech\Edutech\backend\.env` in a text editor.
   If it doesn't exist, copy `.env.example` to `.env` first.
2. Set these two lines:
   ```
   MONGODB_URI=mongodb+srv://ingage_app:YOUR_PASSWORD@cluster0.xxxxx.mongodb.net/?retryWrites=true&w=majority&appName=Cluster0
   MONGODB_DB=ingage
   ```
3. Save. Never commit this file or share it; it is already ignored by git.

## Step 6 – Install and load the data

Open PowerShell:

```powershell
cd "C:\Users\Ingage\Desktop\ingage-worktrack\New folder\Edutech\Edutech\backend"
npm install
npm run setup
```

You should see:

- `✔ Connected. Indexes created for 14 collections.`
- `✔ Courses: 25 added`
- A list of collections: `courses 25`, `studentRecords 5`, and so on.

If you see a ✖ instead:

| Message | Fix |
|---|---|
| IP that isn't whitelisted / Could not connect to any servers | Step 3: add your IP, wait 2 minutes, run again |
| Authentication failed / bad auth | Wrong user or password in `MONGODB_URI`; check Step 2 and Step 4 (encode special characters) |
| querySrv ECONNREFUSED / ENOTFOUND | Check the cluster address; or add `DNS_SERVERS=1.1.1.1,8.8.8.8` to `.env` |

## Step 7 – Make your admin account

Choose one:

- **A.** Sign up on the site with your email, then run:
  ```powershell
  npm run setup -- --admin you@ingageedutech.com
  ```
- **B.** Create the account directly. Put your own password in place of `YourPassw0rd`: at least 8 characters, with a letter and a number.
  ```powershell
  $env:ADMIN_PASSWORD = "YourPassw0rd"; npm run setup -- --admin you@ingageedutech.com; Remove-Item Env:ADMIN_PASSWORD
  ```

You should see `✔ you@ingageedutech.com is an admin.`

## Step 8 – Start and check

```powershell
npm start
```

- Open http://localhost:8787/health. It should show `{ "ok": true ... }`.
- In Atlas → **Database → Browse Collections** → database **ingage**, you can see the courses, users and so on.
- Optional: install **MongoDB Compass** and connect with the same connection string to browse and edit the data.

## Step 9 – Before going live

1. Host the backend, for example at `https://api.ingageedutech.com`, and add that server's IP in Step 3.
2. Copy the same `.env` settings to the server, with `NODE_ENV=production`.
3. Fill in the other keys in `.env`: CCAvenue, AWS S3, SMTP and FORM_NOTIFY_EMAIL (see `API-KEYS.md`).
4. Turn on backups: either an M10+ cluster, or a scheduled `mongodump` to safe storage.

## Useful commands later

| Command | What it does |
|---|---|
| `npm run setup` | Check settings, connect, add missing courses/programs, show counts (safe to repeat) |
| `npm run seed -- --force` | Replace all courses with `data/courses.json` (Admin edits to courses are lost) |
| `npm run make-admin -- email mentor` | Make someone a mentor (or `admin`, `coordinator`, `industry`) |
| `npm start` | Run the backend |
