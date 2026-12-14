// Ismail – AI assistant server
// Serves the chat page and talks to Claude, keeping your API key secret.
// Features: streaming replies, web search, image / PDF / text-file reading,
// model choice, optional access code, rate limiting.

import "dotenv/config";
import express from "express";
import rateLimit from "express-rate-limit";
import Anthropic from "@anthropic-ai/sdk";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import crypto from "node:crypto";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;

if (!env.ANTHROPIC_API_KEY) {
  console.error("Missing ANTHROPIC_API_KEY. Copy .env.example to .env and add your key.");
  process.exit(1);
}

// ---------- Settings (from .env) ----------
const BOT_NAME = env.BOT_NAME || "Ismail";
const MODELS = {
  fast: env.MODEL_FAST || "claude-haiku-5-5",
  smart: env.MODEL_SMART || "claude-sonnet-5-5",
  best: env.MODEL_BEST || "claude-opus-5-5",
};
const ENABLED_MODELS = (env.ENABLED_MODELS || "fast,smart").split(",").map((s) => s.trim()).filter((k) => MODELS[k]);
const DEFAULT_MODEL = ENABLED_MODELS.includes(env.DEFAULT_MODEL) ? env.DEFAULT_MODEL : ENABLED_MODELS[0] || "fast";
const MAX_TOKENS = Number(env.MAX_TOKENS || 4096);
const WEB_SEARCH = (env.WEB_SEARCH || "on") !== "off";
const MAX_SEARCHES = Number(env.MAX_SEARCHES_PER_REPLY || 3);
const ACCESS_CODE = env.ACCESS_CODE || ""; // empty = anyone can use it
const PORT = Number(env.PORT || 3000);
const RATE_LIMIT = Number(env.RATE_LIMIT_PER_HOUR || 60);

// Limits that protect you from abuse and big bills
const MAX_MESSAGES = 40;            // history messages sent per request
const MAX_CHARS = 20000;            // longest typed message
const MAX_FILES = 5;                // attachments per message
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_FILE_CHARS = 150000;

const INSTRUCTIONS = readFileSync(path.join(__dirname, "instructions.md"), "utf8").replaceAll("{{NAME}}", BOT_NAME);
const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });

const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "60mb" }));
app.use(express.static(path.join(__dirname, "public")));

// ---------- Access code ----------
function codeOK(req) {
  if (!ACCESS_CODE) return true;
  const given = Buffer.from(String(req.get("x-access-code") || ""));
  const real = Buffer.from(ACCESS_CODE);
  return given.length === real.length && crypto.timingSafeEqual(given, real);
}

app.get("/api/config", (_req, res) => {
  res.json({
    name: BOT_NAME,
    models: ENABLED_MODELS,
    defaultModel: DEFAULT_MODEL,
    webSearch: WEB_SEARCH,
    needsCode: !!ACCESS_CODE,
  });
});

app.post("/api/check-code", rateLimit({ windowMs: 15 * 60 * 1000, limit: 20 }), (req, res) => {
  res.status(codeOK(req) ? 200 : 401).json({ ok: codeOK(req) });
});

// ---------- Cleaning what the browser sends ----------
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);
const b64Bytes = (s) => Math.floor((s.length * 3) / 4);

function cleanBlock(b) {
  if (!b || typeof b !== "object") return null;
  if (b.type === "text") {
    const t = String(b.text || "").slice(0, MAX_CHARS).trim();
    return t ? { type: "text", text: t } : null;
  }
  if (b.type === "image") {
    const mt = b.media_type, data = String(b.data || "");
    if (!IMAGE_TYPES.has(mt) || !data || b64Bytes(data) > MAX_FILE_BYTES) return null;
    return { type: "image", source: { type: "base64", media_type: mt, data } };
  }
  if (b.type === "pdf") {
    const data = String(b.data || "");
    if (!data || b64Bytes(data) > MAX_FILE_BYTES * 3) return null;
    return { type: "document", source: { type: "base64", media_type: "application/pdf", data }, title: String(b.name || "document.pdf").slice(0, 200) };
  }
  if (b.type === "textfile") {
    const t = String(b.text || "").slice(0, MAX_TEXT_FILE_CHARS);
    if (!t.trim()) return null;
    return { type: "text", text: `<file name="${String(b.name || "file.txt").replace(/[<>"]/g, "").slice(0, 200)}">\n${t}\n</file>` };
  }
  return null;
}

