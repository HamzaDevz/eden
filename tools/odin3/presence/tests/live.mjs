// node tests/live.mjs <origin> <key>: with the link alone, asks to come in and tries every door. Safe online.
// node tests/live.mjs <origin> <key> <admin> [full]: on a local server only, since it takes the group over.
// Accepts, refuses, sends away, and reads the notifications through Mozilla's real push service. "full"
// also plays a game for real: 70 s, then its end, 4 min in all.
import assert from "node:assert";
import crypto from "node:crypto";

// A name of its own each time: the server keeps the pictures of the games it knows
const GAME = `Jeu d'essai ${Date.now()}`;
const [origin, key, admin, full] = process.argv.slice(2);
const b64 = (b) => Buffer.from(b).toString("base64url");
const started = Date.now();
const log = (...a) => console.log(`${((Date.now() - started) / 1e3).toFixed(1)}s`, ...a);
async function api(path, body, token) {
	const answer = await fetch(`${origin}/api/${path}`, { method: "POST", body: JSON.stringify(body), headers: { Authorization: `Bearer ${token}` } });
	const data = await answer.json();
	if (!answer.ok) throw new Error(`${path}: ${answer.status} ${data.error}`);
	return data;
}
async function until(condition) {
	for (let i = 0; !condition(); i++) {
		assert(i < 50, `never: ${condition}`);
		await new Promise((r) => setTimeout(r, 100));
	}
}
// Nobody made for the test stays in the group, even when it fails
const tokens = [];
process.on("uncaughtException", async (error) => {
	console.error(error);
	for (const t of tokens) await api("leave", {}, t).catch(() => {});
	process.exit(1);
});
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

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const hang = (body, token) => fetch(`${origin}/api/art?kind=cover`, { method: "POST", body, headers: { Authorization: `Bearer ${token}`, "Content-Type": "image/png" } });
const refused = (path, body, token, status) => assert.rejects(api(path, body, token), new RegExp(`${path}: ${status}`));
function line(token) {
	const heard = { states: [] };
	const socket = new WebSocket(`${origin.replace("http", "ws")}/api/live`, ["quijoue", token]);
	socket.onmessage = ({ data }) => {
		const news = JSON.parse(data);
		if (news.gone) heard.closed = news.gone;
		else heard.states.push(news);
	};
	socket.onclose = ({ code }) => (heard.closed ??= code);
	return heard;
}
async function ask(name) {
	const { token } = await api("join", { key, name });
	tokens.push(token);
	const theirs = line(token);
	await until(() => theirs.states.length);
	return { token, theirs };
}
async function locked(token) {
	for (const path of ["code", "push", "mute", "presence", "accept", "refuse", "remove"]) await refused(path, { id: "x", game: "X" }, token, ["accept", "refuse", "remove"].includes(path) ? 403 : 401);
	for (const path of ["people", "owner", "console"]) await refused(path, { id: "x", name: "X" }, token, 403);
	assert.equal((await hang(PNG, token)).ok, false);
}

// The door, from outside
await refused("join", { key: "wrong", name: "X" }, "", 403);
await refused("join", { name: "X" }, "", 403);
await refused("pair", { code: "AAAAAAAA" }, "", 403);
await locked("");
await locked("undefined");
const stranger = line("0".repeat(48));
await until(() => stranger.closed);
assert.deepEqual([stranger.closed, stranger.states], [4001, []]);
// With the link, and nobody to say yes
const outside = await ask("Essai");
await locked(outside.token);
await new Promise((r) => setTimeout(r, 500));
assert.deepEqual(outside.theirs.states, [{ waiting: "Essai" }]);
await api("leave", {}, outside.token);
await refused("leave", {}, outside.token, 401);
log("nothing opens without the owner");
if (!admin) process.exit(0);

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

