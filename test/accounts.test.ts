import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

test("several accounts: each file is read and answered with the one that can open it", async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "figma-accounts-"));
  process.env.XDG_CONFIG_HOME = tmp;
  for (const k of ["FIGMA_TOKEN", "FIGMA_ACCESS_TOKEN", "FIGMA_API_KEY", "FIGMA_OAUTH_TOKEN", "FIGMA_BOT_TOKEN"]) delete process.env[k];
  const { saveToken, runAuthCli } = await import("../src/auth.js");
  const { figmaGet, figmaSend } = await import("../src/figma/rest.js");
  const names: Record<string, string> = { home: "Me", work: "Me at work", work2: "Me at work" };
  const files: Record<string, string[]> = { home: ["AAA"], work: ["BBB"], work2: ["BBB"] };
  const calls: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const token = new Headers(init?.headers).get("x-figma-token") ?? "";
    if (url.pathname === "/v1/me") return new Response(JSON.stringify({ handle: names[token] }));
    const file = url.pathname.split("/")[3];
    calls.push(`${init?.method ?? "GET"} ${token} ${file}`);
    return files[token]?.includes(file) ? new Response(JSON.stringify({ by: token })) : new Response("{}", { status: file === "BBB" ? 404 : 403 });
  }) as typeof fetch;
  const took = () => calls.splice(0);
  try {
    await saveToken("another", "home"); // the first one is the main one, whatever it was called
    await saveToken("another", "work");
    const get = (f: string) => figmaGet<{ by: string }>(`/v1/files/${f}/comments`, {}, undefined, { cache: false });
    assert.equal((await get("BBB")).by, "work");
    assert.deepEqual(took(), ["GET home BBB", "GET work BBB"]);
    await figmaSend("POST", "/v1/files/BBB/comments", { message: "hi" });
    assert.deepEqual(took(), ["POST work BBB"], "remembered, so nobody else is asked");
    assert.equal((await get("AAA")).by, "home");
    took();
    await assert.rejects(get("CCC"), /connect another Figma account/);
    assert.deepEqual(took(), ["GET home CCC", "GET work CCC"]);

    // A new token for the same account replaces the old one; the other account stays.
    await saveToken("another", "work2");
    const saved = () => JSON.parse(readFileSync(path.join(tmp, "figma-mcp-v2/credentials.json"), "utf8"));
    assert.deepEqual([saved().user, saved().others], ["Me", [{ token: "work2", user: "Me at work" }]]);
    assert.equal((await get("BBB")).by, "work2");
    took();

    // The bot never borrows the person's other accounts.
    process.env.FIGMA_BOT_TOKEN = "bot";
    await assert.rejects(figmaSend("POST", "/v1/files/BBB/comments", {}, undefined, "bot"));
    assert.deepEqual(took(), ["POST bot BBB"]);

    // Removing the main account promotes the next.
    assert.equal(await runAuthCli("logout", ["--account", "Me"]), 0);
    assert.deepEqual([saved().user, saved().others], ["Me at work", []]);
    assert.equal(await runAuthCli("logout", ["--account", "Nobody"]), 1);
  } finally {
    globalThis.fetch = real;
    delete process.env.FIGMA_BOT_TOKEN;
  }
});
