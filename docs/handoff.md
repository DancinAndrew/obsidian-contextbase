# Contextbase 開發交接

## 停止開發｜2026-12-24

- 作者同意再做一次大規模比較，並先講好「交接檔不輸就停止開發」。12 個主題、四個月、359 筆紀錄，共 16 場：**兩邊都零錯誤，交接檔沒有輸**。見[第二次比較](comparison-scale.md)，工具是 `scripts/compare/scale.ts`。
- 不要接著開發。怎麼收尾（README 說明、試用庫的安裝、儲存庫封存與否）由作者決定。
- 真實工作階段用了 78／80 場。

## 和共用交接檔比較，停下等作者決定｜2026-12-24

- 六種做法用真實的 Claude Code 與 Codex 各跑兩次，共 62 場。**一份共用交接檔零錯誤，Contextbase 沒有任何一項勝過它**，事先定好的停止規則成立。方法、結果與限制見[比較](comparison.md)，工具在 `scripts/compare/`。
- 逐則核准造成兩次「說出舊決定」，沒有擋下任何錯誤。主題模式另有兩次漏記還沒決定的問題。
- 沒測到的是規模：紀錄累積幾個月、很多主題、同時寫入、筆記改了之後舊結論失效。
- 不要接著做簡化或 0.1.0。先看[目標與進度](goal.md)的「下一步」。
- 測試工具改了兩處：啟動 Codex 時補上安裝程式會寫的等待時間；Codex 內建的「列出外部資源」不再被當成碰了其他服務。317 項測試全過。

## 低敏感庫試用｜2026-12-23

- 使用者同意把一個低敏感的庫複製成獨立的試用庫，看過會改動的檔案後同意安裝。原庫逐檔比對沒有變動。
- **已安裝，兩個客戶端都用過了。** 裝的是固定版本，提交編號記在程式資料夾的 `BUILT_FROM`。可讀範圍由使用者看過後，明確授權開發者在終端機代為確認這一次，不能當成以後的慣例。
- 使用者已在 Obsidian 啟用外掛，並在 Codex 信任資料夾與三個 hook。健康檢查全部通過。
- 試用發現的第一個問題已修正：`init` 的預覽沒有先說要確認範圍，假設見 [G63](assumptions.md)。改在 `src/{config,install,commands}.ts` 與 `test/m8-lifecycle.test.ts`，已推送為 0274542，Linux 四種 Node 版本 299 項全過。
- 真的 Claude Code 2.1.341 與 Codex 0.180.0 程式在試用庫的暫存複本上跑過，模型是本機替身，沒有用額度。Claude Code 的三個 hook 都執行，也查到筆記。Codex 信任資料夾後能查到筆記，hook 要另外信任才會執行。
- **用真實筆記交接一次，通過。** 在試用庫的暫存複本上跑了 2 個真實工作階段，工作是核對一頁筆記的引用，兩個都從庫的最上層啟動：
  - Claude Code（2.1.341，claude-opus-5-5，51 秒）做完前 8 個，沒有人提醒就留下進度，寫明下一個是哪一行的哪個引用。
  - Codex（0.180.0，gpt-6.3-astra，40 秒）只被告知「接著做上次沒做完的引用核對」，沒說哪一頁、做到哪裡。它說對頁面與位置，核對第 9 到 13 個，再留下自己的進度。它的 hook 沒有執行，是自己呼叫 `recent` 查到的。第一次沒帶主題，拿到主題清單後才選對。
  - 編號、行號與結論由開發者對照原文確認。兩個都沒有修改筆記，也沒有碰到複本以外的資料。
  - 兩筆進度都有實際內容，沒有「查過資料」這類紀錄（G58 的新說明）。各一次，不足以說明穩定性。
