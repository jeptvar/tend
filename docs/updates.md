# Update Tend

When there's an update, Overview says so to Admins, and so does **Settings**, then **Site Health**. **How to update** there has the steps for where your site runs.

| | How |
|---|---|
| **Railway** | The service's menu (**⋯**), then **Redeploy** |
| **Render** | The service's **Manual Deploy**, then **Deploy latest reference** |
| **Docker** | `docker compose pull`, then `docker compose up -d` |
| **npm** | Stop Tend, then `npm install tendcms@0.2.0` in your site's folder, with the version you want, then `npm start` |

[The changelog](../CHANGELOG.md) says what's new, and what needs something from you.

## What happens

1. Tend saves a copy of your data, if the update changes how it's stored. The last 3 are kept.
2. It makes the change, all at once. If anything fails, nothing is changed, and Tend says so and stops.
3. Pages that the new version draws differently are drawn again.
4. Your site is back. It's away for a few seconds, or longer for a big change.

Your pages, photos, settings and themes stay as they are.

## Go back

If an update stopped, it changed nothing, and Tend said so. Start the version you had: with Railway, **Redeploy** the deployment before. With Render, put it in the service's **Settings**, under **Image**, such as `ghcr.io/tendcms/tend:0.1.3`: its **Rollback** would get the newest version again. With Docker, set the version in `compose.yml`, the same way. With npm, `npm install tendcms@0.1.3`.

If the update finished, it may have changed the database, and then an older Tend won't open it, and says so. So:

1. Put back the copy from before the update: [Restore a copy by hand](backups.md#restore-a-copy-by-hand). It has nothing you changed since.
2. Start the version you had, as above.

## Before you update

Nothing is required. Downloading a backup first is a good habit.

## Versions

Before 1.0, `0.2.0` after `0.1.3` can need something from you, and the changelog says what. `0.1.4` after `0.1.3` never does. The current 0.x and the one before get security fixes.

Redeploying, Render's **Deploy latest reference**, or `docker compose pull`, gets the newest version with the same first number, such as the newest `0.x`. A new first number is in the changelog, with what it needs, and isn't offered as an update.

## How Tend hears of updates

Once a week, Tend looks at the list of its versions at `tendcms.dev/releases.json`. An update with security fixes is something to fix in Site Health, and any other is worth a look.

It sends nothing about your site: not its address, its version or who uses it. Whoever hosts tendcms.dev sees your server's IP address, as with any request. To turn it off, set `TEND_UPDATE_CHECK` to `0` where Tend runs, and watch [the releases](https://github.com/tendcms/tend/releases) instead.
