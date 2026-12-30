# Third-Party Notices

OhMyAlma 内含的主题色板中，`Origami Glass`（折纸玻璃）系列 10 套主题（5 色系 × 浅/深）
改编自以下开源项目，其原始许可证与版权声明在此完整保留。

## Texzi Origami Orca

- **Source**: https://github.com/AiurArtanis/texzi-origami-orca
- **Version**: v1.3.0 (commit `e582de75dc06d21b6887b276ad6354151230d70e`)
- **Design system**: https://github.com/AiurArtanis/texzi
- **License**: MIT License
- **Copyright**: Copyright (c) 2026 AiurArtanis (Texzi)

### 改编范围

- 仅取用上游 `design/v050-themes-tokens.json` 的 5 套色系（soft-ribbon、indigo-sea、
  autumn-glow、burgundy-amber、mist-white）明/暗双态语义色值与其 `z-ribbon` 三段彩条色，
  重新映射为 Alma 的 Base46 主题格式（`src/texzi-origami-themes.mjs`）。
- 未包含上游的图标主题（iconThemes）、文件模板（newFiles）、独立终端配置文件与 Orca 插件壳。
- 主题展示名中的中文副标题（柔光缎带、靛蓝夜海、秋日暖照、酒红琥珀、素白微岚）为本项目补充。

### License (MIT)

```text
MIT License

Copyright (c) 2026 AiurArtanis (Texzi)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## Inkstone (Konata9/inkstone)

- **Source**: https://github.com/Konata9/inkstone
- **License**: MIT License
- **Copyright**: Copyright (c) 2026 Moguan contributors

### 参考范围

- 参考其 `docs/design.md` 的分层约束（表面阶梯、4 级前景、4 级边框、红做记号 / 青做动作）
  重新设计本项目 6 套墨观 Inkstone 主题的 Base46 阶梯与 25 槽 `plugin-themes` 语义色值
  （`src/inkstone-themes.mjs`、`src/themes.mjs`）。
- 未复制上游源码；仅借鉴其设计规范并自行重算色值，原许可证与版权声明在此保留。

### License (MIT)

```text
MIT License

Copyright (c) 2026 Moguan contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
