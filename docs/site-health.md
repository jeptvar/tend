# Site Health

In the admin, **Settings**, then **Site Health**, says how your site and the server it's on are doing, and what to do about anything that isn't right. Only Admins see it. When something has to be fixed, Overview says so too.

Each thing it says starts with one of three:

- **Fine.** There's nothing to do.
- **Worth a look.** Nothing is wrong yet, but it could be soon, or something is safer done.
- **To fix.** Something is wrong, or your site could be lost or got into. These come first.

**Check again** looks again, after you've put something right, for example.

## What it looks at

- **Signing in:** whether `TEND_RECOVERY` is set, which lets anyone who can read what Tend prints into the Owner's account. See [Locked out](locked-out.md).
- **Where your site is kept:** on a server, whether its data is on a volume, so it's kept when Tend's container is replaced, at an update for example. On your computer, the folder it's in.
- **Pictures:** whether the part of Tend that prepares pictures loaded. See [pictures_unavailable](errors/pictures_unavailable.md).
- **Space on this server:** how much is free. It's worth a look once 80% is used, and to fix at 90%, because when it runs out, changes can't be saved.
- **Backups:** when Tend last saved a copy of your site's data, which it does each day, and when someone last downloaded a backup. A copy on the server goes with the server, so download a backup each month and keep it somewhere else. See [Back up and restore](backups.md).
- **Theme:** a theme that isn't there any more, or has a mistake in it.
- **Site address:** the address that links to your pages, your sitemap and previews on social media use, and whether it starts with https, so that passwords can't be read on their way. If you opened the admin at another address, such as your own domain once it's connected, it says so, and **Use** makes that one your site's address.
- **Version:** which Tend this is, whether there's an update, and until when the Node.js it runs on gets security fixes. An update with security fixes is something to fix. **How to update** has the steps for where your site runs. See [Update Tend](updates.md).

## Asking about a problem

**Copy this**, at the bottom, copies what Tend says about itself: its version, where it runs, and what Site Health found. Send it with your question. It doesn't name your site or anyone in it, and your home folder is written as `~`.

`tendcms doctor` says much the same at the [command line](command-line.md), and works when Tend doesn't start.
