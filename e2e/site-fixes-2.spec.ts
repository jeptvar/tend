import type { Page } from "@playwright/test";
import { expect, type Site, test } from "./fixtures.ts";

// The accent colour on the Design screen is checked against every light background Meadow puts
// links on: the page, and sections with a Soft background, whose grey is a little darker.

test.use({ colorScheme: "light" });

/** WCAG 2.2's contrast ratio between two opaque colours. */
function contrast(first: [number, number, number], second: [number, number, number]): number {
  const luminance = (channels: [number, number, number]) => {
    const [r, g, b] = channels.map((value) => {
      const c = value / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(first), luminance(second)].sort((a, b) => b - a) as [
    number,
    number,
  ];
  return (light + 0.05) / (dark + 0.05);
}

/** An email address in the business details, so the Contact page's Soft section has a link. */
async function setEmail(page: Page, site: Site): Promise<void> {
  const reply = await page.request.put(`${site.base}/api/admin/settings/business`, {
    data: {
      address: null,
      phone: null,
      email: "hello@example.com",
      mapUrl: null,
      hours: null,
      hoursNote: null,
    },
  });
  expect(reply.status()).toBe(200);
}

/** Gives the Contact page's details a Soft background, as its owner can in the editor. */
async function softContact(page: Page, site: Site): Promise<void> {
  const listed = await page.request.get(`${site.base}/api/admin/entries?type=page`);
  const { entries } = (await listed.json()) as { entries: { id: string; slug: string }[] };
  const address = `${site.base}/api/admin/entries/${entries.find(({ slug }) => slug === "contact")?.id}`;
  const current = await (await page.request.get(address)).json();
  const content = (current.data.doc.content as { type: string; attrs: object }[]).map((block) =>
    block.type === "section" ? { ...block, attrs: { ...block.attrs, tone: "muted" } } : block,
  );
  const saved = await page.request.patch(address, {
    headers: { "If-Match": String(current.rev) },
    data: { doc: { type: "doc", content } },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const published = await page.request.post(`${address}/publish`, {
    headers: { "If-Match": String((await saved.json()).rev) },
    data: {},
  });
  expect(published.ok(), await published.text()).toBe(true);
}

test.describe("the accent colour on the Design screen", () => {
  test("a colour that only just reads on white is fixed for Soft sections too", async ({
    page,
    signedIn,
  }) => {
    await setEmail(page, signedIn);
    await softContact(page, signedIn);
    await page.goto(`${signedIn.base}/admin/design`);
    const accent = page.getByRole("textbox", { name: "Accent colour", exact: true });
    // 4.70:1 on white, 4.19:1 on a Soft section's grey.
    await accent.fill("#e11d48");
    await expect(
      page.getByText("Hard to read in sections with a Soft background. Use #d61c44 instead?"),
    ).toBeVisible();
    // The longer warning still fits a phone's width, and its button is big enough to tap.
    await page.setViewportSize({ width: 320, height: 640 });
    const fit = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(fit.scrollWidth).toBeLessThanOrEqual(fit.clientWidth);
    const useIt = page.getByRole("button", { name: "Use it" });
    expect((await useIt.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await useIt.click();
    await expect(accent).toHaveValue("#d61c44");
    await expect(page.getByText(/Hard to read/)).toHaveCount(0);
    await page.getByRole("button", { name: "Save design" }).click();
    await expect(page.getByText("Design saved.")).toBeVisible();

    // On the site, the Contact page's details now sit in a section with a Soft background.
    const visitor = await page.context().newPage();
    await visitor.goto(`${signedIn.base}/contact`);
    const email = visitor.locator(".t-tone-muted").getByRole("link", { name: "hello@example.com" });
    const colours = await email.evaluate((link) => {
      // Meadow mixes its colours, so the browser is asked for each as red, green and blue.
      const context = document.createElement("canvas").getContext("2d", {
        willReadFrequently: true,
      }) as CanvasRenderingContext2D;
      const channels = (color: string) => {
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3) as [number, number, number];
      };
      const behind = (element: Element) => channels(getComputedStyle(element).backgroundColor);
      return {
        accent: getComputedStyle(document.documentElement).getPropertyValue("--tend-accent").trim(),
        link: channels(getComputedStyle(link).color),
        card: behind(link.closest(".t-business-part") as Element),
        section: behind(link.closest(".t-tone-muted") as Element),
        page: behind(document.body),
      };
    });
    expect(colours.accent).toBe("#d61c44");
    for (const background of [colours.card, colours.section, colours.page]) {
      expect(contrast(colours.link, background)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("a colour hard to read on white is fixed for Soft sections too", async ({
    page,
    signedIn,
  }) => {
    await page.goto(`${signedIn.base}/admin/design`);
    const accent = page.getByRole("textbox", { name: "Accent colour", exact: true });
    await accent.fill("#ffcc00");
    await expect(page.getByText("Hard to read on white. Use #806600 instead?")).toBeVisible();
    await page.getByRole("button", { name: "Use it" }).click();
    await expect(accent).toHaveValue("#806600");
    // What it suggested isn't hard to read anywhere, so nothing more is asked.
    await expect(page.getByText(/Hard to read/)).toHaveCount(0);
  });
});
