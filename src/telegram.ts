import { normalizeTelegramChatId } from "./deliver.ts";

const TELEGRAM_TIMEOUT_MS = 8_000;

export type TelegramUpdate = {
  message?: {
    text?: string;
    chat?: { id?: number | string; type?: string; title?: string; username?: string };
  };
  channel_post?: {
    text?: string;
    chat?: { id?: number | string; type?: string; title?: string; username?: string };
  };
};

export function parseRecipientList(value: string | null | undefined): string[] {
  return (value ?? "")
    .split(/[,;\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function mergeChatIds(existing: string | null | undefined, chatId: string): string {
  const ids = parseRecipientList(existing);
  if (!ids.includes(chatId)) ids.push(chatId);
  return ids.join(", ");
}

export function removeChatId(existing: string | null | undefined, chatId: string): string {
  return parseRecipientList(existing)
    .filter((item) => item !== chatId)
    .join(", ");
}

export function telegramCommand(text: string | undefined): "start" | "stop" | null {
  const value = (text ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (value === "/start" || value.startsWith("/start@")) return "start";
  if (value === "/stop" || value.startsWith("/stop@")) return "stop";
  return null;
}

export function chatIdFromUpdate(update: TelegramUpdate): string | null {
  const chat = update.message?.chat ?? update.channel_post?.chat;
  if (chat?.id == null) return null;
  return normalizeTelegramChatId(String(chat.id));
}

export function commandFromUpdate(update: TelegramUpdate): "start" | "stop" | null {
  return telegramCommand(update.message?.text ?? update.channel_post?.text);
}

export function webhookSecretOk(
  header: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const expected = env.TELEGRAM_WEBHOOK_SECRET?.trim() ?? "";
  if (!expected) return false;
  return (header ?? "") === expected;
}

async function telegramApi(
  method: string,
  body: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
) {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not set");
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
  });
  const json = (await response.json().catch(() => ({}))) as {
    ok?: boolean;
    description?: string;
    result?: unknown;
  };
  if (!response.ok || json.ok === false) {
    throw new Error(json.description ?? `Telegram ${response.status}`);
  }
  return json.result;
}

export async function telegramBotInfo(env: NodeJS.ProcessEnv = process.env) {
  if (!env.TELEGRAM_BOT_TOKEN?.trim()) {
    return { configured: false, username: null as string | null };
  }
  const result = (await telegramApi("getMe", {}, env)) as { username?: string };
  return { configured: true, username: result.username ?? null };
}

export async function sendTelegramText(
  chatId: string,
  text: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  await telegramApi("sendMessage", { chat_id: chatId, text }, env);
}

export async function registerTelegramWebhook(env: NodeJS.ProcessEnv = process.env) {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const publicUrl = env.NOTIFY_PUBLIC_URL?.trim().replace(/\/$/, "");
  const secret = env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (!token || !publicUrl || !secret) return { registered: false };
  await telegramApi(
    "setWebhook",
    {
      url: `${publicUrl}/telegram/webhook`,
      secret_token: secret,
      allowed_updates: ["message", "channel_post"],
    },
    env,
  );
  return { registered: true, url: `${publicUrl}/telegram/webhook` };
}
