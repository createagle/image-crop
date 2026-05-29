# 基于rust构建wasm应用

---

## 0. 一句话项目背景(1 分钟)

需求:**做一个能裁剪 GIF / WebP 动图的网页应用,裁剪后仍然是动图。**

重点是 **commit #3 和 #4**,看怎么把 Rust 工具链整进 Next.js 项目,以及 wasm 怎么跟 React 通信。

Rust 内部算法我会一笔带过 —— **重点不是 Rust 怎么写,而是 Rust 写完之后,前端这边怎么把它用起来。**

---

## 1. 为什么要选择Rust+wasm

裁剪图片这个需求,React 生态里有 `react-image-crop`、`cropperjs` 一堆库。**但是动图怎么办?**

| 浏览器 API | 能不能拿到非首帧 |
|---|---|
| `<img>` | 不能 |
| `canvas.drawImage(img)` | 不能,只画首帧 |
| `createImageBitmap(file)` | 不能 |
| `ImageDecoder`(Chrome only) | 能,但不能编码回去 |

也就是说,**浏览器原生 API 根本不让你读 GIF/WebP 的第 2 帧**。要做动图裁剪,只剩一条路:**自己解码 → 拿到帧序列 → 自己重新编码**。

那能不能用纯 JS 库?对比一下:

| 维度 | 纯 JS 路线 | Rust + WASM |
|---|---|---|
| GIF 解码 | gifuct-js | gif crate(image-rs 出品) |
| GIF 编码 | gif.js / gifenc | gif crate + imagequant |
| WebP 解码 | **几乎没有可用纯 JS 实现** | image-webp crate |
| WebP 编码 | **没有** | image-webp(VP8L) |
| 性能 | 慢 5-10× | 接近原生 |
| 体积 | gif.js 单体 ~150KB | release wasm 21KB |

WebP 这边直接劝退纯 JS 路线。Rust 生态的图像处理库是工业级的,性能好,而且我们的 release wasm 才 21KB —— 比 gif.js 还小。

决策点很简单了:**就用 Rust+WASM**。

---

## 2. Commit #2 前端页面 —— 先把交互写完(2 分钟)

这一步**完全没有 Rust 参与**:Upload zone、Crop editor、控制面板,全部 React + Tailwind 搞定。

```
components/
├── upload-zone.tsx       拖入上传
├── crop-editor.tsx       带 8 个 handle 的可拖动裁剪框
└── control-panel.tsx     比例 / 旋转 / 缩放
```

为什么先做这步?**因为 UI 决定了 Rust 的 API 长什么样。**

用户的操作产物是:

```ts
crop: { x, y, w, h }      // 容器像素
rotation: number          // 度数
scale: number             // 比例
```

这些信息怎么传给 Rust、Rust 返回什么,就由这里决定。**先确定 contract,再写实现**,这条经验在跨语言项目里特别重要。

到这一步,UI 能玩,但所有变换只是 CSS 视觉效果,没有像素层面的处理。点"导出"按钮还没接。

---

## 3. 把链路打通

**目标只有一个:让 React 里一个按钮能调到 Rust 函数,看到字符串返回。** 链路打通了再写核心功能代码。

### 3.1 目录结构 + Cargo workspace

```
image-crop/
├── app/                  Next.js
├── components/           React
├── lib/
│   └── wasm/             ← wasm-pack 输出 (gitignored)
├── workers/              Web Worker
├── rust/                 ← Rust crate
│   ├── Cargo.toml
│   └── src/lib.rs
├── Cargo.toml            ← workspace 根
├── rust-toolchain.toml   ← 锁版本
└── package.json
```

根目录 `Cargo.toml` 把 `rust/` 注册成 workspace 成员:

```toml
[workspace]
resolver = "2"
members = ["rust"]
```

为啥要 workspace?**为了未来扩展**。今后想加 native CLI 工具(本地测试用)、benchmark crate,可以共享 `image_core` 库本体。

### 3.2 工具链(三行命令)

```bash
rustup target add wasm32-unknown-unknown    # Rust 编 wasm 的目标
cargo install wasm-pack                     # Rust crate → npm 包
cargo install cargo-watch                   # 监听 Rust 改动自动重建
pnpm add -D concurrently                    # 并行跑多个 dev 进程
```

### 3.3 构建脚本(关键)

