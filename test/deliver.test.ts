import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canSendLiveResend,
  channelMode,
  channelStatus,
  deliverChannel,
  injectedFailure,
  isPermanentNotifyError,
  normalizeTelegramChatId,
  normalizeWhatsAppPhone,
  resolveEmailSender,
} from "../src/deliver.ts";
import {
  chatIdFromUpdate,
  commandFromUpdate,
  mergeChatIds,
  removeChatId,
  telegramCommand,
  webhookSecretOk,
} from "../src/telegram.ts";

test("Israeli WhatsApp numbers normalize to 972", () => {
  assert.equal(normalizeWhatsAppPhone("050-0000010"), "972500000010");
  assert.equal(normalizeWhatsAppPhone("972500000010"), "972500000010");
  assert.equal(normalizeWhatsAppPhone("123"), null);
});

test("Telegram chat ids accept numeric ids and channel usernames", () => {
  assert.equal(normalizeTelegramChatId(" 123456 "), "123456");
  assert.equal(normalizeTelegramChatId("-100123"), "-100123");
  assert.equal(normalizeTelegramChatId("@playsmart_ops"), "@playsmart_ops");
  assert.equal(normalizeTelegramChatId("ops"), null);
});

test("notification adapters stay simulated until host secrets exist", () => {
  assert.equal(channelMode("email", {}), "simulated");
  assert.equal(channelMode("email", { SMTP_HOST: "smtp.example" }), "live");
  assert.equal(channelMode("telegram", { TELEGRAM_BOT_TOKEN: "token" }), "live");
  assert.equal(channelMode("whatsapp", { WHATSAPP_TOKEN: "t" }), "simulated");
  assert.equal(
    channelMode("whatsapp", { WHATSAPP_TOKEN: "t", WHATSAPP_PHONE_NUMBER_ID: "1" }),
    "live",
  );
  assert.equal(injectedFailure("telegram", { NOTIFY_FAIL: "telegram,whatsapp" }), true);
  assert.equal(injectedFailure("email", { NOTIFY_FAIL: "telegram" }), false);
  assert.equal(channelStatus("telegram", {}).reason, "חסר TELEGRAM_BOT_TOKEN");
});

test("Resend stays off for unverified public or local sender domains", () => {
  assert.equal(canSendLiveResend("warehouse@playsmart.local"), false);
  assert.equal(canSendLiveResend("ops@example.com"), false);
  assert.equal(canSendLiveResend("ops@gmail.com"), false);
  assert.equal(canSendLiveResend("warehouse@playsmart.co.il"), true);
  assert.equal(isPermanentNotifyError("Resend 403: The example.com domain is not verified"), true);
  assert.equal(isPermanentNotifyError("Connection timeout"), false);
});

test("EMAIL_FROM overrides the warehouse sender address", () => {
  assert.equal(
    resolveEmailSender("warehouse@playsmart.local", { EMAIL_FROM: "warehouse@playsmart.co.il" }),
    "warehouse@playsmart.co.il",
  );
  assert.equal(resolveEmailSender("ops@playsmart.co.il", {}), "ops@playsmart.co.il");
});

test("live email uses Resend with the resolved sender", async () => {
  const calls: Array<{ url: string; body: unknown }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(JSON.stringify({ id: "email_123" }), { status: 200 });
  }) as typeof fetch;
  try {
    const result = await deliverChannel(
      {
        kind: "test_notice",
        channel: "email",
        recipients: ["ops@playsmart.co.il"],
        subject: "בדיקה",
        body: "שלום",
        sender: "warehouse@playsmart.local",
      },
      { RESEND_API_KEY: "re_test", EMAIL_FROM: "warehouse@playsmart.co.il" },
    );
    assert.equal(result.mode, "live");
    assert.equal(result.providerId, "email_123");
    assert.equal(calls[0]?.url, "https://api.resend.com/emails");
    assert.deepEqual(calls[0]?.body, {
      from: "warehouse@playsmart.co.il",
      to: ["ops@playsmart.co.il"],
      subject: "בדיקה",
      text: "שלום",
    });
  } finally {
    globalThis.fetch = original;
  }
});

test("live Telegram posts each chat id to sendMessage", async () => {
  const calls: Array<{ url: string; body: unknown }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")) });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;
  try {
    const result = await deliverChannel(
      {
        kind: "test_notice",
        channel: "telegram",
        recipients: ["111", "@playsmart_ops"],
        subject: "בדיקה",
        body: "שלום",
        sender: "warehouse@playsmart.local",
      },
      { TELEGRAM_BOT_TOKEN: "bot-token" },
    );
    assert.equal(result.mode, "live");
    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.url, "https://api.telegram.org/botbot-token/sendMessage");
    assert.deepEqual(calls[0]?.body, { chat_id: "111", text: "בדיקה\nשלום" });
    assert.deepEqual(calls[1]?.body, { chat_id: "@playsmart_ops", text: "בדיקה\nשלום" });
  } finally {
    globalThis.fetch = original;
  }
});

test("Telegram /start registers a chat and /stop removes it", () => {
  assert.equal(telegramCommand("/start"), "start");
  assert.equal(telegramCommand("/start@PlaySmartBot"), "start");
  assert.equal(telegramCommand("/stop now"), "stop");
  assert.equal(commandFromUpdate({ message: { text: "/start", chat: { id: 42 } } }), "start");
  assert.equal(chatIdFromUpdate({ message: { chat: { id: 42 } } }), "42");
  assert.equal(mergeChatIds("11", "42"), "11, 42");
  assert.equal(mergeChatIds("42", "42"), "42");
  assert.equal(removeChatId("11, 42", "42"), "11");
  assert.equal(webhookSecretOk("secret", { TELEGRAM_WEBHOOK_SECRET: "secret" }), true);
  assert.equal(webhookSecretOk("nope", { TELEGRAM_WEBHOOK_SECRET: "secret" }), false);
  assert.equal(webhookSecretOk("secret", {}), false);
});
