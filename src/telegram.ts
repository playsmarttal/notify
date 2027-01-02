import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const CODE = /^[A-Za-z0-9_-]{16,64}$/;

type Chat = { id: number; type?: string; title?: string; first_name?: string; last_name?: string; username?: string };
export type Update = { update_id?: number; message?: { text?: string; chat: Chat } };

async function call<T>(method: string, params: Record<string, unknown>, env: NodeJS.ProcessEnv): Promise<T> {
  const token = env.TELEGRAM_BOT_TOKEN!.trim();
  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    // The address holds the token, so the original error must not travel on.
    throw new Error("Telegram did not answer");
  }
  const json = (await response.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
  if (!response.ok || !json.ok) throw new Error(json.description ?? `Telegram ${response.status}`);
  return json.result as T;
}

/** The bot's own name, for building links to it. Null when no bot is set up. */
export async function botName(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  if (!env.TELEGRAM_BOT_TOKEN?.trim()) return null;
  return (await call<{ username: string }>("getMe", {}, env)).username;
}

/** Telegram sends this back with every message, so nobody else can post here. */
export function webhookSecret(env: NodeJS.ProcessEnv = process.env): string {
  return createHmac("sha256", env.TELEGRAM_BOT_TOKEN!.trim()).update("playsmart-webhook").digest("hex");
}

export function isFromTelegram(received: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!env.TELEGRAM_BOT_TOKEN?.trim() || !received) return false;
  const expected = Buffer.from(webhookSecret(env));
  const actual = Buffer.from(received);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Asks Telegram to send the bot's messages to this service. Needs a bot and a public address. */
export async function registerWebhook(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const address = env.RENDER_EXTERNAL_URL?.trim();
  if (!address || !env.TELEGRAM_BOT_TOKEN?.trim()) return false;
  await call(
    "setWebhook",
    { url: `${address}/telegram/webhook`, secret_token: webhookSecret(env), allowed_updates: ["message"] },
    env,
  );
  return true;
}

/** The code and the chat, when the message came from one of our links. */
export function startedFrom(update: Update): { codeHash: string; chatId: string; name: string } | null {
  const message = update.message;
  const [command, code, ...rest] = message?.text?.trim().split(/\s+/) ?? [];
  if (!message || rest.length > 0 || !/^\/start(@\w+)?$/.test(command ?? "") || !CODE.test(code ?? "")) return null;
  const { chat } = message;
  const name = chat.title ?? [chat.first_name, chat.last_name].filter(Boolean).join(" ");
  return {
    codeHash: createHash("sha256").update(code).digest("hex"),
    chatId: String(chat.id),
    name: (name || chat.username || String(chat.id)).slice(0, 120),
  };
}

export type Question = { updateId: number; chatId: number; text: string | null };

/** A message for the warehouse to answer. Only in a private chat: in a group, everyone would read the answer. */
export function questionFrom(update: Update): Question | null {
  const message = update.message;
  if (!message || message.chat.type !== "private" || update.update_id === undefined || startedFrom(update)) return null;
  return { updateId: update.update_id, chatId: message.chat.id, text: message.text?.trim() || null };
}

/** Telegram refuses longer messages. */
const MAX_TEXT = 4000;

/** Long answers are cut between lines where possible. */
export function splitText(text: string, max = MAX_TEXT): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const line = rest.lastIndexOf("\n", max);
    const cut = line > max / 2 ? line : max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  return rest ? [...parts, rest] : parts;
}

/** Answers in the chat that wrote to the bot. */
export async function reply(chatId: string, text: string, env: NodeJS.ProcessEnv = process.env) {
  for (const part of splitText(text)) await call("sendMessage", { chat_id: chatId, text: part }, env);
}

export async function showTyping(chatId: string, env: NodeJS.ProcessEnv = process.env) {
  await call("sendChatAction", { chat_id: chatId, action: "typing" }, env).catch(() => undefined);
}