```json
{
  "scripts": {
    "dev": "concurrently -n web,wasm -c blue,yellow -k \"next dev\" \"pnpm wasm:watch\"",
    "wasm:build": "wasm-pack build rust --target web --out-dir ../lib/wasm --out-name image_core --dev",
    "wasm:watch": "cargo watch -w rust/src -s \"pnpm wasm:build\"",
    "build": "pnpm wasm:build:release && next build"
  }
}
```

三个关键决策:

1. **`--target web`** —— wasm-pack 有四个 target,我们选 `web`。它产出标准 ESM,**主线程和 Worker 都能直接 `import`**,而且 Turbopack 友好。
2. **`cargo watch` 单独跑** —— 不跟 Next dev 揉到一起,让 Rust 自己监听重编,产物在 `lib/wasm/`,Next 的 HMR 自动 pick up。
3. **`concurrently`** —— 一个命令同时跑两个 watcher,日志带颜色前缀分流。

效果:开发时改 `rust/src/*.rs`,1~3 秒后浏览器自动刷新到新 wasm。**Rust 写起来跟改 React 一样顺滑。**

### 3.4 Next.js 配置 + wasm-opt 的坑

`next.config.ts` 加两块:

```ts
const nextConfig: NextConfig = {
  // Turbopack 原生支持 wasm。空对象是为了让 Next 16 不报警告。
  turbopack: {},
  // Production build 还走 webpack,补一下 wasm 支持。
  webpack: (config) => {
    config.experiments = {
      ...config.experiments,
      asyncWebAssembly: true,
      layers: true,
    };
    return config;
  },
};
```

**坑 1:Next 16 默认 Turbopack,但 webpack config 共存时会报错。** "This build is using Turbopack, with a webpack config and no turbopack config." 加个空 `turbopack: {}` 就过了。

**坑 2:wasm-pack 0.15 自带的 wasm-opt 太旧。** rustc 1.95+ 生成的 reference-types ops 它认不出,release 编译挂掉。先关掉:

```toml
# rust/Cargo.toml
[package.metadata.wasm-pack.profile.release]
wasm-opt = false
```

### 3.5 hello world 链路

Rust 这边写一个最小函数:

```rust
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn hello(name: &str) -> String {
    format!("Hello from Rust, {name}!")
}
```

React 这边一个按钮:

```tsx
const onClick = async () => {
  const core = await import("@/lib/wasm/image_core");
  await core.default();              // ← 必须 await 这个 init,否则后续调用会 panic
  const greeting = core.hello("Next.js");
  alert(greeting);                   // → "Hello from Rust, Next.js!"
};
```

**点一下,看到字符串,链路打通了。** 这一步耗时大概半天。之后所有的 Rust 算法实现都基于这个稳定的工具链。

```bash
$ pnpm wasm:build
[INFO]: ✨   Done in 17.30s
[INFO]: 📦   Your wasm pkg is ready to publish at lib/wasm.
```

---

## 4. Commit #4 wasm 核心 —— 通信与边界(本节核心 ⭐ 7 分钟)

打通链路之后,真核心算法塞进去。**但今天我们不讲算法**(GIF disposal 合成、仿射变换、WebP 容器手工拼接,有兴趣会后聊)。讲**两侧怎么通信**。

### 4.1 wasm-pack 生成了什么

```
lib/wasm/
├── image_core.js              ← JS glue,~10KB,负责加载 wasm + 暴露函数
├── image_core_bg.wasm         ← 二进制核心,release 21KB
├── image_core.d.ts            ← TS 类型(自动生成,完全可用)
└── image_core_bg.wasm.d.ts
```

`.d.ts` 自动生成的,长这样:

```ts
export function probe(bytes: Uint8Array): ImageInfo;
export function cropAnimated(bytes: Uint8Array, opts: CropOptions): Uint8Array;
export class CropOptions {
  constructor(src_w: number, src_h: number, /* ... */);
}
```

**Rust 改了函数签名,d.ts 自动更新,TS 项目立刻看到红线**。零手动维护。

### 4.2 单例 loader

wasm 实例化是有开销的(几十毫秒 + 网络),而且 wasm 持有线性内存。**整个应用应该只有一份**。

```ts
// lib/wasm-loader.ts
let modulePromise: Promise<ImageCore> | null = null;

export function getImageCore(): Promise<ImageCore> {
  if (!modulePromise) {
    modulePromise = (async () => {
      const mod = await import("./wasm/image_core");
      await mod.default();    // wasm init
      return mod;
    })();
  }
  return modulePromise;
}
```

