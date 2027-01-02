import { createServer } from "node:http";
import postgres from "postgres";
import { requireServiceToken, serviceJson, warehouseBaseUrl } from "@playsmart/contract";
import {
  channelMode,
  deliverChannel,
  NOTIFY_CHANNELS,
  withNotifyRetry,
  type NotifyChannel,
  type NotifyPayload,
} from "./deliver.ts";
import {
  botName,
  isFromTelegram,
  questionFrom,
  registerWebhook,
  reply,
  showTyping,
  startedFrom,
  type Question,
  type Update,
} from "./telegram.ts";

const port = Number(process.env.PORT ?? 3010);

function db() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  return postgres(url, { max: 4, prepare: false });
}

const sql = db();

type OutboundRow = {
  id: string;
  kind: string;
  channel: string;
  sender: string;
  recipients: string;
  subject: string;
  body: string;
};

function recipientsOf(value: string): string[] {
  return value
    .split(/[,;\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

async function writeDeadLetter(kind: string, payload: string, error: string) {
  const [existing] = await sql<{ id: string; attempts: number }[]>`
    select id, attempts from dead_letters
    where kind = ${kind} and payload = ${payload} and status = 'open'
    limit 1
  `;
  if (existing) {
    await sql`update dead_letters set error = ${error}, attempts = ${existing.attempts + 1} where id = ${existing.id}`;
    return;
  }
  await sql`insert into dead_letters (kind, payload, error, attempts) values (${kind}, ${payload}, ${error}, 3)`;
}

async function deliverRow(row: OutboundRow, env: NodeJS.ProcessEnv) {
  const channel = row.channel as NotifyChannel;
  const payload: NotifyPayload = {
    kind: row.kind,
    channel,
    recipients: recipientsOf(row.recipients),
    subject: row.subject,
    body: row.body,
    sender: row.sender,
  };
  try {
    const delivered = await withNotifyRetry(() => deliverChannel(payload, env));
    const status = delivered.value.mode === "live" ? "sent" : "simulated";
    const error =
      delivered.value.providerId === "unverified-sender"
        ? "כתובת השולח אינה על דומיין מאומת. ההודעה נרשמה כהדמיה."
        : null;
    await sql`
      update outbound_messages
      set status = ${status}, attempts = ${delivered.attempts}, error = ${error}
      where id = ${row.id}
    `;
    return { status, error };
  } catch (error) {
    const message = error instanceof Error ? error.message : "notify failed";
    await sql`
      update outbound_messages
      set status = 'failed', attempts = 3, error = ${message}
      where id = ${row.id}
    `;
    await writeDeadLetter(
      `notify:${channel}`,
      JSON.stringify({
        kind: row.kind,
        channel,
        recipients: payload.recipients,
        subject: row.subject,
        body: row.body,
      }),
      message,
    );
    return { status: "failed", error: message };
  }
}

async function claimQueued(): Promise<OutboundRow | null> {
  const rows = await sql<OutboundRow[]>`
    update outbound_messages
    set status = 'sending'
    where id = (
      select id from outbound_messages
      where status = 'queued' and channel in ('email', 'telegram', 'whatsapp')
      order by created_at
      for update skip locked
      limit 1
    )
    returning id, kind, channel, sender, recipients, subject, body
  `;
  return rows[0] ?? null;
}

export async function drainNotices(fail?: string) {
  const env = { ...process.env, ...(fail ? { NOTIFY_FAIL: fail } : {}) };
  let processed = 0;
  while (true) {
    const row = await claimQueued();
    if (!row) break;
    await deliverRow(row, env);
    processed += 1;
  }
  return processed;
}

async function replay(payload: NotifyPayload) {
  const [row] = await sql<OutboundRow[]>`
    insert into outbound_messages (kind, channel, sender, recipients, subject, body, status, attempts)
    values (
      ${payload.kind},
      ${payload.channel},
      ${payload.sender || process.env.EMAIL_SENDER || "warehouse@playsmart.local"},
      ${payload.recipients.join(", ")},
      ${payload.subject},
      ${payload.body},
      'sending',
      1
    )
    returning id, kind, channel, sender, recipients, subject, body
  `;
  return deliverRow(row, process.env);
}

/**
 * Sends one email and saves nothing: no message row and no dead letter. For
 * sign-in links, which staff could otherwise read on the notices screen.
 */
async function sendPrivate(input: { sender?: string; to: string; subject: string; body: string }) {
  const { value } = await withNotifyRetry(() =>
    deliverChannel({
      kind: "private",
      channel: "email",
      recipients: [input.to],
      subject: input.subject,
      body: input.body,
      sender: input.sender || process.env.EMAIL_SENDER || "warehouse@playsmart.local",
    }),
  );
  return { status: value.mode === "live" && value.providerId !== "unverified-sender" ? "sent" : "simulated" };
}

/**
 * Saves who opened one of our links. Each link works once. A link made for a
 * user also saves the ID on that user, so nobody has to type it.
 */
async function connectChat(update: Update) {
  const started = startedFrom(update);
  if (!started) return;
  const connected = await sql.begin(async (tx) => {
    const [link] = await tx<{ user_id: string | null }[]>`
      update telegram_links
      set chat_id = ${started.chatId}, chat_name = ${started.name}, used_at = now()
      where code_hash = ${started.codeHash} and used_at is null and expires_at > now()
      returning user_id
    `;
    if (link?.user_id) {
      const saved = await tx`
        insert into user_details (user_id, telegram)
        select id, ${started.chatId} from users where id = ${link.user_id} and active
        on conflict (user_id) do update set telegram = excluded.telegram, updated_at = now()
        returning user_id
      `;
      if (saved.length === 0) return false;
      await tx`
        insert into audit_events (user_id, action, entity_type, entity_id, detail)
        values (${link.user_id}, 'telegram_connected', 'user', ${link.user_id}, ${started.name})
      `;
    }
    return Boolean(link);
  });
  // Already saved, so an answer that fails must not make Telegram send the message again.
  await reply(
    started.chatId,
    connected ? "החיבור הצליח. התראות המחסן יגיעו לכאן." : "הקישור כבר נוצל או שפג תוקפו. בקשו קישור חדש ממנהל המערכת.",
  ).catch((error) => console.error("telegram answer was not sent", error));
}

const questionsOn = () => Boolean(process.env.WAREHOUSE_URL?.trim());

/** Long enough for a sleeping warehouse service to wake up and for a slow answer. */
const ANSWER_MS = 150_000;

/** The warehouse knows who this is and what they may see. This service only carries the words. */
async function passQuestion(question: Question) {
  const chatId = String(question.chatId);
  if (!questionsOn()) {
    console.error("question was not answered: WAREHOUSE_URL is not set");
    await reply(chatId, "קיבלתי, אבל מענה לשאלות עדיין לא הופעל. ההתראות ממשיכות להגיע לכאן.").catch((error) =>
      console.error("telegram answer was not sent", error),
    );
    return;
  }
  void showTyping(chatId);
  // Telegram shows "typing" for about five seconds at a time.
  const typing = setInterval(() => void showTyping(chatId), 4500);
  try {
    const { text } = await serviceJson<{ text: string | null }>(`${warehouseBaseUrl()}/api/agent/ask`, {
      method: "POST",
      body: JSON.stringify(question),
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    if (text) await reply(chatId, text);
  } catch (error) {
    console.error("question was not answered", error instanceof Error ? error.message : error);
    await reply(chatId, "לא הצלחתי לענות כרגע. נסו שוב בעוד רגע.").catch(() => undefined);
  } finally {
    clearInterval(typing);
  }
}

function readBody(req: import("node:http").IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk as Buffer));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(res: import("node:http").ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    if (req.method === "GET" && url.pathname === "/health") {
      // Shows which version is live and what is switched on. Never the values themselves.
      send(res, 200, {
        ok: true,
        service: "playsmart-notify",
        version: process.env.RENDER_GIT_COMMIT?.slice(0, 7) ?? null,
        telegram: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim()),
        questions: questionsOn(),
      });
      return;
    }
    // Telegram cannot send our service token. It sends its own secret instead.
    if (req.method === "POST" && url.pathname === "/telegram/webhook") {
      if (!isFromTelegram(req.headers["x-telegram-bot-api-secret-token"] as string | undefined)) {
        send(res, 401, { error: "not from Telegram" });
        return;
      }
      const update = JSON.parse(await readBody(req)) as Update;
      await connectChat(update);
      send(res, 200, { ok: true });
      // After the answer to Telegram, which would otherwise send the message again.
      const question = questionFrom(update);
      if (question) void passQuestion(question);
      return;
    }
    requireServiceToken({ headers: { get: (name) => req.headers[name] as string | undefined ?? null } });
    if (req.method === "GET" && url.pathname === "/status") {
      send(res, 200, {
        channels: NOTIFY_CHANNELS.map((channel) => ({ channel, mode: channelMode(channel) })),
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/drain") {
      const raw = await readBody(req);
      const body = raw ? (JSON.parse(raw) as { fail?: string }) : {};
      const allowFail = process.env.ALLOW_TEST_OVERRIDES === "1";
      send(res, 200, { processed: await drainNotices(allowFail ? body.fail : undefined) });
      return;
    }
    if (req.method === "GET" && url.pathname === "/telegram/bot") {
      send(res, 200, { username: await botName() });
      return;
    }
    if (req.method === "POST" && url.pathname === "/send-private") {
      send(res, 200, await sendPrivate(JSON.parse(await readBody(req))));
      return;
    }
    if (req.method === "POST" && url.pathname === "/replay") {
      const payload = JSON.parse(await readBody(req)) as NotifyPayload;
      send(res, 200, await replay(payload));
      return;
    }
    send(res, 404, { error: "not found" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    send(res, message.includes("service token") ? 401 : 500, { error: message });
  }
});

server.listen(port, "0.0.0.0", () => {
  console.log(`playsmart-notify listening on ${port}`);
  if (!questionsOn()) console.log("questions to the bot are off: WAREHOUSE_URL is not set");
  registerWebhook().catch((error) => console.error("telegram webhook was not set", error));
});

if (process.env.ALLOW_TEST_OVERRIDES !== "1") {
  setInterval(() => {
    drainNotices().catch((error) => console.error(error));
  }, 500);
}
