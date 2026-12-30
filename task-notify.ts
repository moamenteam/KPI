// First Brand — task-notify (Supabase Edge Function)
// Sends task e-mails (Gmail) and device notifications. The database calls it every minute when something is waiting.
// Secrets needed: GMAIL_USER and GMAIL_APP_PASSWORD (or the names your kpi-report function already uses, listed below).
import nodemailer from "npm:nodemailer@6.9.16";

const env = (...names: string[]) => { for (const n of names) { const v = Deno.env.get(n); if (v) return v; } return ""; };
const MAIL_USER = env("GMAIL_USER", "GMAIL_EMAIL", "GMAIL_ADDRESS", "SMTP_USER", "MAIL_USER");
const MAIL_PASS = env("GMAIL_APP_PASSWORD", "GMAIL_PASSWORD", "GMAIL_PASS", "SMTP_PASS", "SMTP_PASSWORD", "MAIL_PASS").replace(/\s/g, "");
const API = env("SUPABASE_URL");
const KEY = env("SUPABASE_SERVICE_ROLE_KEY") || JSON.parse(env("SUPABASE_SECRET_KEYS") || "{}").default;

async function rpc(name: string, args: unknown) {
  const headers: Record<string, string> = { "Content-Type": "application/json", apikey: KEY };
  if (KEY.startsWith("eyJ")) headers.Authorization = "Bearer " + KEY;
  const r = await fetch(`${API}/rest/v1/rpc/${name}`, { method: "POST", headers, body: JSON.stringify(args) });
  const t = await r.text();
  if (!r.ok) throw new Error(`${name}: ${t}`);
  return t ? JSON.parse(t) : null;
}

/* ---------- text ---------- */
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const when = (d: string, l: string) => new Date(d).toLocaleString(l, { timeZone: "Asia/Riyadh", weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
function words(x: any) {
  const ann = x.type === "announcement", rem = x.kind === "reminder";
  const extra: Record<string, string[]> = { approval: ["بانتظار موافقتك", "Waiting for your approval"], released: ["تمت الموافقة وأُرسلت", "Approved and released"], returned: ["أُعيدت إليك للتعديل", "Returned to you"] };
  if (extra[x.kind]) return { ar: extra[x.kind][0], en: extra[x.kind][1], urgent: x.urgent ? "عاجل · " : "" };
  const ar = rem ? "تذكير: لم تنجزها بعد" : ann ? "تعميم جديد" : "مهمة جديدة";
  const en = rem ? "Reminder: still waiting for you" : ann ? "New announcement" : "New task";
  return { ar, en, urgent: x.urgent ? "عاجل · " : "" };
}
function mailHtml(x: any, site: string) {
  const w = words(x), body = String(x.body || ""), cut = body.length > 700 ? body.slice(0, 700) + "…" : body;
  return `<div dir="rtl" style="background:#FDF1EC;padding:24px 12px;font-family:Tahoma,Arial,sans-serif;color:#2B2350">
<div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:18px;overflow:hidden">
<div style="background:#7B6CF6;color:#ffffff;padding:18px 22px;font-size:15px"><b>First Brand</b> · ${w.urgent}${w.ar}<div dir="ltr" style="text-align:right;font-size:12px">${w.en}</div></div>
<div style="padding:22px;font-size:15px;line-height:1.8"><div>مرحبًا ${esc(x.name)}،</div>
<div style="font-size:19px;font-weight:bold;margin:8px 0">${esc(x.title)}</div>
${x.kind === "returned" && x.note ? `<div style="background:#FFE3E8;border-radius:12px;padding:10px 14px;margin:10px 0"><b>السبب:</b> ${esc(x.note)}</div>` : ""}
${cut ? `<div style="white-space:pre-wrap">${esc(cut)}</div>` : ""}
${x.due_at ? `<div style="background:#FFF1D9;border-radius:12px;padding:10px 14px;margin-top:14px"><b>الموعد النهائي:</b> ${when(x.due_at, "ar-SA-u-ca-gregory-nu-latn")}<div dir="ltr" style="text-align:right;font-size:12px">Deadline: ${when(x.due_at, "en-GB")}</div></div>` : ""}
${site ? `<div style="margin-top:20px"><a href="${esc(site)}tasks.html#${x.task_id}" style="background:#5B4BD8;color:#ffffff;text-decoration:none;border-radius:99px;padding:11px 24px;display:inline-block;font-weight:bold">فتح · Open</a></div>` : ""}
<div style="color:#7A7396;font-size:12px;margin-top:20px">أرسلها ${esc(x.by)} من نظام فيرست براند</div></div></div></div>`;
}

/* ---------- device notifications (Web Push: RFC 8291 encryption + VAPID signature) ---------- */
const te = new TextEncoder();
const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b as ArrayBuffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const un64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const join = (...a: Uint8Array[]) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, n: number) {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, n * 8));
}
async function encrypt(text: string, p256dh: string, auth: string) {
  const ua = un64(p256dh), EC = { name: "ECDH", namedCurve: "P-256" };
  const mine = await crypto.subtle.generateKey(EC, true, ["deriveBits"]) as CryptoKeyPair;
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", mine.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: await crypto.subtle.importKey("raw", ua, EC, false, []) }, mine.privateKey, 256));
  const ikm = await hkdf(un64(auth), shared, join(te.encode("WebPush: info\0"), ua, pub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["encrypt"]);
  const iv = await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12);
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, join(te.encode(text), new Uint8Array([2]))));
  return join(salt, new Uint8Array([0, 0, 16, 0, 65]), pub, data);
}
async function vapid(endpoint: string, pub: string, priv: JsonWebKey) {
  const head = b64(te.encode(JSON.stringify({ typ: "JWT", alg: "ES256" }))) + "." +
    b64(te.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 43200, sub: "mailto:" + (MAIL_USER || "admin@example.com") })));
  const k = await crypto.subtle.importKey("jwk", priv, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  return `vapid t=${head}.${b64(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, k, te.encode(head)))}, k=${pub}`;
}
async function push(s: any, x: any, pub: string, priv: JsonWebKey) {
  const w = words(x);
  const body = await encrypt(JSON.stringify({ title: w.urgent + w.ar, body: String(x.title).slice(0, 140), id: x.task_id }), s.p256dh, s.auth);
  const r = await fetch(s.endpoint, { method: "POST", body, headers: { TTL: "86400", Urgency: x.urgent ? "high" : "normal", "Content-Encoding": "aes128gcm",
    "Content-Type": "application/octet-stream", Authorization: await vapid(s.endpoint, pub, priv) } });
  await r.body?.cancel();
  if (r.status === 404 || r.status === 410) return s.endpoint;            // the device removed it
  if (!r.ok) console.error("push", r.status, new URL(s.endpoint).host);
  return "";
}