const everyone = () => api("people", {}, admin);
const { token, theirs: { states } } = await ask("Essai");
await api("accept", { id: (await everyone()).requests[0].id }, admin);
await until(() => states.at(-1).me);
assert.equal(states.at(-1).devices, undefined);
await refused("accept", { id: "x" }, token, 403);
await api("owner", { id: states.at(-1).me }, admin);
await until(() => states.at(-1).owner === states.at(-1).me);
assert.equal(states.at(-1).devices.length, 1);
assert(!JSON.stringify(states).includes(token));
let vapid = states.at(-1).vapid;
if (mozilla.readyState !== 1) await new Promise((resolve) => (mozilla.onopen = resolve));
mozilla.send(JSON.stringify({ messageType: "hello", use_webpush: true, uaid: "", broadcasts: {} }));
const endpoint = await registered.promise;
const theirs = { p256dh: b64(ecdh.getPublicKey()), auth: b64(auth) };
await assert.rejects(api("push", { endpoint: "https://fcm.googleapis.com/fcm/send/nobody", keys: theirs }, token), /502/);
await api("push", { endpoint, keys: theirs }, token);
assert(Object.values((await api("people", {}, admin)).pushed).some((p) => p.status === 201));
assert.equal((await heard()).title, "C'est activé");

// One comes in, one does not, and the one who came in is sent away
const [guest, other] = [await ask("Invité"), await ask("Un autre")];
assert.deepEqual([(await heard()).title, (await heard()).title], ["Invité veut entrer", "Un autre veut entrer"]);
await until(() => states.at(-1).requests.length === 2);
const [first, second] = states.at(-1).requests;
await refused("accept", { id: first.id }, guest.token, 403);
await api("accept", { id: first.id }, token);
await api("refuse", { id: second.id }, token);
await until(() => guest.theirs.states.at(-1).me && other.theirs.closed);
assert.deepEqual([other.theirs.closed, other.theirs.states], [4003, [{ waiting: "Un autre" }]]);
assert.deepEqual([guest.theirs.states.at(-1).requests, guest.theirs.states.at(-1).devices], [undefined, undefined]);
await refused("remove", { id: first.id }, guest.token, 403);
const left = (await api("code", {}, guest.token)).code;
await until(() => states.at(-1).devices.length === 2);
await api("remove", { id: states.at(-1).devices.find((d) => !d.mine).id }, token);
await until(() => guest.theirs.closed);
assert.equal(guest.theirs.closed, 4001);
await locked(guest.token);
await refused("pair", { code: left }, "", 403);
for (let i = 0; i < 10; i++) tokens.push((await api("join", { key, name: `Foule ${i}` })).token);
await refused("join", { key, name: "De trop" }, "", 429);
for (const t of tokens.slice(-10)) await api("leave", {}, t);
while (messages.length < 10) await new Promise((r) => setTimeout(r, 100));
messages.length = 0;
log("accepted, refused, sent away");

const console_ = (await api("console", { name: "Console d'essai" }, admin)).token;
tokens.push(console_);
const [dot, big] = [PNG, Buffer.alloc(2e6)];
const game = (name) => api("presence", { game: name, system: "Nintendo Switch" }, console_);
assert.equal((await game(GAME)).art, true);
assert.deepEqual([(await hang(dot, token)).ok, (await hang(big, console_)).status, (await hang(dot, console_)).ok], [false, 413, true]);
assert.deepEqual((await game(GAME)).missing, ["scene"]);
await new Promise((r) => setTimeout(r, 300));
const playing = states.at(-1).people.find((p) => p.name === "Console d'essai");
assert.equal(playing.game, GAME);
const picture = await fetch(`${origin}/api/art/${playing.cover}`);
assert.deepEqual([picture.headers.get("Content-Type"), Buffer.from(await picture.arrayBuffer())], ["image/png", dot]);
await assert.rejects(api("presence", { game: "X" }, token), /403/);

const { code } = await api("code", {}, token);
const pair = await api("pair", { code });
tokens.push(pair.token);
const people = () => states.at(-1).people.map((p) => p.name);
assert.equal(pair.app, `${origin}/g/${key}`);
await assert.rejects(api("pair", { code }), /403/);
await until(() => states.at(-1).pc);
log("joined, live, notified, paired");

if (full) {
	setTimeout(() => game(GAME), 60e3);
	const start = await heard();
	assert.deepEqual([start.title, start.body, start.cover], [GAME, "Ça joue sur Console d'essai", playing.cover]);
	setTimeout(() => game(null), 15e3);
	const end = await heard();
	assert.equal(end.title, `Fini : ${GAME}`);
	log("started and finished");
}
await api("leave", {}, console_);
await until(() => people().includes("Essai") && !people().includes("Console d'essai"));
for (const t of [pair.token, token]) await api("leave", {}, t);
const { people: still, devices, requests } = await everyone();
assert(![...still, ...devices, ...requests].some((p) => p.name === "Essai"));
log("left without a trace");
process.exit(0);
