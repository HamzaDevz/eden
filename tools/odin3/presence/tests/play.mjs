// Run against an isolated wrangler dev instance with node --env-file=.dev.vars tests/play.mjs
import assert from "node:assert/strict";
import { once } from "node:events";
import { createRequire } from "node:module";
const WS = createRequire(import.meta.url)("ws");
const base = "http://127.0.0.1:8793";
const admin = process.env.ADMIN;
async function post(path, body, token = admin) {
	const res = await fetch(base + "/api/" + path, { method: "POST", headers: { Authorization: "Bearer " + token }, body: JSON.stringify(body) });
	assert.equal(res.status, 200, path);
	return res.json();
}
const consoleKey = (await post("console", { name: "Test" })).token;
const app = (await post("join", { key: process.env.KEY, name: "Test guest" })).token;
const line = (path, key) => new WS(base.replace("http", "ws") + "/api/" + path, path === "host" ? [] : [path, key], { origin: base, headers: { Authorization: "Bearer " + key } });
const open = async (path, key) => {
	const ws = line(path, key);
	await once(ws, "open");
	return ws;
};
const denied = async (path, key) => {
	const ws = line(path, key);
	const [, res] = await once(ws, "unexpected-response");
	assert.equal(res.statusCode, 403);
	res.destroy();
};
await denied("play", app);
await denied("play", consoleKey);
await denied("host", app);
await post("accept", { id: (await post("people", {})).requests.find(r => r.name === "Test guest").id });
const unavailable = line("play", app);
assert.equal((await once(unavailable, "close"))[0], 4404);
const host = await open("host", consoleKey);
const idle = line("play", app);
assert.equal((await once(idle, "close"))[0], 4404);
await post("presence", { game: "Test", system: "Switch" }, consoleKey);
const guest = await open("play", app);
const busy = line("play", app);
assert.equal((await once(busy, "close"))[0], 4409);
async function forward(from, to, data, expected) {
	const got = once(to, "message");
	from.send(data);
	const [message, binary] = await got;
	assert.deepEqual(binary ? message : message.toString(), expected);
}
await forward(guest, host, "v=0\r\n", "offer 127.0.0.1\nv=0\r\n");
await forward(host, guest, "answer", "answer");
await forward(guest, host, "relay opus first", "relay opus first");
await forward(host, guest, Buffer.from([1, 2]), Buffer.from([1, 2]));
await forward(guest, host, Buffer.alloc(4), Buffer.alloc(4));
const closed = Promise.all([once(host, "close"), once(guest, "close")]);
await post("leave", {}, app);
await closed;
await denied("play", app);
await post("leave", {}, consoleKey);
console.log("Playback access, single seat, signaling, fallback and revocation passed");
