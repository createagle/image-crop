# 实操：WASM 直接操作指定 id 的 DOM

> 这一段是演讲过程中的 **live coding**，对应分支 `31ec2ae8`（commit message: *feat: wsam demo*）。
> 那一刻项目里 wasm 链路刚刚打通，`hello / add / version` 三个 smoke test 都跑通了，但 Rust 还**没碰过 DOM**。
> 这一节要回答听众脑子里一个最直接的疑问：
>
> > "wasm 真的能改我页面上某个具体的 div 吗？还是只能给 JS 返回数据？"
>
> 答案：**能，而且写法跟在 Rust 里调本地函数一样自然**。本文给出上台时一句一句照着敲的脚本。

---

## 0. 上台前的准备 checklist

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

> 💡 同时按 `Cmd+Option+I` 打开 DevTools 的 Console，留在 Elements 面板。等会要给听众看 wasm 改 DOM 的瞬间。

---

## 1. 这一节要做的事（30 秒讲给听众）

> 我现在页面上摆一个 `<div id="wasm-dom-target">`，等会写三个 Rust 函数：
>
> 1. `setTextById(id, text)` —— 改它的文字
> 2. `paintById(id, color)` —— 改它的背景色
> 3. `addClassById(id, class)` —— 给它加 class
>
> JS 这边只传 id 字符串，**真正去 `document.getElementById` 的是 Rust**。

埋一句钩子：
> "等会看 DevTools 的 Elements 面板，你会看到那个 div 的属性变化是从 wasm 触发的，跟 React 没关系。"

---

## 2. Rust 这一侧：引入 `web-sys`

### 2.1 `js-sys` vs `web-sys` —— 两个一定要分清的库

打开 `rust/Cargo.toml`，让听众看到当前依赖：

```toml
[dependencies]
wasm-bindgen = "0.2"
js-sys = "0.3"
```

口播解释：

> `wasm-bindgen` 是工具链 —— 把 Rust 函数包装成 JS 能调的形式。
> `js-sys` 给的是 **ECMAScript 内置对象** 的绑定 —— `Array`、`Date`、`Promise`、`JSON`。这些东西在浏览器、Node、Deno 里都有。
> 但 `document`、`window`、`fetch`、`WebGL` 这些是**浏览器才有的 Web API**，它们在另一个 crate：`web-sys`。
> 我们要碰 DOM，必须把 `web-sys` 加进来。

### 2.2 加依赖（feature 是关键）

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

### 2.3 写三个函数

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

### 2.4 三个**听众最容易问**的点

**a. 三层 `Option` 那条链 `window()?.document()?.get_element_by_id()?`**

> 为什么每一层都可能 `None`？因为 `web-sys` 的绑定是**给任意 JS 环境用的**。在 Worker 里没有 `window`，在 SSR 里也没有。Rust 拒绝你假设它有 —— 强制你处理掉。这是 Rust 的"显式胜于隐式"在跨边界上的体现。

**b. `#[wasm_bindgen(js_name = setTextById)]` 那个 `js_name`**

> Rust 推崇 `snake_case`，JS 推崇 `camelCase`。`js_name` 让两边各自舒服 —— Rust 这边叫 `set_text_by_id`，JS 那边看到的就是 `setTextById`。**不写也能跑，但 d.ts 里会变成 `set_text_by_id`，调用方会很难受**。

**c. `dyn_into::<HtmlElement>()` 这个 down-cast**

> `get_element_by_id` 返回 `Element`，但 `.style` 不在 `Element` 上，在子类 `HtmlElement` 上（因为 SVG 元素没有 `.style`）。
> Rust 强类型，必须**显式向下转**。`dyn_into` 是 `JsCast` trait 提供的，跟 JS 里 `el as HTMLElement` 一个意思，但**运行时真的会检查类型**。

### 2.5 重建 wasm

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

**校验产物（这一步很有"演示感"，建议秀给听众看）**：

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

## 3. 前端这一侧：React 调用 wasm

### 3.1 新建 `components/dom-demo.tsx`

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

