// "Qui joue ?": the group's page, its live list of who plays what, and the notifications.
//   /g/<key>              the app; whoever has the link may ask to come in, the owner accepts each device
//   POST /api/knock       {key} -> 403 when the link is no longer good
//   POST /api/join        {key, name} -> {token}, which opens nothing until the owner accepts it
//   GET  /api/live        WebSocket, subprotocols "quijoue" and the token: the whole state at each change,
//                         or {waiting: name}, then nothing before the owner accepts
//   POST /api/push        the browser's push subscription, or null
//   POST /api/mute        {game, muted}
//   POST /api/code        a one-time code for the PC app, carried by the name of the downloaded file
//   POST /api/pair        {code} -> {token, app}
//   POST /api/leave       forgets this device, and its owner with their last one
//   POST /api/presence    {game, system}: from the consoles and PCs, every minute and at each change
//                         -> {art: true} when the pictures of that game are missing
//   POST /api/art?kind=   cover or scene, the picture itself: for the game this device is playing
//   GET  /api/art/<id>    one of them
// For the owner's devices, and for deploy.sh with the ADMIN secret:
//   POST /api/accept      {id} of a request
//   POST /api/refuse      {id} of a request
//   POST /api/remove      {id} of a device
// For deploy.sh alone:
//   POST /api/people      everyone, their devices and the requests
//   POST /api/owner       {id} of the person who accepts the others
//   POST /api/console     {name} -> {token} for a shared console
import { catalogue, pictures } from "./artwork.js";
import playPage from "../guest/page.html";
import { DurableObject } from "cloudflare:workers";
import { newKeys, send } from "./push.js";
import { due, next, online, report } from "./rules.js";

const json = (data, status = 200) => Response.json(data, { status });
const random = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");
const HUE = "#26304d";
const PICTURE = 1.9e6; // a row holds 2 MB
const WAITING = 10; // requests at once, so that nobody floods the owner
const clean = (s, max) => (typeof s === "string" ? s.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "") || null;

function lasted(ms) {
	const m = Math.round(ms / 60e3);
	return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
}

const KINDS = [["iPhone", /iPhone/], ["iPad", /iPad/], ["Android", /Android/], ["PC Windows", /Windows/], ["Mac", /Macintosh/]];
const label = (request) => KINDS.find(([, sign]) => sign.test(request.headers.get("User-Agent")))?.[0] ?? "autre appareil";

export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		if (url.protocol === "http:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
			return Response.redirect(`https://${url.host}${url.pathname}${url.search}`, 301);
		}
		const [, root, key, file] = url.pathname.split("/");
		if (root === "api") return env.GROUP.get(env.GROUP.idFromName("group")).fetch(request);
		if (root === "g" && file === "manifest.json") {
			return json({
				name: "Qui joue ?", short_name: "Qui joue ?", lang: "fr", id: "/", scope: "/", start_url: `/g/${key}`,
				display: "standalone", background_color: HUE, theme_color: HUE,
				icons: [192, 512].map((n) => ({ src: `/icon-${n}.png`, sizes: `${n}x${n}`, type: "image/png", purpose: "any maskable" })),
			});
		}
		if (root === "g" && file === "play") {
			return new Response(playPage, { headers: {
				"Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
				"Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY", "X-Robots-Tag": "noindex",
			} });
		}
		if (root === "g") {
			const page = new Response((await env.ASSETS.fetch(new URL("/", url))).body, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" } });
			// Only our own files run, and no other site can show the page to have its buttons touched
			page.headers.set("Content-Security-Policy", `default-src 'self'; connect-src 'self' ${url.origin.replace("http", "ws")}; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`);
			page.headers.set("Referrer-Policy", "no-referrer");
			page.headers.set("X-Content-Type-Options", "nosniff");
			return page;
		}
		if (root === "pc" && /^QuiJoue-[A-Z2-9]{8}\.exe$/.test(key)) {
			const exe = await env.ASSETS.fetch(new URL("/QuiJoue.exe", url));
			return new Response(exe.body, {
				status: exe.status,
				headers: { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${key}"` },
			});
		}
		return root ? env.ASSETS.fetch(request) : new Response("Rien ici", { status: 404 });
	},
};