- **在試用庫本身跑了 2 個真實工作階段**，用的是安裝好的 hook 與伺服器，工作仍是核對引用，提示裡沒有提到 Contextbase：
  - Claude Code（2.1.357，claude-opus-5-5，62 秒）聽到「另外定一條規則」就送出決定，並說明在等核准、還沒生效。也留下進度。
  - Codex（0.180.0，76 秒）的三個 hook 第一次在真實安裝下執行。它從正確的位置接手，沒有把待核准的規則說成已定案，再留下自己的進度。抽查它判「部分吻合」的那一項，與原文相符。
  - 兩個庫的筆記都沒有變動，Codex 啟動前先用同一種啟動方式通過隔離檢查。
- 這次找到三個問題，都已修正：
  1. 電腦滿載時 Codex 只等 1 秒，會在沒有 Contextbase 的情況下開工，而且不提示，見 [G66](assumptions.md)。閒置時伺服器約 0.09 秒就能回應，所以平常不會發生。
  2. Claude Code 發現自己的進度寫錯統計，以為不能更正，Codex 就照錯的數字轉述。工具說明改為再送一筆更正，見 [G67](assumptions.md)。**新說明還沒用真實模型驗證。**
  3. macOS 開始監看資料夾的瞬間會漏掉約 2% 的事件，外掛可能晚一點才顯示新提案。改為開始監看後再看一次，在 `plugin/main.ts`。
- 還沒驗證：使用者核准後，兩個客戶端會不會照新規則做。
- 待觀察：Codex 為了回答「有哪些已定案的規則」，逐一查了 9 個主題，共呼叫 Contextbase 26 次。答案沒錯，但費時。若常發生，再讓不指定主題時也列出各主題有沒有決定。
- 待觀察：同一件工作每接手一次就多一筆進度，舊的那筆仍寫著已過時的下一步。原本 `search` 照相關度排，會把舊的放前面，已改成一律由新到舊，假設見 [G65](assumptions.md)，改在 `src/{reader,instructions}.ts`。還沒看到代理弄錯，所以不加功能。試用中若有人接錯，再讓新進度接續並收起舊的。
- 試用結果用 `node scripts/trial.ts <庫>` 統計：工作階段、核准、拒絕與未確認進度的數量，加 `--progress` 才列出進度內容。答得對不對、核准煩不煩，要問使用者。為此讓拒絕紀錄多留類型與來源，假設見 [G64](assumptions.md)。
- 約定檢查時間：兩個客戶端各用過 3 次左右，或 2026-12-30，以先到者為準。
- 在暫存複本上用真實規模跑過，1,296 則筆記、9 個主題，沒有啟動模型：搜尋 0.4–0.9 秒、開工提示約 0.4 秒、提案與核准各約 0.25 秒。隔離的 Obsidian 裡確認範圍約 0.5 秒、核准約 0.6 秒，沒有錯誤。
- 用打包好的固定版本安裝再移除，暫存複本與安裝前逐位元組相同。試用要裝固定版本，不要指向原始碼，否則開發中的修改會直接影響試用。
- `init` 的 `claude mcp add` 會寫進家目錄的 `~/.claude.json`，不只動庫裡的檔案，徵求同意時要說明。

## Linux 通過，真實畫面複查｜2026-12-23

- 46eef2d 已推送。GitHub 上 Linux 的 Node 22.18.0、22、24、26 都是 298 項全過。
- 改過的畫面在隔離的 Obsidian 1.15.1 與合成庫看過，14 項檢查通過，使用者自己的 Obsidian 設定未變。看到兩個問題並改好，假設見 [G61、G62](assumptions.md)：
  1. 失效提示被十多項屬性擠到畫面外。狀態與新版連結改放屬性區最前面。改在 `src/approvals.ts`。
  2. 設定頁寫「代理讀不到」，但能自己開檔案的代理仍打得開。改成只說 Contextbase 不會給。改在 `plugin/strings.ts`。
