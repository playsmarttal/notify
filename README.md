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

## Checks

```bash
npm test
```