口播：

> 看 `onClick` 里那一行：`c.setTextById(TARGET_ID, "...")`。
> **JS 这边只传了两个字符串**。`getElementById` 那一刀、`textContent =` 那一刀，全都发生在 Rust 编译出来的 wasm 字节码里。
> JS 完全没参与 DOM 操作，但页面真的变了。

### 3.2 挂到上传页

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

## 4. 现场演示动作（顺序很重要）

1. **刷新页面**，把听众的注意力引到那个 `等待 Rust 来改我…` 的小 div 上。
2. **打开 DevTools → Elements 面板**，定位到 `<div id="wasm-dom-target">`。让它在屏幕上保持可见。
3. 依次点：
   - **setText** —— 文字从 `等待 Rust 来改我…` 变成 `Rust 改了文本 ✨`。Elements 面板里 textNode 高亮一下。
   - **paint 黄色** —— `style` 属性长出 `background-color: rgb(253, 230, 138)`。
   - **addClass** —— `class` 属性末尾追加 `ring-2 ring-emerald-500`，div 出现绿色外圈。

每点一个，**回头指一下 Elements 面板的那一行变化**。这是这一段最有说服力的瞬间。

### 4.1 加分动作：在 Console 里直接调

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

口播：

> 看，Rust 报的错带着完整的 id —— 因为 `JsError` 是从 Rust 里拼出来的字符串。
> 把 id 改回去，按钮又能工作。**说明 wasm 真的是按 id 现场查的 DOM，不是缓存的引用。**

---

## 5. 顺手再讲清两条"边界规则"（1 分钟）

讲完 demo，趁热抛两条原则，无缝衔接后面的 Worker 章节：

### 规则一：DOM 访问只能在主线程

> 如果我把这三个函数搬到 Web Worker 里跑会怎样？
> `web_sys::window()` 返回 `None` —— Worker 里没有 `window` 全局。
> 这正是 Worker 章节的伏笔：**计算重的活搬去 Worker，DOM 操作必须留在主线程。**

### 规则二：跨边界的"参数形态"决定开销

> 看我刚才的三个调用，传过去的都是**短字符串**（id + 文字 / 颜色 / class 名）。
> wasm-bindgen 把这种短串拷贝一次过去，开销可以忽略。
> 但等会处理图片时，我们会传**几 MB 的 ArrayBuffer**。那时候就要用 Transferable，不然每次过界都拷一次贼亏。
> 这两个场景都是"过界"，但开销差几个数量级 —— 设计 API 时要心里有数。

---

## 6. 万一现场出岔子：常见错误对照表

| 现场看到 | 真实原因 | 应急 |
|---|---|---|
| `no Window — wasm 必须在主线程才能访问 DOM` | 不小心在 Worker 里调了 | 换回主线程；这正好是规则一的素材 |
| `element #wasm-dom-target not found` | id 写错 / 元素还没挂载 | 检查拼写；改成 `useEffect` 里调 |
| `classList.add("ring-2 ring-emerald-500") failed` (InvalidCharacterError) | `DOMTokenList.add()` 不接受带空格的字符串 | Rust 端按空格 `split_whitespace()` 后多次 `add_1` —— 本文 §2.3 已是这版 |
| `feature ... is required` 编译失败 | `Cargo.toml` 的 `web-sys` features 漏了 | 看错误提示加 feature，比如 `DomTokenList` |
| 浏览器报 `wasm-bindgen: imported JS function ... did not exist` | wasm 跟 `.js` glue 版本不匹配 | `pnpm wasm:clean && pnpm wasm:build` |
| 点按钮没反应，Console 没错 | wasm 还在初始化 | 等一秒再点；或者先点 "WASM 自检" 预热 |

---

## 7. 一句话收尾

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

对应到这个项目的当前状态（main 分支）：**这些代码已经合进去了**。
讲前不放心可以 `git diff 31ec2ae8 main -- rust/src/lib.rs components/dom-demo.tsx`
看一下，跟本文 §2 / §3 的代码片段是一致的。
