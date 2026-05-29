# 基于rust构建wasm应用

---

## 0. 一句话项目背景(1 分钟)

需求:**做一个能裁剪 GIF / WebP 动图的网页应用,裁剪后仍然是动图。**

重点是看怎么把 Rust 工具链整进 Next.js 项目,以及 wasm 怎么跟 React 通信。

**重点不是 Rust 怎么写,而是 Rust 写完之后,前端这边怎么把它用起来。**

预览地址：https://image-crop-kappa-five.vercel.app
代码地址：https://github.com/createagle/image-crop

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

## 2. 前端页面 —— 先把交互写完(2 分钟)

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

## 4. wasm 核心 —— 通信与边界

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

## 5. 实战数据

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

---

## 6. 你的项目适不适合这套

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

## 7. 实操：WASM 直接操作指定 id 的 DOM

> 这一段是 **live coding**，对应分支 `31ec2ae8`（commit message: *feat: wsam demo*）。
> 那一刻项目里 wasm 链路刚刚打通，`hello / add / version` 三个 smoke test 都跑通了，但 Rust 还**没碰过 DOM**。
> 这一节要回答一个最直接的疑问：
>
> > "wasm 真的能改我页面上某个具体的 div 吗？还是只能给 JS 返回数据？"
>
> 答案：**能，而且写法跟在 Rust 里调本地函数一样自然**。本文给出一句一句照着敲的脚本。

---

### 7.0. 上台前的准备 checklist

```bash
# 1. 切到那一刻的代码状态
git checkout 31ec2ae8

# 2. 起一个新的演示分支，免得演示挂了污染 31ec2ae8
git checkout -b demo/wasm-dom

# 3. 装依赖、起开发服务器（dev 模式会自动同时跑 wasm:watch）
pnpm install
pnpm dev
```

打开浏览器到 `http://localhost:3000`，应该看到上传页 + 一个 "WASM 自检" 小按钮 —— 点一下，应该弹出 `Hello from Rust, Next.js! · v0.1.0 · add(2,40)=42`。
**这一步必须先跑通**，证明 wasm 链路是活的。后面所有的 demo 都建立在这上面。

> 💡 同时按 `Cmd+Option+I` 打开 DevTools 的 Console，留在 Elements 面板

---

### 7.1. 这一节要做的事

> 现在页面上摆一个 `<div id="wasm-dom-target">`，等会写三个 Rust 函数：
>
> 1. `setTextById(id, text)` —— 改它的文字
> 2. `paintById(id, color)` —— 改它的背景色
> 3. `addClassById(id, class)` —— 给它加 class
>
> JS 这边只传 id 字符串，**真正去 `document.getElementById` 的是 Rust**。

埋一句钩子：
> "等会看 DevTools 的 Elements 面板，你会看到那个 div 的属性变化是从 wasm 触发的，跟 React 没关系。"

---

### 7.2. Rust 这一侧：引入 `web-sys`

#### 7.2.1 `js-sys` vs `web-sys` —— 两个一定要分清的库

打开 `rust/Cargo.toml`，看到当前依赖：

```toml
[dependencies]
wasm-bindgen = "0.2"
js-sys = "0.3"
```

> `wasm-bindgen` 是工具链 —— 把 Rust 函数包装成 JS 能调的形式。
> `js-sys` 给的是 **ECMAScript 内置对象** 的绑定 —— `Array`、`Date`、`Promise`、`JSON`。这些东西在浏览器、Node、Deno 里都有。
> 但 `document`、`window`、`fetch`、`WebGL` 这些是**浏览器才有的 Web API**，它们在另一个 crate：`web-sys`。
> 我们要碰 DOM，必须把 `web-sys` 加进来。

#### 7.2.2 加依赖（feature 是关键）

在 `[dependencies]` 末尾加：

```toml
# Each Web interface is gated behind a feature flag so the generated wasm
# only carries the surfaces we actually call.
web-sys = { version = "0.3", features = [
    "Window",
    "Document",
    "Element",
    "HtmlElement",
    "DomTokenList",
    "CssStyleDeclaration",
] }
```

