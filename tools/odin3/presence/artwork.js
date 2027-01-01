// Look up public console titles only. Never send PC window names or group data.
const retro = new Map([
	["Nintendo GameCube", "Nintendo - GameCube"], ["Nintendo 64", "Nintendo - Nintendo 64"],
	["Nintendo DS", "Nintendo - Nintendo DS"], ["Nintendo 3DS", "Nintendo - Nintendo 3DS"],
	["Nintendo Wii", "Nintendo - Wii"], ["Nintendo Wii U", "Nintendo - Wii U"],
	["Nintendo Game Boy", "Nintendo - Game Boy"], ["Nintendo Game Boy Advance", "Nintendo - Game Boy Advance"],
	["Nintendo Game Boy Color", "Nintendo - Game Boy Color"], ["Sega Dreamcast", "Sega - Dreamcast"],
	["Microsoft Xbox", "Microsoft - Xbox"], ["Microsoft Xbox 360", "Microsoft - Xbox 360"],
	...["PlayStation", "PlayStation 2", "PlayStation 3", "PlayStation 4", "PlayStation Portable", "PlayStation Vita"]
		.map((name) => ["Sony " + name, "Sony - " + name]),
]);

function thumbnails(game, dir) {
	const root = "https://thumbnails.libretro.com/" + encodeURIComponent(dir) + "/";
	const base = (s) => key(s.replace(/\.xiso$/i, "").replace(/ (?:\((?:Europe|World|USA|Japan|France)[^)]*\)).*$/, ""));
	return {
		url: root + "Named_Snaps/",
		cacheKey: root + base(game),
		async match(response) {
			// Compare within this system only. No substring matches between sequels.
			const wanted = base(game);
			let best, score = 0;
			for (const [, file] of (await response.text()).matchAll(/href="([^"/]+\.png)"/gi)) {
				const name = decodeURIComponent(file.slice(0, -4));
				if (/[\\/]/.test(name) || base(name) !== wanted || /\((Demo|Beta|Proto)/i.test(name)) continue;
				const rank = /\(France/.test(name) ? 4 : /\(Europe/.test(name) ? 3 : /\(USA/.test(name) ? 2 : 1;
				if (rank > score) { best = file; score = rank; }
			}
			return best ? { scene: [root + "Named_Snaps/" + best], cover: [root + "Named_Boxarts/" + best] } : {};
		},
	};
}

const words = (s) => s.replace(/[™®]/g, "").normalize("NFD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const key = (s) => words(s).replaceAll(" ", "").toLowerCase();

export function catalogue(game, system, titleId) {
	if (!game || !words(game)) return;
	if (retro.has(system)) return thumbnails(game, retro.get(system));
	if (system !== "Nintendo Switch") return;
	const id = /^01[0-9a-f]{14}$/i.test(titleId) ? titleId.toLowerCase() : null;
	const query = new URLSearchParams({
		q: id ? "application_id_s:" + id : words(game), fq: "type:GAME", wt: "json", rows: "10",
		fl: "title,system_names_txt,application_id_s,image_url_h2x1_s,image_url_sq_s",
	});
	return {
		url: "https://search.nintendo-europe.com/en/select?" + query,
		async match(response) {
			const docs = (await response.json()).response.docs;
			const results = docs.filter((d) => id ? d.application_id_s === id :
				d.system_names_txt?.includes(system) && d.title && key(d.title) === key(game));
			if (results.length !== 1) return {};
			const { image_url_h2x1_s: scene, image_url_sq_s: cover } = results[0];
			const safe = (url) => /^https:\/\/www\.nintendo\.com\/eu\/media\/images\/[\w./-]+\.(jpg|png|webp)$/i.test(url);
			return {
				scene: safe(scene) ? [...new Set([scene.replace("_image500w.", "_image1600w."), scene])] : [],
				cover: safe(cover) ? [cover] : [],
			};
		},
	};
}

export async function pictures(source, missing, limit, get = fetch) {
	const read = (url) => get(url, { signal: AbortSignal.timeout(6000), redirect: "error" });
	const result = await read(source.url);
	if (!result.ok) throw new Error("Catalogue unavailable");
	const urls = await source.match(result);
	return Promise.all(missing.map(async (kind) => {
		for (const url of urls[kind] ?? []) {
			try {
				const response = await read(url);
				const type = response.headers.get("Content-Type")?.split(";")[0];
				const size = Number(response.headers.get("Content-Length"));
				if (!response.ok || !/^image\/(jpeg|png|webp)$/.test(type) || size > limit) continue;
				const data = await response.arrayBuffer();
				if (data.byteLength && data.byteLength <= limit) return { kind, type, data };
			} catch { /* Try the smaller version. */ }
		}
	}));
}