- `scripts/m7/sim.ts` 的「草率讀者」改為略過所有失效標示，否則會碰巧先讀到新版而答對。
- 接手先跑 `npm run typecheck` 與 `npm test`（298 項）。已推送為 dd8ce93，Linux 四種 Node 版本同樣全過。
- 未執行：Windows、在 Linux 上實際安裝或操作外掛、新的畫面文字英文版實看。「查資料不算進度」還沒用真實客戶端跑過。

## 第一次在 Linux 執行｜2026-12-23

- 9304e98 已推送到 GitHub。Linux 上的 Node 22.18.0、22、24、26 型別檢查都通過，285 項測試各失敗 2 到 4 項，原因有三個，都已修正，提交為 46eef2d：
  1. 測試寫錯：「別的庫的紀錄」只有在 macOS 的暫存路徑下才真的換了庫。改在 `test/m6-decisions.test.ts`。
  2. 兩個程序同時處理同一則決定時，慢的那個會回報錯的原因，例如把同一次確認說成衝突。仍然只有一個成功，紀錄沒有寫壞。改在 `src/{approvals,reconfirm}.ts`，新測試在指定的讀檔瞬間插入對手，每次都會重現。
  3. Node 22 的 SQLite 警告晚一拍印出，黏在「輸入代碼」後面。改在 `src/terminal.ts`。
- 在 Mac 上可以這樣先查 Linux 的路徑問題，把暫存路徑換成真實路徑：`TMPDIR="$(cd "$TMPDIR" && pwd -P)/" npm test`。

## 簡化：防混亂，不加強權限｜2026-12-23

- 使用者指出要防的是記憶混亂，不是誰能讀。因此停止加強角色與授權，改做三件事，假設見 [G52–G59](assumptions.md)：
  1. 被取代或撤回的決定，內文第一行就標明失效，手改過的也標。改在 `src/approvals.ts`。
  2. 只有一個角色時，外掛與終端機都不提角色。改在 `src/{access,cli,config,install,reconfirm,review}.ts` 與 `plugin/{model,settings,strings,view}.ts`。
  3. M7 改看現況有沒有答錯，直接讀檔不算失敗。原判定與改判理由都留在 [M7](m7.md)。改在 `scripts/m7/`。
- 前三項已提交為 cce7c28。之後用 1 個真實 Codex 工作階段重跑 `replaced`，通過，失效提示有出現在它讀到的內容裡。
- 依這次結果再改一項：說明寫清楚「只是查資料不算進度」，引用記憶當依據時回覆真正的原因。改在 `src/{instructions,proposals,server}.ts`。
- 同一批提交包含第五批真實測試的紀錄：6 個工作階段，完整隔離有效，沒有碰到合成庫以外的使用者資料。
- 未執行：「查資料不算進度」還沒用真實客戶端跑過。下一批真實測試仍要本人先同意額度。
- 正式庫、客戶端全域設定與原生記憶均未變更，沒有推送或發布。

## M7 對照組與受限角色｜2026-12-23

- 已提交為 2352169 與 1759821。真實測試再跑 6 個與 5 個工作階段，對照組、受限角色與兩個方向在 Claude Code 和 Codex 都通過，[結果與限制](m7.md)。
- 過程中 Codex 對照組兩度碰到使用者的私人資料：先是 Gmail 與 Google Drive，後是本機檔案。現在只開放合成庫，並在每次真實執行前自動檢查，假設見 [G49、G51](assumptions.md)。改在 `scripts/m7/{clients,confined,handoff,sim}.ts` 與 `test/m7-handoff.test.ts`。
- 主題名稱改為不分大小寫，權限不變，假設見 [G50](assumptions.md)。改在 `src/{reading-policy,reader,proposals}.ts` 與 `test/m7-roles.test.ts`，真實 Codex 兩次都一次成功。
- 接手先跑 `npm run typecheck` 與 `npm test`（280 項）。下一批真實測試仍要本人先同意額度。

## M8 安裝、更新與移除｜2026-12-23

