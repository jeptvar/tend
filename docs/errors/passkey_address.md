# Passkeys don't work at this address

> Passkeys need an address that starts with https.

## What happened

A passkey is made for the address the admin is open at, and browsers only make one for an address that starts with https, or for `localhost` on your own computer. An address made of numbers, like `192.168.1.20`, can't have one at all.

## What to do

- Open the admin at your site's own https address, and add the passkey there.
- On your own computer, open it at `localhost` rather than `127.0.0.1`.
