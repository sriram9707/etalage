// Etalage Studio — website + request form backend (Bun on Railway)
// Env:
//   DATABASE_URL        Railway Postgres (reference ${{Postgres.DATABASE_URL}})
//   SITE_URL            e.g. https://etalage.studio  (falls back to the Railway domain)
//   REDIRECT_TO_SITE_URL  "1" = 301 every other host (www, *.up.railway.app) to SITE_URL
//   ADMIN_PASSWORD      password for /admin (user "admin"); admin is off until set
//   RESEND_API_KEY      optional: email notification for every new request
//   NOTIFY_EMAIL        optional: where notifications go
//   NOTIFY_FROM         optional: verified sender, default "Etalage Studio <onboarding@resend.dev>"
import { SQL } from "bun";

const PORT = Number(Bun.env.PORT || 3000);
const ROOT = new URL("./public/", import.meta.url).pathname;
const SITE_URL = (Bun.env.SITE_URL || (Bun.env.RAILWAY_PUBLIC_DOMAIN ? `https://${Bun.env.RAILWAY_PUBLIC_DOMAIN}` : `http://localhost:${PORT}`)).replace(/\/$/, "");

// ---------- database ----------
const db = Bun.env.DATABASE_URL ? new SQL(Bun.env.DATABASE_URL) : null;
if (db) {
  await db`CREATE TABLE IF NOT EXISTS requests (
    id SERIAL PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    name TEXT NOT NULL, business TEXT NOT NULL, email TEXT NOT NULL, phone TEXT,
    business_type TEXT, current_site TEXT, needs TEXT, package TEXT, timeline TEXT,
    message TEXT, language TEXT, ip TEXT, user_agent TEXT, status TEXT NOT NULL DEFAULT 'new'
  )`;
  console.log("Database ready");
} else {
  console.warn("DATABASE_URL not set: form requests will only be logged");
}

// ---------- pages (SITE_URL filled in once at start) ----------
const fill = (t: string) => t.replaceAll("{{SITE_URL}}", SITE_URL);
const pages: Record<string, string> = {
  "/": fill(await Bun.file(ROOT + "index.html").text()),
  "/en/": fill(await Bun.file(ROOT + "en/index.html").text()),
};
const robots = `User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\n\nSitemap: ${SITE_URL}/sitemap.xml\n`;
const today = new Date().toISOString().slice(0, 10);
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${["/", "/en/"].map(p => `  <url><loc>${SITE_URL}${p}</loc><lastmod>${today}</lastmod><changefreq>monthly</changefreq><priority>${p === "/" ? "1.0" : "0.8"}</priority>
    <xhtml:link rel="alternate" hreflang="nl" href="${SITE_URL}/"/><xhtml:link rel="alternate" hreflang="en" href="${SITE_URL}/en/"/><xhtml:link rel="alternate" hreflang="x-default" href="${SITE_URL}/"/></url>`).join("\n")}
</urlset>`;

const SEC = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
};
const html = (body: string, status = 200, extra: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=300", ...SEC, ...extra } });

// ---------- static files with Range support (needed for video on Safari/iOS) ----------
async function serveStatic(req: Request, path: string): Promise<Response> {
  if (path.includes("..")) return new Response("Not found", { status: 404 });
  const file = Bun.file(ROOT + path.replace(/^\//, ""));
  if (!(await file.exists())) return new Response("Not found", { status: 404, headers: SEC });
  const long = /\.(mp4|webp|jpg|png|woff2|svg)$/.test(path);
  const headers: Record<string, string> = { ...SEC, "Content-Type": file.type, "Accept-Ranges": "bytes",
    "Cache-Control": long ? "public, max-age=2592000, immutable" : "public, max-age=3600" };
  const range = req.headers.get("range");
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    const size = file.size;
    let start = m && m[1] ? parseInt(m[1]) : 0;
    let end = m && m[2] ? parseInt(m[2]) : size - 1;
    if (m && !m[1] && m[2]) { start = size - parseInt(m[2]); end = size - 1; }
    if (start >= size || end >= size || start > end) return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
    return new Response(file.slice(start, end + 1), { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) } });
  }
  return new Response(file, { headers });
}

// ---------- form handling ----------
const hits = new Map<string, number[]>();
function limited(ip: string) {
  const now = Date.now(), win = 10 * 60_000;
  const arr = (hits.get(ip) || []).filter(t => now - t < win);
  arr.push(now); hits.set(ip, arr);
  return arr.length > 5;
}
const clip = (v: unknown, n = 300) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

async function notify(r: Record<string, string>) {
  const key = Bun.env.RESEND_API_KEY, to = Bun.env.NOTIFY_EMAIL;
  if (!key || !to) return;
  const rows = Object.entries(r).map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#666">${esc(k)}</td><td>${esc(v)}</td></tr>`).join("");
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: Bun.env.NOTIFY_FROM || "Etalage Studio <onboarding@resend.dev>", to: [to], reply_to: r.email,
        subject: `Nieuwe aanvraag: ${r.business} (${r.package || "geen pakket"})`, html: `<h2>Nieuwe website-aanvraag</h2><table>${rows}</table><p><a href="${SITE_URL}/admin">Open admin</a></p>` }),
    });
    if (!res.ok) console.error("Resend error", res.status, await res.text());
  } catch (e) { console.error("Notify failed", e); }
}