export class Group extends DurableObject {
	constructor(ctx, env) {
		super(ctx, env);
		this.sql = ctx.storage.sql;
		this.sql.exec(`
			CREATE TABLE IF NOT EXISTS people (id TEXT PRIMARY KEY, name TEXT, console INTEGER, seen INTEGER, muted TEXT DEFAULT '[]');
			CREATE TABLE IF NOT EXISTS devices (token TEXT PRIMARY KEY, person TEXT, kind TEXT, push TEXT, state TEXT);
			CREATE TABLE IF NOT EXISTS played (person TEXT, game TEXT, system TEXT, start INTEGER, end INTEGER);
			CREATE TABLE IF NOT EXISTS art (id TEXT PRIMARY KEY, game TEXT, kind TEXT, type TEXT, data BLOB, UNIQUE (game, kind));
			CREATE TABLE IF NOT EXISTS codes (code TEXT PRIMARY KEY, person TEXT, until INTEGER);
			CREATE TABLE IF NOT EXISTS requests (token TEXT PRIMARY KEY, id TEXT, name TEXT, label TEXT, at INTEGER);`);
		if (!ctx.storage.kv.get("approval")) {
			ctx.storage.transactionSync(() => {
				this.sql.exec(`
					ALTER TABLE people ADD COLUMN owner INTEGER DEFAULT 0;
					ALTER TABLE devices ADD COLUMN id TEXT;
					ALTER TABLE devices ADD COLUMN label TEXT;
					ALTER TABLE devices ADD COLUMN since INTEGER;`);
				for (const { token } of this.all("SELECT token FROM devices")) this.sql.exec("UPDATE devices SET id = ? WHERE token = ?", random(8), token);
				ctx.storage.kv.put("approval", true);
			});
		}
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
	}

	all(query, ...args) {
		return this.sql.exec(query, ...args).toArray();
	}

	async fetch(request) {
		const url = new URL(request.url);
		const path = url.pathname.slice("/api/".length);
		if (path === "host" || path === "play") return this.play(request, path);
		if (path === "live") return this.live(request);
		if (request.method === "GET" && path.startsWith("art/")) return this.picture(path.slice(4));
		if (request.method !== "POST") return json({ error: "Méthode inconnue" }, 405);
		const token = request.headers.get("Authorization")?.replace(/^Bearer /, "") ?? "";
		const [device] = this.all("SELECT devices.*, owner FROM devices JOIN people ON people.id = person WHERE token = ?", token);
		const admin = !!this.env.ADMIN && token === this.env.ADMIN;
		if (path === "art" && admin) {
			const game = url.searchParams.get("game");
			if (!this.all("SELECT 1 FROM played WHERE game = ? LIMIT 1", game).length) return json({}, 404);
			return this.hang(game, url.searchParams.get("kind"), request, true);
		}
		if (path === "art" && device && device.kind !== "app") return this.hang(JSON.parse(device.state || "{}").game, url.searchParams.get("kind"), request);
		let body;
		try {
			body = await request.json();
		} catch {
			return json({ error: "Message illisible" }, 400);
		}
		if (path === "knock" || path === "join") {
			if (!this.env.KEY || body?.key !== this.env.KEY) return json({ error: "Ce lien n'est plus bon" }, 403);
			return path === "join" ? this.ask(body, request) : json({});
		}
		if (path === "missing" && admin) {
			return json(this.all("SELECT DISTINCT game, system FROM played")
				.map(({ game, system }) => ({ game, system, missing: this.missing(game) }))
				.filter((row) => row.missing.length));
		}
		if (["people", "owner", "console"].includes(path)) {
			if (!admin) return json({ error: "Réservé à deploy.sh" }, 403);
			return path === "people" ? this.everyone() : path === "owner" ? this.own(body) : this.addConsole(body);
		}
		if (["accept", "refuse", "remove"].includes(path)) {
			if (!admin && !(device?.kind === "app" && device.owner)) return json({ error: "Réservé à la personne qui gère le groupe" }, 403);
			return this[path](body);
		}
		if (path === "pair") return this.pair(body, url.origin);
		if (!device) {
			if (path !== "leave" || !this.drop("token", token)) return json({ error: "Appareil inconnu" }, 401);
			this.tell();
			return json({});
		}
		if (path === "leave") return this.leave(device);
		if (path === "presence") return device.kind === "app" ? json({ error: "Pas pour l'appli" }, 403) : this.presence(device, body);
		if (device.kind !== "app") return json({ error: "Réservé à l'appli" }, 403);
		if (path === "push") return this.subscribe(device, body, url.origin);
		if (path === "mute") return this.mute(device, body);
		if (path === "code") return this.code(device);
		return json({ error: "Adresse inconnue" }, 404);
	}

