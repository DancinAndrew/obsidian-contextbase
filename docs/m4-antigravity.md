# M4　Antigravity 能力盤點

## 範圍與證據

2026-12-22。本紀錄區分 Antigravity CLI、Antigravity App／IDE，以及另外的 Gemini CLI。名稱相似或共用目錄不證明產品行為相同。本機僅在全新暫存工作目錄、全新暫存 HOME、空環境和最小 PATH 下執行 `agy --version`、`agy --help`、`agy mcp --help`。版本為 **1.6.1**。沒有登入、執行模型、讀取個人記憶或 Vault，也沒有實際測試載入與停用行為。

## 能力與對應驗證

| 項目 | 官方文件或本機 help 能確認的範圍 | 後續能力測試與限制 |
| --- | --- | --- |
| 記憶／knowledge | 尚未找到足以確認 CLI 長期記憶的官方依據。對話續接和保存對話不等於跨對話記憶。 | 未測；不得假設可停用、隔離或跨產品共用。 |
| Rules | [探索規則](https://antigravity.google/docs/customization-discovery/?tab=cli)列出工作區 `.agents/`、`AGENTS.md`、`GEMINI.md` 與個人範圍；[速查表](https://antigravity.google/docs/cheatsheet/?tab=cli)列出規則觸發方式。 | 在全新工作區放無敏感資料的標記規則，實際執行並檢查引用及優先順序；本次未執行。檔名支援不代表 Gemini CLI 行為相同。 |
| Skills | [功能總覽](https://antigravity.google/docs/cli/features/)說明 App 和 CLI 支援以 `SKILL.md` 定義的任務指令。[探索規則](https://antigravity.google/docs/customization-discovery/?tab=cli)另列 CLI 專用掃描位置。 | 在隔離環境建立標記 skill，測試自動與明確呼叫；本次未測。help 的 `--disable-slash-commands` 僅描述 print 模式中停用斜線命令及 skill 展開，不能推定全域禁用所有 skill。 |
| Hooks | [功能總覽](https://antigravity.google/docs/cli/features/)描述可在 agent 生命週期執行本機腳本的 JSON hooks，支援全域或工作區設定。 | 用只寫入暫存目錄的 hook 測試觸發與阻擋，並驗證禁用；本次未測。 |
| MCP | MCP 是讓 agent 連接外部工具與資料的協定。[官方文件](https://antigravity.google/docs/mcp/)說明 CLI 支援本機 stdio 與遠端 HTTP；本機 help 列出 add、remove、list、enable、disable。 | 使用無網路、無敏感資料的測試伺服器，測試啟用、停用及工具不可見；本次只驗證命令存在。 |
| 插件與隔離 | [功能總覽](https://antigravity.google/docs/cli/features/)列出插件 enable、disable，插件可包含 rules、skills、hooks 和 MCP。本機 help 亦列出 plugin 管理。 | 測停用插件後各組件是否均不載入；不能因此推斷獨立設定也被停用。 |
| 執行隔離 | 本機 help 描述 `--sandbox` 啟用終端限制，`--no-server` 使用內嵌而非共享 server，`--settings` 僅限該 session。 | 未驗證限制內容、檔案或網路隔離；三者都不能單獨證明完全隔離。避免 `--dangerously-skip-permissions`，其 help 說明會自動批准所有工具權限。 |

App 的 Restricted Mode 據[官方探索文件](https://antigravity.google/docs/customization-discovery/?tab=cli)會阻擋未信任工作區的可執行自訂，但 rules 和 skills 仍載入；這是 App 的敘述，不外推至 CLI 或 IDE。CLI 的空 HOME 和空工作目錄有助於減少既有設定干擾，但不是已驗證的安全邊界。

## 容易重複維護的兩個地方

- [官方探索順序](https://antigravity.google/docs/customization-discovery/?tab=cli)說明，規則會一起載入。工作區若屬於程式庫就往上取到庫根，否則只取工作區本身。不會因為讀到子資料夾就搜尋該處規則。不能靠在每個主題放一份規則完成切換。若同時安裝全域和專案規則，只在一處放查詢流程，另一處提供簡短指引。技能同名則會擇一，CLI 特有的兩個目錄甚至能蓋過工作區和 SKHub 的設定。用隔離樣本核對實際載入來源與版本。
- Google 的 [`/learn` 指令](https://antigravity.google/docs/commands/learn/)可從對話抽出規則或技能，產生差異，等人核准後才改全域或工作區檔案。這種可持久的學習途徑有文件，CLI 是否還會自動寫入另一套長期記憶仍待確認。若提案涉及本人的共用規則或技能，把差異送回 SKHub 唯一來源，不讓指令直接改生成檔或連結。專案決策進 Contextbase 的候選流程。
- 本機 help 亦列出 `agy --print`、`--output-format stream-json`，可供 M7 非互動測試。有無完整工具及來源事件仍待實測。
