# Locked out

If you can't sign in, there are three ways back in. None of them needs email. If you added a [passkey](people.md#passkeys), choose **Use a passkey** where you sign in first: it doesn't need your password.

Each way ends with a new password, and signs you out everywhere. It removes your passkeys too, so whoever had the old password can't keep a way in: add them again from **Account**.

## Use a recovery code

When you set up your account, Tend gave you a recovery kit with 8 codes.

1. Open your site's address followed by `/recover`, or choose **Forgot password?** where you sign in.
2. Type your email and one of the codes.
3. Choose a new password.

You're signed in, and everyone who was signed in as you isn't any more. Each code works once. **Account** says how many are left, and makes a new kit, which ends the old one.

## Ask someone

The Owner can send anyone a link to choose a new password, from **People**. Admins can for Editors. It works once, for a day.

## Ask whoever looks after the server

They can make you a new password there. In your site's folder, if it was made with npm:

```
npx tendcms reset-password you@example.com
```

On the server, if it's in Docker:

```
docker compose exec tend tendcms reset-password you@example.com
```

It prints the new password, signs you out everywhere and removes your passkeys. With an email nobody uses, it lists the ones there are.

## "Too many tries"

After several wrong passwords, Tend makes a device it doesn't know wait, from a minute up to an hour. Devices you've signed in from before aren't held up, so someone else's guessing can't keep you out. A new password, however you got it, ends the waiting.

## The Owner, with nothing left

With no codes, nobody to ask, and Tend on a host where you can't run a command:

1. Where Tend runs, set `TEND_RECOVERY` to `1`, and start Tend again. On Railway: your service, **Variables**, **New Variable**. Railway starts it again by itself.
2. Look at what Tend printed as it started: on Railway, the newest deployment's **Deploy Logs**. It says "TEND_RECOVERY is set", with a code.
3. On your site, open `/recover`, type the Owner's email and that code, and choose a new password.
4. Remove `TEND_RECOVERY` and start Tend again. Until you do, anyone who can read what Tend prints can get in, and Overview and [Site Health](site-health.md) say so.

The code only works for the Owner, once, and only until Tend starts again: each start with `TEND_RECOVERY` set prints a new one.

Or restore a backup into a new Tend where you can run a command, such as your computer: the accounts come with it. Run `tendcms reset-password` there, download a new backup, and [move it back](move-your-site.md).
