# Render

Render runs Tend for you too, with no commands to type. It takes about 20 minutes, with signing up.

**It needs a paid instance with a disk:** about $8.25 a month, $7 for the instance and $1.25 for a disk of 5 GB, and a card. Render's free instance can't have a disk, so it would lose your site. [What it costs](costs.md) says more.

Render can also point a bare domain, like `rise-bakery.com` without `www`, at your site, at any domain company. On Railway, only some companies can.

## Start

1. Open [Deploy to Render](https://render.com/deploy?repo=https://github.com/tendcms/tend). Sign up, and add a card.
2. It asks for one thing, `TEND_SETUP_CODE`: a **setup password**. Make one up of 8 characters or more, and write it down. You'll type it once.
3. Look over what it will make, and create it. Wait 2 to 3 minutes, until the deploy has finished.
4. Open the address Render gives you. It ends with `onrender.com`.
5. Type the setup password. Then **Start a new site**, or **Start from a backup**.
6. Overview asks whether the address is the site's. Choose **Use this address**, or [connect your domain](connect-your-domain.md) first.
7. In Render, open the Blueprint, then its **Settings**, and set **Auto Sync** to **No**. Your service then changes only when you change it, and never when Tend's file it was made from does.

It's made in Render's Oregon region, in the United States. It can't be moved later.

## Update

Open the **tend** service, then **Manual Deploy**, then **Deploy latest reference**. Render gets the newest version. Your site is away for a moment while it starts. Tend saves a copy of your data first.

**To go back:** open the service's **Settings**, and under **Image** put the version you had, such as `ghcr.io/tendcms/tend:0.1.3`. Save, and Render starts it. Render's **Rollback** doesn't go back here: it gets the newest version again. If the update changed the database, put back the copy from before it first: [Restore a copy by hand](backups.md#restore-a-copy-by-hand). Once a newer version has what you need, set the image back to `ghcr.io/tendcms/tend:0`.

## What's where

- Your site is on the service's **disk**, mounted at `/data`.
- The disk holds 5 GB. It can be made bigger on the service's **Disk** page, never smaller. Overview says how full it is.
- Render keeps a snapshot of the disk from each of the last 7 days. [Download a backup](backups.md#download-a-backup) all the same.

## If something's wrong

- **"The data folder isn't on a volume":** the service has no disk. If your site is set up, download a backup first. Then on the service's **Disk** page, add a disk mounted at `/data`.
- **"Can't write to its data folder":** the disk belongs to another user than the one Tend runs as. [Tell us](https://github.com/tendcms/tend/issues), with what the logs say.
- **You forgot the setup password:** it's `TEND_SETUP_CODE`, on the service's **Environment** page. It's only used until the site is set up.
- Everything Tend prints is on the service's **Logs** page.
