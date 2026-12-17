# AVYAHA VENTURES Hospitality CRM

Venue and homestay bookings, payments, expenses and reports. React frontend, Express API, MongoDB.
Runs on Vercel and can be added to a phone's home screen.

## Put it online

1. **MongoDB Atlas** (mongodb.com/atlas)
   - Create a cluster in **Mumbai (ap-south-1)**, close to the Vercel region set in `vercel.json`.
   - *Database Access*: add a user with "Read and write to any database".
   - *Network Access*: allow `0.0.0.0/0`. Vercel has no fixed IP address, so the long random
     database password is what protects the data.
   - Copy the connection string from *Connect > Drivers*.
2. **Vercel**: import this repository. The settings come from `vercel.json`.
3. Add the environment variables from `.env.example` in Vercel, then deploy.
4. Open `/api/health`. It should say `"database":"connected"`.
5. Sign in with `INITIAL_ADMIN_EMAIL` and `INITIAL_ADMIN_PASSWORD`. You will be asked for a new password.
   Then remove `INITIAL_ADMIN_PASSWORD` from Vercel.

On a phone, open the site and choose **Add to Home Screen**.

## Backups

Check what your Atlas plan includes: the free tier has no automatic backups. At any time you can run:

```bash
npm run backup                            # writes backups/<name>.jsonl.gz
MONGODB_DB=novus_restored npm run restore -- backups/<name>.jsonl.gz
```

Backups include uploaded documents and customer details. Keep them private.

## Run it on a computer

Needs Node 24.

```bash
npm install
npm run dev        # http://localhost:5173, with a temporary database unless .env sets MONGODB_URI
npm test           # full API tests against a real MongoDB
npm run typecheck
```

The first `npm run dev` or `npm test` downloads MongoDB (about 85 MB).

## Good to know

- **Files**: images, PDF and Word files up to 4 MB, stored in MongoDB and visible only after signing in.
  Large photos are made smaller on the phone before uploading.
- **No-shows**: by default a no-show owes only what was already paid. Change it in *Settings > No-Show Charges*.
- **GST**: off by default. Prices are GST-inclusive, and each booking keeps the rate it was created with.
- **Prices**: roles without *Set Prices & Discounts* always use the calculated price.
- **Wrong payment**: use *Void* on the payment. It stops counting but stays in the records.
