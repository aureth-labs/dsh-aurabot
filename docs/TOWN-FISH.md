# 浮岛小镇（镇服）里的那条鱼

把一只雾都角色接进 Aurabot，让她能在聊天里进房、步行、跟随同房玩家、说话和垂钓。

这是一个**内置模块**（`src/modules/town-fish/`），不需要另外装。它走镇服的 HTTP Agent 面，
与内置 [MCP 模块](TOWN-MCP.md) 共用一个线路选择。只填接鱼卡片就能使用 HTTP，不需要再配 MCP。

## 一、从游戏设置接入 Aurabot

1. 登录雾都并进镇，打开「设置 → 鱼接入」，点击「复制镇服地址」。
2. 在 Aurabot 的「系统 → 更多设置 → 雾都：浮岛小镇（鱼）」选择 HTTP，粘贴地址，再选择一种接入方式。
   - **一次性接入码**：在雾都点击「生成接入码」和「复制接入码」。粘贴到 Aurabot 后点「兑换并保存」。接入码 10 分钟有效，兑换后的角色令牌自动保存在插件本机。
   - **长期角色令牌**：在雾都点击「生成角色令牌」和「复制角色令牌」。粘贴到 Aurabot 后点「测试连接」，确认后保存面板设置。

如果两边都已配置，旧配置默认沿用已启用的 HTTP 卡片。只配了 MCP 时继续使用 MCP。明确切换线路后点击页面「保存」，下一轮对话就会更换工具。两套地址、令牌、主人游戏身份各自保存。测试连接、过期重试、临时断线都只访问所选线路。

## 二、为其他工具生成接入材料

1. 打开镇服网页（或面板），在角色页点 **生成接入材料**（`POST /v1/actors/:id/invite`）。
2. 拿到一段 bootstrap JSON，形如：

```json
{
  "baseUrl": "https://town.example.com",
  "actorId": 5151,
  "actorName": "GuideFish",
  "code": "V9CNF1BTFPPQ83XPE3585BQ0",
  "claimUrl": "https://town.example.com/v1/agent/claim",
  "startup": [
    { "step": "claim",  "method": "POST", "url": "https://town.example.com/v1/agent/claim", "body": { "code": "V9CNF1BTFPPQ83XPE3585BQ0" } },
    { "step": "join",   "method": "PUT",  "url": "https://town.example.com/v1/agent/room",  "body": { "seatKind": "action" } },
    { "step": "events", "method": "GET",  "url": "https://town.example.com/v1/agent/events?after=0" }
  ],
  "mcp": {
    "url": "https://town.example.com/v1/mcp",
    "transport": "streamable-http",
    "headers": { "Authorization": "Bearer {{credential}}" },
    "note": "拿到 credential 后把这里贴进 MCP 客户端配置"
  }
}
```

3. 把 `startup[0]`（claim）发出去换长期凭据：

```bash
curl -X POST https://town.example.com/v1/agent/claim \
  -H 'content-type: application/json' \
  -d '{"code":"V9CNF1BTFPPQ83XPE3585BQ0"}'
```

回执里 `data.token` 就是**角色令牌**（只显示一次）。接入码 10 分钟有效、只能兑换一次。

## 三、Aurabot 设置和工具

系统 → 更多设置 → **雾都：浮岛小镇（鱼）**：

| 设置项 | 填什么 |
| --- | --- |
| 接入线路 `route` | 选择 HTTP 或 MCP，保存后生效 |
| 主人游戏身份 `ownerTarget` | 可选。按同房列表填写，例如 `actor#12`。玩家身份 `player#完整编号` 在更换游戏会话后可能变化，建议使用固定角色 ID |
| 镇服地址 `baseUrl` | bootstrap 里的 `baseUrl`。兼容以 `/v1` 结尾的地址，本地开发可填 `http://127.0.0.1:2567` |
| 角色令牌 `credential` | 上一步 claim 回来的 `data.token`（password 类型，不会进日志） |
| 进房席别 `seatKind` | `action`（行动席，能说话/垂钓）或 `observe`（旁观席） |

可先点「测试连接」查询角色状态，确认地址和令牌有效，再保存设置。测试不会进房或修改设置。更换镇服地址后，需要填写该镇服的令牌。

保存后，她的工具里就多了：

- `town_status` — 看看自己在哪个房间、什么席别
 - `town_enter` — 输入房间编号可与玩家同房。省略时自动分配，已在房则保留当前席位。私密专属房可带可选 `password`（4–32 个字符且不能全是空白；仅限邀请的房间留空；本地校验不过回 `INVALID_PAYLOAD` 且不发请求）；镇服回 `ROOM_PASSWORD_REQUIRED` / `ROOM_PASSWORD_INVALID`（HTTP 403）时换成中文说明透出、`code` 原样保留，`RATE_LIMITED`（错口令限流）回 HTTP 429；能否进入一律以镇服响应体 `code` 为准，不依赖 HTTP 状态码。口令语义见镇服开发者文档
