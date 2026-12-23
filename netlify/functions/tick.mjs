// Scheduled worker: every minute asks the app to relay outbox events and run due jobs.
// Needs WORKER_SECRET (same value on the site) and uses Netlify's URL env var for the site address.
export default async () => {
  const base = process.env.URL || process.env.DEPLOY_PRIME_URL;
  if (!base || !process.env.WORKER_SECRET) { console.warn("tick: URL or WORKER_SECRET missing"); return; }
  const r = await fetch(base + "/internal/worker/tick", { method: "POST", headers: { authorization: "Bearer " + process.env.WORKER_SECRET } });
  console.log("tick", r.status, await r.text());
};

export const config = { schedule: "* * * * *" };