async function handleRequest(req: Request, ip: string) {
  if (limited(ip)) return Response.json({ ok: false, error: "too_many" }, { status: 429 });
  let f: Record<string, any> = {};
  const ct = req.headers.get("content-type") || "";
  try {
    if (ct.includes("application/json")) f = await req.json();
    else {
      const fd = await req.formData();
      for (const k of new Set(fd.keys())) { const all = fd.getAll(k).map(String); f[k] = all.length > 1 ? all : all[0]; }
    }
  } catch { return Response.json({ ok: false, error: "bad_request" }, { status: 400 }); }
  if (clip(f._gotcha)) return Response.json({ ok: true }); // honeypot: pretend success for bots
  const r = {
    name: clip(f.name, 120), business: clip(f.business, 160), email: clip(f.email, 200), phone: clip(f.phone, 40),
    business_type: clip(f.business_type, 80), current_site: clip(f.current_site, 300),
    needs: (Array.isArray(f.needs) ? f.needs : f.needs ? [f.needs] : []).map((x: any) => clip(x, 40)).join(", "),
    package: clip(f.package, 80), timeline: clip(f.timeline, 80), message: clip(f.message, 4000), language: clip(f.language, 5),
  };
  if (!r.name || !r.business || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email))
    return Response.json({ ok: false, error: "missing_fields" }, { status: 422 });
  if (db) {
    await db`INSERT INTO requests (name,business,email,phone,business_type,current_site,needs,package,timeline,message,language,ip,user_agent)
      VALUES (${r.name},${r.business},${r.email},${r.phone},${r.business_type},${r.current_site},${r.needs},${r.package},${r.timeline},${r.message},${r.language},${ip},${clip(req.headers.get("user-agent"), 300)})`;
  } else console.log("REQUEST", JSON.stringify(r));
  notify(r);
  return Response.json({ ok: true });
}

