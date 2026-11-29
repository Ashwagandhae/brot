import { msg } from "./message";
import { getPlatformName } from "./platform";

export type Coords = { lat: number; lon: number };

export async function currentPosition(): Promise<Coords | null> {
	if (getPlatformName() === "android") {
		try {
			const geo = await import("@tauri-apps/plugin-geolocation");
			let permissions = await geo.checkPermissions();
			if (permissions.location !== "granted") {
				permissions = await geo.requestPermissions(["location"]);
			}
			if (permissions.location !== "granted") return null;
			const position = await geo.getCurrentPosition();
			return {
				lat: position.coords.latitude,
				lon: position.coords.longitude,
			};
		} catch (e) {
			console.error("geolocation failed", e);
			return null;
		}
	}
	return new Promise((resolve) => {
		if (!("geolocation" in navigator)) return resolve(null);
		navigator.geolocation.getCurrentPosition(
			(position) =>
				resolve({
					lat: position.coords.latitude,
					lon: position.coords.longitude,
				}),
			() => resolve(null),
			{ timeout: 10000, maximumAge: 300000 },
		);
	});
}

export async function reportLocation() {
	const position = await currentPosition();
	if (position == null) return;
	await msg("setLocation", position);
}
