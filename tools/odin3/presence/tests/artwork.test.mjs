import test from "node:test";
import assert from "node:assert/strict";
import { catalogue, pictures } from "../artwork.js";

const game = "Donkey Kong Country Returns HD";
const doc = {
	title: game, system_names_txt: ["Nintendo Switch"], application_id_s: "01009d901bc56000",
	image_url_h2x1_s: "https://www.nintendo.com/eu/media/images/test_image500w.jpg",
	image_url_sq_s: "https://www.nintendo.com/eu/media/images/square.jpg",
};
const docs = (...docs) => Response.json({ response: { docs } });
test("Switch ID selects the loaded game even if the ES-DE name differs", async () => {
	const source = catalogue("DK", "Nintendo Switch", "01009D901BC56000");
	assert.ok(source.url.includes("01009d901bc56000"));
	assert.deepEqual(await source.match(docs({ ...doc, application_id_s: "01002da013484000" })), {});
	assert.equal((await source.match(docs(doc))).scene.length, 2);
});
test("history needs an unambiguous exact title and platform", async () => {
	const source = catalogue(game, "Nintendo Switch");
	assert.deepEqual(await source.match(docs({ ...doc, title: game + " Demo" })), {});
	assert.deepEqual(await source.match(docs({ ...doc, system_names_txt: ["Wii"] })), {});
	assert.deepEqual(await source.match(docs(doc, doc)), {});
	assert.deepEqual((await source.match(docs({ ...doc, image_url_sq_s: "https://example.com/a.jpg" }))).cover, []);
	assert.equal(catalogue("private window", "PC"), undefined);
});
test("only fetch the missing scene and retry smaller artwork if necessary", async () => {
	const source = catalogue(game, "Nintendo Switch");
	const visited = [];
	const [scene] = await pictures(source, ["scene"], 100, async (url) => {
		visited.push(url);
		if (url === source.url) return docs(doc);
		return new Response(new Uint8Array(url.includes("1600w") ? 101 : 60), { headers: { "Content-Type": "image/jpeg" } });
	});
	assert.equal(scene.data.byteLength, 60);
	assert.equal(visited.length, 3);
	assert.equal(visited.at(-1), doc.image_url_h2x1_s);
});
test("retro matching ignores region tags but preserves sequel numbers", async () => {
	const source = catalogue("Metal Gear Solid Portable Ops", "Sony PlayStation Portable");
	const result = await source.match(new Response('<a href="Metal%20Gear%20Solid%20Portable%20Ops%202.png"><a href="Metal%20Gear%20Solid%20-%20Portable%20Ops%20(Europe).png">'));
	assert.match(result.scene[0], /Named_Snaps.*Europe/);
});