	/* The door: a request holds a token that is in no other table, so it opens nothing */

	async ask({ name }, request) {
		name = clean(name, 24);
		if (!name) return json({ error: "Il manque un prénom" }, 400);
		this.sql.exec("DELETE FROM requests WHERE at < ?", Date.now() - 7 * 86400e3);
		if (this.all("SELECT 1 FROM requests").length >= WAITING) return json({ error: "Trop de demandes attendent déjà. Réessaie plus tard." }, 429);
		const wanted = { token: random(24), id: random(8), name, label: label(request) };
		this.sql.exec("INSERT INTO requests (token, id, name, label, at) VALUES (?, ?, ?, ?, ?)", wanted.token, wanted.id, name, wanted.label, Date.now());
		this.tell();
		const devices = this.all("SELECT devices.* FROM devices JOIN people ON people.id = person WHERE owner AND push IS NOT NULL");
		await Promise.all(devices.map((d) => this.push(d, {
			title: `${name} veut entrer`, body: `Appareil : ${wanted.label}. Touche ici pour accepter ou refuser.`, tag: "door",
		})));
		return json({ token: wanted.token });
	}

	drop(column, value) {
		return this.all(`DELETE FROM requests WHERE ${column} = ? RETURNING *`, value)[0];
	}

	accept({ id }) {
		const wanted = this.drop("id", clean(id, 16) ?? "");
		if (!wanted) return json({ error: "Cette demande n'existe plus" }, 404);
		this.add(wanted.token, "app", this.person(wanted.name, 0), wanted.label);
		this.tell();
		return json({});
	}

	refuse({ id }) {
		const wanted = this.drop("id", clean(id, 16) ?? "");
		if (!wanted) return json({ error: "Cette demande n'existe plus" }, 404);
		this.hangUp(wanted.token, 4003, "Refusé");
		this.tell();
		return json({});
	}

	remove({ id }) {
		const [device] = this.all("SELECT * FROM devices WHERE id = ?", clean(id, 16) ?? "");
		return device ? this.leave(device) : json({ error: "Cet appareil n'est plus là" }, 404);
	}

	person(name, console) {
		const [known] = this.all("SELECT id FROM people WHERE name = ? COLLATE NOCASE AND console = ?", name, console);
		if (known) return known.id;
		const id = random(8);
		this.sql.exec("INSERT INTO people (id, name, console, seen) VALUES (?, ?, ?, ?)", id, name, console, Date.now());
		return id;
	}

	add(token, kind, person, label = null) {
		this.sql.exec("INSERT INTO devices (token, person, kind, id, label, since) VALUES (?, ?, ?, ?, ?, ?)", token, person, kind, random(8), label, Date.now());
	}

	addConsole({ name }) {
		name = clean(name, 24);
		if (!name) return json({ error: "Il manque un nom" }, 400);
		const token = random(24);
		const person = this.person(name, 1);
		this.sql.exec("DELETE FROM devices WHERE person = ?", person);
		this.add(token, "console", person);
		this.tell();
		return json({ token });
	}

	own({ id }) {
		id = clean(id, 16) ?? "";
		if (!this.all("SELECT 1 FROM people WHERE id = ? AND NOT console", id).length) return json({ error: "Personne inconnue" }, 404);
		this.sql.exec("UPDATE people SET owner = (id = ?)", id);
		this.tell();
		return json({});
	}

	everyone() {
		return json({ people: this.all("SELECT id, name, console, owner, seen FROM people"), devices: this.devices(""), requests: this.requests(), pushed: this.ctx.storage.kv.get("pushed") ?? {} });
	}

	devices(token) {
		return this.all(`SELECT devices.id, person, name, kind, label, since, push IS NOT NULL AS push, token = ? AS mine
			FROM devices JOIN people ON people.id = person ORDER BY name COLLATE NOCASE, since`, token);
	}

