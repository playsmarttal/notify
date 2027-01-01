import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { botName, isFromTelegram, questionFrom, registerWebhook, splitText, startedFrom, webhookSecret } from "../src/telegram.ts";

const env = { TELEGRAM_BOT_TOKEN: "1:secret", RENDER_EXTERNAL_URL: "https://notify.test" } as NodeJS.ProcessEnv;
const CODE = "abcdefghijklmnopqrstuvwx";

test("reads who opened a link, in a private chat and in a group", () => {
  const codeHash = createHash("sha256").update(CODE).digest("hex");
  const from = (text: string, chat: Record<string, unknown>) => startedFrom({ message: { text, chat } } as never);
  assert.deepEqual(from(`/start ${CODE}`, { id: 7, first_name: "Dana", last_name: "Levi" }), { codeHash, chatId: "7", name: "Dana Levi" });
  assert.deepEqual(from(`/start@bot ${CODE}`, { id: -100, title: "Warehouse" }), { codeHash, chatId: "-100", name: "Warehouse" });
  for (const text of [CODE, "/start", "/start short", `/stop ${CODE}`, `/start ${CODE} more`]) {
    assert.equal(from(text, { id: 9, first_name: "X" }), null);
  }
  assert.equal(startedFrom({}), null);
});

test("accepts only messages with Telegram's secret", () => {
  assert.equal(isFromTelegram(webhookSecret(env), env), true);
  for (const wrong of [undefined, "", "x", webhookSecret({ TELEGRAM_BOT_TOKEN: "2:other" } as NodeJS.ProcessEnv)]) {
    assert.equal(isFromTelegram(wrong, env), false);
  }
  assert.equal(isFromTelegram("x", {} as NodeJS.ProcessEnv), false);
});

test("registers its own address, and only with a bot", async (t) => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    calls.push(String(init.body));
    return Response.json({ ok: true, result: true });
  });
  assert.equal(await registerWebhook(env), true);
  assert.equal(JSON.parse(calls[0]).url, "https://notify.test/telegram/webhook");
  assert.equal(await registerWebhook({ RENDER_EXTERNAL_URL: "https://notify.test" } as NodeJS.ProcessEnv), false);
  assert.equal(calls.length, 1);
});

test("without a bot there is no name, and errors never show the token", async (t) => {
  assert.equal(await botName({} as NodeJS.ProcessEnv), null);
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("connect https://api.telegram.org/bot1:secret/getMe");
  });
  await assert.rejects(botName(env), (error: Error) => !error.message.includes("secret"));
});

test("passes on private messages, but not links or groups", () => {
  const from = (text: string | undefined, type = "private") =>
    questionFrom({ update_id: 1, message: { text, chat: { id: 7, type } } });
  assert.deepEqual(from(" כמה יש? "), { updateId: 1, chatId: 7, text: "כמה יש?" });
  assert.deepEqual(from("/start"), { updateId: 1, chatId: 7, text: "/start" });
  assert.deepEqual(from(undefined), { updateId: 1, chatId: 7, text: null });
  assert.equal(from(`/start ${CODE}`), null);
  assert.equal(from("כמה יש?", "group"), null);
  assert.equal(questionFrom({ update_id: 1 }), null);
});

test("cuts long answers between lines", () => {
  assert.deepEqual(splitText("aaaa\nbbbb", 6), ["aaaa", "bbbb"]);
  assert.deepEqual(splitText("abcdefgh", 3), ["abc", "def", "gh"]);
  assert.deepEqual(splitText("  "), []);
});