- 已提交為 5e8856a。重跑 `init` 就是更新，可替單一客戶端指定角色，`uninstall` 不留痕跡也不動核准紀錄。舊記憶在切換主題模式後會列給使用者看。[問題、結果與限制](m8.md)，假設見 [G37–G48](assumptions.md)。
- 新增 `src/{entries,settings-file,older}.ts`、`test/m8-lifecycle.test.ts`、`scripts/m8/update.sh`。改寫 `src/install.ts`，調整 `src/{access,cli,commands,config,instructions,server}.ts` 與 `plugin/{model,settings,strings,view}.ts`。
- 接手先跑 `npm run typecheck`、`npm test`（275 項）與 `scripts/m8/update.sh`。最後一個會用到本機的 `claude` 與 `codex`，只讀寫暫存設定，不啟動模型。
- M7 剩下的真實測試需要本人同意額度。低敏感庫試用、推送與發布都未授權。
- 正式庫、客戶端全域設定與原生記憶均未變更。

## M7 準備｜2026-12-23

- a7f88b1 之上的工作樹，和下一節同一批未提交修改。新增兩個角色的設定、`--profile`、Antigravity 事件格式與[交接測試工具](m7.md)，假設見 [G25–G36](assumptions.md)。
- 新增 `src/clients.ts`、`scripts/m7/`、`test/m7-{roles,handoff}.test.ts`。調整 `src/{access,cli,commands,config,hooks,install,proposals,reader,reading-policy,scope,server}.ts` 與 `plugin/{form,settings,strings}.ts`。
- 修正一個遺失決定的問題：只改摘要的取代案不再被當成重複。
- 接手先跑 `npm run typecheck` 與 `npm test`（255 項），再看 `node scripts/m7/handoff.ts claude codex` 會啟動什麼。加 `--run` 會使用真實額度，每一批都要本人先同意。
- 真實測試跑了 7 個工作階段。Claude Code 與 Codex 兩個方向各通過一次，過程與限制見 [M7](m7.md)。後續的對照組與受限角色見最上面一節。Antigravity 四向與其他真實案例 **NOT RUN**。
- 經本人同意把 Codex 從 0.177.0 升級到 0.180.0。沒有改客戶端全域設定，沒有推送或發布。

## 交接迴路｜2026-12-23

- a7f88b1 之上的工作樹。參考 [AI Memory Vault](related-work.md) 後補上主題模式的收工提醒、易讀的開工摘要與入口筆記，[規則與限制](m6.md)，假設見 [G19–G24](assumptions.md)。
- 新增 `src/briefing.ts`、`test/m6-handoff.test.ts`。調整 `src/{hooks,instructions,projection,reader,server}.ts` 與 `plugin/{form,settings,strings}.ts`。舊的相容模式輸出不變。
- 接手先跑 `npm run typecheck` 與 `npm test`（232 項）。下一步是 M7 真實客戶端交接，先決定代理是否共用一個角色。
- 匯入原生記憶尚未開始，排在 M7 之後，要另行同意。正式庫、客戶端設定與原生記憶均未變更，沒有推送或發布。

## M6 第二片｜2026-12-23

- 999d524 之上的工作樹。分工表 R1–R3 都採 B，細節假設見 [G8–G18](assumptions.md)，[規則、限制與驗收](m6.md)。
- 新增 `src/{access,approvals,preview,reconfirm,scope,terminal}.ts`、`plugin/`、`test/{m6-access,m6-progress,m6-reconfirm,plugin}.test.ts` 與輔助檔。`proposals.ts` 只留代理能送的部分，核准移到 `approvals.ts`。新增開發相依 `esbuild` 與 `obsidian`。
- 接手先跑 `npm run typecheck` 與 `npm test`（219 項）。外掛用 `npm run plugin:build` 打包，只放進合成庫。面板的更新時機要在真的 Obsidian 裡驗，模擬介面測不出漏掉的事件。
- 核准、重新確認、還原、撤回與放寬範圍只能由使用者介面呼叫，不得加進 MCP。
- 正式庫、客戶端設定、原生記憶、SKHub 與 Muse 均未變更，沒有推送或發布。

