import assert from "node:assert/strict";
import { test } from "node:test";
import { botName, findChat } from "../src/telegram.ts";

const env = { TELEGRAM_BOT_TOKEN: "1:secret" } as NodeJS.ProcessEnv;
const CODE = "abcdefghijklmnop";

function answer(t: { mock: { method: typeof import("node:test").mock.method } }, result: unknown, ok = true) {
  t.mock.method(globalThis, "fetch", async () => Response.json({ ok, result, description: ok ? undefined : "Conflict" }, { status: ok ? 200 : 409 }));
}

test("finds the person or group that opened the link", async (t) => {
  answer(t, [
    { message: { text: `/start ${CODE}`, chat: { id: 7, first_name: "Dana" } } },
    { message: { text: "/start another-code-1234", chat: { id: 8, first_name: "Noa" } } },
    { edited_message: {} },
  ]);
  assert.deepEqual(await findChat(CODE, env), { id: "7", name: "Dana" });
  answer(t, [{ message: { text: `/start@bot ${CODE}`, chat: { id: -100, title: "Warehouse" } } }]);
  assert.deepEqual(await findChat(CODE, env), { id: "-100", name: "Warehouse" });
});

test("nobody is found before the link is opened, or from other messages", async (t) => {
  answer(t, [{ message: { text: CODE, chat: { id: 9, first_name: "X" } } }]);
  assert.equal(await findChat(CODE, env), null);
  await assert.rejects(findChat("short", env));
});

test("without a bot there is no name, and errors never show the token", async (t) => {
  assert.equal(await botName({} as NodeJS.ProcessEnv), null);
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("connect https://api.telegram.org/bot1:secret/getMe");
  });
  await assert.rejects(botName(env), (error: Error) => !error.message.includes("secret"));
});
