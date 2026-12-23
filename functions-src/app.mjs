// Single modern Netlify Function that serves the whole Express app (pages + API + webhooks).
// Modern functions get NETLIFY_DB_URL injected (Lambda-compat ones do not), so the Postgres pool works.
// Express listens on a loopback port once per container and each Fetch Request is forwarded to it.
import app from "../server.js";

let base;
const start = () =>
  (base ||= new Promise((resolve, reject) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${srv.address().port}`));
    srv.on("error", (e) => { base = null; reject(e); });
  }));

const HOP = new Set(["host", "connection", "content-length", "transfer-encoding", "keep-alive", "upgrade"]);

export default async (req) => {
  const url = new URL(req.url);
  const headers = new Headers();
  for (const [k, v] of req.headers) if (!HOP.has(k)) headers.set(k, v);
  headers.set("x-forwarded-host", url.host);
  headers.set("x-forwarded-proto", url.protocol.replace(":", ""));
  const hasBody = !["GET", "HEAD"].includes(req.method);
  const up = await fetch((await start()) + url.pathname + url.search, {
    method: req.method,
    headers,
    body: hasBody ? Buffer.from(await req.arrayBuffer()) : undefined,
    redirect: "manual",
  });
  const out = new Headers(up.headers);
  out.delete("content-encoding"); out.delete("content-length"); out.delete("transfer-encoding"); out.delete("connection"); out.delete("keep-alive");
  const sc = up.headers.getSetCookie();
  if (sc.length) { out.delete("set-cookie"); sc.forEach((c) => out.append("set-cookie", c)); }
  const noBody = [101, 204, 205, 304].includes(up.status) || req.method === "HEAD";
  return new Response(noBody ? null : await up.arrayBuffer(), { status: up.status, headers: out });
};

// Run for every path; real files in /public win (preferStatic).
export const config = { path: "/*", preferStatic: true };
