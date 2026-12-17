# claude-ae

讓 Claude（Claude Code）直接操作 Adobe After Effects 做動態圖像：建合成、加圖層、套用調好的動畫、加效果，**並渲染畫面回來自己看、自己修**。也能操作 **Premiere Pro** 剪輯：匯入素材、排上時間軸、修剪、加效果與轉場、輸出（見下方「Premiere Pro」一節）。

```
Claude Code ──MCP(stdio)──▶ server\dist\claude-ae.exe ──.spool 資料夾────▶ AE 裡的 Claude Bridge 面板 ──▶ ExtendScript
                                   │                  └─.spool\pr 資料夾─▶ Premiere 的 Claude Bridge 面板（CEP）──▶ ExtendScript
                                   │
                                   └─ WPF：縮圖、拼接預覽圖、運動曲線圖 → 以圖片回傳給 Claude
```

- **不需要 Node / Python / npm**：伺服器是 .NET 8（這台電腦已裝 SDK），圖片處理用 Windows 內建的 WPF。
- **AE 端不需要 CEP 擴充或改登錄檔**：AE 端是一般的 ScriptUI 面板，用 `app.scheduleTask` 每 80ms 檢查一次指令資料夾。
- 每個會改動專案的指令都是 **AE 裡的一個復原步驟**（Ctrl+Z 一次就撤回 Claude 的一個動作），而且**全有或全無**：指令中途失敗會自動復原，不會留下做一半的東西。
- 每個工作階段第一次改動前，會把**上次存檔的 .aep（或 .prproj）複製到專案旁邊的 `claude-backups\`**。
- 已在 **After Effects 2023（23.0）** 實機測試過所有 AE 工具（2026-10-26），在 **Premiere Pro 2025（25.6.4，簡體中文介面）** 實機測試過所有 Premiere 工具（2026-12-17）。

## 安裝（AE 裝好之後）

1. 在 PowerShell 執行（寫入 AE 的 Program Files 資料夾時會跳出系統管理員確認）：
   ```powershell
   .\install.ps1
   ```
2. 開 After Effects：
   - **編輯 > 偏好設定 > 指令碼與運算式** → 勾選「**允許指令碼寫入檔案和存取網路**」
   - **視窗 > Claude Bridge.jsx** → 面板顯示 `Running` 就代表連上了（可以把它停靠在任何地方）
   - 剛裝好面板時要**重開 AE** 才會出現在選單裡。每次開 AE 後都要打開這個面板；從外部用 `AfterFX.exe -r` 送腳本進正在執行的 AE，在這台電腦上無效。
3. 把伺服器註冊到 Claude Code（使用者層級，所有工作階段都能用；這台電腦已在 2026-10-25 註冊過）：
   ```powershell
   claude mcp add --scope user claude-ae -- "C:\Users\user\source\claude-ae\server\dist\claude-ae.exe"
   ```
   重新建置伺服器的方法見下方「測試」一節的說明。
4. Premiere Pro（選用）：`install.ps1` 也會設定好 Premiere 的面板，不需要時加 `-SkipPremiere`。它做兩件事：
   - 把 `HKCU\Software\Adobe\CSXS.11` 和 `CSXS.12` 的 `PlayerDebugMode` 設為 `1`。這個面板沒有簽章，Premiere 要開這個設定才會載入（CSXS.11 對應 Premiere 2022–2024，CSXS.12 對應 2025）。
   - 在 `%APPDATA%\Adobe\CEP\extensions\claude-bridge` 建立指向 `pr\` 的連結（junction），之後改 `pr\` 裡的檔案不用重裝。

   接著**重開 Premiere**，從 **視窗 > 擴充功能 > Claude Bridge**（簡體中文介面是 窗口 > 扩展）打開面板，顯示 `Running` 就連上了。面板可以停靠，每次開 Premiere 都要讓它開著。

## 工具一覽

| 類別 | 工具 |
|---|---|
| 狀態與檢視 | `ae_status`、`ae_project`、`ae_comp_info`、`ae_layer_props`、`ae_list`（效果、字型、輸出範本、緩動、預設） |
| 建構 | `ae_create_comp`、`ae_add_layer`（文字、形狀、純色、調整、空物件、攝影機、燈光、素材）、`ae_import`、`ae_edit_layer`（父子、軌道遮罩、預先合成、刪除等） |
| 動畫 | `ae_animate`（調好的預設）、`ae_set_keyframes`（真正的貝茲緩動）、`ae_expression`（彈簧、wiggle、loop）、`ae_set_props`、`ae_effect` |
| **回看** | `ae_render_frame`（單張）、`ae_contact_sheet`（多格拼接）、`ae_motion_curve`（數值與速度曲線＋自動判讀） |
| 輸出 | `ae_render_video`（自動選最高位元率的 H.264）、`ae_save`、`ae_open_comp` |
| 復原與維護 | `ae_undo`（撤回 Claude 自己上一步）、`ae_reload_bridge`（改了 `ClaudeBridge.jsx` 後就地重新載入，不用重開面板） |
| 萬用 | `ae_eval`（直接執行 ExtendScript） |

### 動畫庫重點

- **緩動是精確換算的**：`out_expo`、`in_out_expo`、`out_back` 等，就是網頁上的 cubic-bezier 曲線，換算成 AE 關鍵影格的速度與影響值，而不是 AE 預設那種軟軟的 Easy Ease。也可以直接給 `[x1,y1,x2,y2]`。
- **預設動畫**：`fade`、`slide_up/down/left/right`、`scale`、`pop`（回彈）、`blur`、`wipe`。文字專用：`type_on`（打字機）、`cascade`（逐字浮現）、`tracking`（字距收合）。可以組合，例如 `["slide_up","blur"]`。多個圖層可以用 `stagger` 錯開進場時間。
- **彈簧運算式**：關鍵影格只決定目標值與起始時間，動作交給物理彈簧，回彈很自然。適合進場；退場縮到 0 請用關鍵影格加 `in_back`，否則彈簧會在 0 附近反彈。
- **運動曲線判讀**：`ae_motion_curve` 會把進場、退場等不同段落分開判斷（例如「快速出發後緩停」、「加速離場」、「沒有緩動、突然停止」、「接近等速、看起來很機械」、「超出終點 9%」）。

### 風格規範

`style\default.json`：色票、字型、字級、安全邊界、動態時間。複製一份改名，就是另一套風格。Claude 會先讀規範再動手。

- 預設字型：英文用 **Bahnschrift**（Bold / SemiBold / Light / BoldCondensed），中文用**微軟正黑體**。
- **Segoe UI 在這台電腦的 AE 裡看不到**，會被換成 Times New Roman。AE 23 沒有字型清單 API，所以只要 AE 換掉了指定字型，工具就會回傳警告。

## Premiere Pro

設計好的動態圖像在 AE 做，剪輯（排鏡頭、跟音樂剪、字卡疊畫面、輸出）在 Premiere 做。

| 類別 | 工具 |
|---|---|
| 狀態與檢視 | `pr_status`、`pr_project`、`pr_timeline`（`components=true` 會列出每個片段的效果與參數值） |
| 建構 | `pr_create_sequence`（從素材或序列預設）、`pr_open_sequence`、`pr_import`、`pr_place`（覆蓋或插入）、`pr_edit_clip`（移動、修剪、停用、改名、刪除或波紋刪除）、`pr_markers` |
| 屬性與效果 | `pr_set_props`、`pr_set_keyframes`（線性、貝茲、保持）、`pr_effect`（加效果、加轉場、列出名稱） |
| **回看** | `pr_render_frame`、`pr_contact_sheet` |
| 輸出 | `pr_export`（預設用 Premiere 內建的 H264 Match Source - High bitrate）、`pr_save` |
| 維護與萬用 | `pr_reload_bridge`（改了 `PremiereBridge.jsx` 後重新載入）、`pr_eval` |

- 時間一律用秒。軌道寫 `V1`、`V2`、`A1`；片段用該軌道上依時間排序的編號（從 1 開始）或片段名稱。
- **沒有「一個指令＝一個復原步驟」**：Premiere 的腳本 API 做不到，所以要靠 `claude-backups\` 的備份和 `pr_save`。
- **名稱跟著 Premiere 的介面語言**：效果、轉場、元件和參數的名稱都是在地化的，例如簡體中文介面是「高斯模糊」「交叉溶解」「运动 / 缩放」。先用 `pr_effect` 的 `list` 和 `pr_timeline components=true` 查名稱，不要猜。「運動」和「不透明度」的參數在任何語言都能用英文（`Motion/Scale`、`Motion/Position`、`Opacity/Opacity`）；其他效果可以用 matchName 加參數序號，例如 `AE.ADBE Gaussian Blur 2/#1`。
- 位置和錨點用序列的像素。Premiere 內部存的是 0–1 的比例，工具會自動換算。
- 腳本只能設線性、貝茲（Premiere 自己的平滑曲線）和保持三種關鍵影格。要精確的緩動曲線，請在 AE 做好再帶進來。
- `pr_export` 會讓 Premiere 忙到輸出完成為止。

