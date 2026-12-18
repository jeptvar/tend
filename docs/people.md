# People

Everyone who can sign in to your site is under **People**, which Admins see.

| | Writer | Editor | Admin | Owner |
|---|---|---|---|---|
| Write posts | their own | yes | yes | yes |
| Ask for a review, instead of publishing | yes | | | |
| Publish posts, and write and publish pages | | yes | yes | yes |
| Add photos and files, and describe their own | yes | yes | yes | yes |
| Replace photos and files, and describe any | | yes | yes | yes |
| Move things to the Trash, and restore them | | yes | yes | yes |
| Site menu | | yes | yes | yes |
| Design, Settings and People | | | yes | yes |
| Delete things forever | | | yes | yes |
| Invite and change Editors and Writers | | | yes | yes |
| Invite and change Admins | | | | yes |
| Download backups | | | | yes |
| Hand the site over | | | | yes |

There's one **Owner**: whoever set the site up, until they hand it over.

A **Writer** sees their own posts, and what's on the site. They can't publish: they [ask for a review](writing.md#ask-for-a-review), and an Editor or an Admin publishes it.

Inviting someone, changing what someone can do, making a new-password link and removing someone ask for your password again when you haven't typed it on this device for 10 minutes. Then they don't ask again for 10 minutes. It means nobody can do them from a device you left signed in.

## Invite someone

1. Choose **People**.
2. Type their email, and choose what they can do.
3. Choose **Make an invite link**, then **Copy link**, and send it to them however suits. Tend sends no email.

The link works once, for 7 days. They choose a name and a password, and get a recovery kit of their own. **Take back** ends a link that hasn't been used. A new invite for the same email ends the old one.

## Change what someone can do

Choose another role beside their name, then **Change**. They're signed out, and have it when they sign in again.

**Stop them signing in** keeps someone out for now, and signs them out everywhere. **Let them sign in again** takes it back. **Remove** takes their account away. What they wrote stays on the site either way.

## When someone forgets their password

Beside their name, choose **Make a new-password link** and send it to them. It works once, for a day. They can also use a code from their recovery kit: see [Locked out](locked-out.md).

## Hand the site over

Beside the person who'll have it, who has to be an Admin, choose **Make them the Owner**, and type your password. You stay as an Admin. Only they can hand it back.

## Where you're signed in

**Account** lists each device you're signed in on, this one first, with when each was last used and when you signed in there. If you signed in on a computer that isn't yours, choose **Sign out** beside it. **Sign out everywhere** signs out all of them, this one included.

## Passkeys

A passkey signs you in with your fingerprint, face or screen lock instead of your password. In **Account**, choose **Add a passkey**, type your password if Tend asks for it, and do what your device asks. Next time, choose **Use a passkey** where you sign in: there's nothing to type.

- A passkey works at the address it was added at, and nowhere else. After you [connect your domain](connect-your-domain.md), add one again at the new address. The list says where each older one works.
- A passkey your phone or computer keeps in its password manager, such as iCloud Keychain or Google Password Manager, is on your other devices too. The list says **Synced to your other devices** beside it.
- Browsers make passkeys only at an address that starts with https, or at `localhost` on your own computer. At an address made of numbers, like `192.168.1.20`, they don't.
- **Remove** takes one away, and **Undo** puts it back. Remove any that's on a device you've lost.
- Your password still works. A new password from a reset, with a link, a recovery code or on the server, removes your passkeys too, so whoever had the old password can't keep a way in: add them again afterwards. Changing your password in **Account** keeps them.