> `web-sys` 有上千个 Web API 类型，**不开 feature 一个都用不了**。这是它的设计：你声明用什么，它只编进去什么，wasm 体积才不会爆。
> 我们这次要：
> - `Window`、`Document` —— 找到全局对象
> - `Element` —— `getElementById` 返回的类型
> - `HtmlElement` —— 它有 `.style`，比 `Element` 多一层
> - `DomTokenList` —— `classList` 是这个类型
> - `CssStyleDeclaration` —— `style.setProperty` 是这个类型上的方法

#### 7.2.3 写三个函数

打开 `rust/src/lib.rs`，在文件末尾、`version()` 函数下面，加：

```rust
// ---------------------------------------------------------------------------
// Demo: WASM 直接操作 id 指定的 DOM 元素
// ---------------------------------------------------------------------------

use wasm_bindgen::JsCast;
use web_sys::HtmlElement;

/// `document.getElementById(id)`，把三层 Option 摊平成一个 Result。
fn get_element_by_id(id: &str) -> Result<web_sys::Element, JsError> {
    let doc = web_sys::window()
        .ok_or_else(|| JsError::new("no `window` — wasm 必须在主线程才能访问 DOM"))?
        .document()
        .ok_or_else(|| JsError::new("no `document`"))?;
    doc.get_element_by_id(id)
        .ok_or_else(|| JsError::new(&format!("element #{id} not found")))
}

/// 等价于 `document.getElementById(id).textContent = text`
#[wasm_bindgen(js_name = setTextById)]
pub fn set_text_by_id(id: &str, text: &str) -> Result<(), JsError> {
    let el = get_element_by_id(id)?;
    el.set_text_content(Some(text));
    Ok(())
}

/// 等价于 `classList.add(...class_names.split())`。
/// 注意：原生 `DOMTokenList.add()` **不接受带空格的字符串**（会抛
/// `InvalidCharacterError`），所以这里按空格切开、一个一个加 —— 让 JS 侧
/// 可以直接写 `addClassById(id, "ring-2 ring-emerald-500")`，更符合直觉。
#[wasm_bindgen(js_name = addClassById)]
pub fn add_class_by_id(id: &str, class_names: &str) -> Result<(), JsError> {
    let el = get_element_by_id(id)?;
    let list = el.class_list();
    for token in class_names.split_whitespace() {
        list.add_1(token)
            .map_err(|_| JsError::new(&format!("classList.add({token:?}) failed")))?;
    }
    Ok(())
}

/// 等价于 `document.getElementById(id).style.backgroundColor = color`
#[wasm_bindgen(js_name = paintById)]
pub fn paint_by_id(id: &str, color: &str) -> Result<(), JsError> {
    let el = get_element_by_id(id)?;
    // .style 在 HtmlElement 上，不在 Element 上 —— 要 down-cast。
    let html_el: HtmlElement = el
        .dyn_into()
        .map_err(|_| JsError::new("element is not an HTMLElement"))?;
    html_el
        .style()
        .set_property("background-color", color)
        .map_err(|_| JsError::new("style.setProperty failed"))?;
    Ok(())
}
```

#### 7.2.4 三个**最容易问**的点

**a. 三层 `Option` 那条链 `window()?.document()?.get_element_by_id()?`**

> 为什么每一层都可能 `None`？因为 `web-sys` 的绑定是**给任意 JS 环境用的**。在 Worker 里没有 `window`，在 SSR 里也没有。Rust 拒绝你假设它有 —— 强制你处理掉。这是 Rust 的"显式胜于隐式"在跨边界上的体现。

**b. `#[wasm_bindgen(js_name = setTextById)]` 那个 `js_name`**

> Rust 推崇 `snake_case`，JS 推崇 `camelCase`。`js_name` 让两边各自舒服 —— Rust 这边叫 `set_text_by_id`，JS 那边看到的就是 `setTextById`。**不写也能跑，但 d.ts 里会变成 `set_text_by_id`，调用方会很难受**。

