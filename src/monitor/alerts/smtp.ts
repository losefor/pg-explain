/**
 * Minimal SMTP client (EHLO → STARTTLS → AUTH LOGIN → MAIL/RCPT/DATA), ~1 file,
 * zero deps (node:net + node:tls). Enough to deliver plain-text alert emails to a
 * company relay. Not a general mailer: no attachments, no OAuth2 (point OAuth shops
 * at a local relay), one text body.
 *
 * Security: credentials are refused over a plaintext connection unless the caller
 * opts in with allowInsecureAuth — AUTH LOGIN is base64, not encrypted, so sending
 * it before STARTTLS leaks the password. We upgrade whenever the server advertises
 * STARTTLS.
 */
import net from "node:net";
import tls from "node:tls";
import type { WebhookResult } from "./webhook.ts";

export interface SmtpConfig {
  host: string;
  port?: number; // default 587 (STARTTLS) or 465 (implicit TLS via secure:true)
  secure?: boolean; // implicit TLS from the first byte (port 465)
  user?: string;
  pass?: string;
  from: string;
  to: string | string[];
  allowInsecureAuth?: boolean; // send AUTH even without TLS — off by default
  rejectUnauthorized?: boolean; // TLS cert validation, default true
}

interface Reply {
  code: number;
  text: string;
}

/** Buffers a socket's bytes and hands back one complete SMTP reply per read(). */
function reader(sock: net.Socket) {
  let buf = "";
  let pending: { resolve: (r: Reply) => void; reject: (e: Error) => void } | null = null;
  const flush = () => {
    if (!pending) return;
    const lines = buf.split("\r\n");
    for (let i = 0; i < lines.length - 1; i++) {
      // A reply is complete on a line shaped "NNN " (space, not "-", after the code).
      if (/^\d{3} /.test(lines[i] ?? "")) {
        const code = Number((lines[i] ?? "").slice(0, 3));
        const text = lines.slice(0, i + 1).join("\n");
        buf = lines.slice(i + 1).join("\r\n");
        const p = pending;
        pending = null;
        p.resolve({ code, text });
        return;
      }
    }
  };
  sock.on("data", (d) => {
    buf += d.toString("utf8");
    flush();
  });
  const fail = (e: Error) => {
    if (pending) {
      pending.reject(e);
      pending = null;
    }
  };
  sock.on("error", fail);
  sock.on("close", () => fail(new Error("connection closed")));
  return (): Promise<Reply> =>
    new Promise((resolve, reject) => {
      pending = { resolve, reject };
      flush();
    });
}

const send = (sock: net.Socket, line: string): void => void sock.write(`${line}\r\n`);
const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");

/** Minimal address guard: an @ and no whitespace/CRLF or angle brackets. The
 *  security-critical check that blocks SMTP-command and email-header injection
 *  (a CR/LF in an address would split the protocol line). Not a full RFC validator. */
const isAddress = (a: string): boolean => a.includes("@") && !/[\s<>]/.test(a);

/** True if the EHLO reply advertises a capability keyword (e.g. "STARTTLS", "AUTH"). */
const advertises = (ehlo: string, kw: string): boolean =>
  ehlo.split("\n").some((l) => l.slice(4).toUpperCase().startsWith(kw));

/**
 * Deliver one plain-text email. Never throws — returns a WebhookResult so the caller
 * records it like any other channel. httpStatus is always null (SMTP has no HTTP code).
 */
export async function sendMail(
  cfg: SmtpConfig,
  subject: string,
  body: string,
  opts: { timeoutMs?: number } = {},
): Promise<WebhookResult> {
  const port = cfg.port ?? (cfg.secure ? 465 : 587);
  const rejectUnauthorized = cfg.rejectUnauthorized ?? true;
  const recipients = Array.isArray(cfg.to) ? cfg.to : [cfg.to];

  // Trust boundary: a CR/LF in an address injects SMTP commands (MAIL/RCPT) and
  // mail headers (From/To). Reject before opening any socket.
  const bad = [cfg.from, ...recipients].find((a) => !isAddress(a));
  if (bad !== undefined)
    return { ok: false, httpStatus: null, error: `invalid email address: ${JSON.stringify(bad)}` };

  let sock: net.Socket = cfg.secure
    ? tls.connect({ host: cfg.host, port, servername: cfg.host, rejectUnauthorized })
    : net.connect({ host: cfg.host, port });
  let read = reader(sock);
  let secure = !!cfg.secure;

  const timer = setTimeout(() => sock.destroy(new Error("SMTP timeout")), opts.timeoutMs ?? 15_000);
  const need = async (want: number): Promise<Reply> => {
    const r = await read();
    if (Math.floor(r.code / 100) !== Math.floor(want / 100))
      throw new Error(`SMTP ${r.code}: ${r.text.split("\n")[0]}`);
    return r;
  };

  try {
    await new Promise<void>((resolve, reject) => {
      sock.once("connect", resolve);
      sock.once("secureConnect", resolve); // implicit-TLS path fires this instead
      sock.once("error", reject);
    });
    await need(220); // greeting

    send(sock, `EHLO ${hostLabel(cfg.from)}`);
    let ehlo = (await need(250)).text;

    if (!secure && advertises(ehlo, "STARTTLS")) {
      send(sock, "STARTTLS");
      await need(220);
      sock = tls.connect({ socket: sock, servername: cfg.host, rejectUnauthorized });
      sock.on("error", () => {}); // floor listener: a late handshake error must never go unhandled
      await new Promise<void>((resolve, reject) => {
        sock.once("secureConnect", resolve);
        sock.once("error", reject);
      });
      secure = true;
      read = reader(sock);
      send(sock, `EHLO ${hostLabel(cfg.from)}`);
      ehlo = (await need(250)).text;
    }

    if (cfg.user && cfg.pass) {
      if (!secure && !cfg.allowInsecureAuth)
        throw new Error(
          "refusing to send credentials over a plaintext connection (set allowInsecureAuth to override)",
        );
      send(sock, "AUTH LOGIN");
      await need(334);
      send(sock, b64(cfg.user));
      await need(334);
      send(sock, b64(cfg.pass));
      await need(235);
    }

    send(sock, `MAIL FROM:<${cfg.from}>`);
    await need(250);
    for (const rcpt of recipients) {
      send(sock, `RCPT TO:<${rcpt}>`);
      await need(250);
    }
    send(sock, "DATA");
    await need(354);
    send(sock, message(cfg.from, recipients, subject, body));
    await need(250);
    send(sock, "QUIT");

    return { ok: true, httpStatus: null };
  } catch (err) {
    return { ok: false, httpStatus: null, error: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
    sock.destroy();
  }
}

function hostLabel(from: string): string {
  return from.split("@")[1] || "localhost";
}

/** Assemble RFC-5322 headers + body, dot-stuffed and terminated with the lone-dot line. */
function message(from: string, to: string[], subject: string, body: string): string {
  const headers = [
    `From: ${from}`,
    `To: ${to.join(", ")}`,
    `Subject: ${subject.replace(/[\r\n]/g, " ")}`,
    "Content-Type: text/plain; charset=utf-8",
    "MIME-Version: 1.0",
  ].join("\r\n");
  const dotStuffed = body.replace(/\r?\n/g, "\r\n").replace(/^\./gm, "..");
  return `${headers}\r\n\r\n${dotStuffed}\r\n.`;
}
