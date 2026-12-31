import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const output = resolve("dist");
const site = process.env.PUBLIC_SITE_URL?.trim();
if (!site) {
  console.log("PUBLIC_SITE_URL is unset. A sitemap will be generated when the public domain is configured.");
} else {
  const url = new URL(site);
  if (url.protocol !== "https:" || url.pathname !== "/" || url.search || url.hash) throw new Error("PUBLIC_SITE_URL must be an HTTPS origin.");
  const homeUrl = url.href;
  const aboutUrl = new URL("/about.html", url).href;
  const index = await readFile(resolve(output, "index.html"), "utf8");
  await writeFile(resolve(output, "index.html"), index.replace("<!-- canonical -->", '<link rel="canonical" href="' + homeUrl + '">'));
  const about = await readFile(resolve(output, "about.html"), "utf8");
  await writeFile(resolve(output, "about.html"), about.replace("<!-- canonical -->", '<link rel="canonical" href="' + aboutUrl + '">'));
  const homeSitemapEntry = '<url><loc>' + homeUrl + '</loc></url>';
  const aboutSitemapEntry = '<url><loc>' + aboutUrl + '</loc></url>';
  await writeFile(resolve(output, "sitemap.xml"), '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + homeSitemapEntry + aboutSitemapEntry + '</urlset>\n');
  await writeFile(resolve(output, "robots.txt"), "User-agent: *\nAllow: /\nSitemap: " + new URL("/sitemap.xml", url).href + "\n");
}
