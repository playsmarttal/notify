const CODE = /^[A-Za-z0-9_-]{16,64}$/;

type Chat = { id: number; title?: string; first_name?: string; last_name?: string; username?: string };
type Update = { message?: { text?: string; chat: Chat } };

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

/** The chat that opened a link with this code, or null when nobody has yet. */
export async function findChat(code: string, env: NodeJS.ProcessEnv = process.env) {
  if (!CODE.test(code)) throw new Error("bad code");
  if (!env.TELEGRAM_BOT_TOKEN?.trim()) return null;
  // The newest 100. Telegram drops the older ones, which nothing here reads.
  const updates = await call<Update[]>("getUpdates", { offset: -100, limit: 100, timeout: 0 }, env);
  for (const { message } of updates.reverse()) {
    const [command, sent] = message?.text?.trim().split(/\s+/) ?? [];
    if (!message || sent !== code || !/^\/start(@\w+)?$/.test(command)) continue;
    const { chat } = message;
    const name = chat.title ?? [chat.first_name, chat.last_name].filter(Boolean).join(" ");
    return { id: String(chat.id), name: name || chat.username || String(chat.id) };
  }
  return null;
}
