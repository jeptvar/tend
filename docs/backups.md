# Back up and restore

There are two kinds, and you want both.

| | Download a backup | Copies kept on the server |
|---|---|---|
| Has | Everything: pages, posts, settings, accounts, photos and files | Pages, posts, settings and accounts. Photos and files stay where they are. |
| Where it is | Wherever you keep it | On the same disk as the site |
| Made | When you download it | Every day at 3 in the morning, before every update and restore, and when you choose **Save a copy now** |
| Good for | Losing the server, moving, starting again | Yesterday's mistake, an update that went wrong |

A host's own snapshot of a volume is good to have as well. It isn't a backup you hold.

## Download a backup

**Settings**, then **Backups**, then **Download backup**. Only the Owner can.

**Keep it private.** It holds everyone's sign-in details, so anyone who has it can make a copy of your site. That's why it asks for your password first when you haven't typed it on this device for 10 minutes, and so does downloading one of the copies below.

Overview reminds the Owner when it's been a month, and [Site Health](site-health.md) says so to every Admin. From the command line: `tendcms backup`, which can run beside the site.

Themes of your own aren't in it, because they're part of where your site runs: keep them in a repository or a folder of their own.

## Copies on the server

Tend keeps the last 7 daily copies, one from each of the 4 weeks before those, 3 from before updates, 3 from before restores and 5 of those you saved. Together they never take more than a fifth of the disk, so on a small one there are fewer. The Owner can download any of them.

They're files in the data folder: `backups/daily-20271121T030000.000Z.db.gz`, for example.

A photo you delete forever stays on the disk for up to six weeks while a copy still shows it, or less if space runs low.

## Put a backup back

- **Into a new Tend:** choose **Start from a backup** when you set it up. This is also how you [move](move-your-site.md).
- **Over a site that's here:** **Settings**, then **Backups**. Choose a backup file under **Put the site back as it was**, or **Restore** beside one of the copies. Only the Owner can, with their password. Or [from the command line](#restore-from-the-command-line).

Everything is checked before anything changes: each file against what the backup says it should be, and the whole database. What was there before is saved first, as the copy called **Before a restore**. Restoring that copy undoes it.

From Settings, the site stays at the address it has now, and everyone is signed out. Each person signs in again with the email and password they had when the backup was made. If you can't, see [Locked out](locked-out.md).

## Restore from the command line

1. Stop Tend.
2. In your site's folder:

   ```
   npx tendcms restore rise-bakery-backup-PRIVATE-2027-11-21.zip
   ```

   It takes a backup, or a copy: `npx tendcms restore data/backups/daily-20271121T030000.000Z.db.gz`.
3. Start Tend.

With Docker, put the file in the volume first, then:

```
docker compose stop tend
docker compose run --rm --volume "$PWD:/from" tend tendcms restore /from/rise-bakery-backup-PRIVATE-2027-11-21.zip
docker compose start tend
```

It says where the site that was there before is saved, so you can go back to it the same way. A copy from before a restore may have its key file beside it, with the same name and `.secret.key`.

## Restore a copy by hand

For when `tendcms restore` isn't an option: you're going back to the version of Tend you had before an update.

1. Stop Tend.
2. In the data folder, move `tend.db`, `tend.db-wal` and `tend.db-shm` somewhere else. Some of them may not be there.
3. Unpack the copy as `tend.db`. The message named it, such as `backups/pre-0.2.0-from-0.1.3-20271121T030000.000Z.db.gz`:

   ```
   gunzip --stdout backups/pre-0.2.0-from-0.1.3-20271121T030000.000Z.db.gz > tend.db
   ```

   On Windows, 7-Zip unpacks it.
4. Start the version of Tend the copy is from: its name says which, after `from`.

## Your content, as a file

**Settings**, then **Backups**, then **Download your content**. Any Admin can. It's one zip file with your posts and pages, photos and files, tags, menus, redirects and settings, in files other programs can read: each post and page is a JSON file of its own, and each photo or file is as it was added. It has everyone's names and email addresses in it, but no passwords, and nothing anyone could sign in with. Who can see your site, its address and its visitor stats service stay out, because they belong to where the site runs.

It isn't a backup: a site can't start from it, and nobody's account is in it. It asks for your password first, as a backup does, when you haven't typed it on this device for 10 minutes, since it has everyone's emails and your drafts. From the command line: `tendcms export --zip`, which can run beside the site.

### Bring in content

Under **Bring in content**, choose a file Download your content made, from this site or another, then **Look at what's in it**. Every part of it is checked first, each photo as an upload is, and Tend says what bringing it in would add. Nothing changes until **Bring it in**.

- **It only adds.** A post, page, photo or file this site has already stays as it is, because it's the same one, from a file made from this site or from a copy of it. Bringing in the same file twice adds nothing the second time, and a file of this site's own brings back only what was deleted since.
- What was on the other site goes on this one, at the same address. If something here has that address already, or it was the other site's homepage and this site has its own, it comes in as a draft.
- A tag with the same address as one here is that tag.
- Settings come in only where this site has never changed them: business details, Search & social, Design, the site menu and Add code to every page.
- People don't come in. A post is still by whoever wrote it if they have an account here with the same email. Otherwise it has no author.

**Undo**, on the message that follows, takes back out what came in, except anything that's been changed since. What came in can also go to the Trash, like anything else.

From the command line, with Tend stopped: `npx tendcms import rise-bakery-content-2027-11-21.zip`. With `--dry-run` it says what would come in and changes nothing, and that can run while Tend does.

## How to know a backup is good

Restore it somewhere else, once. On your computer: `npm create tend@latest try-it`, choose **Start from a backup**, and look around. Then delete the folder.