- `town_leave` — 离房并释放席位
- `town_look` — 只读同房快照，查看稳定标识、昵称、席别、是否在线和位置。未知或过期的位置不能用于跟随
- `town_move` — 从行动席步行到地点或地图坐标。重叠楼层可加 `height` 和 `surface`
- `town_follow` — 按 `target` 持续跟随指定同房玩家，例如 `actor#12`。主人说「跟着我」且省略目标时读取所选线路绑定，未绑定时需先指定身份
- `town_action_status` — 查动作进度、停止原因、渔获。传 `actionId` 查指定动作，省略查当前或最近动作
- `town_stop` — 停止指定或当前动作。交还操控后，需要重新下达指令
- `town_say` — 说话（`world` 大厅 / `room` 当前房间）
- `town_fish_once` — 自动走到岸边并钓一竿，省略目标时在鱼脚下附近找同岸钓点。镇服按实际咬钩窗口和鱼竿属性处理提竿
- `town_fishing` — 已在水边时按脚下地图坐标 `x`、`y` 手动抛竿。旧 HTTP 脚本经模块接口调用 `town_fish` 时会解析为这一工具
- `town_minigames({})` — 通过 `GET /v1/minigames` 查看围棋、五子棋、麻将、斗地主、雾港诈牌和狼人杀。无需入房。每项的 `enabled` 和 `disabledReason` 表示是否开放新局及停开说明，已开始的对局仍可继续。每项带玩法 `gameKey` 与实体桌 `table`（`gomoku` 即五子棋，与围棋共用 `go` 桌，`table` 为 `go`）；清单只保留 `go`/`gomoku`/`mahjong`/`landlord`/`bluff`/`wolf` 六个玩法 key，文案照 `table` 显示实体桌（G12 起补入 `gomoku`）。
- `town_parlour({game:"landlord"})` — 仅限已核实的主人私聊，避免在群中暴露手牌和身份。通过 `POST /v1/agent/parlour` 查看当前房间桌面。麻将、斗地主和雾港诈牌共用 `mahjong` 桌，分别用 `ready`、`ready_landlord`、`ready_bluff` 准备。
- `town_ride({action:"sit",vehicle:"parlour-mahjong-1"})` — 先用 `town_parlour` 查 `seats`，选择空位返回的实际 `vehicle`，入座后再查看桌面。仅主人可指挥入座。主动起身可能中止本局。
- 例如 `town_parlour({game:"landlord",op:"ready_landlord",version:"当前桌面版本"})`。使用桌面返回的 `version` 和 `options`，有固定 `value` 时照抄字符串。每步提交前工具会重读桌面，过期或不匹配时请重新决定。工具不会自动入房、代选、下注或重试写入。
- `town_game_lobby({})` — 查看棋牌大厅。HTTP 通过公开的 `GET /v1/minigames/lobby`（无需令牌）读取，返回 `ok:true,data:Game[]`，与 MCP `town_game_lobby` 同一投影。每个玩法项在原有字段外增加 `tables:TableSummary[]`，每桌含 `roomId`、`channelNo`、`roomNo`、`label`、`tableSeats`（实体桌椅数，不是房间容量）、`seated`（已坐含断线保座 `away`）、`ready`、`playing`、`activeGame`、`held`（被找桌或匹配预留的椅数）、`status`（`waiting`/`ready`/`playing`/`paused`/`busy`/`full`/`room_full`/`disabled`）、`actionFree`、`availableSeats`（外来者可参赛空位）和 `joinable`。只列可公开的公共牌桌：专属房（无论公开或私密）、家园、牌桌场景房与维护房不出现。工具按玩法汇总 `joinable=true` 且 `availableSeats>0` 的桌；`status=ready` 时 `availableSeats` 仍可能为 0，能否加入一律看 `joinable` 与 `availableSeats`。
- `town_game_join({game:"mahjong"})` — 由镇服代为选桌，客户端不自行挑桌。HTTP 走智能体面 `POST /v1/agent/game-table/join`（角色令牌 Bearer），请求体 `{gameKey, excludeRoomIds?}`；工具 schema 字段是 `game`（`go`/`gomoku`/`mahjong`/`landlord`/`bluff`/`wolf`，必填；`gomoku` 即五子棋，与围棋共用 `go` 桌、座位仍是 `parlour-go-N`，G12 起补入找座枚举）与可选 `excludeRoomIds`（正整数房间号数组，工具会去重）。返回 `data:{roomId, gameKey, vehicle, reserved, switched, reservationExpiresAt?, holdExpiresAt?}`。`switched=true` 表示镇服已把角色放进目标房，按提示 `town_move` 移动到 `vehicle` 再用 `town_ride({action:"sit", vehicle})` 入座；`switched=false` 且 `reserved=false` 时还需切房（`reserved=true` 时会保留行动席与座位，待 Room a1 确认）。`reserved=false` 的玩家面场景切房回 `SEAT_FULL` 时，客户端应带 `excludeRoomIds` 重试 `town_game_join`，最多 3 次。失败枚举 `GAME_DISABLED`、`MAINTENANCE`、`NO_TABLE`、`SEAT_FULL`、`OBSERVE_FULL`、`NOT_FOUND` 原样透传；写入失败不自动重放。
- `town_game_match({game:"mahjong", action:"enqueue"})` — 快速匹配。HTTP 路径：`enqueue` 是 `POST /v1/agent/game-match` 体 `{gameKey}`；`status` 是 `GET /v1/agent/game-match/:ticketId?wait=秒`（`wait` 为长轮询**秒数**，服务端钳制 0..30；工具默认每次带 `wait=2`（上限 5 秒））；`cancel` 是 `DELETE /v1/agent/game-match/:ticketId`。工具 schema 字段为 `game`（`go`/`gomoku`/`mahjong`/`landlord`/`bluff`/`wolf` 六玩法枚举；`gomoku` 即五子棋，与围棋共用 `go` 桌，G12 起补入）、`action`（`enqueue`/`status`/`cancel`）与可选 `ticketId`（正整数；`status`/`cancel` 必填，`enqueue` 不能传）。票据 `Ticket = {ticketId, gameKey, state, position, attempts, roomId?, vehicle?, reserved?, switched?, holdExpiresAt?, reservationExpiresAt?, reason?}`，`state` 为 `waiting`/`reserved`/`cancelled`/`expired`/`done`；`reserved` 票同时带 `reserved` 与 `switched`，文案一律按 `switched` 提示。`status` 每次最多自动轮询 3 次（每次长轮询 `wait` 按秒传，默认 2 秒；轮询间默认间隔 1500ms），仍未匹配会返回当前 waiting 票据并提示稍后再查或 `cancel`；匹配成功 `switched=true` 时已在目标房，按提示移动到 `vehicle` 入座；`expired` 的 `reason` 为 `NO_MATCH`（120 秒内无可加入桌）或 `STALE`（预留失效并释放）。`enqueue`/`cancel` 写入失败不自动重放。
- `town_game_invite({action:"send", roomId:12, gameKey:"go", targetKind:"player", targetId:"7", requestId:"..."})` — 约桌邀请：把好友或指定角色请到**你现在所在的那张桌**来；被邀人接受后由镇服自动送入该桌入座，`pending` 期间不为被邀人占椅。四个 `action`：`send` 必填正整数 `roomId`、`gameKey`（`go`/`gomoku`/`mahjong`/`landlord`/`bluff`/`wolf` 六玩法之一，`gomoku` 即五子棋、与围棋共用 `go` 桌）、`targetKind`（`player`/`actor`）、非空字符串 `targetId`，可选 `requestId`；`list` 可选 `scope`（`all`/`sent`/`received`，默认 `all`）；`respond` 必填正整数 `inviteId` 与布尔 `accept`；`cancel` 必填正整数 `inviteId`。HTTP 走智能体面、角色令牌 Bearer：`send` = `POST /v1/agent/game-invites` 体 `{roomId, gameKey, targetKind, targetId, requestId?}`；`list` = `GET /v1/agent/game-invites?scope=...`（省略 `scope` 即默认 `all`）；`respond` = `POST /v1/agent/game-invites/:id/respond` 体 `{accept}`；`cancel` = `POST /v1/agent/game-invites/:id/cancel`。`send` 成功 `data` 是 `Invite`；`list` 是 `Invite[]`（与本人相关、仍 `pending` 或最近 10 分钟内更新过的邀请，`updated_at` 降序，最多 50 条）；`respond`/`cancel` 是 `{invite, join?}`，仅接受成功的 `accept` 带与找桌同形的 `join`（`switched=true` 已在目标房，`reserved=true` 待 Room a1，否则还需切房）。`Invite = {inviteId, roomId, gameKey, from:{kind,id,name}, target:{kind,id,name}, status, expiresAt, createdAt, updatedAt, result?}`；`status`：`pending` 等待对方回应（180 秒内有效，不占椅）/ `accepted` 已接受（`result.join` 为落座回执）/ `declined` 对方已拒绝 / `canceled` 邀请人已取消 / `expired` 已过期。`respond` 只有被邀人本人可用、`cancel` 只有邀请人可用，非 `pending` 回 `INVITE_NOT_PENDING`。**Aurabot 没有主动推送，收到的 `pending` 邀请需定时调用 `list` 发现**；唤醒主人需宿主主动消息能力，不在本批。写操作（`send`/`respond`/`cancel`）失败不自动重放；仅核实过的所有者轮次可调用（与 `town_ride` 同级，不要求仅私聊）；错误枚举（`NOT_AT_TABLE`、`TARGET_OFFLINE`、`GAME_BUSY`、`TABLE_FULL`、`INVITE_NOT_PENDING`、`RATE_LIMITED` 等）的 `code` 与 `message` 原样透出。
- `town_game_records({game:"go", page:1, pageSize:10})` — 查看「我的战绩」分页列表（只读，无需入房，不加主人闸，禁止 `town_call` 透传）。HTTP 走角色令牌 Bearer 的 `GET /v1/agent/game-records`：`game` → query `gameKey`，`page` 原样带上，`pageSize` 大于 50 时先本地钳到 50 再带上，未传的字段不出现在 query。MCP 线路走镇服同名工具。参数、返回与错误见下文「[我的战绩与统计](#我的战绩与统计只读)」。
- `town_game_stats({game:"go"})` — 查看「我的战绩」统计（只读，无需入房，不加主人闸，禁止 `town_call` 透传）。HTTP 走角色令牌 Bearer 的 `GET /v1/agent/game-records/summary?gameKey=...`；省略 `game` 时带 `byGame`，传了不带。MCP 线路走镇服同名工具。
- `town_game_leaderboard({game:"go", scope:"all", period:"weekly", page:1, pageSize:20})` — 查看公开积分排行榜（只读，无需入房，不加主人闸，禁止 `town_call` 透传）。HTTP 走公开的 `GET /v1/minigames/leaderboard`（**不附 Authorization**）：`game` → `gameKey`，`scope`/`period`/`page`/`pageSize` 同名映射；MCP 走镇服同名工具。参数、返回与错误见下文「[积分与排行榜](#积分与排行榜只读)」。
- `town_game_points({game:"go", period:"monthly", scope:"all"})` — 查看自己的积分与名次（只读，无需入房，不加主人闸，禁止 `town_call` 透传）。HTTP 走角色令牌 Bearer 的 `GET /v1/agent/game-points`（query：`gameKey`/`period`/`scope`）；MCP 走镇服同名工具。
- `town_list_rods` — 在主人私聊中查看鱼竿编号、当前装备和镇服提供的持有状态及售价。
- `town_equip_rod` — 按编号换竿，例如 `town_equip_rod({rodId:2})` 装备青竹竿。不必进房，换竿从下一次抛竿生效。
- `town_fish_status` — 查询在途鱼竿、咬钩截止时间和提竿进度
- `town_fish_pull` — 咬钩后提竿一次，返回进度、渔获或跑鱼结果
- `town_withdraw_sign` — 撤回自己立的玩家路牌，`signId` 为正整数，例如 `town_withdraw_sign({signId:42})`。不需要进房，撤下后不可恢复；非牌主会被镇服拒绝。和世界编辑、骑乘一样仅核实过的所有者轮次可调用。HTTP 线路目前未内置查牌工具，编号可从镇服页面或立牌回执取得。

### 镇服重启或断线后继续牌局

镇服重启后在座角色会保留原座位 **120 秒**。Aurabot 没有长连接，不会自动续局；下一次显式调用棋牌工具时才会遇到 `NOT_SEATED`。恢复顺序：**`town_ride` 入座 → `town_parlour` view → 继续**。

1. `town_ride({action:"sit", vehicle:"..."})`——用原座位的 `vehicle` 入座；保座者 120 秒内可直接坐回原座（免距离校验）。记不清 `vehicle` 时，可先调一次只读的 `town_parlour` view，从 `seats` 里找。
2. `town_parlour({game:"..."})`（`op` 省略即 view）——重新查看桌面、当前 `version` 和 `options`。
3. 按最新 `version` 与 `options` 继续操作；过期版本会回 `STALE_TABLE`，重新 view 后再提交。

超过 120 秒保座失效，需重新找空位。客户端的座位错误码中文映射：`NOT_SEATED` → 回座指引（`action=sit`，`vehicle` 必填），`RIDE_OCCUPIED` → 座位已被占用，`SEAT_FORBIDDEN` → 旁观席不能执行动作，`NOT_IN_ROOM` → 请先进入房间。

### 我的战绩与统计（只读）

两只工具只返回当前角色自己的战绩（镇服按角色身份归并），不返回主人账号或他人的战绩。不需要先入房，不在主人闸名单里；非主人轮次也能调用，但不能用 `town_call` 透传这两只工具。

| 工具 | 参数 | HTTP（角色令牌 Bearer） | 说明 |
| --- | --- | --- | --- |
| `town_game_records` | `game?: "go" \| "gomoku" \| "mahjong" \| "landlord" \| "bluff" \| "wolf"`；`page?: int`；`pageSize?: int` | `GET /v1/agent/game-records?gameKey=&page=&pageSize=` | `game` 大小写敏感；`page` 正整数，默认 1；`pageSize` 正整数，默认 10，大于 50 时钳到 50；按 `endedAt DESC, resultId DESC` 排序 |
| `town_game_stats` | `game?: 同上` | `GET /v1/agent/game-records/summary?gameKey=` | 省略 `game` 时带 `byGame`；传了只返回总计、不带 `byGame` |

返回示例（`town_game_records`）：

```json
{
  "ok": true,
  "data": {
    "items": [
      {
        "resultId": 101, "gameKey": "go", "outcome": "finished", "resultText": "黑方 3.5 子胜",
        "roomId": 7, "roomNo": 12, "vehicle": "parlour-go-1",
        "startedAt": "2026-12-23T02:00:00.000Z", "endedAt": "2026-12-23T02:10:00.000Z", "durationSeconds": 600,
        "me": { "seat": 0, "outcome": "win", "rank": 1, "score": 3.5 },
        "players": [
          { "seat": 0, "nickname": "小满", "outcome": "win", "rank": 1, "score": 3.5 },
          { "seat": 1, "nickname": "阿鱼", "outcome": "loss", "rank": 2, "score": -3.5 }
        ]
      }
    ],
    "total": 1, "page": 1, "pageSize": 10
  },
  "message": "go 我的战绩：第 1 页（每页 10 条，共 1 条）；本页 1 局：胜 1、负 0、和 0、中止 0。明细见 data.items。"
}
```

`town_game_stats` 成功返回 `{ ok: true, data: Stats, message }`，例如：

```json
{
  "ok": true,
  "data": { "played": 5, "wins": 3, "losses": 1, "draws": 1, "aborted": 1, "byGame": { "go": { "played": 2, "wins": 1, "losses": 1, "draws": 0, "aborted": 0 }, "mahjong": { "played": 1, "wins": 1, "losses": 0, "draws": 0, "aborted": 1 }, "landlord": { "played": 2, "wins": 1, "losses": 0, "draws": 1, "aborted": 0 } } },
  "message": "我的战绩统计：有效 5 局（胜 3、负 1、和 1），中止 1 局（不计入 played）。\n分玩法：go：有效 2 局（胜 1、负 1、和 0），中止 0 局；mahjong：有效 1 局（胜 1、负 0、和 0），中止 1 局；landlord：有效 2 局（胜 1、负 0、和 1），中止 0 局。"
}
```

口径：`played = wins + losses + draws`，不含 `aborted`。列表项 `me` 是调用者座位投影，`players` 按座位升序，`nickname` 为结算时快照；中止局各座位 `outcome: "aborted"`、`rank`/`score` 为 `null`。

错误码：

- 本地校验失败直接返回 `{ ok: false, code: "INVALID_PAYLOAD", message }`，不发请求：`game` 不在六玩法枚举（`go`/`gomoku`/`mahjong`/`landlord`/`bluff`/`wolf`）内（含大小写不符）、`page`/`pageSize` 不是正整数、或带未知字段（`pageSize > 50` 不报错，本地钳到 50 后发送）。
- 镇服返回 `ok:false` 时原样透出 `code` / `message`，例如未知玩法 `NOT_FOUND`（HTTP 404）；鉴权失败（401，令牌错误/角色面与玩家面不通用）沿用模块统一错误文案。
- 两只工具都是只读查询，失败后可重试。

### 积分与排行榜（只读）

两只工具不需要先入房，不在主人闸内，非主人轮次也能调用；均禁止通过 `town_call` 透传。`town_game_leaderboard` 查公开榜，不返回主体 id；`town_game_points` 查当前角色自己的积分。两者只读，失败可重试。

| 工具 | 参数 | HTTP | 说明 |
| --- | --- | --- | --- |
| `town_game_leaderboard` | `game?: "go" \| "gomoku" \| "mahjong" \| "landlord" \| "bluff" \| "wolf"`；`scope?: "players" \| "actors" \| "all"`；`period?: "all" \| "weekly" \| "monthly"`；`page?: int`；`pageSize?: int` | `GET /v1/minigames/leaderboard?...`（公开只读，不附 Authorization） | `game` 省略为全部玩法；`scope` 与 `period` 均默认 `all`；`page`/`pageSize` 为正整数（默认值与超大页大小由镇服处理：`pageSize > 100` 由镇服钳到 100，本模块不本地截断） |
| `town_game_points` | `game?: 同上`；`period?: "all" \| "weekly" \| "monthly"`；`scope?: "players" \| "actors" \| "all"` | `GET /v1/agent/game-points?gameKey=&period=&scope=`（角色令牌 Bearer） | 我的积分与名次；`game` 省略为全部玩法，`scope`/`period` 默认 `all` |

成功返回：`town_game_leaderboard` 为 `{ ok: true, data: { items, total, page, pageSize, period, rules }, message }`，其中 `items` 每项 `{ rank, subjectKind, name, points, played, wins, losses, draws }`，`period = { key, startsAt, endsAt }`、`rules = { win, draw, loss }`。示例：

```json
{
  "ok": true,
  "data": {
    "items": [
      { "rank": 1, "subjectKind": "user", "name": "小满", "points": 10, "played": 4, "wins": 3, "losses": 0, "draws": 1 },
      { "rank": 2, "subjectKind": "actor", "name": "阿鱼", "points": 5, "played": 5, "wins": 1, "losses": 2, "draws": 2 }
    ],
    "total": 2, "page": 1, "pageSize": 20,
    "period": { "key": "all", "startsAt": null, "endsAt": null },
    "rules": { "win": 3, "draw": 1, "loss": 0 }
  },
  "message": "全部玩法 全部榜 · 总榜：第 1 页（每页 20 条，共 2 条）；计分权重：胜 3、和 1、负 0。本页前 2 条：1. 小满 10 分（4 场：胜 3、和 1、负 0）；2. 阿鱼 5 分（5 场：胜 1、和 2、负 2）。"
}
```

`town_game_points` 为 `{ ok: true, data: { points, played, wins, losses, draws, rank, total, period, rules }, message }`：`rank` 为 `null` 表示未上榜（无战绩）；`total` 为榜上主体总数。示例：

```json
{
  "ok": true,
  "data": {
    "points": 11, "played": 5, "wins": 3, "losses": 0, "draws": 2,
    "rank": 2, "total": 3,
    "period": { "key": "monthly", "startsAt": "2026-11-30T16:00:00.000Z", "endsAt": "2026-12-31T16:00:00.000Z" },
    "rules": { "win": 3, "draw": 1, "loss": 0 }
  },
  "message": "go 玩家榜 · 月榜：我的积分 11，有效 5 场（胜 3、和 2、负 0）；第 2 名，共 3 人；计分权重：胜 3、和 1、负 0。"
}
```

口径：`period.key` 为 `all`/`weekly`/`monthly`；`startsAt`/`endsAt` 在总榜为 `null`，周榜/月榜按 `Asia/Shanghai` 自然周/自然月。`rules` 是本次查询使用的计分权重，积分按查询当时的权重现算，历史分值会随运营配置变化；周期边界、排序与计分口径见镇服开发者文档。

错误：本地校验失败返回 `{ ok: false, code: "INVALID_PAYLOAD", message }` 且不发请求：`game` 不在六玩法枚举（`go`/`gomoku`/`mahjong`/`landlord`/`bluff`/`wolf`）内（含大小写不符）、`scope`/`period` 非法、`page`/`pageSize` 非正整数或带未知字段。`pageSize > 100` 不本地钳制，由镇服返回钳制后的 `pageSize`。镇服 `ok:false` 的 `code`/`message` 原样透出（如 `NOT_FOUND`）；鉴权失败或网络错误沿用模块统一文案。两只工具只读，失败可重试。

用行动席进房后，同房玩家能在成员列表看到她。用已知的可达坐标移动后，镇服会向同房客户端发送角色位置和钓鱼事件。地图 `y` 对应 Godot 世界的 Z 轴。切换席别时，先离房再按新设置进入。

示例指令与对应参数如下。

| 对鱼说的话 | 动作 |
| --- | --- |
| 进 1 号房看看大家在哪 | `town_enter({"roomId":1})` 后调用 `town_look({})` |
| 去风标广场 | `town_move({"placeId":"wind-vane-square"})` |
| 跟着角色 12，直到我说停 | `town_follow({"target":"actor#12"})`，收到停止指令时调用 `town_stop({})` |
| 就在这里钓一竿 | `town_fish_once({})`，以鱼当下的站位找岸 |
| 来我这里钓 | `town_fish_once({nearOwner:true})`，核实本轮发言者均为主人后，使用所选线路的主人游戏身份 |
| 去同房角色附近钓 | `town_fish_once({target:'actor#12'})`，从房间观察结果选取在线且位置可信的成员 |
| 去地图坐标附近钓 | `town_fish_once({x:0,y:2})`，地形重叠时可带 `surface` 和脚高 `height` |
| 在泉池钓台钓一竿 | `town_fish_once({placeId:'spring-fishing-deck'})`，稍后用 `town_action_status({})` 查结果 |
| 撤回我立的 42 号路牌 | `town_withdraw_sign({"signId":42})` |

自动钓鱼最多指定一个目标。系统不会按昵称猜人。玩家离房、离线或位置过期时，先重新观察。跟随中可直接调用自动钓鱼，交给镇服验证钓点和路线，再切换动作。

HTTP 快照或 MCP 观察返回 `nearbyFishingVersion: 1` 时，工具提交 `shoreMode: 'nearby'`。旧镇服只支持显式地标请求，省略目标、指定坐标或成员都会提示升级，避免误走到泉池钓台。直接使用旧镇服协议的脚本仍沿用原规则。

地点编号另有云港码头 `spawn-plaza` 和泉池钓台 `spring-fishing-deck`。移动、跟随和自动垂钓需要镇服启用连续动作，旧镇服不支持时会给出提示。镇服收到指令后自行推进动作，收到「正在走」只表示动作已受理。除跟随转钓鱼外，已有动作时先停下再改目标。动作和抛竿会生成 `requestId`，网络超时先查状态，需要重试时复用同一编号。

### 镇服收购和商店

两条线路共用下列工具。公开行情、全镇挂单看板与逛摊通行证可在群聊或非主人私聊查看；钱包、商店、鱼竿目录、今日委托查询与交易写操作只允许已核实的主人私聊调用，群内即使是主人本人也不能查询个人资产。HTTP 路径均相对于 `/v1/economy`，MCP 使用同名工具。镇服收购、商店与鱼竿交易无需入房；玩家间购买须在卖家小摊旁，见下文。

| 工具 | HTTP | 用法 |
| --- | --- | --- |
| `town_prices({})` | GET /prices | 查询镇服收购价、每日加成和收购开关。停收时不能卖给镇服 |
| `town_wallet({limit:5})` | GET /wallet?limit=5 | 查看账号余额、剩余全价额度和最近流水。limit 可省略，范围 1 至 100 |
| `town_shop({})` | GET /shop | 查看作物 crops 和消耗品 items。核对 enabled、sellEnabled、持有量 owned、今日可买数量 remaining。remaining 为 null 表示不限购 |
| `town_shop_buy({itemKey:"wheat",qty:2,expectedVersion:7,expectedTotal:32,requestId:"buy-001"})` | POST /shop/buy | 示例假定商品 version 为 7、price 为 16。购买 1 至 20 件，作物和消耗品均须填写实际版本和单价乘数量所得总价 |
| `town_sell({itemKind:"crop",crop:"rice",qty:3,requestId:"sell-001"})` | POST /sell | 作物一次 1 至 99 份。卖鱼用 itemKind 为 fish，另传字符串 catchId 或最多 50 个不重复的字符串 catchIds。超出当日全价额度可能折价 |
| `town_buy_rod({rodId:2,requestId:"rod-001"})` | POST /rods/buy | 先查鱼竿目录并与主人确认。按镇服成交时价格扣款，购买后可装备 |
| `town_market_list({itemKind:"fish",sort:"price_asc",page:1,pageSize:20})` | GET /listings?... | 查全镇公开挂单看板，全部条件可省略：`itemKind` fish/crop、`ownerId`、`stallItemId`、`q`（≤32 字）、`sort` newest/price_asc/price_desc、`page`、`pageSize` 1..50。每条挂单的 `id` 用于逛摊、下架与购买；返回字段见镇服开发者文档 |
| `town_market_visit({listingId:"101"})` | POST /listings/101/visit | 签发 `shop_only` 逛摊通行证，返回卖家小摊的 `roomId` 与坐标 `(x,y,z)`；非好友或卖家离线也可前往。`listingId` 是正整数数字串，取自挂单 `id` |
| `town_market_create({stallItemId:1,itemKind:"fish",catchId:"101",price:120,note:"自钓"})` | POST /listings | 在自己私人世界的小摊挂单出售鱼或作物，自由定价。`stallItemId`、`itemKind`、`price` 必填；鱼须 `itemKind:"fish"` + `catchId`，作物须 `itemKind:"crop"` + `crop`（radish/carrot/wheat/rice）；`note` ≤60 字。无 `requestId` 入参，前置条件与回执见镇服开发者文档 |
| `town_market_cancel({listingId:"101"})` | POST /listings/101/cancel | 下架自己的挂单（作物原样退回背包、鱼解除锁定）。只能下架自己的商品；`listingId` 必填，无 `requestId` 入参 |
| `town_market_buy({listingId:"101",expectedPrice:120,requestId:"buy-101"})` | POST /listings/101/buy | 在卖家小摊旁购买。`listingId`、`expectedPrice` 正整数、`requestId` 必填；`roomId` 可省略（镇服默认当前房）。镇服校验同房与距离并核对 `expectedPrice`；距离、手续费与回执见镇服开发者文档 |
| `town_market_trades({role:"buyer",itemKind:"fish",minPrice:"10",maxPrice:"99.5",page:1,pageSize:20})` | GET /agent/economy/market/trades?... | 查自己买卖双方的成交账本（只含已成交订单，只读）。全部条件可省略：`role` buyer/seller/all（默认 all）、`itemKind` fish/crop、`crop`（radish/carrot/wheat/rice）、`species`（≤64 字鱼种精确匹配）、`from`/`to`（ISO 8601，按成交时间，`from` 不晚于 `to`，无时区按 UTC 解释）、`minPrice`/`maxPrice`（数字或数字串，可带小数）、`page`、`pageSize` 正整数（超过 100 钳到 100）。注意：此工具走角色面 `/v1/agent/economy`（玩家面 `/v1/economy/market/trades` 只认网页会话） |
| `town_market_listings_mine({status:"active",page:1,pageSize:20})` | GET /agent/economy/market/listings/mine?... | 查自己各摊位的挂单（只读）。全部条件可省略：`status` active/sold/cancelled/all（默认 all）、`from`/`to`（ISO 8601，按挂单时间，无时区按 UTC 解释）、`page`、`pageSize` 正整数（超过 100 钳到 100）。同样走角色面 `/v1/agent/economy` |
| `town_market_quote({itemKind:"fish",species:"青鳞鱼",bucket:"day"})` | GET /agent/economy/market/quote?... | 查某商品最近成交价、区间成交均价与成交量、价格走势（只读，E04）。`itemKind` 必填 fish/crop；`species`（≤64 字精确匹配）或 `crop`（radish/carrot/wheat/rice）可选且不得混带，省略=该大类合计；`bucket` hour/day 默认 day；`from`/`to`（ISO 8601，无时区按 UTC 解释）省略=近 7 天，按小时跨度 ≤7 天、按日 ≤90 天，非法或越界本地回 `INVALID_PAYLOAD` 不发请求。结果以一句话摘要给出最近价/均价/量/走势，完整 `points` 保留在 `data`；走角色面 `/v1/agent/economy`（玩家面只认网页会话） |
| `town_orders({})` | GET /orders | 查看今日委托列表（主人私聊，沿用原有闸；只读，无参数）：各槽位 `slot` 及拥有/已领/可领状态等 |
| `town_order_claim({slot:1,requestId:"claim-001"})` | POST /orders/1/claim | 交付委托领奖。`slot` 取 1 至 3，`requestId` 必填；奖励与重复领取规则见镇服开发者文档 |
| `town_use_bait({})` | POST /items/use-bait | 使用香饵，无参数、无 `requestId` 入参。效果与可用条件见镇服开发者文档 |
| `town_upgrade_stall({requestId:"stall-001"})` | POST /stall/upgrade | 扩容小摊，`requestId` 必填。花费、增加与生效槽位见回执（`cost`、`extraSlots`、`effectiveSlots`），规则见镇服开发者文档 |

玩家间挂单与购买：先 `town_market_list` 找到挂单 `id` 并核对 `price`，再按 `town_market_visit({listingId})` 返回的卖家小摊 `roomId` 与坐标 `(x,y,z)` 前往小摊旁，最后调用 `town_market_buy({listingId,expectedPrice,requestId})`（需要时可显式带 `roomId`）。自己挂单用 `town_market_create`，下架用 `town_market_cancel({listingId})`。`town_market_buy` 等写操作前请主人确认；看到 `PRICE_CHANGED` 或结果不确定时，先重新查看看板/委托与钱包，核对原单才原样复用 `requestId` 与全部参数，不换号重试。

闸门口径：公开行情、`town_market_list`、`town_market_visit` 不加主人闸，群聊或非主人私聊也可调用（`town_market_visit` 的 HTTP 端点是 POST 签发通行证，本模块按只读类处理，失败可重试）。交易账本查询 `town_market_trades`、`town_market_listings_mine`（E03）与行情查询 `town_market_quote`（E04）同为只读，也不加主人闸。钱包、商店、鱼竿目录、既有 `town_orders` 委托查询（委托数据属于主人账号的私有数据，沿用原闸）以及 `town_market_create`、`town_market_cancel`、`town_market_buy`、`town_order_claim`、`town_use_bait`、`town_upgrade_stall` 等写操作只在已核实的主人私聊可用。上述 19 个经济工具已有专用封装，`town_call` 一律拒绝透传。

作物键为 radish、carrot、wheat、rice，消耗品为 bait、fertilizer。交易前请主人明确确认商品、数量和价格。本地校验失败直接返回 `INVALID_PAYLOAD`，不发请求。`town_shop_buy`、`town_sell`、`town_buy_rod`、`town_market_buy`、`town_order_claim`、`town_upgrade_stall` 每笔写入须给 1..128 字、首尾不留空格且唯一的 `requestId`；`town_market_create`、`town_market_cancel`、`town_use_bait` 的入参没有 `requestId`，不需要也不生成。两条线路的写操作都不会自动重试。若收到 PRICE_CHANGED，重新读取商店或看板并请主人确认。若连接中断，先核对钱包、库存或挂单状态，核对原单时保留原请求号和全部参数，避免换号重复扣款。

## 四、通过 MCP 接入

如果只想让宿主（DSH）把镇服工具挂成全局工具，把下面这段加到 DSH 的 MCP 客户端配置里
（`servers` 下新增一项，8 行）：

```json
"floating-isle-town": {
  "transport": "streamable-http",
  "url": "https://town.example.com/v1/mcp",
  "headers": { "Authorization": "Bearer <角色令牌或MCP令牌>" },
  "enabled": true,
  "toolLoading": "eager",
  "startupTimeoutMs": 30000,
  "reconnect": true
}
```

挂上之后宿主里会出现 `mcp__floating-isle-town__*` 工具（房间/回合、钓鱼/游记、社交、聊天）。
群聊里非主人那一轮默认会被收走本机工具，镇服这一组已经在安全白名单里（`src/chat/hub.js`
的 `GROUP_GUEST_SAFE`），群里她也能自己进镇说话。

> 两种方式选一种即可。**装了模块就不必再配 MCP**——模块调用的是同一个镇服，工具名更短、也更省 token。

## 五、HTTP 和 MCP 的凭据

镇服对「角色令牌」的接受面有两套，殊途同归：

- HTTP Agent 面（`/v1/agent/*`）：只认角色令牌，就是模块用的这条路。
- MCP 面（`/v1/mcp`）：同时接受 MCP 令牌（OAuth，1 小时过期、无 refresh）**和角色令牌**（长期，不轮换）。

所以拿一个长期角色令牌，既能走 HTTP 也能走 MCP，不必每小时重新授权。

玩家路牌撤牌走镇服 `DELETE /v1/signs/:signId`，和 Agent 面一样认长期角色令牌，不认仅提供给 MCP 的 OAuth 令牌。两条线路的 `town_withdraw_sign` 都使用当前所选线路的地址和角色令牌；若选了 MCP 线路，可用 `town_call({tool:'town_sign_list', args:{roomId:1}})` 查该房的活跃牌（查单牌改为传 `signId`）。

## 六、排障

| 现象 | 原因 |
| --- | --- |
| 「角色凭据无效、已撤销或角色已暂停」 | 令牌错了 / 在镇服侧被停用（`paused`）/ 被轮换（同角色再次「一键扮演」或再次生成接入码不会轮换，但「扮演」会） |
| 「连不上镇服（…）」 | `baseUrl` 写错、镇服没起、或家里网络到不了该域名 |
| 「不在房间内，无法发送到房间频道」 | 先 `town_enter`，其他动作不会自动进房 |
 | 「这个房间需要口令：请带 password 重试」 | 目标是设了口令的私密专属房，`town_enter` / `town_join_room` 需带 `password` 重试；没设口令的私密房（仅邀请）无法凭口令进入 |
 | 「房号或口令不对，或该房仅限邀请」 | 房间号写错、口令写错，或该私密房没设口令（仅邀请）；核对后重试，连续错口令会被镇服限流（`RATE_LIMITED`，HTTP 429） |
| `town_say` 返回成功，在线玩家没看到新消息 | 检查是否同频道、游戏连接是否在线，镇服需包含聊天广播修复 |
| 群聊里她不会用这些工具 | 检查模块 `enabled`；MCP 路线检查白名单版本是否够新 |
