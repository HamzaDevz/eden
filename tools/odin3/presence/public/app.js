const $ = (id) => document.getElementById(id);
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const installed = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const windows = /Windows/.test(navigator.userAgent);
const phone = matchMedia("(pointer: coarse)").matches;
const room = location.pathname.split("/")[2] ?? "";
const store = `token-${room}`;
let token = localStorage.getItem(store);
let state;
let skew = 0;
let install;

// The installed app has to open with this very link, so the manifest carries it
document.head.append(Object.assign(document.createElement("link"), { rel: "manifest", href: `/g/${room}/manifest.json` }));

async function api(path, body) {
	const answer = await fetch(`/api/${path}`, {
		method: "POST", body: JSON.stringify(body),
		headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
	});
	const data = await answer.json();
	if (!answer.ok) throw new Error(data.error);
	return data;
}

function make(tag, props = {}, ...children) {
	const e = Object.assign(document.createElement(tag), props);
	e.append(...children.filter(Boolean));
	return e;
}

function lasted(ms) {
	const m = Math.max(1, Math.round(ms / 60e3));
	return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`;
}

function when(time, short) {
	const now = new Date(Date.now() + skew);
	const day = new Date(time);
	const hour = day.toLocaleTimeString("fr", { hour: "2-digit", minute: "2-digit" });
	const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(day).setHours(0, 0, 0, 0)) / 86400e3);
	if (days === 0) return `à ${hour}`;
	if (days === 1) return short ? "hier" : `hier à ${hour}`;
	return days < 7 ? day.toLocaleDateString("fr", { weekday: "long" }) : `le ${day.toLocaleDateString("fr", { day: "numeric", month: "long" })}`;
}

/* Joining: a request, which the owner accepts from their own app */

async function askName() {
	$("ios").hidden = true;
	try {
		await api("knock", { key: room });
		$("who").hidden = false;
	} catch (error) {
		$("problem").textContent = `${error.message}. Demande le lien à la personne qui te l'a envoyé.`;
	}
}

$("who").onsubmit = async (event) => {
	event.preventDefault();
	$("problem").textContent = "";
	try {
		token = (await api("join", { key: room, name: $("name").value })).token;
		localStorage.setItem(store, token);
		connect();
	} catch (error) {
		$("problem").textContent = error.message;
	}
};
$("cancel").onclick = async () => {
	await api("leave", {}).catch(() => {});
	forget();
};
$("skip").onclick = askName;

/* The colours of the page, taken from the game's picture */

