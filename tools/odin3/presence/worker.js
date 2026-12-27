// "Qui joue ?": the group's page, its live list of who plays what, and the notifications.
//   /g/<key>              the app; whoever has the link is in the group
//   POST /api/people      {key} -> names already taken, and the last covers for the way in
//   POST /api/join        {key, name} or {key, id} -> {token}; {console: true} for a shared console
//   GET  /api/live        WebSocket, subprotocols "quijoue" and the token: the whole state at each change
//   POST /api/push        the browser's push subscription, or null
//   POST /api/mute        {game, muted}
//   POST /api/code        a one-time code for the PC app, carried by the name of the downloaded file
//   POST /api/pair        {code} -> {token, app}
//   POST /api/leave       forgets this device, and its owner with their last one
//   POST /api/presence    {game, system}: from the consoles and PCs, every minute and at each change
//                         -> {art: true} when the pictures of that game are missing
//   POST /api/art?kind=   cover or scene, the picture itself: for the game this device is playing
//   GET  /api/art/<id>    one of them
import { DurableObject } from "cloudflare:workers";
import { newKeys, send } from "./push.js";
import { due, next, online, report } from "./rules.js";

const json = (data, status = 200) => Response.json(data, { status });
const random = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");
const HUE = "#26304d";
const PICTURE = 1.9e6; // a row holds 2 MB
const clean = (s, max) => (typeof s === "string" ? s.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "") || null;

function lasted(ms) {
	const m = Math.round(ms / 60e3);
	return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
}

