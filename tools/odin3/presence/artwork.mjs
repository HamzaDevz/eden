// Run from the deployment Mac to fill gaps in history if a catalogue is unreachable from the Worker.
import { readFileSync } from "node:fs";
import { catalogue, pictures } from "./artwork.js";

const config = (file) => readFileSync(process.env.HOME + "/.config/quijoue/" + file, "utf8").trim();
const origin = config("origin");
const authorization = "Bearer " + config("admin");
async function post(path, body = "{}", type = "application/json") {
	const reply = await fetch(origin + "/api/" + path, { method: "POST", headers: { authorization, "Content-Type": type }, body, redirect: "error" });
	if (!reply.ok && reply.status !== 409) throw new Error("HTTP " + reply.status);
	return reply.json();
}

const gaps = await post("missing");
console.log(gaps.length, "games missing artwork");
for (const { game, system, missing } of gaps) {
	const source = catalogue(game, system);
	if (!source) continue;
	console.log(system, game, missing);
	if (!process.argv.includes("--fill")) continue;
	for (const image of await pictures(source, missing, 1900000)) {
		if (image) await post("art?" + new URLSearchParams({ game, kind: image.kind }), image.data, image.type);
	}
}