const hueOf = (text) => [...text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
const art = (id) => `/api/art/${id}`;

async function colours(id) {
	const image = Object.assign(new Image(), { src: art(id) });
	await image.decode();
	const [width, height] = [48, 27];
	const canvas = Object.assign(document.createElement("canvas"), { width, height });
	const paper = canvas.getContext("2d");
	paper.drawImage(image, 0, 0, width, height);
	const { data } = paper.getImageData(0, 0, width, height);
	// Oklab, each pixel weighing as much as it is colourful
	let [a, b, weight] = [0, 0, 0];
	for (let i = 0; i < data.length; i += 4) {
		const [r, g, bl] = [0, 1, 2].map((n) => (data[i + n] / 255) ** 2.2);
		const l = Math.cbrt(.4122 * r + .5363 * g + .0515 * bl);
		const m = Math.cbrt(.2119 * r + .6807 * g + .1074 * bl);
		const s = Math.cbrt(.0883 * r + .2817 * g + .63 * bl);
		const [x, y] = [1.978 * l - 2.4286 * m + .4506 * s, .0259 * l + .7828 * m - .8087 * s];
		const chroma = Math.hypot(x, y);
		a += x * chroma;
		b += y * chroma;
		weight += chroma;
	}
	// A phone shows a third of a wide picture: the third with the most going on, not the sky in the middle
	const busy = Array.from({ length: width }, (_, x) => {
		let sum = 0;
		for (let y = 1; y < height * .7; y++) for (let n = 0; n < 3; n++) sum += Math.abs(data[(y * width + x) * 4 + n] - data[((y - 1) * width + x) * 4 + n]);
		return sum;
	});
	const third = width / 3;
	const from = (x) => busy.slice(x, x + third).reduce((s, v) => s + v);
	const best = Array.from({ length: width - third + 1 }, (_, x) => x).reduce((a, b) => (from(b) > from(a) ? b : a));
	return { focus: 100 * best / (width - third), hue: (Math.atan2(b, a) * 180 / Math.PI + 360) % 360, tint: Math.min(1, Math.hypot(a, b) / (weight || 1) / .06) };
}

const looks = new Map();
function look({ cover, scene, game }) {
	const id = scene ?? cover;
	if (!id) return { hue: hueOf(game), tint: 1, focus: 50 };
	if (!looks.has(id)) looks.set(id, colours(id).catch(() => ({ hue: 268, tint: 1, focus: 50 })));
	return looks.get(id);
}

let painted;
async function paint({ cover, scene, game }) {
	const id = scene ?? cover ?? game;
	if (painted === id) return;
	painted = id;
	const { hue, tint } = await look({ cover, scene, game });
	if (painted !== id) return;
	document.documentElement.style.setProperty("--hue", hue);
	document.documentElement.style.setProperty("--tint", tint);
	document.querySelector('meta[name="theme-color"]').content = `oklch(25% ${.055 * tint} ${hue})`;
}

function box({ game, cover }, tag = "div") {
	const e = make(tag, { className: `box${cover ? "" : " bare"}` }, cover ? make("img", { src: art(cover), alt: "" }) : make("span", { textContent: game }));
	e.style.setProperty("--own", hueOf(game));
	return e;
}

/* The game */

const where = (p) => (p.console ? `Sur ${p.name}` : p.name);
const PAD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 7h9A4.5 4.5 0 0 1 21 11.500l.6 4A2.600 2.600 0 0 1 17 17.500L15.300 15H8.700L7 17.500a2.600 2.600 0 0 1-4.600-2l.6-4A4.500 4.500 0 0 1 7.500 7zM8 9.700v3M6.500 11.200h3M15.800 10.200v.01M17.300 12.200v.01"/></svg>';

// A stable pixel landscape for games without published artwork, including offline PC games.
function landscape(game) {
	const canvas = make("canvas", { className: "scene landscape", width: 400, height: 180, ariaHidden: "true" });
	const ctx = canvas.getContext("2d");
	let seed = hueOf(game) + 1;
	const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
	const hue = hueOf(game);
	const sky = ctx.createLinearGradient(0, 0, 0, 115);
	sky.addColorStop(0, `hsl(${hue} 54% 26%)`);
	sky.addColorStop(1, `hsl(${hue + 62} 90% 72%)`);
	ctx.fillStyle = sky;
	ctx.fillRect(0, 0, 400, 180);
	ctx.fillStyle = "#fff9";
	for (let i = 0; i < 120; i++) ctx.fillRect(Math.floor(rand() * 400), Math.floor(rand() * 80), 1, 1);
	const sun = 210 + Math.floor(rand() * 50);
	ctx.fillStyle = "#ffefc2";
	for (let y = -25; y <= 25; y++) {
		const r = Math.round(Math.sqrt(625 - y * y));
		if (y < 8 || y % 4) ctx.fillRect(sun - r, 58 + y, 2 * r, 1);
	}
	for (let layer = 0; layer < 4; layer++) {
		ctx.fillStyle = `hsl(${hue + 30 - layer * 10} 43% ${44 - layer * 10}%)`;
		const phase = rand() * 10;
		let noise = 0;
		for (let x = 0; x < 400; x++) {
			noise = noise * .94 + rand() * 4 - 2;
			const y = 81 + layer * 18 + 12 * Math.sin(x / 23 + phase) + 6 * Math.sin(x / 9 + phase) + noise;
			ctx.fillRect(x, Math.round(y), 1, 180);
		}
	}
	return canvas;
}

function backdrop(p) {
	const ids = [p.scene, p.cover].filter(Boolean);
	if (!ids.length) return landscape(p.game);
	const img = make("img", { alt: "" });
	img.onerror = () => {
		const id = ids.shift();
		if (!id) return img.replaceWith(landscape(p.game));
		img.className = id === p.scene ? "scene" : "scene far";
		img.src = art(id);
	};
	img.onerror();
	return img;
}

let staged;
function drawStage() {
	const now = Date.now() + skew;
	const playing = state.people.filter((p) => p.game);
	const last = state.recent[0];
	const shown = playing.length ? playing : last ? [last] : [];
	const wanted = JSON.stringify(shown.map((p) => [playing.length, p.id, p.game, p.cover, p.scene, p.joinable]));
	if (staged !== wanted) {
		staged = wanted;
		$("stage").replaceChildren(...shown.map((p) => {
			const title = playing.length ? p.game : "Personne ne joue";
			const cover = p.cover && box(p, "button");
			if (cover) Object.assign(cover, { ariaLabel: `Détails de ${p.game}`, onclick: () => openSheet(p.game) });
			const article = make("article", { className: `game ${playing.length ? "playing" : "over"}` },
				backdrop(p),
				make("div", { className: "what" }, cover, make("div", {},
					make("h1", { textContent: title, className: title.length > 20 ? "long" : "" }),
					make("p"), playing.length && p.console ? make("button", {
						className: "main", disabled: !p.joinable, textContent: p.joinable ? "Rejoindre la partie" : "Place indisponible", onclick: () => location.assign(`/g/${room}/play`),
					}) : null)));
			article.style.setProperty("--own", hueOf(p.game));
			Promise.resolve(look(p)).then(({ focus }) => article.style.setProperty("--focus", `${focus}%`));
			return article;
		}));
		if (!shown.length) {
			$("stage").replaceChildren(make("article", { className: "game over bare" }, make("div", { className: "what" }, make("div", {},
				make("h1", { textContent: "Personne ne joue" }), make("p", { textContent: "Dès qu'une partie commence, elle s'affiche ici." })))));
		}
		document.title = `Qui joue ? ${playing[0]?.game ?? ""}`;
		if (shown.length) paint(shown[0]);
	}
	const lines = document.querySelectorAll("#stage .what p");
	shown.forEach((p, i) => (lines[i].textContent = playing.length
		? `${where(p)}${p.console ? "" : ", sur PC"}, depuis ${lasted(now - p.since)}`
		: `La dernière partie, c'était ${p.game} ${p.console ? `sur ${p.name}` : `par ${p.name}`}, ${when(p.end)}.`));
}

function drawPeople() {
	const rank = (p) => (p.game ? 0 : p.online ? 1 : 2);
	$("people").replaceChildren(...state.people.toSorted((a, b) => rank(a) - rank(b) || b.seen - a.seen).map((p) => {
		const face = make("div", { className: `face${p.console ? " console" : ""}`, textContent: [...p.name][0].toUpperCase() });
		if (p.console) face.innerHTML = PAD;
		face.style.setProperty("--own", hueOf(p.id));
		return make("li", { className: p.online ? "here" : "away" }, face, make("b", { textContent: p.id === state.me ? "Toi" : p.name }),
			make("small", { textContent: p.game ? "en jeu" : p.online ? (p.console ? "allumé" : "en ligne") : `vu ${when(p.seen, true)}` }));
	}));
}

let shelved;
function drawRecent() {
	const wanted = JSON.stringify([state.recent, new Date().getDate()]);
	if (shelved === wanted) return;
	shelved = wanted;
	$("earlier").hidden = !state.recent.length;
	$("recent").replaceChildren(...state.recent.map((r) => {
		const cover = box(r, "button");
		Object.assign(cover, { ariaLabel: `Détails de ${r.game}`, onclick: () => openSheet(r.game) });
		return make("li", {}, cover, make("p", {}, make("b", { textContent: r.game }), make("small", { textContent: `${r.name}, ${when(r.end, true)}` })));
	}));
}

/* A game's sheet: how long it was played, and its notifications */

let open;
function openSheet(game) {
	open = game;
	drawSheet();
	$("sheet").showModal();
}
function drawSheet() {
	if (!open) return;
	const played = state.recent.find((r) => r.game === open);
	const game = played ?? state.people.find((p) => p.game === open) ?? { game: open };
	const muted = state.muted.includes(open);
	$("sheet").replaceChildren(
		make("div", {}, box(game), make("div", {}, make("h2", { textContent: open }),
			make("p", { className: "hint", textContent: played ? `${lasted(played.total)} de jeu en ${played.times} partie${played.times > 1 ? "s" : ""} ces 30 derniers jours.` : "C'est la première partie." }))),
		make("button", { className: "main", textContent: muted ? "Me prévenir pour ce jeu" : "Ne plus me prévenir pour ce jeu", onclick: () => api("mute", { game: open, muted: !muted }) }),
		make("button", { className: "quiet", textContent: "Fermer", onclick: () => $("sheet").close() }));
}
$("sheet").onclose = () => (open = null);
$("sheet").onclick = (event) => event.target === $("sheet") && $("sheet").close();

/* Notifications, installation, PC */

async function subscribe() {
	if (await Notification.requestPermission() !== "granted") throw new Error("Les notifications sont bloquées : autorise-les dans les réglages de ton appareil, puis reviens ici.");
	const worker = await navigator.serviceWorker.ready;
	const applicationServerKey = Uint8Array.from(atob(state.vapid.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
	await api("push", await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey }));
}

// A phone can drop its subscription without a word: the button to turn notifications on comes back
let checked;
async function check() {
	if (checked || !state.push) return;
	checked = true;
	const worker = await navigator.serviceWorker.ready;
	if (Notification.permission !== "granted" || !(await worker.pushManager.getSubscription())) await api("push", null);
}

function step(text, label, action, { done, className = "main" } = {}) {
	const problem = make("p", { className: "hint", role: "alert" });
	const button = make("button", { className, textContent: label });
	button.onclick = async () => {
		// A browser that never took notifications needs up to 30 s for its first subscription
		button.disabled = true;
		button.textContent = "Un instant…";
		problem.textContent = "";
		try {
			await action();
			problem.textContent = done ?? "";
		} catch (error) {
			problem.textContent = error.message;
		}
		button.disabled = false;
		button.textContent = label;
	};
	return make("div", {}, make("p", { textContent: text }), button, problem);
}

/* The door, on the owner's devices: who wants to come in, and what may be sent away */

function decide(text, className, path, id, sure) {
	const button = make("button", { className, textContent: text });
	button.onclick = async () => {
		if (sure && button.textContent !== sure) return void (button.textContent = sure);
		button.disabled = true;
		await api(path, { id }).catch((error) => (button.textContent = error.message));
	};
	return button;
}

let guarded;
function drawDoor() {
	const { requests = [], devices = [], owner, me } = state;
	const wanted = JSON.stringify([requests, devices, owner, new Date().getDate()]);
	if (guarded === wanted) return;
	guarded = wanted;
	const name = state.people.find((p) => p.id === owner)?.name;
	$("door").textContent = !name ? "" : owner === me ? "Chaque nouvel appareil attend ton accord." : `${name} accepte chaque nouvel appareil.`;
	$("requests").replaceChildren(...requests.map((r) => make("li", {},
		make("div", {}, make("h2", { textContent: r.person ? `${r.name}, sur un nouvel appareil` : `${r.name} veut entrer` }),
			make("p", { textContent: `${r.label}, ${when(r.at)}.${r.person === me ? " C'est ton prénom : n'accepte que si c'est toi." : ""}` })),
		make("div", {}, decide("Accepter", "main", "accept", r.id), decide("Refuser", "quiet", "refuse", r.id)))));
	$("devices").hidden = !devices.length;
	$("devices").querySelector("ul").replaceChildren(...devices.map((d) => make("li", {},
		make("div", {}, make("b", { textContent: d.person === me ? "Toi" : d.name }), make("small", {
			textContent: [{ console: "Console", pc: "Jeux de son PC" }[d.kind] ?? d.label ?? "Appareil", d.since && `accepté ${when(d.since, true)}`].filter(Boolean).join(", "),
		})),
		d.mine ? make("small", { textContent: "Cet appareil" }) : decide("Retirer", "quiet", "remove", d.id, "Retirer vraiment ?"))));
}

let drawn;
function drawSetup() {
	const pushable = "PushManager" in window && "Notification" in window;
	const wanted = JSON.stringify([state.push, state.pc, !!install]);
	if (drawn === wanted) return;
	drawn = wanted;
	$("setup").replaceChildren(...[
		pushable && !state.push && step("Reçois une notification quand une partie commence, et quand elle se termine.", "Activer les notifications", subscribe),
		pushable && state.push && step("Les notifications sont activées sur cet appareil.", "Recevoir un essai", subscribe, { done: "Envoyé : la notification arrive dans quelques secondes.", className: "quiet" }),
		!pushable && ios && make("p", { className: "hint", textContent: "Pour les notifications, ouvre « Qui joue ? » depuis ton écran d'accueil." }),
		install && !installed && step("Garde « Qui joue ? » comme une vraie appli sur cet appareil.", "Installer l'appli", async () => {
			await install.prompt();
			install = null;
			drawSetup();
		}, { className: "quiet" }),
		windows && !state.pc && step("Montre aux autres à quoi tu joues sur ce PC. Seul le nom du jeu est envoyé.", "Ajouter ce PC", async () => {
			location.href = `/pc/QuiJoue-${(await api("code", {})).code}.exe`;
		}, { done: "Ouvre maintenant le fichier téléchargé. Si Windows affiche un écran bleu, choisis « Informations complémentaires », puis « Exécuter quand même »." }),
	].filter(Boolean));
}
addEventListener("beforeinstallprompt", (event) => {
	event.preventDefault();
	install = event;
	if (state) drawSetup();
});

function draw() {
	drawStage();
	drawPeople();
	drawRecent();
	drawSheet();
	drawSetup();
	if ("PushManager" in window) check().catch(console.error);
	drawDoor();
	$("leave").textContent = `Tu n'es pas ${state.people.find((p) => p.id === state.me).name} ?`;
}
$("share").onclick = async () => {
	const url = `${location.origin}/g/${room}`;
	if (phone && navigator.share) return navigator.share({ title: "Qui joue ?", url }).catch(() => {});
	await navigator.clipboard.writeText(url);
	$("share").textContent = "Lien copié";
	setTimeout(() => ($("share").textContent = "Partager le lien"), 2500);
};
$("leave").onclick = async () => {
	const sure = "Quitter sur cet appareil ? Pour revenir, il faudra une nouvelle demande.";
	if ($("leave").textContent !== sure) return void ($("leave").textContent = sure);
	const subscription = await (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription();
	await subscription?.unsubscribe();
	await api("leave", {}).catch(() => {});
	forget();
};

/* The live line: open while the app is in front, which is also what "en ligne" means on a phone */

let socket;
let wait = 1000;
let lost;
function connect() {
	clearTimeout(lost);
	if (socket || !token) return;
	const mine = (socket = new WebSocket(`${location.origin.replace("http", "ws")}/api/live`, ["quijoue", token]));
	const ping = setInterval(() => mine.readyState === 1 && mine.send("ping"), 30e3);
	mine.onmessage = ({ data }) => {
		if (data === "pong") return;
		wait = 1000;
		const news = JSON.parse(data);
		if (news.gone) return mine.onclose({ code: news.gone });
		$("join").hidden = !news.waiting;
		if (news.waiting) {
			$("ios").hidden = $("who").hidden = true;
			$("waiting").hidden = false;
			return;
		}
		state = news;
		skew = state.now - Date.now();
		$("offline").hidden = true;
		$("app").hidden = false;
		draw();
	};
	mine.onclose = ({ code }) => {
		mine.onclose = mine.onmessage = null;
		clearInterval(ping);
		if (socket !== mine) return;
		socket = null;
		if (code === 4001) return forget();
		if (code === 4003) {
			localStorage.removeItem(store);
			token = null;
			$("waiting").hidden = true;
			$("problem").textContent = "Ta demande n'a pas été acceptée.";
			return askName();
		}
		if (phone && document.hidden) return;
		$("app").hidden = !$("join").hidden;
		$("offline").hidden = false;
		lost = setTimeout(connect, wait);
		wait = Math.min(wait * 2, 30e3);
	};
}
document.addEventListener("visibilitychange", () => {
	if (!document.hidden) return connect();
	if (!phone) return;
	const old = socket;
	socket = null;
	old?.close();
});
addEventListener("online", connect);
setInterval(() => state && (drawStage(), drawPeople()), 15e3);

function forget() {
	localStorage.removeItem(store);
	location.reload();
}

navigator.serviceWorker?.register("/sw.js");
if (token) connect();
else {
	$("join").hidden = false;
	if (ios && !installed) {
		$("ios").hidden = false;
	} else askName();
}
