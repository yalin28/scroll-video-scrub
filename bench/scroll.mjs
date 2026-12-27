// Run the same scroll trace against a local copy of either version, without a browser.
import { setMaxListeners } from 'node:events';
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const frames = 600;
const height = 800;
const queue = new Map();
let nextId = 0;
const viewport = Object.assign(new EventTarget(), {
  innerHeight: height, innerWidth: 1280, devicePixelRatio: 1, scrollY: 0,
  matchMedia: () => new EventTarget(),
});
globalThis.window = viewport;
setMaxListeners(100, viewport);
globalThis.requestAnimationFrame = callback => {
  queue.set(++nextId, callback);
  return nextId;
};
globalThis.cancelAnimationFrame = id => queue.delete(id);
if (!globalThis.navigator) globalThis.navigator = { userAgent: 'Chrome' };
if (!globalThis.CustomEvent) globalThis.CustomEvent = class extends Event {};

await import(pathToFileURL(resolve(process.argv[2] || 'scroll-video.js')));

function benchmark(count) {
  let reads = 0;
  let seeks = 0;
  let callbacks = 0;
  const instances = [];
  const pending = new Set();
  const loading = new Set();
  const scroll = new Event('scroll');
  viewport.scrollY = 0;
  for (let i = 0; i < count; i++) {
    const section = new EventTarget();
    section.getBoundingClientRect = () => {
      reads++;
      const top = i * 4 * height - viewport.scrollY;
      return { top, bottom: top + 4 * height };
    };
    const video = Object.assign(new EventTarget(), {
      tagName: 'VIDEO', parentElement: section, duration: 18,
      dataset: {
        videoBasepath: 'display',
        videoProgressKf: '{"start":"a0t","end":"a0b - 100vh"}',
        videoLoadKf: '{"start":"a0t - 150vh","end":"a0b + 150vh"}',
      },
      load() { loading.add(video); },
    });
    let time = 0;
    Object.defineProperty(video, 'currentTime', {
      get: () => time,
      set(value) {
        time = value;
        seeks++;
        pending.add(video);
      },
    });
    instances.push(new viewport.ScrollVideo(video));
  }

  function run() {
    reads = seeks = callbacks = 0;
    const start = performance.now();
    for (let frame = 1; frame <= frames; frame++) {
      const phase = frame / frames;
      viewport.scrollY = (1 - Math.abs(phase * 2 - 1)) * (4 * count - 1) * height;
      for (const video of loading) video.dispatchEvent(new Event('loadedmetadata'));
      loading.clear();
      viewport.dispatchEvent(scroll);
      callbacks += queue.size;
      const batch = [...queue.values()];
      queue.clear();
      for (const callback of batch) callback();
      for (const video of pending) video.dispatchEvent(new Event('seeked'));
      pending.clear();
    }
    return performance.now() - start;
  }

  for (let i = 0; i < 5; i++) run();
  const times = Array.from({ length: 15 }, run).sort((a, b) => a - b);
  for (const instance of instances) instance.destroy();
  return { instances: count, frames, medianMs: +times[7].toFixed(3), callbacks, reads, seeks };
}

console.table([benchmark(1), benchmark(10), benchmark(100)]);