## 測試（不需要 AE 或 Premiere）

```powershell
cscript //nologo //E:jscript tests\jsx-test.js ae\ClaudeBridge.jsx   # AE 端：ES3 語法、JSON、緩動換算
.\server\dist\claude-ae.exe --selftest                               # 伺服器：圖片、假 AE 與假 Premiere 往返、工具表
```

AE 和 Premiere 的 ExtendScript 會把沒加括號的連續條件運算式 `a ? b : c ? d : e` 從左邊開始算（跟一般 JavaScript 相反），所以 `.jsx` 裡的巢狀 `?:` 一律要加括號，或改用 `if`。

不經過 MCP、直接對正在執行的 AE 呼叫單一工具（除錯用，圖片存到 `.spool\cli\`）：

```powershell
'{"comp":"Claude Test","count":9}' | .\server\dist\claude-ae.exe --call ae_contact_sheet
```

重新建置伺服器時，如果有其他 Claude 工作階段正在使用 `server\dist\claude-ae.exe`，檔案會被鎖住。可以先把 `claude-ae.exe` / `claude-ae.dll` 改名（執行中的檔案可以改名，不能覆蓋），再建置。

## 疑難排解

- **`ae_status` 顯示 OFFLINE**：AE 沒開、面板沒開，或 AE 正停在某個對話框上（對話框會擋住腳本）。
- **面板跳出「cannot write files」**：見安裝步驟 2 的偏好設定。
- **某個屬性路徑找不到**：用 `ae_layer_props` 查，每個節點都會附上可以直接使用的 `path`。
- **`pr_status` 顯示 OFFLINE**：Premiere 沒開，或 Claude Bridge 面板沒開。
- **Premiere 的擴充功能選單裡沒有 Claude Bridge**：`PlayerDebugMode` 沒設好（重跑 `install.ps1`），或裝完還沒重開 Premiere。
- **要對 Premiere 面板除錯**：在 `pr\` 建立 `.debug` 檔（內容如下），重開面板後用 Chrome 開 `http://localhost:8099`。這個檔案不在 repo 裡，因為它會在本機開一個除錯連接埠。
  ```xml
  <?xml version="1.0" encoding="UTF-8"?>
  <ExtensionList>
    <Extension Id="com.claude.bridge.panel">
      <HostList><Host Name="PPRO" Port="8099"/></HostList>
    </Extension>
  </ExtensionList>
  ```
- 指令檔放在 `.spool\`（Premiere 是 `.spool\pr\`），伺服器啟動時會自動清掉超過 10 分鐘的舊檔。
