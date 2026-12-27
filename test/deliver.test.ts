import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canSendLiveResend,
  channelMode,
  injectedFailure,
  isPermanentNotifyError,
  normalizeWhatsAppPhone,
} from "../src/deliver.ts";

test("Israeli WhatsApp numbers normalize to 972", () => {
  assert.equal(normalizeWhatsAppPhone("050-0000010"), "972500000010");
  assert.equal(normalizeWhatsAppPhone("972500000010"), "972500000010");
  assert.equal(normalizeWhatsAppPhone("123"), null);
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
});

test("Resend stays off for unverified public or local sender domains", () => {
  assert.equal(canSendLiveResend("warehouse@playsmart.local"), false);
  assert.equal(canSendLiveResend("ops@example.com"), false);
  assert.equal(canSendLiveResend("ops@gmail.com"), false);
  assert.equal(canSendLiveResend("warehouse@playsmart.co.il"), true);
  assert.equal(isPermanentNotifyError("Resend 403: The example.com domain is not verified"), true);
  assert.equal(isPermanentNotifyError("Connection timeout"), false);
});
