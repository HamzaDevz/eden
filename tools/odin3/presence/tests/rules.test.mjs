import assert from "node:assert";
import test from "node:test";
import { due, next, report } from "../rules.js";

// Plays a list of [seconds, game or undefined for a device gone quiet], one step a second, with the
// device reporting every 60 s and at each change. Returns what was announced or recorded, with its time
function play(steps, until) {
	const d = { seen: -1e9 };
	const out = [];
	let game;
	let sent = -Infinity;
	for (let s = 0; s <= until; s++) {
		const step = steps.find(([at]) => at === s);
		const changed = step && step[1] !== game;
		if (step) game = step[1];
		const events = [];
		if (game !== undefined && (changed || s - sent >= 60)) {
			events.push(...report(d, game, "Switch", s * 1e3));
			sent = s;
		}
		if (next(d, s * 1e3) <= s * 1e3) events.push(...due(d, s * 1e3));
		for (const e of events) out.push(e.type === "played" ? `${s} played ${e.game} ${(e.end - e.start) / 1e3}` : `${s} ${e.type} ${e.game}`);
	}
	return out;
}

test("a game is announced after a minute, and its end after two", () => {
	assert.deepEqual(play([[0, null], [10, "Smash"], [610, null]], 1000), ["70 start Smash", "730 played Smash 600", "730 end Smash"]);
});
test("a game tried for 40 s goes unnoticed, the next one does not", () => {
	assert.deepEqual(play([[0, "Zelda"], [40, "Mario"]], 200), ["100 start Mario"]);
});
test("a game relaunched after a crash never stopped", () => {
	assert.deepEqual(play([[0, "Smash"], [300, null], [390, "Smash"], [600, null]], 1000), ["60 start Smash", "720 played Smash 600", "720 end Smash"]);
});
test("switching games says the new one, not the end of the old one", () => {
	assert.deepEqual(play([[0, "Smash"], [300, null], [310, "Mario"], [500, null]], 1000),
		["60 start Smash", "310 played Smash 300", "370 start Mario", "620 played Mario 190", "620 end Mario"]);
});
test("a console that goes quiet ends its game when it was last heard", () => {
	assert.deepEqual(play([[0, "Smash"], [301, undefined]], 1000), ["60 start Smash", "450 played Smash 300", "450 end Smash"]);
});
test("a short last game still ends the evening", () => {
	assert.deepEqual(play([[0, "Smash"], [300, "Mario"], [330, null]], 1000), ["60 start Smash", "300 played Smash 300", "450 end Smash"]);
});
test("nothing pending once quiet", () => {
	const d = { seen: 0 };
	due(d, 1e6);
	assert.equal(next(d, 1e6), Infinity);
});
