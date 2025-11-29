## 1688 商家商品采集浏览器插件开发计划

### 1. 目标与范围
- 构建一个基于 Chrome 的浏览器扩展，在 1688 店铺商品列表页点击“开始采集”后，自动抓取所有分页的商品卡片数据（标题、图片、价格、销量、标签等）。
- 采集过程中自动翻页并将数据增量写入 CSV 文件，完成后触发浏览器下载。
- 保持实现简洁、易维护，可扩展到更多字段或其它店铺 URL。

### 2. 技术架构概要
| 模块 | 方案 |
| --- | --- |
| Manifest | Manifest V3，`action` 弹出页面 + content script |
| UI | popup.html/popup.js：展示“开始采集/停止采集”按钮及状态 |
| 逻辑注入 | content script 注入到 1688 商品列表页，操作 DOM 并监听 popup 消息 |
| 通信 | `chrome.runtime.sendMessage` / `chrome.runtime.onMessage` |
| 数据持久 | content script 内维护内存数组，分页抓取后生成 CSV 字符串，通过 `chrome.runtime.sendMessage` 返回 popup 触发 `chrome.downloads.download` |
| 权限 | `"downloads"`, `"scripting"`, `"activeTab"`, `"storage"` |

### 3. 功能拆解
1. **扩展骨架**
   - manifest.json、popup.html/css/js、content script，占位按钮和消息通道。
2. **采集工作流**
   - popup 发送 `START_SCRAPE`，content script 进入运行状态，收集第一屏数据。
   - 解析 DOM：定位商品卡片、标题、价格、销量、标签，并归一化图像/价格格式。
   - 追加到结果列表，并使用 `Set` 去重（依据标题+价格或 offerId）。
3. **自动翻页**
   - 检测分页组件，若“下一页”按钮可用则点击，`await` 新内容加载（通过观察当前页号或首个卡片 `innerText` 变化）。
   - 设置最大页数/超时时间，避免无限循环。
4. **CSV 生成与下载**
   - 将结果数组转换为 CSV（UTF-8 + BOM，字段含标题、链接、图片、价格、销量、标签、页码）。
   - popup 接收 `SCRAPE_DONE` 消息后创建 Blob，使用 `URL.createObjectURL` + `chrome.downloads.download` 触发下载。
5. **停止/异常处理**
   - popup 支持发送 `STOP_SCRAPE`，content script 清理状态。
   - 捕捉 DOM 结构变化或未找到元素时回传错误提示。

### 4. 实施步骤
1. 初始化项目结构并创建 Manifest V3。
2. 完成 popup UI 与消息通信。
3. 编写 content script：数据抽取函数 + 分页控制 + 状态机。
4. 整合 CSV 生成与下载。
5. 手动在 Chrome 开发者模式下加载测试，调整鲁棒性。

### 5. 测试计划
- 本地使用提供的 HTML 结构或真实 1688 列表页，验证：
  - 单页抓取字段正确。
  - 自动翻页能遍历全部 5 页且无重复。
  - CSV 下载文件可用，可用 Excel 打开。
  - 停止按钮能够中断循环。

### 6. 未来扩展
- 支持字段配置化、断点续采、属性筛选自动操作、云端存储或 API 输出。
- 引入 `MutationObserver` 侦测列表刷新，提升稳定性。

