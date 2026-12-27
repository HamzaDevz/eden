// When a game counts as started and finished. A device is {game, system, since, seen, last, left, told}:
// `last` is the game that just stopped, kept a while in case it comes back, `told` the one last announced.
export const START = 60e3; // a game tried for less is not announced
export const END = 120e3; // a game that comes back sooner never stopped
export const SILENT = 150e3; // a device says something every minute, asleep or unplugged it does not

const stop = (d, at) => Object.assign(d, { last: d.game, left: at, game: null });

const played = (d, end) =>
	end - d.since >= START ? [{ type: "played", game: d.last, system: d.system, start: d.since, end }] : [];

export function report(d, game, system, now) {
	const events = due(d, now);
	d.seen = now;
	if (game === d.game) return events;
	if (d.game) stop(d, now);
	if (!game) return events;
	if (d.last === game) {
		Object.assign(d, { game, last: null });
		return events;
	}
	if (d.last) events.push(...played(d, d.left));
	Object.assign(d, { game, system, since: now, last: null });
	return events;
}

export function due(d, now) {
	const events = [];
	if (d.game && now - d.seen >= SILENT) stop(d, d.seen);
	if (d.game && d.told !== d.game && now - d.since >= START) {
		d.told = d.game;
		events.push({ type: "start", game: d.game, system: d.system });
	}
	if (d.last && now - d.left >= END) {
		events.push(...played(d, d.left));
		if (d.told) events.push({ type: "end", game: d.told, ms: d.told === d.last ? d.left - d.since : 0 });
		Object.assign(d, { last: null, told: null });
	}
	return events;
}

export const online = (d, now) => now - d.seen < SILENT;

// When to look at this device again, Infinity when nothing is pending
export function next(d, now) {
	const at = [];
	if (d.game || online(d, now)) at.push(d.seen + SILENT);
	if (d.game && d.told !== d.game) at.push(d.since + START);
	if (d.last) at.push(d.left + END);
	return Math.min(...at);
}
