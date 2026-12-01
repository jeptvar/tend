# Changelog

What changed in each version of Tend, for the people who run it. The format is [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/): before 1.0, a new minor version can need something from you, which is said here.

## [Unreleased]

The first version, a developer preview.

### Added

- **Install:** `npm create tend@latest my-site` on your computer, a Docker image for a server of your own, and a template for Railway. Nothing has to be set up first.
- **Setup** in the browser: a name, an account and a starting point (Blog, Business, Portfolio or Blank, all but Blank with example pages and pictures, the Blog with three posts), or a backup of another site.
- **The admin** works on a computer, a tablet and a phone, in light and dark. Overview starts with a picture of your site and what isn't on it yet. A list with nothing in it yet says what goes there and how to start, and the Trash says how long it keeps things. On a wide window, Settings has its sections down the side.
- **Writing:** an editor for posts and pages in your site's own fonts and colour, with pictures, links, lists, tables, quotes, code and buttons. Sections and pictures move up and down with buttons, so nothing has to be dragged. It saves by itself, on the server and on your device, and works through a lost connection.
- **Sections** for pages, eight kinds: Big intro, Picture and text, Side by side (two to four things in a row, each on a card with a photo if you like), Numbers, Big quote, Questions (each opens to its answer, with no script), Next step (one line and one button on a band of colour) and Contact & hours. **Add a section** shows a drawing of every kind, a new one comes with words to type over, and its layout, background and alignment are pictures to press. A short line before a section's heading becomes a small label above it.
- **Publishing:** a review before anything goes on your site, with the address, how it looks when shared, and what may be worth another look. It goes on now, or by itself at a time on your site's clock. Later changes stay off the site until you publish them. **Share** in Preview makes a link that shows a post or page to someone who can't sign in, for 7 days, until you take it back.
- **Getting things back:** earlier versions of every post and page, a Trash that keeps things for 30 days, and Undo for what can be taken back.
- **Media:** photos made ready for every screen size, with their camera details and location removed, and PDFs. JPG, PNG, WebP, GIF and AVIF. A photo too big for Tend is made smaller as it's added, and Safari makes HEIC photos JPEGs. Each picture can say what stays in sight where it's cropped. In Media, a logo or a drawing with see-through parts shows whole, and each picture has what it's described as under its name.
- **Design:** the Meadow theme, with each page's title on a band of the accent's softer colour, a deep footer with the site's pages in it, a dark version for devices set to dark, the newest post across the top of a blog and the rest as cards, three more to read at the end of each post, photos one after another side by side, a logo, a site icon, an accent colour that makes the whole palette and is checked for contrast, three pairs of fonts (two of them its own), a header style, footer text, social links and CSS of your own. Your site is beside the form as you change it. Photos behind words, readable on any photo. `tendcms theme copy` starts a theme of your own.
- **Site menu**, redirects (by themselves when an address changes), who can see the site (everyone, nobody yet, or only people who can sign in), search and sharing details, `sitemap.xml`, `rss.xml` and `robots.txt`.
- **Visitor stats** from Plausible, Fathom, Umami or Cloudflare Web Analytics, which count without cookies, by pasting what the service gives your site.
- **Business details:** the address, phone, hours and map link, changed in one place and shown everywhere.
- **People:** Admins, Editors and Writers, invited with a link. A Writer writes their own posts and asks for a review instead of publishing: Overview tells Editors and Admins, and a number beside Posts says how many are waiting. Recovery codes get you back in without email. Account lists where you're signed in, and signs out one device or all of them. Inviting, changing or removing someone, and downloading a backup, ask for your password again when it hasn't been typed on that device for 10 minutes. `TEND_RECOVERY` is the last way back in for the Owner, with nothing else left: Tend prints a code as it starts.
- **Backups:** the whole site as one file, a copy of the data every day, and a check on how full the disk is. A backup starts a new site anywhere, and the Owner can put the site back as it was from Settings → Backups.
- **Site Health,** in Settings: how your site and its server are doing, what to fix first, and what to send with a question. Overview says when something has to be fixed.
- **Updates:** once a week, Tend looks for a newer version, and Overview and Site Health say when there's one, with the steps for where your site runs. It sends nothing about your site. `TEND_UPDATE_CHECK=0` turns it off.
- **The command line:** `tendcms start`, `backup`, `restore`, `doctor`, `setup-code`, `reset-password` and `theme copy`.
- Public pages have no JavaScript, and neither they nor the admin ask anything of anyone else's server.