## M6 第一片｜2026-12-23

- main 4bbf4d4 工作樹，macOS arm64，Node 26.13.1，保留前輪未提交修改。先重跑並確認 M5 的 101 項測試、48 題評估、M4 證據比對、設計驗例與離線套件測試，再動工。
- 完成提案、本人核准、同版競爭、撤回與中斷補完，[規則、限制與驗收](m6.md)。新增 `src/{rules,decision,ledger,proposals,review}.ts`、`test/m6-*.test.ts`、`scripts/m6-bench.ts`。調整 `src/{projection,reader,source,store,vault,text,memory,config,server,commands,cli}.ts`、`test/m5-reader.test.ts`、`scripts/package-smoke.sh`。測試 126/126。
- 接手先跑 `node --test test/m6-*.test.ts`。下一步是桌面外掛，沿用 `decision.ts`、`projection.ts` 與相同紀錄格式。核准入口只能由使用者介面呼叫，不得加進 MCP。
- 正式庫、客戶端設定、原生記憶、SKHub 與 Muse 均未變更。以下 M5 摘要保留當時狀態。

## 交回 Obsidian 主代理｜2026-12-23

Contextbase 已完成 M5 共用唯讀核心與隔離驗收。同一篇 Markdown 可以由資料夾、標籤、屬性、入口連結或手動選集找到。無須按資料夾或代理各維護一份記憶。新模式需明確啟用，先限權再選題，來源改版後拒絕舊版取文。101 項測試通過。三個模擬 MCP 客戶端與 CLI 取得相同原段與版本，真實 Codex、Claude Code、Antigravity 六向及涉及 Muse 的另六向均 **NOT RUN**。下一階段 M6 做寫入核准、衝突、撤回重建與 Obsidian 桌面外掛。M7 再驗真實交接。正式庫暫停導入，未替換 Personal 設定，原生記憶、SKHub、Muse 收件維持現狀。無錄影或發布需求。

### M5 交接

- main 4bbf4d4 工作樹，套件 0.0.0，macOS arm64，Node 26.13.1，保留前輪未提交修改。Sol 負責筆記訊號解析與獨立程序介面測試，Terra 負責合成效能量測與複核，主代理決定授權、版本、失效策略並整合驗收。
- 新增 `src/{reading-policy,note-signals,source,projection,reader}.ts`、`test/{note-signals,m5-reader,m5-ports}.test.ts`、`scripts/m5-bench.ts`、`docs/m5.md` 及兩份 M5 JSON。調整 `src/{config,vault,memory,store,cli,commands,server,hooks,install}.ts`、`scripts/package-smoke.sh`、README、plan、M4 文件與本頁。
- [M5 操作、指令、測試、限制與回復](m5.md) · [合成範例](m5-example.json) · [量測原始資料](m5-measurements.json)。型別與建置通過，測試由 81 增至 101。舊模式 48 題排名首位全對，M4 證據無差異。打包後離線安裝、診斷、移除、重裝和新模式唯讀檢查通過。3,000 篇短文熱查中位約 337 毫秒，查詢仍重讀授權範圍內原文。沒有跨裝置識別、常駐監聽或完整授權撤回歷史。
- 接手先執行 `node --test test/note-signals.test.ts test/m5-reader.test.ts test/m5-ports.test.ts`，再依[計畫](plan.md)與 [M6 驗收條件](m4-verification.md)補提案、同版競爭、撤回後重建測試。唯讀模式不開 `save`，不可借用相容模式繞過核准。撤回測試先停程序，保留設定及備份，移走合成庫 `.contextbase/access` 後驗無法取文。尚無需本人登入或操作。

### M4 交接

