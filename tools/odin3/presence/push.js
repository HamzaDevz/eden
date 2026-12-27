// Web Push: RFC 8291 (encryption) and RFC 8292 (VAPID), on WebCrypto alone.
const text = (s) => new TextEncoder().encode(s);
const EC = { name: "ECDH", namedCurve: "P-256" };
const SIGN = { name: "ECDSA", namedCurve: "P-256" };

export const encode = (bytes) =>
	btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const decode = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

function join(...parts) {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
	return out;
}

async function hkdf(salt, secret, info, length) {
	const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
	return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

async function encrypt({ p256dh, auth }, message) {
	const theirs = decode(p256dh);
	const pair = await crypto.subtle.generateKey(EC, true, ["deriveBits"]);
	const ours = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
	const theirKey = await crypto.subtle.importKey("raw", theirs, EC, false, []);
	const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: theirKey }, pair.privateKey, 256);
	const secret = await hkdf(decode(auth), shared, join(text("WebPush: info\0"), theirs, ours), 32);
	const salt = crypto.getRandomValues(new Uint8Array(16));
	const key = await hkdf(salt, secret, text("Content-Encoding: aes128gcm\0"), 16);
	const iv = await hkdf(salt, secret, text("Content-Encoding: nonce\0"), 12);
	const aes = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
	const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, join(text(message), Uint8Array.of(2)));
	return join(salt, Uint8Array.of(0, 0, 16, 0, ours.length), ours, new Uint8Array(sealed));
}

export async function newKeys() {
	const pair = await crypto.subtle.generateKey(SIGN, true, ["sign", "verify"]);
	return {
		public: encode(await crypto.subtle.exportKey("raw", pair.publicKey)),
		private: await crypto.subtle.exportKey("jwk", pair.privateKey),
	};
}

// `contact` is the address a push service can look at, as VAPID asks. Returns the push service's answer
export async function send(keys, contact, { endpoint, keys: theirs }, message) {
	const claims = { aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: contact };
	const head = encode(text(JSON.stringify({ typ: "JWT", alg: "ES256" }))) + "." + encode(text(JSON.stringify(claims)));
	const key = await crypto.subtle.importKey("jwk", keys.private, SIGN, false, ["sign"]);
	const signature = encode(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, text(head)));
	return fetch(endpoint, {
		method: "POST",
		headers: {
			Authorization: `vapid t=${head}.${signature}, k=${keys.public}`,
			"Content-Encoding": "aes128gcm",
			"Content-Type": "application/octet-stream",
			TTL: "3600",
			Urgency: "high",
		},
		body: await encrypt(theirs, JSON.stringify(message)),
	});
}
