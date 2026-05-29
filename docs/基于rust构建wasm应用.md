# 用 Rust + WASM 给浏览器做一个动图裁剪器

> 一个项目从零到能跑的全部技术决策。
> 分享对象:前端工程师。
> 重点不是"看,Rust!",而是"什么时候、用什么姿势把 Rust 嵌进 Next.js 是值得的"。

---

## 0. 起点:一个看似简单的需求

裁剪图片这个需求,你能立刻想到 [react-image-crop](https://github.com/DominicTobias/react-image-crop)、[cropperjs](https://github.com/fengyuanchen/cropperjs) 一堆库。

但是**动图**怎么办?

浏览器里 `<img src="...gif">` 能播,但你**拿不到**每一帧;`canvas.drawImage(img, ...)` 永远只画第一帧;`createImageBitmap` 同样只能拿首帧。

也就是说,纯浏览器原生 API 无法访问动图的非首帧像素 —— 这条路根本走不通。

要做动图裁剪,**必须自己解码 → 拿到帧序列 → 自己重新编码**。

```
File bytes
   │
   ▼ Decoder (帧间 disposal 合成 → 全画布 RGBA)
   │
Frame[] ── 每帧一份完整画布
   │
   ▼ Transform (crop + rotate + scale)
   │
Frame[] ── 已变换
   │
   ▼ Encoder
   │
   ▼
Blob (同源格式)
```

整个项目的核心就是这条流水线。剩下的都是配料。

---

## 1. 为什么选 Rust + WASM 而不是纯 JS

| 维度 | 纯 JS 路线 | Rust + WASM |
|---|---|---|
| GIF 解码 | gifuct-js | gif crate(image-rs 出品) |
| GIF 编码 | gif.js(老) / gifenc | gif crate + imagequant |
| WebP 解码 | 几乎没有可用纯 JS 实现 | image-webp crate |
| WebP 编码 | 没有 | image-webp(VP8L only) |
| 性能 | 慢 5-10× | 接近原生 |
| 体积 | 库本身就大,gif.js ~150KB | wasm release 21KB |

最关键的一点:**Rust 生态里 GIF/WebP 解码器是工业级的**。`gif` crate 是 image-rs 项目维护的,`image-webp` 直接被 [image](https://docs.rs/image) 用作 WebP 后端。这种成熟度纯 JS 这边完全没有。

至于 WASM 启动开销:我们打出来的 release wasm 是 21KB,加上 wasm-bindgen 生成的 JS glue 约 10KB,首次加载 30KB 不到。比 gif.js 单一个库小得多。

---

## 2. Next.js + Rust + WASM 怎么接

### 2.1 目录结构

```
image-crop/
├── app/                   Next.js App Router
├── components/            React 组件
├── lib/
│   ├── wasm/              ← wasm-pack 输出(gitignored)
│   ├── wasm-loader.ts     单例加载器
│   └── wasm-worker-client.ts  主线程 RPC 封装
├── workers/
│   └── image-worker.ts    Worker 入口
├── rust/                  Rust crate 源码
│   ├── Cargo.toml
│   └── src/
│       ├── lib.rs         WASM 公共 API
│       ├── frame.rs       格式无关帧表示
│       ├── decode/{gif,webp}.rs
│       ├── encode/{gif,webp}.rs
│       └── transform/warp.rs
├── Cargo.toml             workspace 根
├── rust-toolchain.toml    锁定 Rust 版本
└── package.json
```

把 `rust/` 设为 Cargo workspace 成员,根目录的 `Cargo.toml` 声明 workspace。这样以后想加 native CLI、benchmark crate,共享 `image_core` 库本体,不需要重写。

### 2.2 工具链

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-pack cargo-watch
pnpm add -D concurrently
```

`rust-toolchain.toml` 锁版本,团队/CI 一致:

```toml
[toolchain]
channel = "stable"
targets = ["wasm32-unknown-unknown"]
components = ["rustfmt", "clippy"]
```

### 2.3 构建脚本

```json
{
  "scripts": {
    "dev": "concurrently -n web,wasm -c blue,yellow -k --kill-others-on-fail \"next dev\" \"pnpm wasm:watch\"",
    "dev:web": "next dev",
    "build": "pnpm wasm:build:release && next build",
    "wasm:build": "wasm-pack build rust --target web --out-dir ../lib/wasm --out-name image_core --dev",
    "wasm:build:release": "wasm-pack build rust --target web --out-dir ../lib/wasm --out-name image_core --release",
    "wasm:watch": "cargo watch -w rust/src -w rust/Cargo.toml -s \"pnpm wasm:build\""
  }
}
```

`--target web` 的选择:

- `bundler` —— 假设你用 webpack,某些操作会被 bundler 重写,Turbopack 下不稳。
- `nodejs` —— 给 Node,我们不需要。
- `web` —— 标准 ESM,主线程和 Worker 都能直接 `import`,Turbopack 友好,**就选这个**。

### 2.4 next.config.ts 关键点

```ts
const nextConfig: NextConfig = {
  // Turbopack 原生支持 wasm 但和 webpack 配置共存时需要显式声明
  turbopack: {},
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

Next.js 16 默认 Turbopack。如果只写了 `webpack` 配置而没有 `turbopack` 字段会报错 ——"This build is using Turbopack, with a webpack config and no turbopack config." 加个空 `turbopack: {}` 就过了。

### 2.5 wasm-opt 不匹配的坑

```toml
[package.metadata.wasm-pack.profile.release]
wasm-opt = false
```

wasm-pack 0.15 内置的 wasm-opt 比 rustc 1.95 新版生成的 reference-types ops 旧,release 编译时会"error validating input"。先关掉 wasm-opt,以后 wasm-pack 升级了再开。

### 2.6 在客户端加载 wasm

```ts
// lib/wasm-loader.ts
type ImageCore = typeof import("./wasm/image_core");

let modulePromise: Promise<ImageCore> | null = null;

export function getImageCore(): Promise<ImageCore> {
  if (!modulePromise) {
    modulePromise = (async () => {
      const mod = await import("./wasm/image_core");
      await mod.default();   // wasm-bindgen 生成的 init,必须 await
      return mod;
    })();
  }
  return modulePromise;
}
```

注意 `await mod.default()` —— wasm-pack 生成的默认导出是 init 函数,它返回 Promise<InitOutput>。**必须 await,不然后续函数调用会 panic**。

---

## 3. 流水线的中间表示

```rust
// rust/src/frame.rs
pub struct Frame {
    pub rgba: Vec<u8>,   // 全画布,行优先,长度 = width * height * 4
    pub delay_ms: u32,
}

pub struct Canvas {
    pub width: u32,
    pub height: u32,
}
```

设计要点:

1. **全画布** —— GIF/WebP 内部都是 subrect + 帧间 diff,但我们的中间表示完全铺平。Encoder 不需要懂 disposal。
2. **格式无关** —— 没有任何 GIF/WebP 字段。今后加 APNG / 视频帧入口,只插 decoder/encoder,中间层不动。
3. **延迟用 ms** —— GIF 用 1/100s,WebP 用 ms。在 decoder 里就归一化,downstream 不管单位。

---

## 4. GIF 解码:disposal 合成

GIF 的每一帧只是一个矩形子区域 + disposal 标记,告诉你"显示后这片区域怎么处理"。规则:

- `Any` / `Keep` —— 保留这一帧的像素
- `Background` —— 把这一帧的矩形清成背景色(我们当透明)
- `Previous` —— 还原到这一帧绘制**之前**的画布状态

第三个最阴险:必须在绘制这帧之前**保存一份 canvas 快照**,绘制并 yield 给用户之后,再用快照覆盖回去。

```rust
fn next(&mut self) -> Option<Result<Frame>> {
    // (A) 应用上一次延后的 disposal
    if let Some(p) = self.pending.take() {
        match p.method {
            gif::DisposalMethod::Background => clear_rect(...),
            gif::DisposalMethod::Previous => {
                if let Some(saved) = p.save { self.canvas = saved; }
            }
            _ => {}
        }
    }

    // (B) 读下一个 subrect 帧
    let frame = self.inner.read_next_frame()?;

    // (C) 如果这帧 disposal == Previous,在合成前快照
    let save = matches!(frame.dispose, gif::DisposalMethod::Previous)
        .then(|| self.canvas.clone());

    // (D) 合成到 canvas(GIF 1-bit alpha:非透明像素直接覆盖)
    composite_rgba(&mut self.canvas, ..., &frame.buffer, rect);

    // (E) 克隆 canvas 给调用方
    let out_rgba = self.canvas.clone();

    // (F) 把这帧的 disposal 记下,下次 next() 再应用
    self.pending = Some(PendingDispose { method: dispose, rect, save });

    Some(Ok(Frame { rgba: out_rgba, delay_ms }))
}
```

注意我们**延迟执行 disposal**:在 next() 开头处理上一次的,而不是在生成完帧后立刻处理。这样如果调用方在某一帧就停止迭代,就不会做无用功。

---

## 5. WebP 解码:image-webp 帮我们做完了

```rust
let dec = image_webp::WebPDecoder::new(reader)?;
let (w, h) = dec.dimensions();
let mut buf = vec![0u8; dec.output_buffer_size()?];
let duration_ms = dec.read_frame(&mut buf)?;
```

`image-webp` 内部处理 ANMF chunk + dispose + blend,`read_frame` 直接给你 canvas-sized RGBA,而且 duration 直接是毫秒。比 GIF 那套要省一半代码。

唯一注意:它要求 `R: BufRead + Seek`,GIF 那边只需要 `Read`。我们的输入都是 `Cursor<&[u8]>`,两个都实现,通用。

---

## 6. 几何变换 —— 项目最有意思的部分

用户能做三件事:**裁剪、旋转、缩放**。

最朴素的实现:

```
源帧 ─旋转→ 缓冲1 ─缩放→ 缓冲2 ─裁剪→ 输出
```

三次重采样,每次双线性都损失锐度,误差累积,边缘越来越糊。而且分配三块缓冲,慢。

正确做法:**用单个 2D 仿射矩阵 M,反向映射 + 一次双线性**。

### 6.1 数学

定义坐标系:

- `S` —— 源像素坐标(原图,size = src_w × src_h)
- `C` —— 容器(屏幕)坐标

从 S 到 C 的正向映射:

```
C = image_center
    + R(θ) · k · (S − source_center)

其中 k = total_scale = fit_scale · user_scale
     fit_scale —— 编辑器把图缩到容器里的比例
     user_scale —— 用户的缩放滑块
     R(θ) —— CSS 风格的顺时针旋转矩阵
```

逆向(我们要的):

```
S = source_center + (1/k) · R(−θ) · (C − image_center)
```

### 6.2 实现

```rust
pub fn warp_frame(frame: &Frame, params: &WarpParams) -> Frame {
    let mut out = vec![0u8; (output_w * output_h * 4) as usize];

    let inv_scale = 1.0 / total_scale;
    let (sin_inv, cos_inv) = (-rotation_rad).sin_cos();
    let src_cx = src_w as f32 * 0.5;
    let src_cy = src_h as f32 * 0.5;

    // 像素中心采样:+0.5 让我们在每个输出像素的中心,
    // 而不是左上角。避免半像素偏移。
    let step_x = crop_w / output_w as f32;
    let step_y = crop_h / output_h as f32;

    for oy in 0..output_h {
        let cy = crop_y + (oy as f32 + 0.5) * step_y;
        let dy = cy - image_center_y;

        for ox in 0..output_w {
            let cx = crop_x + (ox as f32 + 0.5) * step_x;
            let dx = cx - image_center_x;

            // R(-θ) · (dx, dy)
            let rx = cos_inv * dx - sin_inv * dy;
            let ry = sin_inv * dx + cos_inv * dy;

            let sx = src_cx + rx * inv_scale;
            let sy = src_cy + ry * inv_scale;

            let (r, g, b, a) = bilinear_sample(&frame.rgba, src_w, src_h, sx, sy);
            // 写入 out...
        }
    }
    Frame { rgba: out, delay_ms: frame.delay_ms }
}
```

边界外采样直接返回 `(0, 0, 0, 0)`(透明)—— 旋转后图像四角自然就是透明,符合用户预期。

### 6.3 GIF 的 1-bit alpha 处理

GIF 只有"完全透明"或"完全不透明"。如果双线性插值在边缘产生 alpha=128 这种半透明值,量化到 GIF 会变成丑陋的散点。所以我们在 warp 阶段就硬切:

```rust
if a >= 128 {
    out[di + 3] = 255;     // 完全不透明
}
// else: 保持 (0,0,0,0),从 vec! 初始化的状态
```

WebP 支持 8-bit alpha,所以这块对 WebP 路径其实是过度处理 —— 不过为了代码统一,先这样。

---

## 7. GIF 编码:imagequant 量化

GIF 每帧最多 256 色。从 RGBA 选出最佳 256 色调色板就是"量化"问题。

```rust
let mut attrs = imagequant::Attributes::new();
attrs.set_max_colors(256)?;
attrs.set_quality(50, 100)?;  // 质量下限 50,上限 100

// 关键技巧:把 &[u8] 当作 &[imagequant::RGBA] 看待。
// imagequant::RGBA 是 #[repr(C)] { r, g, b, a },内存布局
// 和 RGBA8 字节完全一致,所以这个 transmute 是合法的。
let rgba_pixels: &[imagequant::RGBA] = unsafe {
    std::slice::from_raw_parts(
        rgba.as_ptr() as *const imagequant::RGBA,
        (width * height) as usize,
    )
};

let mut img = attrs.new_image_borrowed(rgba_pixels, w, h, 0.0)?;
let mut quant = attrs.quantize(&mut img)?;
quant.set_dithering_level(1.0)?;
let (palette, indexed) = quant.remapped(&mut img)?;
```

`imagequant` 就是 `pngquant` 同款实现。质量比 `gif` crate 默认带的 `color_quant` 好不止一个档次。

⚠️ 注意 Cargo.toml:

```toml
imagequant = { version = "4", default-features = false }
```

默认会编译 C 版 libimagequant 加速 —— wasm32 编译不过。`default-features = false` 走纯 Rust 路径。

---

## 8. WebP 编码:这是项目里最难的一块

事实:**纯 Rust 没有动画 WebP 编码器**。

可选方案:

| 方案 | 评价 |
|---|---|
| `image-webp` 0.2 | 只有单帧 VP8L,没有动画 API |
| `webp` crate | 包装 libwebp,需要 emscripten 编译 C 库 |
| `libwebp-sys` | 同上 |
| 自己写 | 几千行 VP8 spec,不现实 |

我们选了**组合拳**:用 `image-webp` 编每一帧成单帧 WebP,然后**手工组装** WebP 动画容器。

### 8.1 WebP 容器格式

动画 WebP 就是 RIFF 包装的一堆 chunk:

```
"RIFF" + size + "WEBP"
  + VP8X chunk            (10 bytes payload — 全局元信息,flags)
  + ANIM chunk            (6 bytes payload — 背景色 + loop count)
  + ANMF chunk[]          (一个 chunk 一帧)
      ANMF chunk =
        4 bytes "ANMF"
        4 bytes size
        16 bytes ANMF body (x/y/w/h/duration/flags,各 3 字节大小)
        VP8L sub-chunk     (8 字节头 + VP8L 数据 + 可能的 1 字节 pad)
        可能的 1 字节 ANMF pad
```

参考:[WebP RIFF Container Spec](https://developers.google.com/speed/webp/docs/riff_container)

### 8.2 实现思路

```rust
pub fn encode<I>(width: u32, height: u32, frames: I, loop_forever: bool) -> Result<Vec<u8>>
where I: IntoIterator<Item = Result<Frame>>
{
    let mut chunks = Vec::new();
    write_vp8x(&mut chunks, width, height);   // 写 VP8X chunk
    write_anim(&mut chunks, loop_forever);    // 写 ANIM chunk

    for frame in frames {
        let frame = frame?;
        // 第一步:用 image-webp 编单帧 VP8L
        let vp8l_subchunk = encode_frame_as_vp8l(&frame.rgba, width, height)?;
        // 第二步:把 VP8L 包进 ANMF chunk
        write_anmf(&mut chunks, width, height, frame.delay_ms, &vp8l_subchunk);
    }

    // 第三步:外面套 RIFF + WEBP 头
    let mut out = Vec::with_capacity(12 + chunks.len());
    out.extend_from_slice(b"RIFF");
    let riff_size = (4 + chunks.len()) as u32;
    out.extend_from_slice(&riff_size.to_le_bytes());
    out.extend_from_slice(b"WEBP");
    out.extend_from_slice(&chunks);
    Ok(out)
}
```

剥 VP8L sub-chunk 这步,因为 `WebPEncoder::encode()` 写的是完整的 still WebP 文件,我们要从里面切出 VP8L 那一段:

```rust
// 单帧 WebP 文件结构(无 metadata 的简单分支):
//   [0..4]   "RIFF"
//   [4..8]   riff_size
//   [8..12]  "WEBP"
//   [12..16] "VP8L"          ← 这里开始切
//   [16..20] vp8l_size (u32 LE,不含 pad)
//   [20..]   vp8l data + 可选 1 字节 pad
//
// 我们要切的就是 [12..end],包含 8 字节 header + payload + pad。
let vp8l_size = u32::from_le_bytes(still[16..20].try_into().unwrap()) as usize;
let vp8l_padded = vp8l_size + (vp8l_size & 1);
let end = 20 + vp8l_padded;
Ok(still[12..end].to_vec())
```

### 8.3 flags byte 的坑

ANMF 的 flags 一个字节,只用最低两位:

```
bit 0 (LSB): dispose      1 = 显示后清成背景色
bit 1:       blending     1 = 不 blend(替换);0 = alpha-blend
其它位:      reserved
```

我们的 Frame 是已经合成的全画布 RGBA,所以选"替换 + 不 dispose":`0b0000_0010`。

⚠️ 注意 `bit 1 == 1` 是"**不** blend"而不是"blend"。spec 的命名是 "blending method",值为 1 时意为 "do not use alpha-blending"。挺反直觉的,但 image-webp 的 reader 是这么读的,我们的 writer 就得这么写。

### 8.4 已知 tradeoff

`image-webp` 的 VP8L 编码器只实现了:

- ✅ Subtract green transform
- ✅ Predictor transform
- ✅ Huffman 编码

但**没有**:

- ❌ Color indexing transform(palette 模式)—— VP8L 在 libwebp 里**最大**的省体积手段
- ❌ LZ77 backward references —— 块拷贝,对重复纹理省体积巨大

所以我们的 WebP 输出比 libwebp 的输出大 **5~10×**。这是个真实的限制,我们在 encoder 的 module doc 里诚实写了:

```rust
//! Limitations of this approach:
//!   - Lossless only (VP8L). Output may be significantly larger than a
//!     libwebp-encoded source that used lossy VP8.
//!   - No frame-diff optimization — every frame is a full-canvas key frame.
```

要真正解决,要么自己实现 palette transform + LZ77(几天工作量),要么 libwebp via emscripten(中等工作量)。这就是项目当前的边界。

---

## 9. Web Worker 化

WASM 跑在主线程,UI 就死了。

```
60 帧 480×640 的 WebP 完整转码 ≈ 12 秒
主线程跑 → 12 秒拖不动、按钮失灵、CSS 动画停止
```

Worker 化后:

| 指标 | 数值 |
|---|---|
| 导出耗时 | 12s(无变化) |
| 主线程 rAF 间隙 > 50ms 的次数 | **0** |
| 主线程最大卡顿 | **0 ms** |

### 9.1 Worker 怎么写

```ts
// workers/image-worker.ts
import * as core from "@/lib/wasm/image_core";

let initPromise: Promise<typeof core> | null = null;
function getCore() {
  if (!initPromise) {
    initPromise = (async () => {
      await core.default();
      return core;
    })();
  }
  return initPromise;
}

self.onmessage = async (e: MessageEvent<WorkerReq>) => {
  const msg = e.data;
  const c = await getCore();
  // 根据 msg.kind 派发 probe / cropAnimated / ...
  // 处理完 postMessage 回结果
};
```

`--target web` 模式的 wasm 同一份产物**主线程和 Worker 都能 import**。我们用一份 wasm 在 Worker 里加载。

### 9.2 Transferable 零拷贝

```ts
worker.postMessage({ id, kind: "cropAnimated", bytes, opts }, [bytes]);
//                                                            ^^^^^^
//                                          把 ArrayBuffer 转移到 Worker
```

Transferable 列表里的对象会被**移动**而非拷贝过去,主线程拿到的引用立刻 detached。对几 MB 的文件 bytes 这是关键 —— 否则浪费一次完整拷贝。

返回的输出 `Vec<u8>` 同理:Worker 里把 `Uint8Array.buffer` 列入 transferable 传回主线程。

### 9.3 RPC 封装

我们做了一个 id-based 的 promise 表:

```ts
let nextId = 1;
const pending = new Map<number, { resolve, reject }>();

function request<T>(req: WorkerReq, transfer: Transferable[]): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    pending.set(req.id, { resolve, reject });
    getWorker().postMessage(req, transfer);
  });
}

worker.onmessage = (e) => {
  const { id, kind, data, message } = e.data;
  const p = pending.get(id);
  pending.delete(id);
  if (kind === "ok") p.resolve(data); else p.reject(new Error(message));
};
```

主线程调用方:

```ts
const out = await cropAnimated(bytes, optsPlain);
```

完全 Promise 化,看起来跟普通 async 函数没区别。

### 9.4 CropOptions 跨边界

`CropOptions` 是 wasm-bindgen 生成的类,实例化时需要调 wasm 的方法。**它的实例不能跨 postMessage 边界**(JS class 没法序列化)。

解决:主线程只传 plain object,Worker 端再 `new core.CropOptions(...)` 重建。多了一行代码,但解耦干净。

---

## 10. JS ↔ WASM 边界的开销

几个数字记一下,设计 API 时心里有底:

| 数据传递方式 | 开销 |
|---|---|
| 标量(u32, f32) | 几乎零 |
| `&str` 入参 | 拷贝到 wasm 堆 + UTF-8 encode |
| `&[u8]` 入参 | 拷贝到 wasm 堆(一次) |
| `Vec<u8>` 出参 | wasm-bindgen 拷贝到新 JS ArrayBuffer |
| `JsValue` (serde) | 序列化/反序列化,慢得多 |
| 自定义 wasm-bindgen struct | 实例引用通过指针在 JS 侧持有,字段访问要跨边界 |

**实践经验**:

- 大 buffer 走 `&[u8]` / `Vec<u8>`,一次过界胜过多次小调用
- 状态多的对象用 wasm-bindgen struct,但所有访问要意识到是跨边界
- 不要在 hot loop 里跨边界 —— 设计成"喂一个大输入,出一个大输出"的模式

我们的 `cropAnimated(bytes, opts)` 就是这种"一进一出"的形态:

```rust
#[wasm_bindgen(js_name = cropAnimated)]
pub fn crop_animated(bytes: &[u8], opts: &CropOptions) -> Result<Vec<u8>, JsError> {
    // ... 解码 → 变换 → 编码,全部在 Rust 内部完成
}
```

JS 一次过界给我们文件 bytes,我们处理完一次过界返回结果 blob 字节。中间不跨边界。

---

## 11. 内存管理:必须流式

一张 500×500 × 100 帧的 GIF 铺平后 RGBA = `500*500*4*100 ≈ 95 MB`。

WASM 默认初始堆 16 MB。能 grow,但每次 grow 都是 syscall + 重分配,慢且容易 OOM。

**解决:Iterator-based,不要 collect**。

```rust
let decoder = GifDecoder::new(Cursor::new(bytes))?;
let transformed = decoder.map(move |fr| fr.map(|f| warp_frame(&f, &warp)));
encode::gif::encode(opts.output_w, opts.output_h, transformed, true)
```

整个流水线是一条 lazy iterator chain:

```
decoder.next() → warp_frame() → encoder.write_frame() → drop → 下一帧
```

任意时刻只有一两份帧 buffer 活着。峰值内存大约就是 `2 * width * height * 4` 这个量级 —— 跟帧数无关。

设计 Rust 库时,**优先考虑 Iterator 而不是 Vec**,这点和 JS 也很类似(generator/AsyncIterator 思路一致)。

---

## 12. 实测数据

机器:M-series Mac,Chrome 最新版

| 场景 | 输入 | 输出 | 耗时 | 主线程卡顿 |
|---|---|---|---|---|
| GIF 400×400 44 帧 | 1.0 MB | 1.8 MB (GIF) | 16.5 s | 0 |
| WebP 480×640 60 帧 | 1.4 MB | 10.3 MB (WebP) | 12.0 s | 0 |
| WebP 400×400 12 帧 | 37 KB | 275 KB (WebP) | 1.5 s | 0 |

主要瓶颈:

- **GIF**:imagequant 每帧重新量化(目前没有跨帧 palette 复用)
- **WebP**:image-webp 的 VP8L encoder 比较朴素,Huffman 树重新建

两个都有优化空间,但都是**用户可感知度低、工程成本高**的改造。先发版,优化在 backlog。

---

## 13. 没解决的问题(诚实清单)

```
1. WebP 输出体积 ≈ libwebp 5-10×  (image-webp 缺 palette transform + LZ77)
2. GIF 输出体积 ≈ 源 2×            (没做帧间 diff)
3. WebP 还是 lossless              (要 lossy 必须 libwebp via emscripten)
4. 暂无导出进度回报                  (12s 黑盒)
5. 编辑器再上传时初始 crop 偏大        (小 timing race)
```

把这些写下来不是认输,而是让今后接手的人(或半年后的自己)能立刻看清边界,不用再趟一遍坑。

---

## 14. 你的项目适不适合这套路线?

一个简单的判断表:

**适合**:

- ✅ CPU-heavy 的工作(图像、音频、加解密、压缩、PDF 处理)
- ✅ 现有 Rust 库已经成熟(查 [lib.rs](https://lib.rs) 或 crates.io)
- ✅ 浏览器 API 不支持的算法(比如这个动图裁剪)
- ✅ 性能差距是 5× 以上(不到 5× 不值得引入 Rust 的复杂度)

**不适合**:

- ❌ 纯 IO / UI / DOM 操作
- ❌ 团队没有任何人能调 Rust(panic 看 stack 也得知道在看什么)
- ❌ 项目体积极度敏感(嵌入式、小程序),wasm 加载本身就是几十 KB 起步
- ❌ 需要支持 IE / 老 Safari

---

## 15. 几条心得

1. **生态优先于性能**。我们用 Rust 不是因为它比 JS 快,是因为 `gif` / `image-webp` / `imagequant` 这种工业级库纯 JS 这边根本没有对等物。

2. **Iterator 是流式处理的灵魂**。设计 API 时优先 lazy/iterator,内存安全和组合性都从这里来。

3. **Worker 不是 nice-to-have,是 must-have**。任何 WASM 计算 >100ms 就必须移出主线程。

4. **跨边界次数 > 数据大小**。设计 wasm-bindgen API 时,"一次大调用"远胜"多次小调用"。

5. **诚实记录限制**。容器格式、flag bit、tradeoff,写在代码 doc 里,是给同事和未来自己留的路标。

6. **够用就发**。M7 优化、M6 lossy WebP 输出,这些都很重要但不是 v1.0 必须的。把可用版本发出去,根据真实反馈再迭代。

---

## 附录:参考资料

- **wasm-bindgen 文档**:<https://rustwasm.github.io/wasm-bindgen/>
- **wasm-pack 文档**:<https://rustwasm.github.io/wasm-pack/>
- **WebP RIFF Container 规范**:<https://developers.google.com/speed/webp/docs/riff_container>
- **GIF 89a 规范**:<https://www.w3.org/Graphics/GIF/spec-gif89a.txt>
- **`gif` crate**:<https://docs.rs/gif>
- **`image-webp` crate**:<https://docs.rs/image-webp>
- **`imagequant` crate**:<https://docs.rs/imagequant>
- **VP8L 比特流规范**:<https://developers.google.com/speed/webp/docs/webp_lossless_bitstream_specification>

---

> Q & A