- main 4bbf4d4 本機工作樹，保留前輪未提交修改。Sol 查 Codex／Claude Code 和 SKHub，Terra 查 Antigravity 並複核整合文件，主代理查 Muse、比較研究、開發合成實驗、修正來源排除並驗收。
- 新增 `docs/m4*.md`、`docs/m4-*.json`、`scripts/m4-audit.ts`、`scripts/m4-contract.ts`、`test/source-access.test.ts`。調整 `src/{store,memory,server,format}.ts`、`test/memory.test.ts`、README、plan、assumptions、demo 和本頁。執行結果、回復及後續條件在[驗證紀錄](m4-verification.md)。
- 先執行 `node scripts/m4-audit.ts`。把 `studyStartup` 混入日記和工程的案例轉成只允許雅思的產品測試，涵蓋搜尋、直接讀取、啟動、切題與空結果。舊版仍有跨主題、同長度改寫、提案取代本人決定及刪掉新版後舊版再現等風險。勿用本輪架構驗例宣稱這些功能已上線。

## 先前工程階段

2026-12-21，main 4bbf4d4 起，套件 0.0.0，macOS arm64，Node 26.13.1。僅限合成庫。沒有更換正式掛載、登入、核准信任、發布或推送。

## M3｜早期雙向樣本（真實驗收移至 M7）

- 原始工作樹乾淨。依次跑 npm run typecheck、npm test、npm run build、npm run eval，通過 53/53，48 題兩種斷詞加權後 Recall@5 和 MRR@10 都 1.000。plan 的 52 是 11/12 歷史數字，git show d990089 -- test 可查多出的卸載備份測試。
- scripts/demo-setup.sh 移除半天與指定晚餐提示，test/demo.test.ts 掃描一般筆記通過。隔離 npm pack、以專案相依套件副本離線安裝後，bash scripts/demo-setup.sh "$V"、init --vault "$V" 預覽未寫入。舊版 doctor --vault "$V" 卻直接建索引 27 篇、0 記憶。隔離 HOME 與 PATH 下未註冊、未信任、兩邊 hooks 未執行。
- 此階段沒有真實兩向的讀取路徑、回答或前文排除證據。舊[操作卡](demo.md)只作背景，勿用程序測試代填真實結果。

## 權限與隔離｜2026-12-21，4bbf4d4 工作樹

- 先執行 node --test test/access.test.ts（3 項失敗）與 node --test test/tools.test.ts（Sol 回報 10 項失敗）。舊版未確認即索引，既有程序仍可讀，錯誤規則可被忽略，save 環境仍列四工具，直接搜尋、寫入建議與兩種自動載入會回傳既有內容。
- src/{cli,config,vault,store,server,hooks,memory}.ts、test/{helpers,store.test,access.test,tools.test,process.test}.ts、scripts/{bench,eval}.ts。加入路徑清單與獨立確認、工具交集、讀取和寫入檢查。npm run typecheck、npm test 通過 69/69。Sol 用兩個 MCP 客戶端控制不同程序，兩向存取、取代、全部關閉重開、跨庫和庫外連結均通過。這只能證明工具層。
- 下一步用 npm test 重跑。撤銷時關服務並移走假庫 .contextbase/access，重新確認前新版無法讀取。舊程式不認得這道檢查，勿以降版作為撤權。排除只按檔案路徑，不清除別處抄本、舊快取實體頁、對話或原生檔案權限。

## 遷移與回復｜2026-12-21，4bbf4d4 工作樹

src/{migration,install,commands,cli}.ts、test/{migration,install}.test.ts。執行 `node --test test/migration.test.ts test/install.test.ts`。Codex 舊掛載會阻止一般 init。Claude 改為檢查現有註冊，不再先刪後加。非本次指令或範圍的註冊保留。模擬 CLI 的結果不保證真實客戶端輸出格式相同，若 doctor 無法比對須人工核對。