	requests() {
		return this.all(`SELECT requests.id, requests.name, label, at, people.id AS person
			FROM requests LEFT JOIN people ON people.name = requests.name COLLATE NOCASE AND NOT console ORDER BY at`);
	}

	// Said before it is done: the close itself may take 15 s to reach the page
	hangUp(token, code, reason) {
		for (const socket of this.ctx.getWebSockets()) {
			if (socket.deserializeAttachment().token !== token || socket.readyState !== WebSocket.OPEN) continue;
			if (socket.deserializeAttachment().role) { this.endPlay(socket); continue; }
			socket.send(JSON.stringify({ gone: code }));
			socket.close(code, reason);
		}
	}

	leave({ token, person }) {
		this.hangUp(token, 4001, "Parti");
		this.sql.exec("DELETE FROM devices WHERE token = ?", token);
		this.sql.exec("DELETE FROM codes WHERE person = ?", person);
		if (!this.all("SELECT 1 FROM devices WHERE person = ?", person).length) {
			this.sql.exec("DELETE FROM people WHERE id = ?", person);
			this.sql.exec("DELETE FROM played WHERE person = ?", person);
		}
		this.tidy();
		this.tell();
		return json({});
	}

	code({ person }) {
		const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
		const code = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => letters[b % 32]).join("");
		this.sql.exec("DELETE FROM codes WHERE until < ?", Date.now());
		this.sql.exec("INSERT INTO codes VALUES (?, ?, ?)", code, person, Date.now() + 3600e3);
		return json({ code });
	}

	pair({ code }, origin) {
		const [found] = this.all("DELETE FROM codes WHERE code = ? AND until > ? RETURNING person", clean(code, 8) ?? "", Date.now());
		if (!found) return json({ error: "Ce code a déjà servi ou il a plus d'une heure" }, 403);
		const token = random(24);
		// An install that stopped halfway never said a thing: the next one takes its place
		this.sql.exec("DELETE FROM devices WHERE person = ? AND kind = 'pc' AND state IS NULL", found.person);
		this.add(token, "pc", found.person, "PC Windows");
		this.tell();
		return json({ token, app: `${origin}/g/${this.env.KEY}` });
	}

	async subscribe(device, subscription, origin) {
		if (subscription && !(subscription.endpoint?.startsWith("https://") && subscription.keys?.p256dh && subscription.keys?.auth)) {
			return json({ error: "Abonnement illisible" }, 400);
		}
		this.ctx.storage.kv.put("origin", origin);
		this.sql.exec("UPDATE devices SET push = ? WHERE token = ?", subscription && JSON.stringify(subscription), device.token);
		if (subscription) {
			const status = await this.push({ ...device, push: JSON.stringify(subscription) }, {
				title: "C'est activé", body: "Tu seras prévenu ici quand une partie commence ou se termine.", tag: "hello",
			});
			this.tell();
			return status < 300 ? json({}) : json({ error: `Les notifications de cet appareil ont refusé l'essai (${status}).` }, 502);
		}
		this.tell();
		return json({});
	}

	mute(device, { game, muted }) {
		const [person] = this.all("SELECT * FROM people WHERE id = ?", device.person);
		const games = new Set(JSON.parse(person.muted));
		game = clean(game, 120);
		if (muted && game) games.add(game);
		else games.delete(game);
		this.sql.exec("UPDATE people SET muted = ? WHERE id = ?", JSON.stringify([...games].slice(-200)), person.id);
		this.tell();
		return json({});
	}

	async presence(device, { game, system, titleId }) {
		const now = Date.now();
		const state = device.state ? JSON.parse(device.state) : { seen: 0 };
		const before = JSON.stringify([state.game ?? null, online(state, now)]);
		const events = report(state, clean(game, 120), clean(system, 60), now);
		await this.apply(device, state, events);
		const source = this.line("host");
		if (!state.game && source?.deserializeAttachment().token === device.token) this.endPlay(source);
		if (events.length || before !== JSON.stringify([state.game ?? null, true])) this.tell();
		const alarm = await this.ctx.storage.getAlarm();
		const at = next(state, now);
		if (alarm === null || at < alarm) await this.ctx.storage.setAlarm(at);
		const missing = this.missing(state.game);
		// Give the device a head start. Its own uploads always take precedence.
		if (missing.length) {
			const { game, system, since } = state;
			if (now - since >= 3000) this.backfill(game, system, titleId);
			else this.ctx.waitUntil(new Promise((resolve) => setTimeout(resolve, 3000))
				.then(() => this.backfill(game, system, titleId)));
		}
		return json({ art: missing.length > 0, missing });
	}

	missing(game) {
		if (!game) return [];
		const saved = this.art(game);
		return ["cover", "scene"].filter((kind) => !saved[kind]);
	}

	attempts = new Map();
	backfill(game, system, titleId) {
		const source = catalogue(game, system, titleId);
		if (!source) return;
		const key = JSON.stringify([game, source.cacheKey ?? source.url]);
		if (Date.now() < this.attempts.get(key)) return;
		const missing = this.missing(game);
		if (!missing.length) return;
		if (this.attempts.size >= 128) this.attempts.delete(this.attempts.keys().next().value);
		this.attempts.set(key, Date.now() + 3600000);
		this.ctx.waitUntil(pictures(source, missing, PICTURE).then((images) => {
			if (!images.some(Boolean)) { console.warn("No matching artwork", system); return; }
			for (const { kind, type, data } of images.filter(Boolean)) {
				this.sql.exec("INSERT OR IGNORE INTO art VALUES (?, ?, ?, ?, ?)", random(12), game, kind, type, data);
			}
			this.tidy();
			this.tell();
		}).catch((error) => {
			console.warn("Artwork unavailable", system, error.name);
			this.attempts.set(key, Date.now() + 300000);
		}));
	}

	async hang(game, kind, request, fillOnly = false) {
		const type = request.headers.get("Content-Type");
		if (!game || !["cover", "scene"].includes(kind) || !/^image\/(jpeg|png|webp)$/.test(type)) return json({ error: "Image refusée" }, 400);
		if (!(Number(request.headers.get("Content-Length")) <= PICTURE)) return json({ error: "Image trop lourde" }, 413);
		const data = await request.arrayBuffer();
		if (fillOnly && this.art(game)[kind]) return json({}, 409);
		this.sql.exec("INSERT OR REPLACE INTO art VALUES (?, ?, ?, ?, ?)", random(12), game, kind, type, data);
		this.tidy();
		this.tell();
		return json({});
	}

	// Pictures go with the last trace of their game
	tidy() {
		this.sql.exec(`DELETE FROM art WHERE game NOT IN (SELECT game FROM played
			UNION SELECT value FROM devices, json_each(state) WHERE json_each.key IN ('game', 'last') AND value IS NOT NULL)`);
	}

	picture(id) {
		const [art] = this.all("SELECT type, data FROM art WHERE id = ?", id);
		if (!art) return new Response(null, { status: 404 });
		return new Response(art.data, {
			headers: { "Content-Type": art.type, "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" },
		});
	}

	async alarm() {
		const now = Date.now();
		let at = Infinity;
		for (const device of this.all("SELECT * FROM devices WHERE state IS NOT NULL")) {
			const state = JSON.parse(device.state);
			await this.apply(device, state, due(state, now));
			at = Math.min(at, next(state, now));
		}
		if (at < Infinity) await this.ctx.storage.setAlarm(Math.max(at, now + 1000));
		this.tell();
	}

	async apply(device, state, events) {
		this.sql.exec("UPDATE devices SET state = ? WHERE token = ?", JSON.stringify(state), device.token);
		this.sql.exec("UPDATE people SET seen = MAX(seen, ?) WHERE id = ?", state.seen, device.person);
		const [person] = this.all("SELECT * FROM people WHERE id = ?", device.person);
		for (const event of events) {
			if (event.type === "played") {
				this.sql.exec("INSERT INTO played VALUES (?, ?, ?, ?, ?)", person.id, event.game, event.system, event.start, event.end);
				this.sql.exec("DELETE FROM played WHERE end < ?", Date.now() - 30 * 86400e3);
				continue;
			}
			const after = event.ms ? ` après ${lasted(event.ms)}` : "";
			await this.announce(person, event.game, event.type === "start"
				? { title: event.game, body: person.console ? `Ça joue sur ${person.name}` : `${person.name} joue sur PC`, tag: device.person }
				: { title: `Fini : ${event.game}`, body: person.console ? `Partie terminée sur ${person.name}${after}` : `${person.name} a arrêté${after}`, tag: device.person });
		}
	}

	async announce(player, game, message) {
		const devices = this.all(`SELECT devices.*, people.muted FROM devices JOIN people ON people.id = devices.person
			WHERE push IS NOT NULL AND person != ?`, player.id);
		await Promise.all(devices.filter((d) => !JSON.parse(d.muted).includes(game)).map((d) => this.push(d, message, game)));
	}

	art(game) {
		return Object.fromEntries(this.all("SELECT kind, id FROM art WHERE game = ?", game ?? null).map(({ kind, id }) => [kind, id]));
	}

	async push(device, message, game) {
		const { kv } = this.ctx.storage;
		const origin = kv.get("origin");
		let status = 599; // no answer at all
		try {
			const answer = await send(await this.keys(), origin, JSON.parse(device.push), { ...message, ...this.art(game), url: `/g/${this.env.KEY}` });
			status = answer.status;
			// The app was removed or its notifications turned off: the push service forgets it for good
			if (answer.status === 404 || answer.status === 410) this.sql.exec("UPDATE devices SET push = NULL WHERE token = ?", device.token);
			else if (!answer.ok) console.error("Push refused", answer.status, await answer.text());
		} catch (error) {
			console.error("Push failed", error);
		}
		// The last answer of each device's push service, for "deploy.sh people"
		kv.put("pushed", { ...kv.get("pushed"), [device.id]: { status, at: Date.now() } });
		return status;
	}

	async keys() {
		const { kv } = this.ctx.storage;
		let keys = kv.get("keys");
		if (!keys) kv.put("keys", (keys = await newKeys()));
		return keys;
	}

	async live(request) {
		if (request.headers.get("Upgrade") !== "websocket") return json({ error: "WebSocket attendu" }, 426);
		await this.keys();
		const [name, token = ""] = (request.headers.get("Sec-WebSocket-Protocol") ?? "").split(/, */);
		const [device] = this.all("SELECT * FROM devices WHERE token = ? AND kind = 'app'", token);
		const [wanted] = this.all("SELECT * FROM requests WHERE token = ?", token);
		const [theirs, ours] = Object.values(new WebSocketPair());
		const headers = { "Sec-WebSocket-Protocol": name };
		if (!device && !wanted) {
			// A refused upgrade looks like a network cut to a browser: accepted, then closed with a reason
			ours.accept();
			ours.close(4001, "Appareil inconnu");
			return new Response(null, { status: 101, webSocket: theirs, headers });
		}
		this.ctx.acceptWebSocket(ours);
		ours.serializeAttachment({ token });
		if (wanted) ours.send(JSON.stringify({ waiting: wanted.name }));
		else {
			this.sql.exec("UPDATE devices SET label = ? WHERE token = ?", label(request), token);
			this.tell();
		}
		return new Response(null, { status: 101, webSocket: theirs, headers });
	}

	line(role) {
		return this.ctx.getWebSockets(role).find(s => s.readyState === WebSocket.OPEN);
	}

	play(request, role) {
		if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response(null, { status: 426 });
		const host = role === "host";
		const [protocol, key] = (request.headers.get("Sec-WebSocket-Protocol") ?? "").split(/, */);
		const token = host ? request.headers.get("Authorization")?.replace(/^Bearer /, "") : key;
		const [device] = this.all("SELECT person FROM devices WHERE token = ? AND kind = ?", token ?? "", host ? "console" : "app");
		if (!device || (!host && (protocol !== "play" || request.headers.get("Origin") !== new URL(request.url).origin))) {
			return new Response(null, { status: 403 });
		}
		const [theirs, ours] = Object.values(new WebSocketPair());
		const response = new Response(null, { status: 101, webSocket: theirs, headers: host ? {} : { "Sec-WebSocket-Protocol": "play" } });
		const source = this.line("host");
		if (host && source) this.endPlay(source);
		const state = !host && source && this.all("SELECT state FROM devices WHERE token = ? AND kind = 'console'", source.deserializeAttachment().token)[0]?.state;
		const game = state && JSON.parse(state);
		const active = game?.game && online(game, Date.now());
		if (!host && (!active || this.line("play"))) {
			ours.accept();
			ours.close(active ? 4409 : 4404, active ? "Place occupée" : "Console indisponible");
			return response;
		}
		const session = host ? random(12) : source.deserializeAttachment().session;
		this.ctx.acceptWebSocket(ours, [role]);
		ours.serializeAttachment({ role, token, session, person: device.person, ip: request.headers.get("CF-Connecting-IP") ?? "" });
		this.tell();
		return response;
	}

	endPlay(socket) {
		const { session } = socket.deserializeAttachment();
		for (const role of ["host", "play"]) {
			const peer = this.line(role);
			if (peer && peer.deserializeAttachment().session === session) peer.close(4000, "Fin de partie");
		}
		this.tell(socket);
	}

	webSocketMessage(socket, message) {
		const info = socket.deserializeAttachment();
		if (!info.role) return;
		const host = info.role === "host";
		const peer = this.line(host ? "play" : "host");
		if (!peer || peer.deserializeAttachment().session !== info.session) return;
		if (!host) {
			if ((message.byteLength ?? message.length) > 65536) return this.endPlay(socket);
			if (!info.mode && typeof message === "string" && message.startsWith("v=0")) {
				info.mode = "direct";
				message = "offer " + info.ip + "\n" + message;
			} else if (info.mode !== "relay" && typeof message === "string" && /^relay (opus|raw) /.test(message)) {
				info.mode = "relay";
			} else if (info.mode !== "relay" || (typeof message === "string" && !/^(picture|sound)/.test(message))) return;
			else return peer.send(message);
			socket.serializeAttachment(info);
		}
		peer.send(message);
	}

	webSocketClose(socket) {
		if (socket.deserializeAttachment().role) return this.endPlay(socket);
		this.sql.exec("UPDATE people SET seen = ? WHERE id = (SELECT person FROM devices WHERE token = ?)", Date.now(), socket.deserializeAttachment().token);
		this.tell(socket);
	}

	webSocketError(socket) {
		this.webSocketClose(socket);
	}

	// Everything, to every open app: a family is a handful of rows. Who may read is looked up each time, never kept
	tell(leaving) {
		const lines = this.ctx.getWebSockets().filter((s) => !s.deserializeAttachment().role && s !== leaving && s.readyState === WebSocket.OPEN).map((socket) => ({
			socket, ...this.all(`SELECT token, person, push IS NOT NULL AS push, muted, owner FROM devices JOIN people ON people.id = person
				WHERE token = ? AND kind = 'app'`, socket.deserializeAttachment().token)[0],
		})).filter((line) => line.person);
		if (!lines.length) return;
		const now = Date.now();
		const here = new Set(lines.map((line) => line.person));
		const devices = this.all("SELECT person, kind, state FROM devices WHERE state IS NOT NULL");
		const host = this.line("host")?.deserializeAttachment().person;
		const people = this.all("SELECT * FROM people ORDER BY console DESC, name COLLATE NOCASE").map((p) => {
			const states = devices.filter((d) => d.person === p.id).map((d) => JSON.parse(d.state));
			const { game, system, since } = states.find((s) => s.game) ?? {};
			return {
				joinable: !!game && host === p.id && !this.line("play"), id: p.id, name: p.name, console: !!p.console, seen: p.seen, game, system, since, ...this.art(game),
				online: here.has(p.id) || states.some((s) => online(s, now)),
			};
		});
		// One line per game, with who played it last
		const recent = this.all(`SELECT people.name, people.console, game, system, MAX(end) AS end, SUM(end - start) AS total, COUNT(*) AS times
			FROM played JOIN people ON people.id = played.person GROUP BY game ORDER BY 5 DESC LIMIT 16`)
			.map((r) => ({ ...r, ...this.art(r.game) }));
		for (const r of recent) if (!r.scene || !r.cover) this.backfill(r.game, r.system);
		const vapid = this.ctx.storage.kv.get("keys").public;
		const boss = this.all("SELECT id FROM people WHERE owner")[0]?.id;
		for (const { socket, token, person, push, muted, owner } of lines) {
			const pc = this.all("SELECT 1 FROM devices WHERE person = ? AND kind = 'pc'", person).length > 0;
			socket.send(JSON.stringify({
				now, me: person, owner: boss, people, recent, muted: JSON.parse(muted), push: !!push, pc, vapid,
				...(owner && { requests: this.requests(), devices: this.devices(token) }),
			}));
		}
	}
}
