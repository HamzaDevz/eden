// node tests/live.mjs <origin> <key> [full]: joins the group, subscribes through Mozilla's real push
// service and reads what arrives. "full" also plays a game for real: 70 s, then its end, 4 min in all.
import assert from "node:assert";
import crypto from "node:crypto";

const [origin, key, full] = process.argv.slice(2);
const b64 = (b) => Buffer.from(b).toString("base64url");
const started = Date.now();
const log = (...a) => console.log(`${((Date.now() - started) / 1e3).toFixed(1)}s`, ...a);
async function api(path, body, token) {
	const answer = await fetch(`${origin}/api/${path}`, { method: "POST", body: JSON.stringify(body), headers: { Authorization: `Bearer ${token}` } });
	const data = await answer.json();
	if (!answer.ok) throw new Error(`${path}: ${answer.status} ${data.error}`);
	return data;
}
const ecdh = crypto.createECDH("prime256v1");
ecdh.generateKeys();
const auth = crypto.randomBytes(16);

function open(data) {
	const body = Buffer.from(data, "base64url");
	const salt = body.subarray(0, 16);
	const theirs = body.subarray(21, 21 + body[20]);
	const hkdf = (secret, s, info, n) => Buffer.from(crypto.hkdfSync("sha256", secret, s, info, n));
	const ikm = hkdf(ecdh.computeSecret(theirs), auth, Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), theirs]), 32);
	const sealed = body.subarray(21 + body[20]);
	const aes = crypto.createDecipheriv("aes-128-gcm", hkdf(ikm, salt, "Content-Encoding: aes128gcm\0", 16), hkdf(ikm, salt, "Content-Encoding: nonce\0", 12));
	aes.setAuthTag(sealed.subarray(-16));
	const plain = Buffer.concat([aes.update(sealed.subarray(0, -16)), aes.final()]);
	return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)));
}

const messages = [];
let waiting;
const heard = () => new Promise((resolve) => (messages.length ? resolve(messages.shift()) : (waiting = resolve)));
const mozilla = new WebSocket("wss://push.services.mozilla.com/");
const registered = Promise.withResolvers();
mozilla.onmessage = ({ data }) => {
	const m = JSON.parse(data);
	if (m.messageType === "hello") mozilla.send(JSON.stringify({ messageType: "register", channelID: crypto.randomUUID(), key: vapid }));
	if (m.messageType === "register") registered.resolve(m.pushEndpoint);
	if (m.messageType === "notification") {
		mozilla.send(JSON.stringify({ messageType: "ack", updates: [{ channelID: m.channelID, version: m.version, code: 100 }] }));
		const message = open(m.data);
		log("notification", message);
		if (waiting) waiting = void waiting(message);
		else messages.push(message);
	}
};

await assert.rejects(api("join", { key: "wrong", name: "X" }), /403/);
const { token } = await api("join", { key, name: "Essai" });
const states = [];
let vapid;
const live = new WebSocket(`${origin.replace("http", "ws")}/api/live`, ["quijoue", token]);
await new Promise((resolve) => (live.onmessage = ({ data }) => {
	states.push(JSON.parse(data));
	resolve();
}));
vapid = states[0].vapid;
if (mozilla.readyState !== 1) await new Promise((resolve) => (mozilla.onopen = resolve));
mozilla.send(JSON.stringify({ messageType: "hello", use_webpush: true, uaid: "", broadcasts: {} }));
const endpoint = await registered.promise;
await api("push", { endpoint, keys: { p256dh: b64(ecdh.getPublicKey()), auth: b64(auth) } }, token);
assert.equal((await heard()).title, "C'est activé");

const console_ = (await api("join", { key, name: "Console d'essai", console: true })).token;
const game = (name) => api("presence", { game: name, system: "Nintendo Switch" }, console_);
await game("Jeu d'essai");
await new Promise((r) => setTimeout(r, 300));
assert.equal(states.at(-1).people.find((p) => p.name === "Console d'essai").game, "Jeu d'essai");
await assert.rejects(api("presence", { game: "X" }, token), /403/);

const { code } = await api("code", {}, token);
const pair = await api("pair", { code });
assert.equal(pair.app, `${origin}/g/${key}`);
await assert.rejects(api("pair", { code }), /403/);
log("joined, live, notified, paired");

if (full) {
	setTimeout(() => game("Jeu d'essai"), 60e3);
	const start = await heard();
	assert.deepEqual([start.title, start.body], ["Jeu d'essai", "Ça joue sur Console d'essai"]);
	setTimeout(() => game(null), 15e3);
	const end = await heard();
	assert.equal(end.title, "Fini : Jeu d'essai");
	log("started and finished");
} else await game(null);
process.exit(0);
