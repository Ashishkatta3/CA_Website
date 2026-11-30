// End-to-end test: drives a real Chrome against a running copy of the site.
//
//   npm run build && npm start          # in one terminal (or npm run dev)
//   npm run test:e2e                    # tests http://localhost:3000
//   npm run test:e2e -- https://ca-website-itap.vercel.app
//
// Needs Google Chrome installed and Node.js 22.18+ (it reads the firm details
// straight from src/content/site.ts, so update that file and the test follows).
// Note: submitting the enquiry form on a site that has RESEND_API_KEY set sends
// a real email to the firm, so only point this at the live site deliberately.

import { chromium } from "playwright-core";
import { firm } from "../src/content/site.ts";

const BASE = (process.argv[2] || "http://localhost:3000").replace(/\/$/, "");
const results = [];
const check = (name, ok, extra = "") => {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra && !ok ? "  — " + extra : ""}`);
};

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const jsErrors = [];
page.on("pageerror", (e) => jsErrors.push(e.message));

try {
  // 1. Every page in the sitemap loads.
  const sitemap = await (await fetch(`${BASE}/sitemap.xml`)).text();
  const paths = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => new URL(m[1]).pathname);
  check(`sitemap lists pages (${paths.length})`, paths.length > 10);
  for (const p of paths) {
    const res = await page.goto(BASE + p, { waitUntil: "load" });
    check(`page ${p}`, res.status() === 200, `status ${res.status()}`);
  }

  // 2. Offices and emails from site.ts appear in the footer, home and contact page.
  await page.goto(BASE + "/");
  const footer = await page.locator("footer").innerText();
  for (const o of firm.offices) {
    check(`footer: ${o.label} address`, footer.includes(o.line1) && footer.includes(o.pin));
  }
  for (const e of firm.emails) {
    check(`footer: ${e}`, footer.includes(e));
    check(`home: mailto ${e}`, (await page.locator(`main a[href="mailto:${e}"]`).count()) > 0);
  }

  await page.goto(BASE + "/contact");
  const visit = await page.locator("#visit").innerText();
  for (const o of firm.offices) {
    check(`contact: ${o.label} address`, visit.includes(o.line1) && visit.includes(o.line2) && visit.includes(o.pin));
  }
  for (const e of firm.emails) check(`contact: ${e}`, visit.includes(e));
  check(`contact: one map per office`, (await page.locator("#visit iframe").count()) === firm.offices.length);

  // 3. Enquiry form: disclaimer, validation, then a valid enquiry goes to firm.email only.
  const gate = page.locator('[aria-labelledby="disclaimer-title"] button');
  check("disclaimer pop-up shown", (await gate.count()) > 0);
  if (await gate.count()) await gate.first().click();
  await gate.waitFor({ state: "detached" }).catch(() => {});

  await page.click('button[type="submit"]');
  const nameError = page.getByText("Please enter your name.");
  await nameError.waitFor({ timeout: 10000 }).catch(() => {});
  check("form: empty submit shows errors", (await nameError.count()) > 0);

  await page.fill('input[name="name"]', "E2E Test");
  await page.fill('input[name="phone"]', "9876543210");
  await page.fill('input[name="email"]', "e2e@example.com");
  await page.fill('textarea[name="message"]', "Automated end-to-end test enquiry.");
  await page.check('input[name="consent"]');
  await page.click('button[type="submit"]');
  await page.waitForSelector("text=/One last step|Thank you|received/i", { timeout: 15000 });
  const hrefs = await page.locator('a[href^="mailto:"]').evaluateAll((as) => as.map((a) => a.getAttribute("href")));
  const formMailto = hrefs.find((h) => h.includes("subject="));
  if (formMailto) {
    const others = firm.emails.filter((e) => e !== firm.email);
    check(`form: mail app opens to ${firm.email} only`,
      formMailto.startsWith(`mailto:${firm.email}?`) && others.every((e) => !formMailto.includes(e)), formMailto.slice(0, 80));
  } else {
    check("form: sent via Resend (success panel)", (await page.locator("text=/Thank you|received/i").count()) > 0);
  }

  // 4. Phone-width layout: nothing spills off the side.
  const mobile = await browser.newPage({ viewport: { width: 375, height: 800 } });
  for (const p of ["/", "/contact", "/about", "/services"]) {
    await mobile.goto(BASE + p);
    const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(`mobile ${p}: no sideways scroll`, overflow <= 1, `${overflow}px`);
  }

  check("no JavaScript errors", jsErrors.length === 0, jsErrors.join(" | "));
} catch (err) {
  check("test run completed", false, err.message.split("\n")[0]);
} finally {
  await browser.close();
}

const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
