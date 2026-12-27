  (() => {
    'use strict';

    // 单文件浏览器脚本，保持 Chrome/Edge 79、Firefox 68、Safari 13 的语法兼容性。
    const VERSION = '1.0.0';
    const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
    const isSafari = () => /^((?!chrome|android).)*safari/i.test(navigator.userAgent);

    // 所有实例共享滚动监听和帧。只在同一帧复用测量，保留动态布局、sticky 和 transform 的位置变化。
    const instances = new Set();
    const anchorBoxes = new WeakMap();
    let rafId = null;
    let updateAll = false;

    function readFrame() {
      return {
        y: window.scrollY,
        vh: window.innerHeight / 100,
        vw: window.innerWidth / 100,
      };
    }

    function anchorPosition(el, side, sign) {
      if (!anchorBoxes.has(el)) anchorBoxes.set(el, { frame: null, rect: null });
      const box = anchorBoxes.get(el);
      return frame => {
        if (box.frame !== frame) {
          box.rect = el.getBoundingClientRect();
          box.frame = frame;
        }
        return sign * (box.rect[side] + frame.y);
      };
    }

    function schedule() {
      if (rafId === null) rafId = requestAnimationFrame(flush);
    }

    function onScroll() {
      updateAll = true;
      schedule();
    }

    function onResize() {
      // 换屏可能改变 DPR，但不跨宽度断点。
      for (const instance of instances) {
        if (instance._retina) instance._refreshSource();
      }
      onScroll();
    }

    function flush() {
      rafId = null;
      const frame = readFrame();
      const updates = [];
      for (const instance of instances) {
        if (!updateAll && !instance._dirty) continue;
        const progress = instance._measure(frame);
        // 区间外的进度通常一直是 0 或 1，跳过重复的媒体访问。显式同步和逐帧通知仍执行。
        const changed = instance._dirty || progress !== instance._lastProgress;
        if (progress !== null && (changed || instance._overlay || instance._progressEpsilon === 0)) {
          updates.push({ instance, progress });
        }
        instance._dirty = false;
      }
      updateAll = false;

      // 布局读完再换源、seek 和通知调用方。回调可能销毁后面的实例。
      for (const { instance, progress } of updates) {
        if (instance._destroyed) continue;
        try {
          instance._render(progress);
        } catch (error) {
          // 单个页面回调异常不应中断其他实例的更新。
          setTimeout(() => { throw error; }, 0);
        }
      }
    }

    function watchMedia(query, listener) {
      // Safari 13 只提供 addListener / removeListener。
      if (typeof query.addEventListener === 'function') {
        query.addEventListener('change', listener);
        return () => query.removeEventListener('change', listener);
      }
      query.addListener(listener);
      return () => query.removeListener(listener);
    }

    // 只在初始化时解析加减表达式。每个项只读取自己用到的视口尺寸或锚点。
    function compilePosition(value, anchors, label) {
      if (typeof value === 'number' && Number.isFinite(value)) return () => value;
      if (typeof value !== 'string' || !value.trim()) {
        throw new Error(`[ScrollVideo] ${label} 必须是非空字符串或有限数字`);
      }

      const input = value.trim().toLowerCase();
      const token = /\s*([+-]?)\s*(?:a(\d+)([tb])|([tb])|((?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|vh|vw)?)/y;
      const terms = [];
      while (token.lastIndex < input.length) {
        const match = token.exec(input);
        if (!match || (terms.length && !match[1])) {
          throw new Error(`[ScrollVideo] ${label} 表达式无效：${value}`);
        }
        const [, operator, index, edge, viewport, number, unit] = match;
        const sign = operator === '-' ? -1 : 1;
        if (edge) {
          const el = anchors[Number(index)];
          if (!el) throw new Error(`[ScrollVideo] ${label} 缺少锚点 a${index}`);
          terms.push(anchorPosition(el, edge === 't' ? 'top' : 'bottom', sign));
        } else if (viewport) {
          terms.push(frame => sign * (viewport === 't' ? frame.y : frame.y + 100 * frame.vh));
        } else {
          const n = sign * Number(number);
          terms.push(unit === 'vh' || unit === 'vw' ? frame => n * frame[unit] : () => n);
        }
      }
      if (terms.length === 1) return terms[0];
      return frame => {
        let total = 0;
        for (const term of terms) total += term(frame);
        return total;
      };
    }

    class ScrollVideo {
      constructor(target, options = {}) {
        this._opts = {
          ...ScrollVideo.DEFAULTS,
          ...options,
          breakpoints: { ...ScrollVideo.DEFAULTS.breakpoints, ...options.breakpoints },
        };
        const el = typeof target === 'string' ? document.querySelector(target) : target;
        if (!el) throw new Error(`[ScrollVideo] 找不到目标元素: ${target}`);
        this._video = el.tagName === 'VIDEO' ? el : el.querySelector('video');
        if (!this._video) throw new Error('[ScrollVideo] 容器内没有 <video>');
        this._el = el === this._video ? el.parentElement || el : el;

        this._id = `sv-${Math.random().toString(36).slice(2, 8)}`;
        this._duration = 0;
        this._ready = false;
        this._failed = false;
        this._destroyed = false;
        this._sourceURLs = [];
        this._sourceIndex = 0;
        this._seekTarget = null;
        this._seekInFlight = false;
        this._lastProgress = -1;
        this._lastEmitted = -1;
        this._inRange = false;
        this._lastDirection = '';
        this._dirty = false;
        this._overlay = null;
        this._debugMode = this._opts.debug === true ? 'overlay' : this._opts.debug;
        this._readConfig();
        this._bindEvents();

        if (this._debugMode === 'overlay') this._createOverlay();
        this.recalc();
        this._debug('info', `组件初始化完成（version ${VERSION}）`);
      }

      _readConfig() {
        const data = this._video.dataset;
        this._basePath = (data.videoBasepath || this._opts.basePath || '').replace(/\/+$/, '');
        if (!this._basePath && !this._video.src) {
          throw new Error('[ScrollVideo] 请设置 video.src、data-video-basepath 或 options.basePath');
        }
        this._alpha = data.videoAlpha === 'true';
        this._retina = Boolean(this._basePath) && data.videoRetina === 'retina';
        this._poster = data.videoPoster;
        const progress = data.videoProgressKf === undefined
          ? '{"start":"a0t","end":"a0b - 100vh"}' : data.videoProgressKf;
        this._progressKf = this._parseKf(progress, 'data-video-progress-kf');
        this._loadKf = data.videoLoadKf && this._parseKf(data.videoLoadKf, 'data-video-load-kf');
        this._substitutionMap = {};
        if (data.videoBreakpointSubstitutionMap) {
          try {
            this._substitutionMap = JSON.parse(data.videoBreakpointSubstitutionMap) || {};
          } catch {
            this._debug('error', 'data-video-breakpoint-substitution-map 不是合法 JSON');
          }
        }
        this._viewport = this._detectViewport();
        const { seekEpsilon, progressEpsilon } = this._opts;
        this._seekEpsilon = Number.isFinite(seekEpsilon) && seekEpsilon >= 0
          ? seekEpsilon : ScrollVideo.DEFAULTS.seekEpsilon;
        this._progressEpsilon = Number.isFinite(progressEpsilon) && progressEpsilon >= 0
          ? progressEpsilon : ScrollVideo.DEFAULTS.progressEpsilon;
      }

      _parseKf(raw, attrName) {
        let kf;
        try {
          kf = JSON.parse(raw);
        } catch {
          throw new Error(`[ScrollVideo] ${attrName} 不是合法 JSON`);
        }
        if (!kf || typeof kf !== 'object' || Array.isArray(kf)) {
          throw new Error(`[ScrollVideo] ${attrName} 必须是 JSON 对象`);
        }
        if (kf.anchors !== undefined && !Array.isArray(kf.anchors)) {
          throw new Error(`[ScrollVideo] ${attrName}.anchors 必须是数组`);
        }
        const anchors = kf.anchors && kf.anchors.length ? kf.anchors.map(selector => {
          if (typeof selector !== 'string') throw new Error(`[ScrollVideo] ${attrName} 包含无效 anchor`);
          const el = this._el.querySelector(selector) || document.querySelector(selector);
          if (!el) throw new Error(`[ScrollVideo] anchor 不存在: ${selector}`);
          return el;
        }) : [this._el];
        const { progress = [0, 1] } = kf;
        if (!Array.isArray(progress) || progress.length !== 2 || !progress.every(Number.isFinite)) {
          throw new Error(`[ScrollVideo] ${attrName}.progress 必须是两个有限数字`);
        }
        return {
          start: compilePosition(kf.start, anchors, `${attrName}.start`),
          end: compilePosition(kf.end, anchors, `${attrName}.end`),
          from: clamp(progress[0], 0, 1),
          to: clamp(progress[1], 0, 1),
          ease: kf.ease,
          invalid: false,
        };
      }

      _bindEvents() {
        this._onLoadedMetadata = () => this._loadedMetadata();
        this._onVideoError = () => this._videoError();
        this._onSeeked = () => {
          this._seekInFlight = false;
          this._flushSeek();
        };
        this._video.addEventListener('loadedmetadata', this._onLoadedMetadata);
        this._video.addEventListener('error', this._onVideoError);
        this._video.addEventListener('seeked', this._onSeeked);

        const bp = this._opts.breakpoints;
        this._unwatch = [];
        if (this._basePath) {
          for (const width of [bp.xsmall, bp.small, bp.medium, bp.large]) {
            const query = window.matchMedia(`(max-width: ${width}px)`);
            this._unwatch.push(watchMedia(query, () => this._refreshSource()));
          }
        }
        this._reducedMotion = this._opts.reducedMotion === true;
        if (typeof this._opts.reducedMotion !== 'boolean') {
          const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
          this._reducedMotion = motion.matches;
          this._unwatch.push(watchMedia(motion, () => {
            this._reducedMotion = motion.matches;
            if (motion.matches) this._requestSeek(0);
            this._schedule();
          }));
        }

        if (!instances.size) {
          window.addEventListener('scroll', onScroll, { passive: true });
          window.addEventListener('resize', onResize);
        }
        instances.add(this);
      }

      _schedule() {
        this._dirty = true;
        schedule();
      }

      /* ---------------- 断点 / DPR / 格式 ---------------- */

      _detectViewport() {
        const bp = this._opts.breakpoints;
        const w = window.innerWidth;
        if (w <= bp.xsmall) return 'xsmall';
        if (w <= bp.small) return 'small';
        if (w <= bp.medium) return 'medium';
        if (w <= bp.large) return 'large';
        return 'xlarge';
      }

      _refreshSource() {
        this._viewport = this._detectViewport();
        if (!this._sourceURLs.length) return;
        const urls = this._buildSourceList();
        // 多个断点常指向相同素材。保留当前加载状态，包括已成功的回退格式。
        if (urls[0] === this._sourceURLs[0]) return;
        const current = this._sourceURLs[this._sourceIndex];
        this._sourceURLs = urls;
        if (!this._failed && urls[0] === current) {
          this._sourceIndex = 0;
          return;
        }
        this._setSource(0);
      }

      _pickExtensions() {
        // Safari 优先 mp4；带 alpha 时 Safari 用 mov（HEVC with Alpha）
        if (this._alpha) {
          return isSafari() ? ['mov', 'mp4', 'webm'] : ['webm', 'mp4'];
        }
        return isSafari() ? ['mp4', 'webm'] : ['webm', 'mp4'];
      }

      _buildSourceList() {
        const viewport = this._substitutionMap[this._viewport] || this._viewport;
        const extensions = this._pickExtensions();
        const suffixes = this._retina && window.devicePixelRatio > 1
          ? ['_2x', '']
          : [''];
        return suffixes.reduce((urls, suffix) => urls.concat(
          extensions.map(ext => `${this._basePath}/${viewport}${suffix}.${ext}`)
        ), []);
      }

      _startSource() {
        const video = this._video;
        if (video.preload === 'none') video.preload = 'metadata';
        if (this._basePath) {
          this._sourceURLs = this._buildSourceList();
          this._setSource(0);
          return;
        }
        // 原生 src 可能已由浏览器加载。复用缓冲区，避免再次请求和闪屏。
        this._sourceURLs = [video.src];
        if (video.error) this._videoError();
        else if (video.readyState >= 1) this._loadedMetadata();
      }

      _setSource(index) {
        const video = this._video;
        // 换源与格式回退共用一个待定位时间，优先保留尚未执行的最新请求。
        if (this._seekTarget === null && this._ready && Number.isFinite(video.currentTime)) {
          this._seekTarget = video.currentTime;
        }
        this._sourceIndex = index;
        this._failed = false;
        this._ready = false;
        this._duration = 0;
        this._seekInFlight = false;
        const url = this._sourceURLs[index];
        this._debug('info', `加载视频源：${url}`);
        video.src = url;
        video.load();
      }

      _loadedMetadata() {
        if (this._destroyed || this._failed || !this._sourceURLs.length) return;
        const duration = this._video.duration;
        // readyState 已经可用时，原生 loadedmetadata 事件仍可能在队列中。
        if (this._ready && duration === this._duration) return;
        this._duration = Number.isFinite(duration) && duration > 0 ? duration : 0;
        this._ready = this._duration > 0;
        if (this._reducedMotion) this._requestSeek(0);
        else this._flushSeek();

        this._debug('info', `视频时长 ${this._duration.toFixed(3)}s`);
        this._emit('ready', { duration: this._duration });
        if (typeof this._opts.onReady === 'function') {
          this._opts.onReady({ duration: this._duration, video: this._video });
        }
        // 即使滚动已停止，也要把预加载阶段的 time=0 更新为真实目标时间。
        if (!this._reducedMotion && !this._destroyed) {
          this._lastEmitted = -1;
          this._schedule();
        }
      }

      _videoError() {
        if (this._destroyed || this._failed || !this._sourceURLs.length) return;
        if (this._sourceIndex + 1 < this._sourceURLs.length) {
          this._setSource(this._sourceIndex + 1);
          return;
        }
        this._failed = true;
        this._ready = false;
        this._duration = 0;
        this._seekTarget = null;
        this._seekInFlight = false;
        if (this._poster) {
          this._video.poster = this._poster;
          this._video.removeAttribute('src');
          this._video.load();
        }
        const message = '所有视频源均加载失败';
        this._debug('error', message);
        this._emit('error', { message });
        if (typeof this._opts.onError === 'function') this._opts.onError({ message });
      }

      /* ---------------- 滚动位置与视频时间 ---------------- */

      _validRange(kf, start, end) {
        const valid = Number.isFinite(start) && Number.isFinite(end) && end > start;
        if (!valid && !kf.invalid) {
          this._debug('error', `${kf === this._loadKf ? '加载' : '进度'}滚动区间无效：start=${start}, end=${end}`);
        }
        kf.invalid = !valid;
        return valid;
      }

      _measure(frame) {
        if (this._failed) return null;
        // 有原生封面时，减弱动态效果的用户不必先下载视频才能看到静态画面。
        if (this._reducedMotion && (this._sourceURLs.length || (this._basePath && this._video.poster))) {
          return null;
        }
        const load = this._loadKf;
        if (load) {
          const start = load.start(frame);
          const end = load.end(frame);
          if (!this._validRange(load, start, end) || frame.y < start || frame.y > end) return null;
        }
        if (this._reducedMotion) return 0;

        const kf = this._progressKf;
        const start = kf.start(frame);
        const end = kf.end(frame);
        if (!this._validRange(kf, start, end)) return null;
        const raw = (frame.y - start) / (end - start);
        return Number.isFinite(raw) ? clamp(raw, 0, 1) : null;
      }

      _render(progress) {
        if (!this._sourceURLs.length) this._startSource();
        if (this._reducedMotion || this._failed || this._destroyed) return;

        const { from, to } = this._progressKf;
        const target = this._duration * (from + (to - from) * this._ease(progress));
        const currentTime = this._video.currentTime;
        if (target > currentTime + this._seekEpsilon) this._lastDirection = '正放 ↓';
        else if (target < currentTime - this._seekEpsilon) this._lastDirection = '回滚 ↑';

        if (this._ready) this._requestSeek(target, currentTime);
        else if (progress !== this._lastProgress) this._seekTarget = null;
        this._lastProgress = progress;
        const inside = progress > 0 && progress < 1;
        if (inside !== this._inRange) {
          this._inRange = inside;
          this._debug('info', inside ? '进入滚动区间' : '离开滚动区间');
          this._emit(inside ? 'enter' : 'exit', { progress });
        }
        if (this._lastEmitted < 0 || Math.abs(progress - this._lastEmitted) >= this._progressEpsilon ||
            (!inside && this._lastEmitted !== progress)) {
          this._lastEmitted = progress;
          const detail = { progress, time: target, direction: this._lastDirection };
          this._emit('progress', detail);
          if (typeof this._opts.onProgress === 'function') this._opts.onProgress(detail);
        }
        this._updateDebugStatus(progress, target, this._lastDirection);
      }

      _ease(p) {
        const name = this._progressKf.ease || 'linear';
        if (name === 'easeInOutQuad') {
          return p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
        }
        if (name === 'easeOutQuad') {
          return 1 - (1 - p) * (1 - p);
        }
        return p;
      }

      _requestSeek(time, currentTime) {
        if (!Number.isFinite(time)) return;
        // 即使目标又回到了当前帧，也要覆盖掉上一次排队的请求。
        this._seekTarget = time;
        this._flushSeek(currentTime);
      }

      _flushSeek(currentTime) {
        if (!this._ready || this._seekTarget === null || this._seekInFlight || this._video.seeking) return;
        const target = clamp(this._seekTarget, 0, this._duration);
        this._seekTarget = null;
        if (currentTime === undefined) currentTime = this._video.currentTime;
        if (target === currentTime || Math.abs(target - currentTime) < this._seekEpsilon) return;
        try {
          this._seekInFlight = true;
          this._video.currentTime = target;
        } catch (error) {
          this._seekInFlight = false;
          this._debug('error', `设置 currentTime 失败：${error && error.message ? error.message : error}`);
        }
      }

      _emit(name, detail) {
        this._el.dispatchEvent(new CustomEvent(`scrollvideo:${name}`, {
          detail,
          bubbles: true,
        }));
      }

      /* ---------------- debug ---------------- */

      setDebug(mode) {
        if (this._destroyed) return;
        this._debugMode = mode === true ? 'overlay' : mode;
        if (this._debugMode === 'overlay') {
          this._createOverlay();
          this._schedule();
        } else {
          this._destroyOverlay();
        }
        this._debug('info', `debug 模式：${this._debugMode || 'off'}`);
      }

      _debug(level, message) {
        if (!this._debugMode) return;
        const line = `[${level}] ${message}`;
        console.log(`[ScrollVideo:${this._id}]`, line);
        if (this._overlay) {
          const row = document.createElement('div');
          row.textContent = line;
          row.className = `sv-debug__log-line sv-debug__log-line--${level}`;
          this._overlay.log.appendChild(row);
          while (this._overlay.log.children.length > 40) {
            this._overlay.log.removeChild(this._overlay.log.firstChild);
          }
          this._overlay.log.scrollTop = this._overlay.log.scrollHeight;
        }
      }

      _updateDebugStatus(progress, target, direction) {
        if (!this._overlay) return;
        this._overlay.status.textContent =
          `scrollY=${Math.round(window.scrollY)}\n` +
          `progress=${progress.toFixed(4)}  target=${target.toFixed(3)}s\n` +
          `currentTime=${this._video.currentTime.toFixed(3)}s / ${this._duration.toFixed(3)}s\n` +
          `方向：${direction}`;
        this._overlay.fill.style.transform = `scaleX(${progress})`;

        // 勾选“逐帧 log”后，每次 rAF 都往控制台输出一次，直观感受配合过程
        if (this._overlay.verbose.checked) {
          console.log(
            `[ScrollVideo:${this._id}][frame] progress=${progress.toFixed(4)} ` +
            `target=${target.toFixed(3)}s actual=${this._video.currentTime.toFixed(3)}s ${direction}`
          );
        }
      }

      _createOverlay() {
        if (this._overlay) return;
        ScrollVideo._injectDebugStyles();

        const root = document.createElement('aside');
        root.className = 'sv-debug';
        root.setAttribute('aria-label', 'ScrollVideo 调试信息');
        root.innerHTML = `
          <div class="sv-debug__head">
            <span>ScrollVideo 调试信息</span>
            <button type="button" class="sv-debug__close" aria-label="关闭调试面板">×</button>
          </div>
          <div class="sv-debug__track"><div class="sv-debug__fill"></div></div>
          <pre class="sv-debug__status">等待视频元数据…</pre>
          <div class="sv-debug__log"></div>
          <label class="sv-debug__verbose"><input type="checkbox"> 在控制台输出每帧数据</label>`;

        const opener = document.activeElement;
        const close = () => {
          this.setDebug(false);
          if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus();
        };
        root.querySelector('.sv-debug__close').addEventListener('click', close);
        root.addEventListener('keydown', event => {
          if (event.key === 'Escape') close();
        });
        document.body.appendChild(root);

        this._overlay = {
          root,
          status: root.querySelector('.sv-debug__status'),
          log: root.querySelector('.sv-debug__log'),
          fill: root.querySelector('.sv-debug__fill'),
          verbose: root.querySelector('.sv-debug__verbose input'),
        };
        this._updateDebugStatus(0, 0, '');
      }

      _destroyOverlay() {
        if (this._overlay) {
          const root = this._overlay.root;
          if (root.parentNode) root.parentNode.removeChild(root);
          this._overlay = null;
        }
      }

      static _injectDebugStyles() {
        if (ScrollVideo._debugStyleInjected) return;
        ScrollVideo._debugStyleInjected = true;
        const style = document.createElement('style');
        style.textContent = `
          .sv-debug{position:fixed;left:14px;bottom:14px;z-index:99999;box-sizing:border-box;
            width:340px;max-width:calc(100vw - 28px);max-height:calc(100vh - 28px);overflow:auto;
            background:rgba(8,8,12,.94);border:1px solid #333;border-radius:8px;padding:10px 12px;
            font:12px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#cfd3e0;
            box-shadow:0 8px 30px rgba(0,0,0,.5)}
          .sv-debug__head{display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;color:#9aa3b5}
          .sv-debug__close{border:0;background:transparent;color:#cfd3e0;font-size:20px;cursor:pointer;width:44px;height:44px}
          .sv-debug__track{height:4px;background:#2a2a36;border-radius:2px;margin-bottom:8px;overflow:hidden}
          .sv-debug__fill{height:100%;transform-origin:left;background:#4f8cff;border-radius:2px}
          .sv-debug__status{white-space:pre-wrap;word-break:break-all;margin:0 0 8px}
          .sv-debug__log{max-height:140px;overflow:auto;border-top:1px dashed #333;padding-top:6px;color:#8fd3a0}
          .sv-debug__log-line{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
          .sv-debug__log-line--warn{color:#e5c07b}.sv-debug__log-line--error{color:#e06c75}
          .sv-debug__verbose{display:flex;gap:6px;align-items:center;min-height:44px;color:#b9bcc9;
            font-family:"PingFang SC","Microsoft YaHei",sans-serif;cursor:pointer}`;
        document.head.appendChild(style);
      }

      /* ---------------- 公共 API ---------------- */

      recalc() {
        if (this._destroyed) return;
        this._dirty = false;
        const progress = this._measure(readFrame());
        if (progress !== null) this._render(progress);
      }

      getProgress() {
        return this._lastProgress;
      }

      destroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        instances.delete(this);
        if (!instances.size) {
          window.removeEventListener('scroll', onScroll);
          window.removeEventListener('resize', onResize);
          if (rafId !== null) cancelAnimationFrame(rafId);
          rafId = null;
          updateAll = false;
        }
        this._unwatch.forEach(unwatch => unwatch());
        this._video.removeEventListener('loadedmetadata', this._onLoadedMetadata);
        this._video.removeEventListener('error', this._onVideoError);
        this._video.removeEventListener('seeked', this._onSeeked);
        this._destroyOverlay();
      }

      get video() {
        return this._video;
      }
    }

    ScrollVideo.DEFAULTS = {
      debug: false,          // false | 'console' | 'overlay'
      seekEpsilon: 0.001,    // 目标时间变化的最小间隔（秒），避免无意义 seek
      progressEpsilon: 0.0001, // progress 事件触发的最小变化量
      reducedMotion: 'auto', // 'auto' | true | false
      breakpoints: { xsmall: 320, small: 734, medium: 1068, large: 1440 },
      onReady: null,
      onProgress: null,
      onError: null,
    };
    ScrollVideo.version = VERSION;

    window.ScrollVideo = ScrollVideo;
  })();