**c. `dyn_into::<HtmlElement>()` 这个 down-cast**

> `get_element_by_id` 返回 `Element`，但 `.style` 不在 `Element` 上，在子类 `HtmlElement` 上（因为 SVG 元素没有 `.style`）。
> Rust 强类型，必须**显式向下转**。`dyn_into` 是 `JsCast` trait 提供的，跟 JS 里 `el as HTMLElement` 一个意思，但**运行时真的会检查类型**。

#### 7.2.5 重建 wasm

```bash
# `pnpm dev` 已经在跑 cargo watch，保存文件后会自动重建。
# 但第一次加 web-sys 这种重型依赖，建议手动跑一次看清错误。
pnpm wasm:build
```

预期输出：

```
[INFO]: ✨   Done in ~5s
[INFO]: 📦   Your wasm pkg is ready to publish at lib/wasm.
```

**校验产物（这一步很有"演示感"）**：

```bash
grep -E "setTextById|paintById|addClassById" lib/wasm/image_core.d.ts
```

输出会是：

```ts
export function addClassById(id: string, class_name: string): void;
export function paintById(id: string, color: string): void;
export function setTextById(id: string, text: string): void;
```

> 注意一下，这个 `.d.ts` 是 **wasm-pack 根据 Rust 函数签名自动生成的**。
> Rust 改了参数类型，TypeScript 那边立刻看到红线。**零手动维护**。这是这套工具链最舒服的地方。

---

### 7.3. 前端这一侧：React 调用 wasm

#### 7.3.1 新建 `components/dom-demo.tsx`

```tsx
"use client";

import { useState } from "react";
import { getImageCore } from "@/lib/wasm-loader";

// id 写死，方便演示。真实代码里你会用 ref 取 id。
const TARGET_ID = "wasm-dom-target";

type ImageCore = Awaited<ReturnType<typeof getImageCore>>;

export function DomDemo() {
  const [err, setErr] = useState<string | null>(null);

  const call = async (fn: (core: ImageCore) => void) => {
    setErr(null);
    try {
      const core = await getImageCore();  // 单例 loader，已存在
      fn(core);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="flex flex-col items-center gap-3 mt-2">
      <div className="text-[11px] text-muted-foreground">
        WASM 直接操作 <code className="font-mono">#{TARGET_ID}</code>
      </div>

      {/* 这就是 wasm 要改的目标 */}
      <div
        id={TARGET_ID}
        className="px-4 py-2 rounded-md border bg-card/40 text-sm font-mono transition-all"
      >
        等待 Rust 来改我…
      </div>

      <div className="flex gap-2 flex-wrap justify-center">
        <button
          onClick={() => call((c) => c.setTextById(TARGET_ID, "Rust 改了文本 ✨"))}
          className="h-7 px-3 rounded-full border text-[11px] hover:bg-muted"
        >
          setText
        </button>
        <button
          onClick={() => call((c) => c.paintById(TARGET_ID, "#fde68a"))}
          className="h-7 px-3 rounded-full border text-[11px] hover:bg-muted"
        >
          paint 黄色
        </button>
        <button
          onClick={() => call((c) => c.addClassById(TARGET_ID, "ring-2 ring-emerald-500"))}
          className="h-7 px-3 rounded-full border text-[11px] hover:bg-muted"
        >
          addClass
        </button>
      </div>

      {err && (
        <div className="text-[11px] text-red-500 font-mono">{err}</div>
      )}
    </div>
  );
}
```

> 看 `onClick` 里那一行：`c.setTextById(TARGET_ID, "...")`。
> **JS 这边只传了两个字符串**。`getElementById` 那一刀、`textContent =` 那一刀，全都发生在 Rust 编译出来的 wasm 字节码里。
> JS 完全没参与 DOM 操作，但页面真的变了。

#### 7.3.2 挂到上传页

打开 `components/upload-zone.tsx`，import 那里加一行：

```tsx
import { WasmCheck } from "@/components/wasm-check";
import { DomDemo } from "@/components/dom-demo";  // ← 新增
```

