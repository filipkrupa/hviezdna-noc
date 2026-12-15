// tap.worklet.js — copies the music to the main thread in blocks of 2048 frames. Output stays silent.
// out: { f: context frame of the first sample, l, r } (buffers transferred), and { done: true } after a 'stop' message.
const N = 2048;
class Tap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.n = 0; this.on = true; this.fresh();
    this.port.onmessage = () => { this.send(); this.on = false; this.port.postMessage({ done: true }); };
  }
  fresh() { this.l = new Float32Array(N); this.r = new Float32Array(N); this.n = 0; this.f = 0; }
  send() {
    if (!this.n) return;
    const l = this.n < N ? this.l.slice(0, this.n) : this.l, r = this.n < N ? this.r.slice(0, this.n) : this.r;
    this.port.postMessage({ f: this.f, l, r }, [l.buffer, r.buffer]);
    this.fresh();
  }
  process(inputs) {
    if (!this.on) return false;
    const i = inputs[0], a = i && i[0], len = a ? a.length : 128;     // no input = silence, the clock still runs
    if (!this.n) this.f = currentFrame;
    if (a) { this.l.set(a, this.n); this.r.set(i[1] || a, this.n); }
    this.n += len;
    if (this.n >= N) this.send();
    return true;
  }
}
registerProcessor('vg-tap', Tap);
