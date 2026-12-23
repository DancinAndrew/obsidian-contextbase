# M4 Codex 與 Claude Code 客戶端整合

截至 2026-12-22，兩套 CLI 都有接入 Contextbase 的文件化途徑。模型可以依工作區指示查詢共享來源，但規則載入、工具註冊和原生記憶設定各自只控制一個環節。若驗收要求共享來源優先，應在送出模型請求前取得共享結果，並在整合程式驗證來源。這份比較涵蓋 CLI。

## 規則檔與原生記憶

### Codex

- 每次啟動建立規則檔鏈。先從 `CODEX_HOME` 讀全域規則，再從專案根到目前工作目錄逐層載入。每層先選 `AGENTS.override.md`，再選 `AGENTS.md`，最後才嘗試設定的替代檔名。依根到葉串接，較近的指示可覆寫較廣的指示，且受 `project_doc_max_bytes` 限制。工作目錄改變可能改變生效檔案。 [OpenAI 規則檔搜尋](https://learn.chatgpt.com/docs/agent-configuration/agents-md)
- 文件列出預設關閉的本機記憶功能。開啟後，背景工作從合資格的歷史對話萃取及整合，後續對話可注入既有記憶。範圍是 Codex 本機設定目錄。新設置及既有設置可能分別使用 `memories_v2/` 和 `memories/`。用 `features.memories=false` 關閉功能，或分別以 `memories.use_memories=false` 控制注入、以 `memories.generate_memories=false` 阻止新對話成為生成輸入。互動模式的 `/memories` 有單一對話控制。兩個獨立開關的文件語意分別是未來注入和新對話輸入，資料清除須另行處理。 [OpenAI Memories](https://learn.chatgpt.com/docs/customization/memories) · [設定參考](https://learn.chatgpt.com/docs/config-file/config-reference)

### Claude Code

- 啟動時收集管理、使用者與目前目錄及上層適用的 `CLAUDE.md`，也有本機專案指示 `CLAUDE.local.md` 和 `.claude/rules/`。進入下層檔案時才載入適用的下層規則。用 `CLAUDE.md` 匯入 `AGENTS.md` 可共用同一份專案指示。多層指示會一起提供給模型，衝突指示沒有可靠的覆寫結果。Claude 設定檔本身另有優先順序，從高到低為管理、命令列、本機專案、共享專案、使用者，個別設定仍以參考文件為準。 [Anthropic 規則與記憶](https://code.claude.com/docs/en/memory) · [設定優先順序](https://code.claude.com/docs/en/settings)
- Auto memory 開啟時由 Claude 判斷何時新增、更新 Markdown 記憶。專案記憶按 Git 儲存庫分組，同庫工作樹和子目錄共用。啟動載入 `MEMORY.md` 前 200 行或 25 KB，取先達到的上限，其他主題檔按需讀取。可用 `autoMemoryDirectory` 改位置，仍受來源信任及讀取權限約束。用 `autoMemoryEnabled=false`、`CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` 或互動 `/memory` 關閉自動記憶。停用只針對自動記憶，專案指示仍由其自身機制載入。 [Anthropic Auto memory](https://code.claude.com/docs/en/memory#enable-or-disable-auto-memory)

## MCP、hooks 與非互動模式

MCP（Model Context Protocol）讓兩個客戶端透過同一服務查詢共享資料。Hook 是客戶端在特定事件執行的程式，可用於注入背景資訊或檢查工具請求。

| 項目 | Codex | Claude Code |
| --- | --- | --- |
| MCP | `[mcp_servers.<id>]` 可宣告本機標準輸入輸出或 HTTP 伺服器。使用者設定與受信任專案設定皆可配置。工具清單及逾時可限制。 `required=true` 可要求啟動就緒，`startup_readiness="connection"` 可要求當時有實際連線。 [MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) · [設定參考](https://learn.chatgpt.com/docs/config-file/config-reference) | `claude mcp` 支援 local、project、user 範圍，共享專案可用 `.mcp.json`。同名設定通常依 local、project、user 排序，管理來源有更高優先權。 `--mcp-config` 配合 `--strict-mcp-config` 可限制自訂 MCP 來源，仍需確認管理政策。 [MCP](https://code.claude.com/docs/en/mcp#scope-hierarchy-and-precedence) · [CLI](https://code.claude.com/docs/en/cli-reference) |
| Hooks | `SessionStart` 可加入啟動背景，`PreToolUse` 可作工具檢查。非管理 hook 受信任機制約束。啟動事件可能早於 MCP 就緒，文件明載此時 MCP hook 不阻斷會話。 [Hooks](https://learn.chatgpt.com/docs/hooks) | `SessionStart` 可加入背景，`PreToolUse` 可檢查工具請求。啟用、阻擋和錯誤行為依事件、掛載方式及管理設定判斷。 [Hooks](https://code.claude.com/docs/en/hooks) |
| 非互動 | `codex exec --json` 輸出事件。 `--ephemeral` 停止保存該次會話供續接，`--ignore-user-config` 跳過使用者設定，`--ignore-rules` 跳過命令執行規則。驗收規則檔搜尋時仍要獨立確認實際載入結果。 [CLI](https://learn.chatgpt.com/docs/developer-commands?surface=cli) | `claude -p --output-format stream-json` 提供結構化事件，`--no-session-persistence` 停止會話存檔。 `--setting-sources` 控制設定來源，`--bare` 會跳過多種自動探索，包含指示、原生記憶及 hooks，所以只能拿來做明確配置的對照組。 [CLI](https://code.claude.com/docs/en/cli-reference) |

## 共享優先與故障處理

兩家文件提供的是規則載入、工具就緒、上下文注入和工具檢查能力。沒有文件化保證能讓每個任務先查 Contextbase、正確採用查詢結果，或在服務異常時固定走同一條路。即使啟動要求連線成功，之後的查詢仍可能逾時，或只回空結果。

若需要可驗收的順序，由同一個外部入口先查 Contextbase，驗證回傳來源和內容，再將有來源的結果交給所選客戶端。整合入口記錄查詢狀態及來源識別。規則檔可以引導從一般互動用法查詢，無法替代整合入口的強制順序。原生記憶是否啟用由驗收情境明確控制，避免兩套原生記憶被當成共享來源。

- 查無結果時回報查無共享證據。連線失敗、逾時或回應無法驗證時回報共享資料不可用。
- 必須引用共享來源的任務停在取得證據這一步。允許降級的任務可以繼續使用當前輸入及可用專案指示，並標示共享資料狀態。
- 寫入失敗維持待確認狀態。只有共享服務確認寫入後，才回報成功。若重試，先用穩定的記錄識別確認是否已寫入。

## 本機實測與後續驗收

已於 2026-12-22 在全新暫存工作目錄及空白暫存家目錄，以 `env -i HOME=… PATH=…` 執行版本與說明。版本是 Codex CLI **0.177.0** 和 Claude Code **2.1.341**。檢視了兩套根命令與 MCP 子命令說明，以及 Codex 的 `exec --help`。前表非互動模式所列旗標有本機說明輸出佐證，語意依官方文件。Codex 提示系統暫存目錄下無法建立 PATH 輔助程式，仍輸出版本和說明。這次確認的範圍到旗標曝光為止。

以下客戶端行為均為 **NOT RUN**。本次未登入、未建立模型會話、未檢視客戶端的實際啟用狀態或把私人記憶當測試輸入。後續須用只有合成工作區、專用空設定目錄和測試用 MCP 的隔離環境。空白 HOME 只隔離預設家目錄，正式驗收仍需限制檔案可見性及確認管理來源。

1. 分別驗證每層規則檔被讀取的時點及順序，並以互相衝突的合成記憶檢查原生記憶停用後是否仍進入模型上下文或產生新記憶。
2. 用 Codex 寫入合成記錄，另起 Claude Code 會話取回，再反向重複。以工具事件、共享服務記錄、來源識別及回答內容驗收。另測正常互動入口與非互動入口，並保留同一輸入下的結果。
3. 注入啟動失敗、連線後失敗、逾時、空結果及寫入中斷。確認入口在需要共享證據時停止，允許降級時輸出相應狀態，重試時只有一份共享記錄。
