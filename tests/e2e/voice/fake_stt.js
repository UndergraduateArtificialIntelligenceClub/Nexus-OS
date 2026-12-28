(() => {
  class FakeSpeechRecognition {
    constructor() {
      this.continuous = false;
      this.interimResults = true;
      this.lang = "en-US";
      this.maxAlternatives = 1;
      this.onresult = null;
      this.onerror = null;
      this.onend = null;
      this.onstart = null;
      this.onaudiostart = null;
      window.__nexusFakeSpeech = this;
    }
    start() {
      this.onstart && this.onstart(new Event("start"));
      this.onaudiostart && this.onaudiostart(new Event("audiostart"));
    }
    stop() {
      this.onend && this.onend(new Event("end"));
    }
    abort() {
      this.onend && this.onend(new Event("end"));
    }
    emitFinal(text) {
      const result = Object.assign([{ transcript: text }], { isFinal: true });
      this.onresult && this.onresult({ results: [result], resultIndex: 0 });
      this.onend && this.onend(new Event("end"));
    }
  }
  window.webkitSpeechRecognition = FakeSpeechRecognition;
  window.SpeechRecognition = FakeSpeechRecognition;
  window.__nexusFakeStt = true;
  HTMLMediaElement.prototype.play = function () {
    window.__nexusPlayCount = (window.__nexusPlayCount || 0) + 1;
    setTimeout(() => this.onended && this.onended(new Event("ended")), 30);
    return Promise.resolve();
  };
  window.__statusLog = [];
  const tick = () => {
    const el = document.querySelector("[data-status]");
    if (el && !el.__watched) {
      el.__watched = true;
      window.__statusLog.push(el.getAttribute("data-status"));
      new MutationObserver(() => {
        window.__statusLog.push(el.getAttribute("data-status"));
      }).observe(el, { attributes: true, attributeFilter: ["data-status"] });
    }
    requestAnimationFrame(tick);
  };
  tick();
})();