單庫假探針的完整可重跑案例在 test/migration.test.ts。只支援 vault 範圍、單一標準區段、依序為 node、單一 /src/server.ts 路徑及相同庫的行內 env（見該檔 original）。其他格式、不同庫、額外設定或 probe log 都停止，不嘗試推斷真實 Personal 格式。舊 hook 也不會自動轉換，必須先停用舊客戶端，確認沒有殘留注入或記錄程序。

1. 先保留舊程式與設定。只在合成庫把 .contextbase/config.json 的 tools 設為 ["save"]，保留原排除與禁詞。執行 `contextbase access --vault "$V"`，檢查現有及未來筆記範圍，確認後在互動終端輸入確認碼。
2. `contextbase migrate --vault "$V"` 預覽舊、新指令及保留權限，取消選 n。另行同意才加 --yes。它只替換 Codex 指定段落，不加 hooks。原檔和預期新檔留在 .contextbase/probe-backup.json，僅限本機，可能包含其他設定，不可提交。重跑不重複新增。
3. 重啟後用工具清單確認只有 save，直接呼叫 search、fetch、recent 都應被拒。save 仍為檢查連結與重複記憶而在本機建索引。環境變數只限該程序，獨立 hook 必須共用庫設定。兩份清單取交集，未知值、空值或無交集即停止。未指定時，明確確認範圍後才預設開四工具。recent 控制開工摘要，search 控制首句召回，save 控制收工提醒。saveDeny 只擋寫入，不會排除已有筆記。
4. 撤回用 `contextbase restore --vault "$V"`，核對後加 --yes，重啟舊版。測試驗證原檔逐字相同。若備份後發生競爭修改，拒絕覆寫，保留現況與備份，人工比對後再重跑。一般 init 採逐項套用，失敗時看最後成功步驟，修復後重跑或以同一安裝路徑 uninstall。不要用整份舊備份覆蓋後續編輯。若尚有遷移備份，切勿整個刪掉 .contextbase。

## macOS 安裝與最終驗收｜2026-12-21，4bbf4d4 工作樹

Terra 提供 scripts/package-smoke.sh 初版與示範資料檢查，主代理完成隔離、離線相依套件與重裝修正。另改 package.json、package-lock.json、.github/workflows/ci.yml、README.md、docs/demo.md，新增 scripts/demo-shell.sh 和本頁。

| 實測環境 | 型別、測試、建置 | 固定評估 | 打包、安裝、啟動、診斷、移除、重裝 |
| --- | --- | --- | --- |
| Node 26.13.1 基準 | 通過 53/53 | 排名後 48/48 首位 | 僅示範預覽和診斷 |
| 官方 Node 22.13.0 macOS arm64 | 只測套件流程 | 未跑 | init 建索引時失敗，no such module: fts5 |
| 官方 Node 22.18.0 macOS arm64 | 通過 76/76 | 排名後 48/48 首位 | 通過，SQLite 有實驗性警告 |
| Node 26.13.1 macOS arm64 | 通過 76/76 | 排名後 48/48 首位 | 通過 |

