import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const port = Number(process.env.PRIVATE_TEST_PORT ?? 3111);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const url = `http://127.0.0.1:${port}`;

test("a private email needs the service token and never touches the database", async () => {
  const env = {
    ...process.env,
    PORT: String(port),
    SERVICE_TOKEN: "test-token",
    // Nothing listens here, so any attempt to save the message would fail.
    DATABASE_URL: "postgres://nobody:none@127.0.0.1:1/none",
  };
  for (const key of ["SMTP_HOST", "RESEND_API_KEY"]) delete env[key as keyof typeof env];
  const child = spawn(path.join(root, "node_modules", ".bin", "tsx"), ["src/server.ts"], {
    cwd: root,
    stdio: "ignore",
    detached: true,
    env,
  });
  try {
    for (let i = 0; i < 40; i += 1) {
      if (await fetch(`${url}/health`).then((res) => res.ok, () => false)) break;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    const send = (headers: Record<string, string>) =>
      fetch(`${url}/send-private`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ sender: "a@example.com", to: "b@example.com", subject: "s", body: "secret" }),
      });
    assert.equal((await send({})).status, 401);
    const res = await send({ "x-service-token": "test-token" });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "simulated" });
  } finally {
    if (child.pid) process.kill(-child.pid, "SIGTERM");
    await new Promise((resolve) => child.once("exit", resolve));
  }
});
