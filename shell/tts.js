// Sprachausgabe (speechSynthesis) mit VAD-Unterdrückung; aus shell.js ausgelagert.
let ttsActive = false;
let ttsTailTimer;
let ttsVersion = 0;
let selectedVoice = null;
let warnedVoice = false;
let hooks = {
	setSuppress: () => {},
	onChange: () => {},
	holdSuppress: () => false,
	onWarn: () => {},
};

export function initTts(next) {
	hooks = { ...hooks, ...next };
}

export function isSpeaking() {
	return ttsActive;
}

export function stopSpeech() {
	ttsVersion++;
	clearTimeout(ttsTailTimer);
	window.speechSynthesis.cancel();
	ttsActive = false;
	hooks.setSuppress(false);
	hooks.onChange();
}

function chooseVoice() {
	if (selectedVoice) return selectedVoice;
	const voices = window.speechSynthesis.getVoices();
	if (!voices.length) return null;
	const german = voices.filter(voice => voice.lang.toLowerCase().startsWith("de"));
	selectedVoice = german.find(voice => voice.name.toLowerCase().includes("anna")) || german[0] || voices[0];
	if (!german.length && !warnedVoice) {
		warnedVoice = true;
		hooks.onWarn("keine deutsche Stimme gefunden");
	}
	return selectedVoice;
}

export function speak(value) {
	const text = String(value || "").trim();
	if (!text) return;
	stopSpeech();
	const version = ttsVersion;
	const utterance = new SpeechSynthesisUtterance(text);
	const voice = chooseVoice();
	if (voice) utterance.voice = voice;
	utterance.lang = voice?.lang || "de-DE";
	utterance.rate = 1.05;
	utterance.onstart = () => {
		if (version !== ttsVersion) return;
		ttsActive = true;
		hooks.setSuppress(true);
		hooks.onChange();
	};
	const finish = () => {
		if (version !== ttsVersion) return;
		ttsActive = false;
		clearTimeout(ttsTailTimer);
		ttsTailTimer = setTimeout(() => {
			if (version === ttsVersion && !hooks.holdSuppress()) hooks.setSuppress(false);
		}, 300);
		hooks.onChange();
	};
	utterance.onend = finish;
	utterance.onerror = finish;
	window.speechSynthesis.speak(utterance);
}

window.speechSynthesis.addEventListener("voiceschanged", chooseVoice);
