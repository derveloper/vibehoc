// Dezente Fortschritts-Anzeige rechts: indeterminierter Zustand + chronologische Tool-Schritte.
const panel = document.querySelector("#progresspanel");
const titleEl = document.querySelector("#progresstitle");
const stepsEl = document.querySelector("#progresssteps");
const liveEl = document.querySelector("#progresslive");
const items = [];
let hideTimer;

function render() {
	stepsEl.replaceChildren(...items.slice(-7).map(item => {
		const row = document.createElement("div");
		row.className = item.running ? "running" : "done";
		row.textContent = `${item.running ? "▸" : "✓"} ${item.name}${item.detail ? ` · ${item.detail}` : ""}`;
		return row;
	}));
}

function show() {
	clearTimeout(hideTimer);
	panel.dataset.visible = "true";
}

export const progress = {
	reset(text = "Agent arbeitet…") {
		items.length = 0;
		render();
		liveEl.textContent = "";
		titleEl.textContent = text;
		show();
	},
	step(name, phase, detail) {
		titleEl.textContent = "Agent arbeitet…";
		if (phase === "start") {
			items.push({ name, detail, running: true });
		} else {
			const item = [...items].reverse().find(candidate => candidate.running && candidate.name === name);
			if (item) item.running = false;
		}
		render();
		show();
	},
	setLive(text) {
		liveEl.textContent = String(text).slice(-220);
		show();
	},
	finish(delay = 4000) {
		for (const item of items) item.running = false;
		render();
		titleEl.textContent = "Fertig";
		clearTimeout(hideTimer);
		hideTimer = setTimeout(() => {
			panel.dataset.visible = "false";
			items.length = 0;
			render();
			liveEl.textContent = "";
		}, delay);
	},
};

export function progressFail(text = "Abgebrochen", delay = 2500) {
	if (panel.dataset.visible !== "true") return;
	for (const item of items) item.running = false;
	render();
	titleEl.textContent = text;
	clearTimeout(hideTimer);
	hideTimer = setTimeout(() => {
		panel.dataset.visible = "false";
		items.length = 0;
		render();
		liveEl.textContent = "";
	}, delay);
}