export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		const [, root, key, file] = url.pathname.split("/");
		if (root === "api") return env.GROUP.get(env.GROUP.idFromName("group")).fetch(request);
		if (root === "g" && file === "manifest.json") {
			return json({
				name: "Qui joue ?", short_name: "Qui joue ?", lang: "fr", id: "/", scope: "/", start_url: `/g/${key}`,
				display: "standalone", background_color: HUE, theme_color: HUE,
				icons: [192, 512].map((n) => ({ src: `/icon-${n}.png`, sizes: `${n}x${n}`, type: "image/png", purpose: "any maskable" })),
			});
		}
		if (root === "g") return env.ASSETS.fetch(new URL("/", url));
		if (root === "pc" && /^QuiJoue-[A-Z2-9]{8}\.exe$/.test(key)) {
			const exe = await env.ASSETS.fetch(new URL("/QuiJoue.exe", url));
			return new Response(exe.body, {
				status: exe.status,
				headers: { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${key}"` },
			});
		}
		return new Response("Rien ici", { status: 404 });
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
			CREATE TABLE IF NOT EXISTS codes (code TEXT PRIMARY KEY, person TEXT, until INTEGER);`);
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
	}

	all(query, ...args) {
		return this.sql.exec(query, ...args).toArray();
	}

	async fetch(request) {
		const url = new URL(request.url);
		const path = url.pathname.slice("/api/".length);
		if (path === "live") return this.live(request);
		if (request.method === "GET" && path.startsWith("art/")) return this.picture(path.slice(4));
		if (request.method !== "POST") return json({ error: "Méthode inconnue" }, 405);
		const token = request.headers.get("Authorization")?.replace(/^Bearer /, "") ?? "";
		const [device] = this.all("SELECT * FROM devices WHERE token = ?", token);
		if (path === "art" && device && device.kind !== "app") return this.hang(device, url.searchParams.get("kind"), request);
		let body;
		try {
			body = await request.json();
		} catch {
			return json({ error: "Message illisible" }, 400);
		}
		if (path === "people" || path === "join") {
			if (!this.env.KEY || body?.key !== this.env.KEY) return json({ error: "Ce lien n'est plus bon" }, 403);
			return path === "join" ? this.join(body) : json({
				people: this.all("SELECT id, name FROM people WHERE NOT console ORDER BY name"),
				covers: this.all(`SELECT art.id FROM art JOIN played ON played.game = art.game WHERE kind = 'cover'
					GROUP BY art.id ORDER BY MAX(end) DESC LIMIT 3`).map(({ id }) => id),
			});
		}
		if (path === "pair") return this.pair(body, url.origin);
		if (!device) return json({ error: "Appareil inconnu" }, 401);
		if (path === "leave") return this.leave(device);
		if (path === "presence") return device.kind === "app" ? json({ error: "Pas pour l'appli" }, 403) : this.presence(device, body);
		if (device.kind !== "app") return json({ error: "Réservé à l'appli" }, 403);
		if (path === "push") return this.subscribe(device, body, url.origin);
		if (path === "mute") return this.mute(device, body);
		if (path === "code") return this.code(device);
		return json({ error: "Adresse inconnue" }, 404);
	}

	join({ id, name, console }) {
		let [person] = id ? this.all("SELECT * FROM people WHERE id = ? AND NOT console", id) : [];
		name = clean(name, 24);
		if (!person && !name) return json({ error: "Il manque un prénom" }, 400);
		person ??= this.all("SELECT * FROM people WHERE name = ? COLLATE NOCASE AND console = ?", name, console ? 1 : 0)[0];
		if (!person) {
			person = { id: random(8) };
			this.sql.exec("INSERT INTO people (id, name, console, seen) VALUES (?, ?, ?, ?)", person.id, name, console ? 1 : 0, Date.now());
		}
		const token = random(24);
		if (console) this.sql.exec("DELETE FROM devices WHERE person = ?", person.id);
		this.sql.exec("INSERT INTO devices (token, person, kind) VALUES (?, ?, ?)", token, person.id, console ? "console" : "app");
		this.tell();
		return json({ token });
	}

	leave({ token, person }) {
		for (const socket of this.ctx.getWebSockets()) {
			if (socket.deserializeAttachment().token === token) socket.close(4001, "Parti");
		}
		this.sql.exec("DELETE FROM devices WHERE token = ?", token);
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
		this.sql.exec("INSERT INTO devices (token, person, kind) VALUES (?, ?, 'pc')", token, found.person);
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
			await this.push({ ...device, push: JSON.stringify(subscription) }, {
				title: "C'est activé", body: "Tu seras prévenu ici quand une partie commence ou se termine.", tag: "hello",
			});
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

	async presence(device, { game, system }) {
		const now = Date.now();
		const state = device.state ? JSON.parse(device.state) : { seen: 0 };
		const before = JSON.stringify([state.game ?? null, online(state, now)]);
		const events = report(state, clean(game, 120), clean(system, 60), now);
		await this.apply(device, state, events);
		if (events.length || before !== JSON.stringify([state.game ?? null, true])) this.tell();
		const alarm = await this.ctx.storage.getAlarm();
		const at = next(state, now);
		if (alarm === null || at < alarm) await this.ctx.storage.setAlarm(at);
		return json({ art: !!state.game && !this.all("SELECT 1 FROM art WHERE game = ?", state.game).length });
	}

	async hang(device, kind, request) {
		const { game } = device.state ? JSON.parse(device.state) : {};
		const type = request.headers.get("Content-Type");
		if (!game || !["cover", "scene"].includes(kind) || !/^image\/(jpeg|png|webp)$/.test(type)) return json({ error: "Image refusée" }, 400);
		if (!(Number(request.headers.get("Content-Length")) <= PICTURE)) return json({ error: "Image trop lourde" }, 413);
		const data = await request.arrayBuffer();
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
		try {
			const answer = await send(await this.keys(), origin, JSON.parse(device.push), { ...message, ...this.art(game), url: `/g/${this.env.KEY}` });
			// The app was removed or its notifications turned off: the push service forgets it for good
			if (answer.status === 404 || answer.status === 410) this.sql.exec("UPDATE devices SET push = NULL WHERE token = ?", device.token);
			else if (!answer.ok) console.error("Push refused", answer.status, await answer.text());
		} catch (error) {
			console.error("Push failed", error);
		}
	}

	async keys() {
		const { kv } = this.ctx.storage;
		let keys = kv.get("keys");
		if (!keys) kv.put("keys", (keys = await newKeys()));
		return keys;
	}

	async live(request) {
		const [name, token] = (request.headers.get("Sec-WebSocket-Protocol") ?? "").split(/, */);
		const [device] = this.all("SELECT * FROM devices WHERE token = ? AND kind = 'app'", token ?? "");
		if (request.headers.get("Upgrade") !== "websocket") return json({ error: "WebSocket attendu" }, 426);
		const [theirs, ours] = Object.values(new WebSocketPair());
		const headers = { "Sec-WebSocket-Protocol": name };
		if (!device) {
			// A refused upgrade looks like a network cut to a browser: accepted, then closed with a reason
			ours.accept();
			ours.close(4001, "Appareil inconnu");
			return new Response(null, { status: 101, webSocket: theirs, headers });
		}
		await this.keys();
		this.ctx.acceptWebSocket(ours);
		ours.serializeAttachment({ person: device.person, token: device.token });
		this.tell();
		return new Response(null, { status: 101, webSocket: theirs, headers });
	}

	webSocketClose(socket) {
		const { person } = socket.deserializeAttachment();
		this.sql.exec("UPDATE people SET seen = ? WHERE id = ?", Date.now(), person);
		this.tell(socket);
	}

	webSocketError(socket) {
		this.webSocketClose(socket);
	}

	// Everything, to every open app: a family is a handful of rows
	tell(leaving) {
		const sockets = this.ctx.getWebSockets().filter((s) => s !== leaving && s.readyState === WebSocket.OPEN);
		if (!sockets.length) return;
		const now = Date.now();
		const here = new Set(sockets.map((s) => s.deserializeAttachment().person));
		const devices = this.all("SELECT person, kind, state FROM devices WHERE state IS NOT NULL");
		const people = this.all("SELECT * FROM people ORDER BY console DESC, name COLLATE NOCASE").map((p) => {
			const states = devices.filter((d) => d.person === p.id).map((d) => JSON.parse(d.state));
			const { game, system, since } = states.find((s) => s.game) ?? {};
			return {
				id: p.id, name: p.name, console: !!p.console, seen: p.seen, game, system, since, ...this.art(game),
				online: here.has(p.id) || states.some((s) => online(s, now)),
			};
		});
		// One line per game, with who played it last
		const recent = this.all(`SELECT people.name, people.console, game, system, MAX(end) AS end, SUM(end - start) AS total, COUNT(*) AS times
			FROM played JOIN people ON people.id = played.person GROUP BY game ORDER BY 5 DESC LIMIT 16`)
			.map((r) => ({ ...r, ...this.art(r.game) }));
		const vapid = this.ctx.storage.kv.get("keys").public;
		for (const socket of sockets) {
			const { person, token } = socket.deserializeAttachment();
			const [{ muted }] = this.all("SELECT muted FROM people WHERE id = ?", person);
			const [{ push }] = this.all("SELECT push IS NOT NULL AS push FROM devices WHERE token = ?", token);
			const pc = this.all("SELECT 1 FROM devices WHERE person = ? AND kind = 'pc'", person).length > 0;
			socket.send(JSON.stringify({ now, me: person, people, recent, muted: JSON.parse(muted), push: !!push, pc, vapid }));
		}
	}
}
