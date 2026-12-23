# M4｜SKHub 的共用規則與整合邊界

SKHub 已能讓 Codex、Claude Code 和 Antigravity 共用個人規則與技能來源。Contextbase 可沿用這個分工，讓支援 SKHub 的三個入口優先沿用適用的既有 skill，需要獨立觸發再決定是否新增，把各專案有來源的決策與進度留在授權的 Obsidian 庫。Contextbase 本身不應要求安裝 SKHub。

## 已核對的安裝行為

| 內容 | 維護來源 | 安裝結果 |
| --- | --- | --- |
| 三端共用技能 | `manifest.json`、`skills/<name>/SKILL.md` | 三端各有一個符號連結，皆指向相同技能資料夾。檢視時有 25 個公開項目，其中 24 個啟用。 |
| 個人指示 | `profiles/common.md` 加上該平台有提供的補充檔 | 生成三份 Markdown，再把三端各自的全域指示檔連到生成檔。檢視時只有 Codex 有補充檔。`{{SKHUB}}` 由生成器代換為當前來源目錄。 |
| Codex 自訂代理角色 | `platforms/codex/agents/*.toml` | 安裝器只把 explorer、reviewer 和 docs-researcher 連到 Codex 的角色目錄。 |
| 本機與外部技能 | `manifest.json` 的 `local_skills` 與 `external_skills` | 本機技能存在時可以三端共用，缺席會列提示。本機來源和執行資料需另外保管。外部技能由供應者維護，安裝器可沿用已辨識且一致的來源連結，檢視時唯一外部項目停用。 |

Codex 的技能入口是 `~/.agents/skills/`，Claude Code 是 `~/.claude/skills/`，Antigravity 是 `~/.gemini/config/skills/`。三端的全域指示分別是 `~/.codex/AGENTS.md`、`~/.claude/CLAUDE.md` 和 `~/.gemini/GEMINI.md`。一般安裝生成檔位於 SKHub 的 `.local/generated/`。以不同於目前使用者的 `--home` 測試時，生成檔位於測試目錄的 `.skhub/generated/`。

平台原生記憶、帳號同步、外掛、連線授權、事件觸發和專案設定由各平台管理。這份安裝清單未宣告 Contextbase 或 Muse 接入。由三端共用目錄能推得同一個檔案來源，實際載入、觸發、雙向找回和 Muse 收件都要另做驗收。

## 建議的整合做法

1. 先查既有 Obsidian 技能的適用範圍。若需共用 Contextbase 的查詢、來源核對和存取行為說明，維護在 SKHub 裡符合該任務的技能入口。只有該流程需要獨立觸發時才註冊專用 skill。共用 profile 只保留跨專案都成立的協作原則。
2. Contextbase 保有工具介面、各平台接入方式和專案記錄。每個平台只設定自身接入及授權。專案使用者可按 Contextbase 文件接入。Muse 先在合成庫驗證能用同一授權範圍查到同一筆來源，收件流程繼續由現有入口管理。
3. 先用隔離目錄驗證安裝計畫和內容版本，再用新對話測試各入口。以合成專案測試一次相關查詢、一次近似但不屬於該專案的查詢，核對有無觸發、所得來源與記錄版本。`--check` 的 clean 只代表納管的安裝計畫沒有待變更，仍須看 `notices` 和實際結果。

## 漂移與回復

- 直改工具目錄裡符號連結所指的內容會改到共用來源。另放實體副本或手動改生成檔會形成額外版本，生成檔也會在下次安裝時按來源重建。技能正文改動立即反映在檔案，已開對話可能仍持有舊內容。profile 更新後須重新生成。測分支應用獨立來源目錄和隔離 home。
- 全量安裝先做衝突檢查。未納管的同名實體目錄或外部連結會阻擋安裝。Antigravity 的 `.gemini/antigravity-cli/skills` 或 `.gemini/skills` 若有指向不同來源的同名入口也會阻擋。保留原檔後再判斷哪一份應納管。安裝對單一生成檔或連結採逐項替換，半途遇到 I/O 錯誤可能留下部分變更。修正阻礙後用相同來源重跑 dry-run，再安裝和檢查。
- 若要回復技能版本，回到已知良好的來源內容後完整執行安裝和檢查。停用及恢復可將同一 manifest 項目的 `enabled` 改回原值再全量安裝。選擇性 `--skill` 只處理指定的已啟用技能，不會更新 profile 或清理退役連結。若原來源搬移且留下符合原相對路徑的斷連結，安裝器可修復。仍指向另一份現存 checkout 的連結可能被視為衝突，由使用者確認所有權再遷移。安裝器未提供整批交易回復或解除安裝命令。

## 證據與複驗

來源路徑以 SKHub 為基準。安裝入口見 `install.sh`，配置與邊界見 `README.md`、`manifest.json`、`profiles/`、`platforms/codex/agents/`，實作與測試見 `scripts/manage.py`、`tests/test_manage.py`。查核對象為本機工作樹，Git HEAD 為 `33bfc9a70806de18feebc3938353874d373e9c69`，當時有未提交修改。測試使用的管理程式與測試檔 Git blob ID 分別為 `ff67421f0251dd332fd5708bd22f4bcb03c05258` 和 `490ba55d23247cd13d20ca7fe4134e6d03ef4b89`。

將管理程式和測試檔複製到臨時目錄，用隔離的 HOME 執行測試。32 項皆通過，涵蓋三端指向同一技能、生成平台補充、重跑無待變更、遇衝突時停止、停用與重新啟用、搬移來源後修復。可從 SKHub 根目錄用下列方式複驗。

```sh
test_dir=$(mktemp -d)
mkdir -p "$test_dir/src/scripts" "$test_dir/src/tests" "$test_dir/src/profiles" "$test_dir/home"
cp scripts/manage.py "$test_dir/src/scripts/"
cp tests/test_manage.py "$test_dir/src/tests/"
HOME="$test_dir/home" PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s "$test_dir/src/tests" -v
```

正式環境安裝、四入口的新對話觸發及 Muse 雙向找回尚未實測。
