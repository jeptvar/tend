# Connect your domain

With a domain of your own, people find your site at a name like `www.risebakery.com`. It takes about 15 minutes, and then some waiting. Your site has to be [online](move-your-site.md) first.

Open **Settings → General**, and under **Site address** choose **Connect your domain**. Type the name you bought, and Tend:

- says which company has its settings, from the domain's nameservers;
- says which address to use, the bare name where that works and the one with `www` where it doesn't;
- lists what to add at your host and at that company, with where to find it for the companies most domains are at;
- has **Check now**, which says what's still missing, and **Use … as your site's address** once the name leads to your site.

What you typed is kept, so you can leave and come back when the records have had time to show. The rest of this page is the same steps in full.

## Which address to use

On **Railway**, a name is pointed at your site with a CNAME record, and the DNS doesn't allow one on a bare name such as `risebakery.com`. Some companies work around that. Railway's own guide says it works at **Cloudflare**, **Namecheap**, **DNSimple** and bunny.net, and doesn't at GoDaddy, Squarespace, Hostinger, NameSilo, Route 53 or Azure DNS, among others. Tend only suggests the bare name at a company on the first list. Anywhere else your site's address is the one with `www`, and the bare name is forwarded to it.

**Render**, **Fly** and a server of your own take either, because they give the bare name an IP address to point at.

To use the bare name on Railway with a company that can't point it, move the domain's DNS to Cloudflare, which is free. See [Don't lose your email](#dont-lose-your-email) first.

## 1. Tell your host about the domain

**Railway:** open the service, then **Settings**, then **Networking**, then **Custom domain**. Type the address. Railway shows two records, a **CNAME** and a **TXT**. Both are needed: without the TXT, Railway answers at the name that nothing is there. If you're using the bare name, add the one with `www` the same way. Railway's Trial plan has one custom domain for a service and Hobby has two (December 2026).

**Render:** open the service, then **Settings**, then **Custom Domains**, then **Add Custom Domain**. Render shows the records to add, and adds the other of the two names itself, sending it on to the one you typed.

**Fly:** run `fly certs add` with the address after it. It prints the records to add.

**A server of your own:** put it in `.env` as `TEND_DOMAIN`, then run `docker compose up -d`. The site's address is set there, so **Check now** works but nothing in the admin changes the address.

**Somewhere else:** add it in your host's settings for the site.

## 2. Add the records where its settings are

| Company | Where |
|---|---|
| **Squarespace** (also domains from Google Domains) | **Domains**, the domain, **DNS**, **DNS Settings**, then **Add record** under **Custom Records** |
| **GoDaddy** | **Domain Portfolio**, the domain, **DNS**, then **Add New Record** |
| **Namecheap** | **Domain List**, **Manage**, **Advanced DNS**, then **Add New Record** under **Host Records**, and **Save All Changes** |
| **Cloudflare** | the domain, **DNS**, **Records**, then **Add record**. Choose **DNS only**, the grey cloud. |

Companies move things around, so it may look a little different.

- **Railway:** add the records exactly as Railway shows them, a CNAME and a TXT for each name you added there. The CNAME's name is `www`, or `@` for the bare name, and its value ends in `.up.railway.app`.
- **Render and Fly:** add the records exactly as they show them.
- **A server of your own:** an **A** record. The name is `www`, or `@` for the bare name, and the value is the server's IP address.

Take out any other record with the same name, such as a parking page's. At Squarespace those are under **Squarespace Defaults**.

## 3. Forward the bare name

Only where the bare name can't be pointed at your host. It's for people who type `risebakery.com` without `www`; your site works without it.

- **Squarespace:** the domain, **Website**, then **Domain Forwarding Rules**, then **Add rule**. The subdomain is `@` and the address is `www.risebakery.com`. Choose **Permanent Redirect (301)** and **Maintain paths**. Add the records in step 2 first: Squarespace doesn't let records be changed while a domain is forwarding.
- **GoDaddy:** the domain, **DNS**, **Forwarding**, then **Add Forwarding**. Forward the domain to `https://www.risebakery.com`, as **Permanent (301)**.
- **Somewhere else:** look for forwarding, or a redirect, in the domain's settings.
- **A server of your own:** an A record for both, and both names in the first line of the `Caddyfile`.

## 4. Check that it works

New records usually show within the hour, and can take a day or more. **Check now** asks, at your domain, for something only your site can answer, so it knows the name leads to your site and not to something else. Until it does, it says the first thing in the way:

| It says | What to do |
|---|---|
| Nothing is at the name yet | Add its record, or wait for it to show |
| It points somewhere else | Take that record out, and add the one your host shows |
| Railway answers, but not with your site | Add the name in Railway, and the TXT record exactly as Railway shows it |
| Whatever answers there says nothing is there | On Railway, where Tend can't tell whose the record is, which is always so for a bare name. If it's the one Railway shows, add the TXT record exactly as Railway shows it, and check the name is added in Railway. If it's an older one, take it out, and add the ones Railway shows. |
| The certificate for https isn't there yet | Wait: your host gets it by itself, usually within the hour. If it takes longer, look at what your host says about the name. |
| Whatever answers there has no certificate | Tend can't tell whose the record is. If it's the one your host shows, wait, and after an hour look at what your host says about the name. If it's an older one, take it out, and add the one your host shows. |
| Something else answers there | Look for an older record with the same name, and check that the name is added at your host |
| The bare name doesn't lead anywhere yet | Set up forwarding, as in step 3. It doesn't hold up the rest. |

## 5. Use the new address

Once **Check now** says your domain opens your site, choose **Use … as your site's address**. Links, the sitemap and previews on social media use it from then on. The address your host gave the site leads to the new one, and so does your domain's other name. The admin still works at both. At the new one, you sign in once more.

**Another way,** if your site opens for you at the new address and **Check now** can't see it: open the admin there, at `https://www.risebakery.com/admin/`, sign in, and choose **Use this address** on Overview.

## Don't lose your email

Adding records leaves email alone. **If you're asked to move your domain's nameservers,** copy its **MX** and **TXT** records across first, or email to your domain stops arriving.

## If it doesn't work

- **Tend can't find the domain:** check its spelling, the ending too. One bought in the last hour may not show yet.
- **Railway says the domain isn't found:** the TXT record is missing, or not exactly as shown.
- **"Not secure":** the certificate isn't there yet. Wait an hour, and check that ports 80 and 443 are open on a server of your own.
- **A parking page:** an old record with the same name is still there.
- **`TEND_PUBLIC_URL` is set** on the server: it decides the address, so change it there.