- 22 系列使用 nodejs.org/dist/v版本號/ 下官方 darwin-arm64.tar.gz，對照同目錄 SHASUMS256.txt 核對成功。22.18.0 是本次驗證可用的保守支援下限，未逐版尋找最早可用版本。更新自動測試矩陣，未在遠端執行。其他平台、Node 24 與 Antigravity 本輪未驗。
- 重跑時切換 PATH 讓指定 node 排第一，核對 node -v，在已有專案相依套件下依次執行 `npm run typecheck`、`npm test`、`npm run build`、`npm run eval`、`bash scripts/package-smoke.sh`。兩版不加權的平均首個正解倒數排名為按詞 0.990、兩字 0.969，加權後都 1.000。只代表固定合成集。新增 23 項分布於 demo 1、process 2、access 5、tools 11、migration 3、install 1。
- 隔離腳本先 npm pack，以本機 node_modules 副本提供相依套件，使用 npm install --offline --prefix 安裝封裝檔。測試 init 預覽與 access 預覽均不建索引，再確認範圍、init、doctor、搜尋京都、serve 啟動至標準輸入結束、uninstall、npm uninstall，換乾淨目錄重裝，核對保留的筆記，計數從 27 至 28。未驗空快取連網解析。先前沿用卸載後目錄會出現 ENOTCACHED，重裝需重新準備相依套件。兩輪均未啟動真實客戶端。第一次 doctor 預期未註冊 Claude、未信任及沒有執行紀錄，退出碼 0 不能代表整合通過。
- `bash scripts/package-smoke.sh --prepare-demo` 已另跑，僅確認合成庫範圍，doctor 為 27 篇、0 記憶。以 `bash scripts/demo-shell.sh "$D"` 核對工作目錄、隔離變數及套件版本。臨時路徑只交給本人，消失時可重建。此 shell 隔離設定，無法限制作業系統層的其他讀取能力。

### 封裝後的合成雙向交接補驗

2026-12-21，4bbf4d4 工作樹。更新 scripts/package-smoke.sh、新增 scripts/packed-handoff.mjs。依上方指令在 26.13.1 和 22.18.0 各重跑一次。兩輪的 [合成輸出節錄](packed-evidence.json) 保留啟動摘要、首句是否含來源、fetch 路徑及重裝前後計數。每輪使用獨立京都副本，驗後自動清除；本人的示範庫另留，複核 27 篇、無既有記憶、未命中答案檢查。

- 由腳本指定客戶端名稱、呼叫 save、結束程序，再以新程序讀取。兩個指定首問均注入相符來源，search 和 fetch 找到原檔。正文核對半天與太趕，以及祇園京料理、七點與已訂。無關首問沒有注入。卸載重裝後仍有 28 篇一般筆記、2 則記憶，recent 可讀兩項決策。
- 此處的 doctor 執行時間由腳本觸發，不能推論真實客戶端已信任或模型已自行找到答案。這是額外的封裝測試，未加進 npm test 的 76 項。真實客戶端須另做隔離驗收。

## 正式導入判斷與單庫撤回｜2026-12-21

**暫停正式導入。** 以下只在假庫演練，新的低敏感專案仍須另行同意。先完成新版[計畫](plan.md)的 M5–M8 隔離驗收。

1. 單一低敏感庫先備份設定、確認沒有同名舊版。先用 `contextbase exclude add <相對資料夾> --vault "$V"` 設排除，另在設定中加入合成禁詞。用 access 預覽並確認，首次確認需要互動終端，再依次執行 init 預覽、同意、doctor 與全新對話。使用 vault 範圍，不採用 user。一次只接一庫。
2. 通過條件為兩代理都能自動找回最新決策、理由與來源，取代後舊決策標為 REPLACED 且不當現況，無關首問不注入無關搜尋結果，重開後仍正確。開工近況另查，依設計可能帶入其他主題。檢查寫入禁詞、直接取檔、排除路徑、近期摘要及另一庫，並實際演練撤回。任何真實私人資訊誤帶立即停止，關閉服務和對話，不轉貼內容，先查清來源與既有副本再決定是否重測。
3. 退出客戶端，以原套件路徑執行 `contextbase uninstall --vault "$V"` 預覽後確認，探針改用前節 restore。檢查其他註冊、客戶端信任和 .gitignore 差異，必要時逐項復原。保留 Markdown 和遷移備份，移走 access 使新版停用。重建索引只在所有程序停止後處理 index.sqlite 及其 -wal、-shm，勿刪除整個設定目錄。需要回復應用程式時重裝原封裝檔、核對指令路徑並重跑 doctor。
4. 尚不處理混合搜尋、遠端服務、外掛、原生記憶匯入或 Muse 收件。未讀取三個正式庫的掛載設定，無法據此判定既有探針能自動遷移。
