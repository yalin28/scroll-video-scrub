# ScrollVideo

用页面滚动控制视频进度。向下滚动前进，向上滚动回看。组件只设置 `video.currentTime`，不调用 `play()`。单个 [scroll-video.js](scroll-video.js) 即可运行，无需安装依赖或构建。

打开 [示例页](scroll-video-scrub.example.html) 可看效果和调试面板。如果浏览器限制本地媒体访问，请通过本地 HTTP 服务打开。

## 用一个视频开始

把下面的代码放在项目根目录的 HTML 中。将 `src` 换成自己的视频即可复用。

```html
<style>
  body { margin: 0; }
  #scene { height: 400vh; }
  #scene video {
    position: sticky;
    top: 0;
    width: 100%;
    height: 100vh;
    object-fit: contain;
    display: block;
  }
</style>

<section id="scene">
  <video src="assets/demo/display/xlarge.mp4" muted playsinline preload="auto"></video>
</section>

<script src="scroll-video.js"></script>
<script>
  const scene = new ScrollVideo('#scene');
</script>
```

传入**外层滚动容器**。默认从容器顶部对齐视口顶部开始，到容器底部对齐视口底部结束。上例可滚动 `300vh`，滚到一半对应视频时长的 50%。容器需要比视口高。

已有吸顶布局时，只需引入一次脚本并创建实例。`target` 可以是选择器、容器元素或 `<video>`。传入容器时取第一个视频，直接传视频时用它的父元素计算区间。

## 按需加载和切换素材

有多个尺寸、格式或需要延迟请求时，把上例的 `<video>` 换成下面这段。目录模式下请省略 `src`，避免浏览器提前发起请求。

```html
<video muted playsinline preload="none"
  data-video-basepath="assets/demo/display"
  data-video-breakpoint-substitution-map='{"xsmall":"xlarge","small":"xlarge","medium":"xlarge","large":"xlarge"}'
  data-video-load-kf='{"start":"a0t - 150vh","end":"a0b + 150vh"}'
  data-video-poster="assets/demo/display/poster.jpg"></video>
```

- 目录优先取 `data-video-basepath`，其次取 JS 选项 `basePath`。两者都省略时复用原生 `src`。
- 文件名为 `{目录}/{断点}{可选的_2x}.{扩展名}`。默认宽度上限依次为 `xsmall 320`、`small 734`、`medium 1068`、`large 1440` 像素，再宽用 `xlarge`。示例仅有 `xlarge`，所以把其余断点映射到它。素材齐全时删掉映射。
- Safari 优先 MP4，再试 WebM。设置 `data-video-alpha="true"` 后 Safari 会先试 MOV。其他浏览器先试 WebM，再试 MP4。设置 `data-video-retina="retina"` 且 DPR 大于 1 时，先试全部 2x 格式，再试 1x。
- 断点映射到同一组文件时保留当前视频。换源会保留待定位的时间。全部候选失败时触发错误事件，有 `data-video-poster` 时显示该图。
- `data-video-load-kf` 限制首次加载和滚动同步的范围。省略时初始化即尝试加载。进入有效区间后组件将 `preload="none"` 调为 `metadata`。离开区间不会卸载已有视频。

## 自定义滚动区间

在视频上设置 `data-video-progress-kf`。下面的配置只展示视频的 20% 到 80%，两端减速。

```html
data-video-progress-kf='{"start":"a0t","end":"a0b - 100vh","progress":[0.2,0.8],"ease":"easeInOutQuad"}'
```

两个区间属性各自读取 JSON，`start` 和 `end` 表示页面滚动到的文档坐标，支持数字、`px`、`vh`、`vw` 和加减运算。终点必须大于起点。

| 写法 | 含义 |
| --- | --- |
| `a0t` / `a0b` | 第一个锚点的顶部 / 底部，默认锚点是容器 |
| `"anchors":["#intro","#end"]` | 依次按选择器指定锚点，`a1t` 表示第二个锚点的顶部 |
| `t` / `b` | 当前视口的顶部 / 底部，随滚动变化 |
| `progress` | 视频起止比例，默认 `[0,1]`，可用 `[1,0]` 反向映射 |
| `ease` | 默认 `linear`，可选 `easeOutQuad`、`easeInOutQuad` |

`progress` 和 `ease` 只影响视频时间。表达式在初始化时解析，无法识别的写法或缺失的锚点会报错。元素位置在滚动和窗口缩放时重新测量，布局单独变化后可调用 `scene.recalc()`。

## 选项、事件与销毁

`new ScrollVideo(target, options)` 的第二个参数可省略。

| 选项 | 默认值和作用 |
| --- | --- |
| `basePath` / `breakpoints` | 素材目录和断点上限。可只改一项，如 `{ breakpoints: { small: 800 } }` |
| `seekEpsilon` | `0.001` 秒，跳过小于该差值的定位。定位进行中只保留最新目标 |
| `progressEpsilon` | `0.0001`，控制进度通知的最小变化量，仍会通知首尾端点 |
| `reducedMotion` | `'auto'` 实时跟随系统，`true` 强制静止，`false` 始终跟随滚动 |
| `debug` | `false` 关闭，`'console'` 输出日志，`'overlay'` 或 `true` 显示面板 |

减弱动态效果时视频停在首帧。目录模式下如果已设置原生 `poster`，组件会保留封面并跳过首次视频加载，此时没有 `ready` 事件。示例页同时缩短了滚动区域。

事件在容器上冒泡。要接收初始化时的通知，请在创建实例前监听，或传入下表的回调选项。

| 事件 | 回调 | `event.detail` |
| --- | --- | --- |
| `scrollvideo:ready` | `onReady` | `{ duration }`，单位为秒，回调另含 `video` |
| `scrollvideo:progress` | `onProgress` | `{ progress, time, direction }`，滚动比例、目标秒数和定位方向 |
| `scrollvideo:enter` / `scrollvideo:exit` | — | `{ progress }`，进入或离开开区间 `(0,1)` |
| `scrollvideo:error` | `onError` | `{ message }` |

`time` 在时长未知时为 0，取得元数据后会重新同步。实际定位完成可监听 `scene.video` 的 `seeked` 事件。

- `scene.getProgress()` 返回最近计算的滚动比例，尚无有效进度时返回 `-1`。
- `scene.setDebug('overlay')` 打开调试面板，传入 `false` 关闭。
- `scene.destroy()` 解除监听并移除调试面板，保留视频元素。动态页面应在卸载容器时调用。Shopify 主题可在 `shopify:section:load` 创建实例，在 `shopify:section:unload` 销毁对应实例。

## 素材和验证

兼容目标为 Chrome / Edge 79+、Firefox 68+、Safari / iOS Safari 13+。实际解码能力取决于设备和编码。建议提供 H.264 MP4 与 VP9 WebM，保持各版本时长一致。可从 6–10 帧的关键帧间隔开始，按回滚流畅度和体积调整。部署时检查服务器能否对字节范围请求返回 `206`。

使用 Node.js 运行 `npm test` 和 `npm run bench`，无需安装第三方包。基准对 1、10、100 个实例模拟 600 帧往返滚动。预热 5 轮后取 15 轮总耗时的中位数，同时报告每轮动画回调、锚点读取和定位次数。

```sh
# 用同一脚本对比优化前的版本
git show de588a2:scroll-video.js > /tmp/scroll-video-before.mjs
npm run bench -- /tmp/scroll-video-before.mjs
npm run bench
```

基准只计模拟环境中的脚本开销。实际帧率、网络和解码延迟需要在目标浏览器上验证，尤其要检查快速回滚、跨断点缩放和系统减弱动态效果。
