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

function when(time) {
	const now = new Date(Date.now() + skew);
	const day = new Date(time);
	const hour = day.toLocaleTimeString("fr", { hour: "2-digit", minute: "2-digit" });
	const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(day).setHours(0, 0, 0, 0)) / 86400e3);
	if (days === 0) return `à ${hour}`;
	if (days === 1) return `hier à ${hour}`;
	return days < 7 ? day.toLocaleDateString("fr", { weekday: "long" }) : `le ${day.toLocaleDateString("fr", { day: "numeric", month: "long" })}`;
}

/* Joining */

async function enter(who) {
	try {
		const joined = await api("join", { key: room, ...who });
		token = joined.token;
		localStorage.setItem(store, token);
		start();
	} catch (error) {
		$("problem").textContent = error.message;
	}
}

async function askName() {
	$("ios").hidden = true;
	try {
		const people = await api("people", { key: room });
		$("names").replaceChildren(...people.map(({ id, name }) => make("button", { type: "button", textContent: name, onclick: () => enter({ id }) })));
		$("known").hidden = !people.length;
		$("who").hidden = false;
	} catch (error) {
		$("problem").textContent = `${error.message}. Demande le lien à la personne qui te l'a envoyé.`;
	}
}

$("who").onsubmit = (event) => {
	event.preventDefault();
	enter({ name: $("name").value });
};
$("skip").onclick = askName;

/* The house */

let lit = new Set();
function drawHouse() {
	const now = Date.now() + skew;
	const playing = state.people.filter((p) => p.game);
	const others = state.people.filter((p) => !p.game).sort((a, b) => b.online - a.online || b.seen - a.seen);
	$("title").textContent = playing.length ? "Ça joue !" : "Personne ne joue";
	$("house").replaceChildren(
		...playing.map((p) => make("div", { className: `window lit${lit.has(p.id) ? "" : " new"}` },
			make("b", { textContent: p.game }),
			make("small", { textContent: `${p.console ? `Sur ${p.name}` : p.name}${p.console ? "" : " sur PC"}, depuis ${lasted(now - p.since)}` }))),
		...others.map((p) => make("div", { className: `window${p.online ? " here" : ""}` },
			make("b", { textContent: p.name }),
			make("small", { textContent: p.online ? (p.console ? "allumé" : "en ligne") : `vu ${when(p.seen)}` }))));
	lit = new Set(playing.map((p) => p.id));
}

const BELL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7M10 20h4"/>';
function bell(game) {
	const muted = state.muted.includes(game);
	const button = make("button", { className: "bell", ariaPressed: String(muted), ariaLabel: muted ? `Me prévenir pour ${game}` : `Ne plus me prévenir pour ${game}` });
	button.innerHTML = `${BELL}${muted ? '<path d="M4 4l16 16"/>' : ""}</svg>`;
	button.onclick = () => api("mute", { game, muted: !muted });
	return button;
}

function drawRecent() {
	$("earlier").hidden = !state.recent.length;
	$("recent").replaceChildren(...state.recent.map((r) => make("li", {},
		make("span", { textContent: r.game }, make("small", { textContent: `${r.name}, ${lasted(r.end - r.start)}, fini ${when(r.end)}` })),
		bell(r.game))));
}

/* Notifications, installation, PC */

async function subscribe() {
	if (await Notification.requestPermission() !== "granted") throw new Error("Les notifications sont bloquées : autorise-les dans les réglages de ton appareil, puis reviens ici.");
	const worker = await navigator.serviceWorker.ready;
	const applicationServerKey = Uint8Array.from(atob(state.vapid.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
	await api("push", await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey }));
}

function step(text, label, action) {
	const problem = make("p", { className: "hint", role: "alert" });
	const button = make("button", { textContent: label });
	button.onclick = async () => {
		// A browser that never took notifications needs up to 30 s for its first subscription
		button.disabled = true;
		button.textContent = "Un instant…";
		problem.textContent = "";
		try {
			await action();
		} catch (error) {
			problem.textContent = error.message;
		}
		button.disabled = false;
		button.textContent = label;
	};
	return make("div", {}, make("p", { textContent: text }), button, problem);
}

let drawn;
function drawSetup() {
	const pushable = "PushManager" in window && "Notification" in window;
	const wanted = JSON.stringify([state.push, state.pc, !!install]);
	if (drawn === wanted) return;
	drawn = wanted;
	$("setup").replaceChildren(...[
		pushable && !state.push && step("Reçois une notification quand une partie commence, et quand elle se termine.", "Activer les notifications", subscribe),
		!pushable && ios && make("p", { className: "hint", textContent: "Pour les notifications, ouvre « Qui joue ? » depuis ton écran d'accueil." }),
		install && !installed && step("Garde « Qui joue ? » comme une vraie appli sur cet appareil.", "Installer l'appli", async () => {
			await install.prompt();
			install = null;
			drawSetup();
		}),
		windows && !state.pc && step("Montre aux autres à quoi tu joues sur ce PC. Ouvre le fichier téléchargé : si Windows affiche un écran bleu, choisis « Informations complémentaires » puis « Exécuter quand même ».", "Ajouter ce PC", async () => {
			location.href = `/pc/QuiJoue-${(await api("code", {})).code}.exe`;
		}),
	].filter(Boolean));
}
addEventListener("beforeinstallprompt", (event) => {
	event.preventDefault();
	install = event;
	if (state) drawSetup();
});

function draw() {
	drawHouse();
	drawRecent();
	drawSetup();
	$("leave").textContent = `Tu n'es pas ${state.people.find((p) => p.id === state.me).name} ?`;
}
$("leave").onclick = async () => {
	const subscription = await (await navigator.serviceWorker?.getRegistration())?.pushManager?.getSubscription();
	await subscription?.unsubscribe();
	await api("push", null).catch(() => {});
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
		state = JSON.parse(data);
		skew = state.now - Date.now();
		$("offline").hidden = true;
		$("app").hidden = false;
		draw();
	};
	mine.onclose = ({ code }) => {
		clearInterval(ping);
		if (socket !== mine) return;
		socket = null;
		if (code === 4001) return forget();
		if (phone && document.hidden) return;
		$("app").hidden = false;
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
setInterval(() => state && drawHouse(), 30e3);

function forget() {
	localStorage.removeItem(store);
	location.reload();
}

function start() {
	$("join").hidden = true;
	connect();
}

navigator.serviceWorker?.register("/sw.js");
if (token) start();
else {
	$("join").hidden = false;
	if (ios && !installed) {
		$("ios").hidden = false;
	} else askName();
}
