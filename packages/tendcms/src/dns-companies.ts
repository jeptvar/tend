// The companies that hold most domains' DNS settings, told by their nameservers' names
// (PLAN.md J11). Connect your domain names the company, so someone knows where to sign in,
// and says whether it can point a name without www at a host that gives a name, not an IP
// address, to point at. The names are from each company's own help pages, read 2026-12-02.

export interface DnsCompany {
  /** Which of the admin's sentences are about its own pages, for the few that have them. */
  id: string;
  /** As the company writes its own name. */
  name: string;
  /** What each of its nameservers' names ends with. */
  ends: RegExp;
  /**
   * Whether it can point a bare name, one without www, at another name: CNAME flattening, or
   * an ALIAS or ANAME record that's looked up afresh. True only where Railway's own guide
   * says it works. Several others have such a record in their own help pages, and two of
   * those, Squarespace and Hostinger, are on Railway's list of ones that don't work, so a
   * company's word for it isn't enough. Being wrong this way round costs a forward from the
   * bare name. Being wrong the other way is a site that doesn't open.
   */
  pointsBareName: boolean;
}

const elsewhere = (id: string, name: string, ends: RegExp): DnsCompany => ({
  id,
  name,
  ends,
  pointsBareName: false,
});

export const DNS_COMPANIES: DnsCompany[] = [
  { id: "cloudflare", name: "Cloudflare", ends: /\.ns\.cloudflare\.com$/, pointsBareName: true },
  { id: "namecheap", name: "Namecheap", ends: /\.registrar-servers\.com$/, pointsBareName: true },
  {
    id: "dnsimple",
    name: "DNSimple",
    ends: /\.dnsimple(-edge)?\.(com|net|io|org)$/,
    pointsBareName: true,
  },
  elsewhere("godaddy", "GoDaddy", /\.domaincontrol\.com$/),
  elsewhere("squarespace", "Squarespace", /\.squarespacedns\.com$/),
  // Domains that were Google Domains' are Squarespace's now, on nameservers that Google
  // Cloud DNS uses as well. It's the first of the two for nearly everyone, and the sentence
  // about where its records are says so.
  elsewhere("google-domains", "Squarespace", /\.googledomains\.com$/),
  // Its records are in its hosting's own pages, not with the domain's.
  elsewhere("namecheap-hosting", "Namecheap's hosting", /\.namecheaphosting\.com$/),
  elsewhere("porkbun", "Porkbun", /\.ns\.porkbun\.com$/),
  elsewhere("vercel", "Vercel", /\.vercel-dns\.com$/),
  elsewhere("route53", "Amazon Route 53", /\.awsdns-\d+\.(com|net|org|co\.uk)$/),
  elsewhere("digitalocean", "DigitalOcean", /\.digitalocean\.com$/),
  elsewhere("hover", "Hover", /\.hover\.com$/),
  elsewhere("ionos", "IONOS", /\.ui-dns\.(de|biz|org|com)$/),
  elsewhere("wix", "Wix", /\.wixdns\.net$/),
  elsewhere("hostinger", "Hostinger", /\.dns-parking\.com$/),
  elsewhere("name-com", "Name.com", /\.name\.com$/),
  elsewhere("gandi", "Gandi", /\.gandi\.net$/),
  elsewhere("ovh", "OVHcloud", /\.ovh\.net$/),
  elsewhere("bluehost", "Bluehost", /\.bluehost\.com$/),
  elsewhere("dynadot", "Dynadot", /\.dyna-ns\.net$/),
  elsewhere("namesilo", "NameSilo", /\.dnsowl\.com$/),
  elsewhere("hetzner", "Hetzner", /\.ns\.hetzner\.(com|de)$|\.(first|second)-ns\.(de|com)$/),
  elsewhere("azure", "Azure DNS", /\.azure-dns\.(com|net|org|info)$/),
  elsewhere("network-solutions", "Network Solutions", /\.worldnic\.com$/),
  elsewhere("dreamhost", "DreamHost", /\.dreamhost\.com$/),
];