/* ---------- main ---------- */
Deno.serve(async (req) => {
  const key = req.headers.get("x-task-key") || "";
  if (!key) return new Response("Forbidden", { status: 403 });
  try {
    const q = await rpc("fbt_notify_claim", { p_key: key });
    if (!q.vapid_public) {                                                // first run: create this site's notification keys
      const k = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"]) as CryptoKeyPair;
      q.vapid_public = b64(await crypto.subtle.exportKey("raw", k.publicKey)); q.vapid_private = await crypto.subtle.exportKey("jwk", k.privateKey);
      await rpc("fbt_notify_vapid", { p_key: key, p_public: q.vapid_public, p_private: q.vapid_private });
    }
    if (!q.items.length) return Response.json({ sent: 0 });

    const noMail = !MAIL_USER || !MAIL_PASS ? "Gmail secrets not found: add GMAIL_USER and GMAIL_APP_PASSWORD" : "";
    if (noMail) console.error(noMail);
    const smtp = noMail ? null : nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, pool: true, maxConnections: 3, auth: { user: MAIL_USER, pass: MAIL_PASS } });
    const dead: string[] = [];
    const results = await Promise.all(q.items.map(async (x: any) => {
      const p = Promise.all(x.subs.map((s: any) => push(s, x, q.vapid_public, q.vapid_private).then((d) => { if (d) dead.push(d); }, (e) => console.error("push", e.message))));
      let mail = "none", error = "";
      if (x.email) {
        try {
          if (!smtp) throw new Error(noMail);
          const w = words(x);
          await smtp.sendMail({ from: { name: "First Brand", address: MAIL_USER }, to: x.email, subject: `${w.urgent}${w.ar}: ${x.title}`.replace(/[\r\n]+/g, " "),
            html: mailHtml(x, q.site_url || ""), text: `${w.ar} / ${w.en}\n\n${x.title}\n\n${x.body || ""}${q.site_url ? `\n\n${q.site_url}tasks.html#${x.task_id}` : ""}` });
          mail = "sent";
        } catch (e) { mail = "failed"; error = (e as Error).message; console.error("mail", error); }
      }
      await p;
      return { task_id: x.task_id, profile_id: x.profile_id, kind: x.kind, mail, error };
    }));
    smtp?.close();
    await rpc("fbt_notify_finish", { p_key: key, p_results: results, p_dead: dead });
    return Response.json({ sent: results.filter((r) => r.mail === "sent").length, failed: results.filter((r) => r.mail === "failed").length });
  } catch (e) { console.error(e); return new Response("Error", { status: 500 }); }
});
