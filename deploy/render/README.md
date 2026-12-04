# The Render Blueprint

Render makes a service from [`render.yaml`](../../render.yaml), at the repository's root, where the **Deploy to Render** button looks for it: `https://render.com/deploy?repo=https://github.com/tendcms/tend`. This says why it's as it is, so that it can be changed and checked again.

## The service

| Setting | Value | Why |
|---|---|---|
| `runtime: image` | Docker image `ghcr.io/tendcms/tend:0` | **Manual Deploy**, then **Deploy latest reference**, gets the newest 0.x. An image-backed service never deploys by itself. |
| `plan` | `0.5c-512mb` | Half a processor and 512 MB, enough for Tend. The free instance can't have a disk. |
| `disk` | 5 GB, mounted at `/data` | Everything the site is. Tend warns if it's missing. A disk can grow later, never shrink. |
| `healthCheckPath` | `/healthz` | Render waits for it before it calls a deploy done. |
| `PORT` | `10000` | Where Render sends a web service's visitors when nothing else is said. |
| `TEND_SETUP_CODE` | asked for (`sync: false`) | The setup password, typed once at setup. At least 8 characters. |

Render sets `RENDER` and `RENDER_EXTERNAL_URL` itself. Tend uses the second as the site's address until someone confirms another, and takes one proxy's word for who's visiting because of the first.

There's one instance, because a disk belongs to one, and the region is Render's default, Oregon. A Blueprint can't ask for either, and the region can't be changed once the service is made.

**A change here can reach sites made from it.** Render updates what a Blueprint made whenever its file changes on the branch it's linked to, unless its owner sets **Auto Sync** to **No**, which [the guide](../../docs/render.md) asks them to do. So never change the plan, the disk or the image's tag in a way that a site already running shouldn't get, and add what's new as a release would.

Render's **Rollback** pulls an image named by its tag again, so with `:0` it gets the newest 0.x, not the version before. The guide's way back is to put the exact version in the service's **Settings**, under **Image**.

Render's own examples run images as a user other than root with a disk: Elasticsearch's as 1000 and Prometheus's as `nobody`. Tend's image runs as `node`, which is 1000, so it's expected to write to the disk as it is. Render's documentation doesn't say who owns a disk, so the first try on Render is what settles it.

## What it costs

$7 a month for the instance and $1.25 for the disk, as of December 2026. Check [Render's pricing](https://render.com/pricing) whenever this changes.

## Trying it

1. Choose the **Deploy to Render** button, or in Render, **New**, then **Blueprint**, and this repository.
2. Type a setup password when it's asked for, and create it. Then set **Auto Sync** to **No** in the Blueprint's **Settings**.
3. When the deploy is live, open the address Render gives, which ends with `onrender.com`, type the setup password, and go through setup.
4. Overview asks whether the address is the site's. Choose **Use this address**.
5. Write a post with a photo, and publish it.
6. **Manual Deploy**, then **Deploy latest reference**, and check that the post and the photo are still there.
7. In the site's admin, **Settings**, then **Site Health**, has nothing to fix. A warning about the data folder means the disk is missing, and "can't write to its data folder" in the logs means it belongs to another user.
