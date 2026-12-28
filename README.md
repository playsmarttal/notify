# PlaySmart Notify

Delivers warehouse email, Telegram, and WhatsApp notices. Talks to Postgres for the outbound queue. Does not import warehouse domain code.

This service depends on [`@playsmart/contract`](https://github.com/playsmarttal/contract) (`github:playsmarttal/contract`). It talks to other PlaySmart processes over HTTP.

## Local setup

```bash
cp .env.example .env
npm install
npm start
```

Health check: `GET /health` on port 3010.

## Live email

Set either SMTP or Resend on this service only.

- SMTP: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM` or `EMAIL_FROM`
- Resend: `RESEND_API_KEY` and `EMAIL_FROM` on a verified domain

The warehouse sender setting is used when `EMAIL_FROM` and `SMTP_FROM` are empty. A `.local` or public mailbox sender cannot send through Resend.

Warehouse recipients stay in settings: `gift_notice_recipients` and `ops_notice_recipients`.

## Live Telegram

1. Create a bot with BotFather and set `TELEGRAM_BOT_TOKEN`.
2. Set `TELEGRAM_WEBHOOK_SECRET` and `NOTIFY_PUBLIC_URL` to this service URL.
3. Recipients open the bot and send `/start`. The chat id is stored in `telegram_chat_ids`. `/stop` removes it.

Chat ids can also be pasted into the warehouse Telegram setting.

## Checks

```bash
npm test
```
