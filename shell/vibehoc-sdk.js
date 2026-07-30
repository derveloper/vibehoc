(() => {
  let voiceHandler = null;
  const pending = new Map();

  function reply(id, handled) {
    window.parent.postMessage({ type: "vibehoc:handled", id, handled }, "*");
  }

  function handleVoice(message) {
    if (typeof voiceHandler !== "function") {
      reply(message.id, false);
      return;
    }
    try {
      const task = Promise.resolve(voiceHandler(message.text));
      pending.set(message.id, task);
      task.then(handled => reply(message.id, Boolean(handled))).catch(() => reply(message.id, false)).finally(() => {
        pending.delete(message.id);
      });
    } catch {
      reply(message.id, false);
    }
  }

  function beep({ freq = 880, ms = 120, count = 1 } = {}) {
    window.parent.postMessage({ type: "vibehoc:beep", freq, ms, count }, "*");
  }

  window.addEventListener("message", ({ data }) => {
    if (data?.type === "vibehoc:voice" && Number.isInteger(data.id) && typeof data.text === "string") {
      handleVoice(data);
    }
  });

  window.vibehoc = {
    onVoice(handler) {
      voiceHandler = typeof handler === "function" ? handler : null;
    },
    speak(text) {
      window.parent.postMessage({ type: "vibehoc:speak", text: String(text) }, "*");
    },
    beep,
  };

  window.parent.postMessage({ type: "vibehoc:ready" }, "*");
})();