function cleanMessages(input) {
  if (!Array.isArray(input) || !input.length) return null;
  let msgs = input.slice(-MAX_MESSAGES).map((m) => {
    const role = m?.role === "assistant" ? "assistant" : "user";
    let blocks;
    if (typeof m?.content === "string") blocks = [cleanBlock({ type: "text", text: m.content })];
    else if (Array.isArray(m?.content)) {
      let files = 0;
      blocks = m.content.map((b) => {
        if (role === "assistant" && b?.type !== "text") return null;
        if (b?.type !== "text" && ++files > MAX_FILES) return null;
        return cleanBlock(b);
      });
    } else blocks = [];
    blocks = blocks.filter(Boolean);
    // put files before the question (works best for Claude)
    blocks.sort((a, b) => (a.type === "text" && !a.text.startsWith("<file")) - (b.type === "text" && !b.text.startsWith("<file")));
    return { role, content: blocks };
  }).filter((m) => m.content.length);

  while (msgs.length && msgs[0].role !== "user") msgs.shift();
  const merged = [];
  for (const m of msgs) {
    const last = merged[merged.length - 1];
    if (last && last.role === m.role) last.content.push(...m.content);
    else merged.push(m);
  }
  if (!merged.length || merged[merged.length - 1].role !== "user") return null;
  return merged;
}

// ---------- Chat ----------
// The reply is sent as one JSON object per line:
//   {"t":"text","v":"..."}      a piece of the answer
//   {"t":"search","q":"..."}    Ismail is searching the web
//   {"t":"sources","v":[...]}   pages found
//   {"t":"error","v":"..."}     something went wrong
const limiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: RATE_LIMIT,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "You've sent a lot of messages. Please wait a while and try again." },
});

app.post("/api/chat", limiter, async (req, res) => {
  if (!codeOK(req)) return res.status(401).json({ error: "Wrong or missing access code." });
  const messages = cleanMessages(req.body?.messages);
  if (!messages) return res.status(400).json({ error: "Invalid message." });
  const modelKey = ENABLED_MODELS.includes(req.body?.model) ? req.body.model : DEFAULT_MODEL;
  const useSearch = WEB_SEARCH && req.body?.webSearch !== false;

  const now = new Date();
  const system = INSTRUCTIONS +
    `\n\nToday's date is ${now.toDateString()} (server time ${now.toTimeString().slice(0, 5)}).` +
    (useSearch ? "\nYou can search the web. Use it for current events, prices, news, recent facts, or anything you're unsure about, and mention your sources." : "\nWeb search is off, so say when information might be out of date.");

  const params = { model: MODELS[modelKey], max_tokens: MAX_TOKENS, system, messages };
  if (useSearch) params.tools = [{ type: "web_search_20250305", name: "web_search", max_uses: MAX_SEARCHES }];

  res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("X-Accel-Buffering", "no");
  const send = (obj) => res.write(JSON.stringify(obj) + "\n");

  const stream = client.messages.stream(params);
  res.on("close", () => { if (!res.writableEnded) stream.abort(); });

  let searchInput = "";
  stream.on("streamEvent", (ev) => {
    if (ev.type === "content_block_start") {
      const cb = ev.content_block;
      if (cb.type === "text") send({ t: "text", v: "" });
      if (cb.type === "server_tool_use") { searchInput = ""; send({ t: "search", q: "" }); }
      if (cb.type === "web_search_tool_result" && Array.isArray(cb.content)) {
        send({ t: "sources", v: cb.content.filter((r) => r?.url).slice(0, 8).map((r) => ({ url: r.url, title: r.title || r.url })) });
      }
    } else if (ev.type === "content_block_delta") {
      if (ev.delta.type === "text_delta") send({ t: "text", v: ev.delta.text });
      if (ev.delta.type === "input_json_delta") searchInput += ev.delta.partial_json || "";
    } else if (ev.type === "content_block_stop" && searchInput) {
      try { send({ t: "search", q: JSON.parse(searchInput).query || "" }); } catch {}
      searchInput = "";
    }
  });

  try {
    const final = await stream.finalMessage();
    if (final.stop_reason === "max_tokens") send({ t: "text", v: "\n\n*(Reply cut short because it reached the length limit. Say \"continue\" for more.)*" });
    res.end();
  } catch (err) {
    if (res.writableEnded || err?.name === "APIUserAbortError") return;
    console.error("Claude API error:", err?.status, err?.message);
    const msg = err?.status === 529 || err?.status === 429
      ? "I'm very busy right now. Please try again in a minute."
      : err?.status === 400 && /too long|too large|prompt/i.test(err?.message || "")
        ? "This conversation or file is too large. Start a new chat or use a smaller file."
        : "Sorry, something went wrong on my side. Please try again.";
    if (!res.headersSent) res.status(500).json({ error: msg });
    else { send({ t: "error", v: msg }); res.end(); }
  }
});

app.get("/health", (_req, res) => res.json({ ok: true }));

app.listen(PORT, () => {
  console.log(`${BOT_NAME} is running at http://localhost:${PORT}`);
  console.log(`Models: ${ENABLED_MODELS.map((k) => `${k}=${MODELS[k]}`).join(", ")} | web search: ${WEB_SEARCH ? "on" : "off"} | access code: ${ACCESS_CODE ? "on" : "off"}`);
});