⚠️ **关键:`await mod.default()` 不能省**。这是 wasm-pack 生成的初始化函数,必须等它完成 wasm 才能调用任何导出函数。漏掉会 panic。

### 4.3 数据怎么过界

wasm-bindgen 把过界封装得很自然,看起来跟普通函数没区别。但**水下有拷贝**,设计 API 时心里要有数:

| 数据形态 | 过界开销 |
|---|---|
| 标量 (`u32`, `f32`) | 几乎零 |
| `&str` 入参 | 拷贝 + UTF-8 编码 |
| `&[u8]` 入参 | **拷贝到 wasm 堆**(一次) |
| `Vec<u8>` 出参 | **拷贝到新的 JS ArrayBuffer**(一次) |
| 自定义 `#[wasm_bindgen]` struct | 实例指针在 JS 侧,每次字段访问跨边界 |

**实践守则**:

- **"一次大调用" >> "多次小调用"** —— 不要在 hot loop 里跨边界
- 大 buffer 走 `&[u8]` / `Vec<u8>`,一次过界就出结果
- 状态多的对象用 wasm-bindgen struct(像我们的 `CropOptions`),但所有访问要意识到是跨语言

我们的核心函数就是这种 "一进一出" 形态:

```rust
#[wasm_bindgen(js_name = cropAnimated)]
pub fn crop_animated(bytes: &[u8], opts: &CropOptions) -> Result<Vec<u8>, JsError> {
    // 解码 → 变换 → 编码,全部在 Rust 内部完成
    // 中间不跨边界
}
```

### 4.4 为什么必须上 Web Worker

我们实测过两组数据(同一个 wasm,只换执行线程):

| 场景 | 主线程跑 | Worker 跑 |
|---|---|---|
| 60 帧 480×640 WebP 转码 | 12 秒,UI 死透 | 12 秒,**0 卡顿** |
| 44 帧 400×400 GIF 转码 | 16.5 秒,UI 死透 | 16.5 秒,**0 卡顿** |

"UI 死透"我们用 `requestAnimationFrame` 间隙测了 —— 主线程跑时 rAF 间隙能到几秒。Worker 跑时**最大 rAF 间隙 = 0ms**,拖拽、滑块、按钮全都响应正常。

**任何 wasm 计算 >100ms 都必须移出主线程**,这条没得商量。

### 4.5 Worker 通信架构

我们设计成 **id-based RPC**:每个请求一个 id,Worker 处理完按 id 回复,主线程用 Promise 接住。

```
主线程                              Worker
────────                            ─────────
const out = await                   self.onmessage = async (e) => {
  cropAnimated(bytes, opts);          const result = await core.cropAnimated(...);
                                      postMessage({ id, kind:'ok', data: result });
                                    }
       │                                       ▲
       │  postMessage({                        │
       │    id: 1,                             │
       │    kind: 'cropAnimated',              │
       │    bytes,                             │
       │    opts                               │
       │  }, [bytes.buffer])  ─────────────────┘
```

主线程客户端长这样(浓缩版):

```ts
let nextId = 1;
const pending = new Map<number, { resolve, reject }>();

worker.onmessage = (e) => {
  const { id, kind, data, message } = e.data;
  const p = pending.get(id);
  pending.delete(id);
  if (kind === "ok") p.resolve(data);
  else p.reject(new Error(message));
};

export async function cropAnimated(bytes, opts) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, kind: "cropAnimated", bytes, opts }, [bytes]);
  });
}
```

**对调用方完全透明**:就是个 async 函数,不用关心是不是 Worker。

### 4.6 Transferable —— 零拷贝过界

```ts
worker.postMessage({ id, kind, bytes }, [bytes]);
//                                       ^^^^^^^
//                          关键:把 ArrayBuffer 转移到 Worker
```

`postMessage` 默认是**结构化克隆**(深拷贝)。给几 MB 的文件 bytes 拷一次贼亏。

第二个参数是 **transferable 列表**,列表里的对象会被**移动**到 Worker,主线程的引用立刻 detached。**零拷贝过界**。

返回值同理:Worker 把输出 `Uint8Array.buffer` 列入 transferable 传回主线程。

⚠️ 副作用:transferable 之后,主线程那个 ArrayBuffer 就不能再用了(`byteLength` 变 0)。这是设计约束,但符合"喂进去就别想着拿回来"的语义。