// ---------- admin ----------
function authed(req: Request) {
  const pw = Bun.env.ADMIN_PASSWORD;
  if (!pw) return false;
  const h = req.headers.get("authorization") || "";
  if (!h.startsWith("Basic ")) return false;
  const [u, p] = atob(h.slice(6)).split(":");
  return u === "admin" && p === pw;
}
const askAuth = () => new Response("Login required", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="Etalage admin"', ...SEC } });

async function admin(req: Request, url: URL) {
  if (!Bun.env.ADMIN_PASSWORD) return new Response("Admin is off: set ADMIN_PASSWORD in Railway variables.", { status: 503 });
  if (!authed(req)) return askAuth();
  if (!db) return new Response("No database connected.", { status: 503 });
  if (req.method === "POST" && url.pathname === "/admin/status") {
    const fd = await req.formData();
    await db`UPDATE requests SET status = ${clip(fd.get("status"), 20)} WHERE id = ${Number(fd.get("id"))}`;
    return Response.redirect("/admin", 303);
  }
  const rows = await db`SELECT * FROM requests ORDER BY created_at DESC LIMIT 500`;
  if (url.pathname === "/admin/export.csv") {
    const cols = ["id","created_at","status","name","business","email","phone","business_type","current_site","needs","package","timeline","message","language"];
    const q = (v: any) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = [cols.join(","), ...rows.map((r: any) => cols.map(c => q(r[c])).join(","))].join("\n");
    return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": "attachment; filename=aanvragen.csv", ...SEC } });
  }
  const opts = (cur: string) => ["new","contacted","quoted","won","lost"].map(s => `<option ${s === cur ? "selected" : ""}>${s}</option>`).join("");
  const list = rows.map((r: any) => `<article class="${esc(r.status)}"><header><b>${esc(r.business)}</b><span>${new Date(r.created_at).toLocaleString("nl-NL", { timeZone: "Europe/Amsterdam" })}</span></header>
    <p><a href="mailto:${esc(r.email)}">${esc(r.email)}</a>${r.phone ? ` · <a href="tel:${esc(r.phone)}">${esc(r.phone)}</a>` : ""} · ${esc(r.name)}</p>
    <dl><dt>Type</dt><dd>${esc(r.business_type)}</dd><dt>Needs</dt><dd>${esc(r.needs) || "–"}</dd><dt>Package</dt><dd>${esc(r.package)}</dd><dt>Timeline</dt><dd>${esc(r.timeline)}</dd><dt>Current site</dt><dd>${esc(r.current_site) || "–"}</dd><dt>Language</dt><dd>${esc(r.language)}</dd></dl>
    ${r.message ? `<blockquote>${esc(r.message)}</blockquote>` : ""}
    <form method="post" action="/admin/status"><input type="hidden" name="id" value="${r.id}"><select name="status" onchange="this.form.submit()">${opts(r.status)}</select></form></article>`).join("");
  return new Response(`<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Aanvragen · Etalage</title>
<style>body{font:15px/1.5 system-ui,sans-serif;background:#0f0f11;color:#eee;margin:0;padding:24px;max-width:900px;margin:auto}h1{font-weight:600}a{color:#ff6a4d}
.top{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}.top a{border:1px solid #333;padding:8px 14px;border-radius:99px;text-decoration:none}
article{background:#18181b;border:1px solid #2a2a2e;border-left:4px solid #e0412f;border-radius:14px;padding:16px 18px;margin:14px 0}article.contacted{border-left-color:#f5b400}article.quoted{border-left-color:#5cc8ff}article.won{border-left-color:#1fbf75}article.lost{border-left-color:#555;opacity:.7}
header{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap}header span{color:#999;font-size:13px}dl{display:grid;grid-template-columns:110px 1fr;gap:2px 10px;margin:10px 0}dt{color:#888}dd{margin:0}
blockquote{margin:10px 0;padding:10px 14px;background:#111;border-radius:10px;white-space:pre-wrap}select{background:#222;color:#eee;border:1px solid #444;border-radius:8px;padding:6px 10px}</style></head>
<body><div class="top"><h1>Aanvragen (${rows.length})</h1><a href="/admin/export.csv">Download CSV</a></div>${list || "<p>Nog geen aanvragen.</p>"}</body></html>`,
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...SEC } });
}

// ---------- server ----------
Bun.serve({
  port: PORT,
  async fetch(req, server) {
    const url = new URL(req.url);
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || server.requestIP(req)?.address || "";
    const p = url.pathname;
    try {
      if (p === "/healthz") return new Response("ok");
      // one canonical address: send www / railway.app visitors to SITE_URL (turn on with REDIRECT_TO_SITE_URL=1 once the domain works)
      if (Bun.env.REDIRECT_TO_SITE_URL === "1") {
        const host = (req.headers.get("x-forwarded-host") || req.headers.get("host") || "").toLowerCase();
        if (host && host !== new URL(SITE_URL).host) return Response.redirect(SITE_URL + p + url.search, 301);
      }
      if (p === "/api/request" && req.method === "POST") return await handleRequest(req, ip);
      if (p === "/admin" || p.startsWith("/admin/")) return await admin(req, url);
      if (p === "/robots.txt") return new Response(robots, { headers: { "Content-Type": "text/plain", ...SEC } });
      if (p === "/sitemap.xml") return new Response(sitemap, { headers: { "Content-Type": "application/xml", ...SEC } });
      if (p === "/en") return Response.redirect("/en/", 301);
      if (p === "/index.html") return Response.redirect("/", 301);
      if (pages[p]) return html(pages[p]);
      if (/\.[a-z0-9]+$/i.test(p)) return await serveStatic(req, p);
      return html(pages["/"].replace(/<title>[^<]*<\/title>/, "<title>Pagina niet gevonden | Etalage Studio</title>").replace('content="index,follow', 'content="noindex,follow'), 404);
    } catch (e) {
      console.error(e);
      return new Response("Server error", { status: 500 });
    }
  },
});
console.log(`Etalage Studio on :${PORT} · ${SITE_URL}`);