页面底部 `<WasmCheck />` 后面加 `<DomDemo />`：

```tsx
        <WasmCheck />
        <DomDemo />   {/* ← 新增 */}
      </div>
    </div>
```

存盘。Next.js 的 fast refresh 应该已经把页面刷了。

---

### 7.4. 演示（顺序很重要）

1. **刷新页面**，把听众的注意力引到那个 `等待 Rust 来改我…` 的小 div 上。
2. **打开 DevTools → Elements 面板**，定位到 `<div id="wasm-dom-target">`。让它在屏幕上保持可见。
3. 依次点：
   - **setText** —— 文字从 `等待 Rust 来改我…` 变成 `Rust 改了文本 ✨`。Elements 面板里 textNode 高亮一下。
   - **paint 黄色** —— `style` 属性长出 `background-color: rgb(253, 230, 138)`。
   - **addClass** —— `class` 属性末尾追加 `ring-2 ring-emerald-500`，div 出现绿色外圈。

每点一个，**回头指一下 Elements 面板的那一行变化**。这是这一段最有说服力的瞬间。

#### 7.4.1 在 Console 里直接调

> "为了证明这不是 React 触发的，我直接在 Console 调一次。"

```js
// DevTools Console:
const m = await import("/_next/static/chunks/.../image_core.js");
// 等等 —— 路径不好猜。换个直观办法：
```

更稳的演示方式：在 Console 里手敲

```js
// 因为 DomDemo 已经 init 过 wasm，单例 loader 里持有了模块引用。
// 我们直接走业务暴露的入口：
const { getImageCore } = await import("/_next/...");
```

…这条路径不稳。**改用更稳的演示**：

```js
// 在 Console 里：
document.getElementById("wasm-dom-target").id = "wasm-dom-target-renamed";
// 然后再点 setText 按钮 —— 报错 "element #wasm-dom-target not found"。
```

> 看，Rust 报的错带着完整的 id —— 因为 `JsError` 是从 Rust 里拼出来的字符串。
> 把 id 改回去，按钮又能工作。**说明 wasm 真的是按 id 现场查的 DOM，不是缓存的引用。**

---

### 7.5. 顺手再讲清两条"边界规则"

讲完 demo，趁热抛两条原则，无缝衔接后面的 Worker 章节：

#### 规则一：DOM 访问只能在主线程

> 如果我把这三个函数搬到 Web Worker 里跑会怎样？
> `web_sys::window()` 返回 `None` —— Worker 里没有 `window` 全局。
> 这正是 Worker 章节的伏笔：**计算重的活搬去 Worker，DOM 操作必须留在主线程。**

#### 规则二：跨边界的"参数形态"决定开销

> 看我刚才的三个调用，传过去的都是**短字符串**（id + 文字 / 颜色 / class 名）。
> wasm-bindgen 把这种短串拷贝一次过去，开销可以忽略。
> 但等会处理图片时，我们会传**几 MB 的 ArrayBuffer**。那时候就要用 Transferable，不然每次过界都拷一次贼亏。
> 这两个场景都是"过界"，但开销差几个数量级 —— 设计 API 时要心里有数。

---

## 8. 一句话收尾

> "wasm 不是只能算数 —— 它就是个浏览器里的另一段代码，DOM、CSS、class，能摸的它都能摸。
> 我们这个项目里 DOM 这一段没用 wasm 干，是因为 React 干得更好；wasm 留给了**算图像帧**那种 JS 干不动的活。
> 但这一节想让大家记住的是：**Rust 的能力边界，不在 wasm 本身，在你怎么设计两边的 contract。**"

---

## 附：本节涉及的全部改动（一页 diff）

```
rust/Cargo.toml             +10  (加 web-sys 依赖 + feature list)
rust/src/lib.rs             +60  (3 个 DOM 函数 + helper)
components/dom-demo.tsx     新文件 (~60 行)
components/upload-zone.tsx  +2   (import + 挂载 <DomDemo />)
```

对应到这个项目的commit状态（42b12168）：**这些代码已经合进去了**。


## 7. 总结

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