### 4.7 跨边界的 wasm-bindgen class

我们的 `CropOptions` 是 Rust 端用 `#[wasm_bindgen]` 暴露的结构体。**它的实例不能 `postMessage` 过界** —— JS class 没法被结构化克隆。

解决:**主线程只传 plain object,Worker 端再用 wasm class 实例化**。

```ts
// 主线程:plain object
worker.postMessage({ kind: "cropAnimated", opts: { src_w: 480, ... } });

// Worker:重建
const opts = new core.CropOptions(o.src_w, o.src_h, o.rotation_rad, ...);
const out = core.cropAnimated(bytes, opts);
```

多一行代码,但**完全解耦**:主线程不需要持有 wasm 实例,Worker 内部用什么 binding 主线程不关心。

---

## 5. 实战数据 + 诚实的限制(2 分钟)

```
┌──────────────────────┬─────────────┬──────────────┬────────┬──────────┐
│ 场景                  │ 输入        │ 输出         │ 耗时    │ 主线程卡顿 │
├──────────────────────┼─────────────┼──────────────┼────────┼──────────┤
│ GIF 400×400 44 帧    │ 1.0 MB GIF  │ 1.8 MB GIF   │ 16.5s  │ 0 ms     │
│ WebP 480×640 60 帧   │ 1.4 MB WebP │ 10.3 MB WebP │ 12.0s  │ 0 ms     │
│ WebP 400×400 12 帧   │ 37 KB WebP  │ 275 KB WebP  │ 1.5s   │ 0 ms     │
└──────────────────────┴─────────────┴──────────────┴────────┴──────────┘
```

主线程卡顿全部为 0,Worker 这一架构成立。

**已知限制**(写在代码 doc 里了):

1. WebP 输出体积 ≈ libwebp 的 5-10× —— 因为我们用的 `image-webp` 0.2 编码器还不完整,没实现 palette transform 和 LZ77。要彻底解决得引入 `libwebp` via emscripten,或者自己补编码器。
2. GIF 输出没做帧间 diff,体积约源的 2×,这是个可优化项。

把这些**诚实写下来**,不是认输,是让接手的人(或半年后的自己)立刻看清边界,不用再趟一次坑。

---

## 6. 你的项目适不适合这套(1-2 分钟)

判断表:

**适合**

- ✅ CPU-heavy:图像、音频、加解密、压缩、PDF
- ✅ 现有 Rust 库已经成熟(crates.io 查一下)
- ✅ 浏览器 API 不支持的算法
- ✅ 性能差距 5× 以上才值得引入

**不适合**

- ❌ 纯 IO / UI / DOM 操作
- ❌ 团队没人能调 Rust(看 panic stack 也得会)
- ❌ 项目体积极度敏感(嵌入式、小程序)
- ❌ 需要支持 IE / 老 Safari

---

## 7. 收获(1 分钟)

1. **生态优先于性能**。我们用 Rust 不是因为它"快",是因为 `gif` / `image-webp` / `imagequant` 这些工业级库纯 JS 这边根本没有对等物。性能是顺带的。
2. **Worker 不是 nice-to-have,是 must-have**。任何 WASM 计算 >100ms 必须出主线程。
3. **跨边界次数 > 数据大小**。设计 wasm-bindgen API 时,"一次大调用"远胜"多次小调用"。
4. **wasm-pack `--target web`** —— 同一份产物兼容主线程和 Worker,选它不会错。
5. **先打通最小链路,再写真核心**。我们 commit #3 就一个 `hello()` 函数,但工具链稳了之后所有后续开发都顺。
6. **诚实记录限制**。容器格式、flag bit、tradeoff,写在代码 doc 里,是给同事和未来自己留的路标。

---

## 附录:本次提到的参考资料

- **wasm-bindgen book**:<https://rustwasm.github.io/wasm-bindgen/>
- **wasm-pack book**:<https://rustwasm.github.io/wasm-pack/>
- **Web Worker MDN**:<https://developer.mozilla.org/docs/Web/API/Web_Workers_API>
- **Transferable objects**:<https://developer.mozilla.org/docs/Web/API/Web_Workers_API/Transferable_objects>
- **lib.rs**(查 Rust 库):<https://lib.rs>
- 项目代码:就在我们仓库,欢迎挑刺

---
