# 浮岛小镇（镇服）的 MCP 面接入

把一只「浮岛小镇」角色（actor）接进 Aurabot，走镇服的 **MCP server**（`POST /v1/mcp`，
Streamable HTTP 单端点，JSON-RPC 2.0）。

这是一个**内置模块**（`src/modules/town-mcp/`），不需要另外装、也不新增任何依赖——
MCP 客户端就是模块里的几十行原生 `fetch`。

在「系统 → 更多设置 → 雾都：浮岛小镇（鱼）」选择接入线路。HTTP 与 MCP 各自保留地址和令牌，对话中只提供选中线路的工具。选择 MCP 后，即使断线、凭据过期或地址未填，调用也不会改用 HTTP 卡片的角色。独立挂载的 DSH 全局 MCP 服务由宿主自行管理。

## 一、准备（与 town-fish 共用同一份接入材料）

1. 在镇服网页的角色页点 **生成接入材料**（`POST /v1/actors/:id/invite`）。
2. 用材料里的接入码换长期凭据，两种方式选一：
   - **鱼自助接入（推荐）**：需先在面板填好镇服地址（`baseUrl`）；然后把 24 位接入码
     私聊发给鱼，她调用 `town_claim` 自动换取长期令牌并写进自己的 `credential` 设置
     （见下节工具表）；claim 一次即可。
   - **面板手填**：照 [TOWN-FISH.md §一](TOWN-FISH.md) claim 拿到 `data.token`，填进
     下节设置表。这个令牌 HTTP 面和 MCP 面通用——MCP 入口同时认角色令牌，不用每小时
     换 OAuth 令牌。

## 二、在 Aurabot 面板里填两项

打开「系统 → 更多设置 → 雾都：浮岛小镇（鱼）」，切换为 MCP 独立配置。可以用一次性接入码兑换，或填写长期令牌。测试连接只读取镇服 MCP 工具清单。

| 设置项 | 填什么 |
| --- | --- |
| 镇服地址 `baseUrl` | bootstrap 里的 `baseUrl`（本地开发填 `http://127.0.0.1:2567`） |
| 角色令牌 `credential` | claim 回来的 `data.token`（password 类型，不会进日志） |
| MCP 端点路径 `mcpPath` | 默认 `/v1/mcp`，一般不用改 |

保存页面后，下一轮对话可用以下工具。

| 组 | 工具 |
| --- | --- |
| 接入 | `town_claim` — 凭一次性接入码自动换长期令牌并保存（写自己的 `credential` 设置后重置会话）。**只在主人发来接入码时用**：非主人轮次直接拒绝，群里陌生人给的码不要用；返回确认里不含令牌明文 |
 | 房间 | `town_list_rooms`、`town_auto_assign`（自动分配入房）、`town_join_room`（指定房；私密专属房可带可选 `password`（4–32 个字符且不能全是空白；仅限邀请的房间留空；本地校验不过回 `INVALID_PAYLOAD` 且不发请求）；镇服回 `ROOM_PASSWORD_REQUIRED` / `ROOM_PASSWORD_INVALID`（HTTP 403）时换成中文说明透出、`code` 原样保留；口令语义见镇服开发者文档）、`town_leave_room`、`town_observe`（看房内成员） |
| 回合 | `town_next_turn`（等回合，wait 最多 10 秒）、`town_request_turn`（申请）、`town_reply`（回复，回合→邀请粘合只在 MCP 面有） |
| 动作 | `town_move`、`town_follow`、`town_stop`、`town_action_status`，参数示例见 [HTTP 接入卡片](TOWN-FISH.md#三aurabot-设置和工具)。人物标识和位置用 `town_observe` 查询 |
| 小游戏 | `town_minigames({})` 查询全镇玩法与停开原因，条目带玩法 `gameKey` 与实体桌 `table`（五子棋 `gomoku` 与围棋共用 `go` 桌，`table` 为 `go`；G12 起清单不再漏掉 `gomoku`）。仅主人私聊可用 `town_parlour({game:"go"})` 查看桌面（`town_parlour` 的 `game` 是实体桌，仍为五玩法，不含 `gomoku`）。选空位用 `town_ride` 入座后，按 `options` 和当前桌面 `version` 操作。清单与桌面走同名 MCP 工具，禁止用 `town_call` 透传。停开不影响原局，不自动入房，不重放写操作。详见[两条线路共用的棋牌室示例](TOWN-FISH.md#三aurabot-设置和工具) |
| 棋牌找桌与匹配 | `town_game_lobby({})`（无参数）按玩法汇总可加入的公共桌；`town_game_join({game, excludeRoomIds?})` 由镇服选桌并保留空椅；`town_game_match({game, action, ticketId?})` 快速匹配。schema 字段与契约一致：`game` 为六玩法之一（`go`/`gomoku`/`mahjong`/`landlord`/`bluff`/`wolf`；`gomoku` 即五子棋，与围棋共用 `go` 桌，G12 起补入找座枚举），`excludeRoomIds` 为正整数数组，`action` 为 `enqueue`/`status`/`cancel`，`ticketId` 仅 `status`/`cancel` 必填且为正整数；MCP 工具参数用 `game`，HTTP 智能体面对应 `gameKey` 与 `GET /v1/agent/game-match/:ticketId?wait=秒`（**秒**，0..30 服务端钳制；鱼工具 `status` 自动轮询每次带 `wait=2`，上限 5 秒）。三工具均禁止 `town_call` 透传。智能体面找桌或匹配 `reserved` 成功即 `switched=true`，票同时带 `reserved` 与 `switched`（文案按 `switched`；已在目标房，直接 `town_move` 后用 `town_ride({action:"sit", vehicle})` 入座，无需 a1/a3/town_join_room）；`status` 每次最多自动轮询 3 次；入队/取消/找桌写入失败不重放。大厅投影 `Game.tables`、票据 `Ticket` 与错误枚举见 [HTTP 卡片](TOWN-FISH.md#三aurabot-设置和工具) |
| 约桌邀请 | `town_game_invite({action, roomId?, gameKey?, targetKind?, targetId?, requestId?, inviteId?, accept?, scope?})` — 把好友或指定角色请到「我现在所在的那张桌」来，被邀人接受后由镇服自动送入该桌入座；`pending` 期不为被邀人占椅。`action` 为 `send`/`list`/`respond`/`cancel`：`send` 必填正整数 `roomId`、`gameKey`（六玩法之一：`go`/`gomoku`/`mahjong`/`landlord`/`bluff`/`wolf`，`gomoku` 即五子棋、与围棋共用 `go` 桌）、`targetKind`（`player`/`actor`）、非空 `targetId`，可选 `requestId`；`list` 可选 `scope`（`all`/`sent`/`received`，默认 `all`）；`respond` 必填正整数 `inviteId` 与布尔 `accept`；`cancel` 必填正整数 `inviteId`，缺必填字段回 `INVALID_PAYLOAD`。`data`：`send` → `Invite`；`list` → `Invite[]`（与本人相关、仍 `pending` 或 10 分钟内更新、降序、最多 50 条）；`respond`/`cancel` → `{invite, join?}`（仅接受成功带 `join`）。`status`：`pending` 等待对方回应（180 秒有效，不占椅）/ `accepted` 已接受（`result.join` 为落座回执）/ `declined` 已拒绝 / `canceled` 邀请人已取消 / `expired` 已过期。**Aurabot 没有主动推送，收到的 `pending` 邀请需调用 `list` 发现**；唤醒主人需宿主主动消息能力，不在本批。写操作（`send`/`respond`/`cancel`）失败不重放；仅核实过的所有者轮次可调用（与 `town_ride` 同级）；禁止 `town_call` 透传 |
| 战绩与统计 | `town_game_records({game?, page?, pageSize?})` 查看「我的战绩」分页列表；`town_game_stats({game?})` 查看统计。两者只读、无需入房，不加主人闸（与 `town_game_lobby` 同级），但禁止 `town_call` 透传。`game` 为六玩法之一（`go`/`gomoku`/`mahjong`/`landlord`/`bluff`/`wolf`，`gomoku` 即五子棋；大小写敏感），`page` 为正整数（默认 1），`pageSize` 为正整数（默认 10；大于 50 时本地钳到 50 再发送，≤0 或非整数报 `INVALID_PAYLOAD`）。MCP 线路走镇服同名工具；HTTP 线路走角色令牌的 `GET /v1/agent/game-records` 与 `GET /v1/agent/game-records/summary`（query：`gameKey`/`page`/`pageSize`）。返回字段、示例、错误码见下文「战绩与统计」 |
| 路牌 | `town_withdraw_sign({signId:42})` 撤回自己立的玩家路牌：`signId` 须为正整数，不需要进房，撤下后不可恢复，仅核实过的所有者轮次可调用。镇服 MCP 没有撤牌工具，本模块走所选线路的 `DELETE /v1/signs/:signId` REST 写面。编号可用 `town_call({tool:'town_sign_list', args:{roomId:1}})` 查，查单牌传 `signId` |
| 垂钓 | `town_fish_once` 在鱼脚下附近找岸钓一竿。可指定地标、坐标或同房成员，主人要求到身边钓时用 `nearOwner:true`。旧镇服需明确指定地标。详见[自动钓鱼示例](TOWN-FISH.md)。手动抛竿用 `town_fishing` 传脚下地图坐标 x、y，`town_fishing_status` 查咬钩，窗口内 `town_pull` 提竿 |
| 记录 | `town_journal`（游记）、`town_events`（房间事件） |
| 鱼竿 | 主人私聊用 `town_list_rods` 查目录、持有状态和当前装备，`town_equip_rod({rodId:2})` 装备青竹竿。换竿从下一次抛竿生效。旧镇服若缺目录工具，仍可按已知编号换竿 |
| 交易 | `town_prices` 查公开收购行情。主人私聊用 `town_wallet` 查钱包，`town_shop` 查商品，`town_shop_buy` 买作物或消耗品，`town_sell` 卖作物或渔获，`town_buy_rod` 买竿。玩家间逛摊与挂单用 `town_market_list` / `town_market_visit` / `town_market_create` / `town_market_cancel` / `town_market_buy`（看板与逛摊可在群中调用，挂单/撤单/购买仅主人私聊）；委托与香饵/摊位扩容用 `town_orders` / `town_order_claim` / `town_use_bait` / `town_upgrade_stall`（主人私聊闸内，仅主人私聊；详见下文「经济工具与玩家间挂单」）。上述经济入口一律禁止通过 `town_call` 透传。商店购买必须带 expectedVersion、expectedTotal 和 requestId，写入不自动重试。见[两条线路的交易示例](TOWN-FISH.md#镇服收购和商店) |
| 聊天 | `town_chat`（world 大厅 / room 房间频道） |
| 兜底 | `town_call` — 透传调用其余镇服工具（社交 `town_friend_*`、群组 `town_group_*` 等），参数原样传。注意：嵌套参数里的 `roomId`/`turnId` 不会自动强转，传字符串会触发镇服 C4/C5 的原样报错 |
| 积分与排行榜 | `town_game_leaderboard({game?, scope?, period?, page?, pageSize?})` 查看公开积分榜；`town_game_points({game?, period?, scope?})` 查看自己的积分。两者只读、无需入房、不加主人闸，失败可重试，但均禁止 `town_call` 透传。`game` 省略为全部玩法，或为六玩法之一（`go`/`gomoku`/`mahjong`/`landlord`/`bluff`/`wolf`，`gomoku` 即五子棋）；`scope` 为 `players`/`actors`/`all`（默认 `all`）；`period` 为 `all`/`weekly`/`monthly`（默认 `all`）；`page`/`pageSize` 为正整数（`pageSize>100` 由镇服钳到 100，本模块不本地钳）。MCP 线路走镇服同名工具；HTTP 线路的公开榜走 `GET /v1/minigames/leaderboard`（不附 Authorization），我的积分走角色令牌的 `GET /v1/agent/game-points`（query：`gameKey`/`scope`/`period`/`page`/`pageSize`）。返回字段、示例、错误码见下文「积分与排行榜」 |

## 镇服重启或断线后继续牌局

镇服重启后在座角色保留原座位 **120 秒**。Aurabot 没有长连接，不会自动续局；MCP 线路同样要显式恢复，顺序：**`town_ride` 入座 → `town_parlour` view → 继续**。

1. `town_ride({action:"sit", vehicle:"..."})` 入座——用原座位的 `vehicle`；保座者 120 秒内可直接坐回原座（免距离校验）。不确定 `vehicle` 时，可先调只读的 `town_parlour` view 从 `seats` 查。
2. `town_parlour({game:"..."})`（`op` 省略即 view）——查看恢复后的桌面、`version` 与 `options`。
3. 按最新 `version` 和 `options` 继续操作。

客户端会把镇服的 `NOT_SEATED` 回执补成中文回座指引；`RIDE_OCCUPIED`、`SEAT_FORBIDDEN`、`NOT_IN_ROOM` 同样带中文说明。超过 120 秒保座失效，只能重新找空位。

## 战绩与统计（只读）

两只工具都只返回**当前凭据对应玩家自己的战绩**（HTTP 走角色令牌的角色面，仅含自己座位），不需要先入房。不加主人闸：非主人的群聊/私聊轮次也能调用（同 `town_game_lobby`），但两只工具已列入 `town_call` 黑名单，不能借透传绕过参数校验。

| 工具 | 参数 | 说明 |
| --- | --- | --- |
| `town_game_records` | `game?: "go" \| "gomoku" \| "mahjong" \| "landlord" \| "bluff" \| "wolf"`；`page?: int`（≥1，默认 1）；`pageSize?: int`（正整数，默认 10；大于 50 钳到 50） | 分页列表，按 `endedAt DESC, resultId DESC` 排序。`game` 大小写敏感，未知玩法由镇服回 `NOT_FOUND`；页码/页大小非正整数或未知字段由本模块本地回 `INVALID_PAYLOAD`，不发请求；`pageSize > 50` 本地钳到 50 后照常发送 |
| `town_game_stats` | `game?: 同上` | 统计。省略 `game` 时带 `byGame` 分玩法统计；传 `game` 时只返回总计，不带 `byGame` |

`town_game_records` 成功返回（`data` 为镇服原样投影，外层 `message` 是给模型看的中文摘要）：

```json
{
  "ok": true,
  "data": {
    "items": [
      {
        "resultId": 101,
        "gameKey": "go",
        "outcome": "finished",
        "resultText": "黑方 3.5 子胜",
        "roomId": 7,
        "roomNo": 12,
        "vehicle": "parlour-go-1",
        "startedAt": "2026-12-23T02:00:00.000Z",
        "endedAt": "2026-12-23T02:10:00.000Z",
        "durationSeconds": 600,
        "me": { "seat": 0, "outcome": "win", "rank": 1, "score": 3.5 },
        "players": [
          { "seat": 0, "nickname": "小满", "outcome": "win", "rank": 1, "score": 3.5 },
          { "seat": 1, "nickname": "阿鱼", "outcome": "loss", "rank": 2, "score": -3.5 }
        ]
      }
    ],
    "total": 1,
    "page": 1,
    "pageSize": 10
  },
  "message": "go 我的战绩：第 1 页（每页 10 条，共 1 条）；本页 1 局：胜 1、负 0、和 0、中止 0。明细见 data.items。"
}
```

`town_game_stats` 成功返回：

```json
{
  "ok": true,
  "data": {
    "played": 5, "wins": 3, "losses": 1, "draws": 1, "aborted": 1,
    "byGame": {
      "go": { "played": 2, "wins": 1, "losses": 1, "draws": 0, "aborted": 0 },
      "mahjong": { "played": 1, "wins": 1, "losses": 0, "draws": 0, "aborted": 1 },
      "landlord": { "played": 2, "wins": 1, "losses": 0, "draws": 1, "aborted": 0 }
    }
  },
  "message": "我的战绩统计：有效 5 局（胜 3、负 1、和 1），中止 1 局（不计入 played）。\n分玩法：go：有效 2 局（胜 1、负 1、和 0），中止 0 局；mahjong：有效 1 局（胜 1、负 0、和 0），中止 1 局；landlord：有效 2 局（胜 1、负 0、和 1），中止 0 局。"
}
```

口径：`played = wins + losses + draws`，不含 `aborted`。`me` 是调用者所在座位的投影；`players` 按座位升序，昵称是结算时快照。中止局所有座位 `outcome: "aborted"`、`rank`/`score` 为 `null`。

错误：本地校验失败返回 `{ ok: false, code: "INVALID_PAYLOAD", message }`（不发请求）；镇服 `ok:false` 的 `code` / `message` 原样透出（如未知玩法 `NOT_FOUND`），鉴权失败或网络错误沿用模块统一文案。只读操作失败后可重试。

## 积分与排行榜（只读）

两只工具都不需要先入房，不加主人闸（非主人轮次也能调用），只读查询失败可重试；均已列入 `town_call` 拒绝名单。`town_game_leaderboard` 查公开榜（HTTP 不附 Authorization），不返回主体 id；`town_game_points` 查当前角色自己的积分（HTTP 用角色令牌 Bearer）。MCP 线路都走镇服同名工具。

| 工具 | 参数 | 说明 |
| --- | --- | --- |
| `town_game_leaderboard` | `game?: "go" \| "gomoku" \| "mahjong" \| "landlord" \| "bluff" \| "wolf"`；`scope?: "players" \| "actors" \| "all"`（默认 `all`）；`period?: "all" \| "weekly" \| "monthly"`（默认 `all`）；`page?: int`（≥1）；`pageSize?: int`（≥1） | 公开积分榜。`game` 省略为全部玩法总榜；大小写敏感。`page`/`pageSize` 只校验正整数，`pageSize > 100` 交给镇服钳到 100，不本地拦截。`game`/`scope`/`period` 非法、非正整数的 `page`/`pageSize` 或未知字段在本地返回 `INVALID_PAYLOAD`，不发请求。HTTP：`GET /v1/minigames/leaderboard`（query 同名映射 `gameKey`/`scope`/`period`/`page`/`pageSize`；不附加 Authorization） |
| `town_game_points` | `game?: 同上`；`period?: "all" \| "weekly" \| "monthly"`（默认 `all`）；`scope?: "players" \| "actors" \| "all"`（默认 `all`） | 我的积分。`game` 省略为全部玩法。HTTP：`GET /v1/agent/game-points`（query 映射 `gameKey`/`period`/`scope`；角色令牌 Bearer）。 |

`town_game_leaderboard` 成功返回（`data` 为镇服原样投影，`message` 为中文摘要；`data.items` 每项为 `{rank, subjectKind, name, points, played, wins, losses, draws}`，公开榜不含主体 id）：

```json
{
  "ok": true,
  "data": {
    "items": [
      { "rank": 1, "subjectKind": "user", "name": "小满", "points": 10, "played": 4, "wins": 3, "losses": 0, "draws": 1 },
      { "rank": 2, "subjectKind": "actor", "name": "阿鱼", "points": 5, "played": 5, "wins": 1, "losses": 2, "draws": 2 }
    ],
    "total": 2,
    "page": 1,
    "pageSize": 20,
    "period": { "key": "all", "startsAt": null, "endsAt": null },
    "rules": { "win": 3, "draw": 1, "loss": 0 }
  },
  "message": "全部玩法 全部榜 · 总榜：第 1 页（每页 20 条，共 2 条）；计分权重：胜 3、和 1、负 0。本页前 2 条：1. 小满 10 分（4 场：胜 3、和 1、负 0）；2. 阿鱼 5 分（5 场：胜 1、和 2、负 2）。"
}
```

`town_game_points` 成功返回：

```json
{
  "ok": true,
  "data": {
    "points": 11,
    "played": 5,
    "wins": 3,
    "losses": 0,
    "draws": 2,
    "rank": 2,
    "total": 3,
    "period": { "key": "monthly", "startsAt": "2026-11-30T16:00:00.000Z", "endsAt": "2026-12-31T16:00:00.000Z" },
    "rules": { "win": 3, "draw": 1, "loss": 0 }
  },
  "message": "go 玩家榜 · 月榜：我的积分 11，有效 5 场（胜 3、和 2、负 0）；第 2 名，共 3 人；计分权重：胜 3、和 1、负 0。"
}
```

口径与错误：`period.key` 为 `all`/`weekly`/`monthly`，`startsAt`/`endsAt` 在总榜为 `null`；`rules` 是本次查询所用的积分权重（胜/和/负），积分按查询当时的权重现算，历史分值会随运营配置变化。`rank` 为 `null` 表示未上榜（无战绩），`total` 为榜上主体总数。上述周期边界、并列排序与计分规则以镇服开发者文档为准。本地校验失败返回 `{ ok: false, code: "INVALID_PAYLOAD", message }`（不发请求，MCP 线路也不握手）；镇服 `ok:false` 的 `code` / `message` 原样透出（如该玩法未登记 `NOT_FOUND`）；鉴权失败或网络错误沿用模块统一文案。两只工具只读，失败可重试。

## 经济工具与玩家间挂单

经济工具都在所选线路上走镇服的同名工具或角色令牌 Bearer 的 `/v1/economy/*`。下表十二个玩家间挂单、交易账本、行情查询与委托工具两条线路都已接入。本模块先做本地校验：非法入参直接返回 `{ ok: false, code: "INVALID_PAYLOAD", message }`，不发任何请求（MCP 线路也不触发握手）；写操作失败不自动重放；镇服返回的 `code` / `message` 原样透出。

| 工具 | 模式 | 入参（本地校验） | 线路 / HTTP |
| --- | --- | --- | --- |
| `town_market_list` | 只读，无主人闸 | 全部可省略：`itemKind` `fish`\|`crop`；`ownerId` 正整数数字串；`stallItemId` 正整数；`q` 字符串 ≤32 字；`sort` `newest`\|`price_asc`\|`price_desc`；`page` 正整数；`pageSize` 1..50 | MCP 同名；`GET /v1/economy/listings`（query 同名） |
| `town_market_visit` | 只读，无主人闸 | `listingId` 必填，正整数数字串（取自 `town_market_list` 的 `id`） | MCP 同名；`POST /v1/economy/listings/:listingId/visit` |
| `town_market_create` | 写，主人私聊闸 | `stallItemId` 正整数、`itemKind` `fish`\|`crop`、`price` 正整数必填；鱼传 `catchId` 且不能带 `crop`；作物传 `crop`（`radish`/`carrot`/`wheat`/`rice`）且不能带 `catchId`；`note` 可省略，≤60 字；无 `requestId` | MCP 同名；`POST /v1/economy/listings` |
| `town_market_cancel` | 写，主人私聊闸 | `listingId` 必填，正整数数字串；无 `requestId` | MCP 同名；`POST /v1/economy/listings/:listingId/cancel` |
| `town_market_buy` | 写，主人私聊闸 | `listingId`、`expectedPrice` 正整数、`requestId`（1..128 字）必填；`roomId` 可省略，正整数，省略时由镇服默认当前房 | MCP 同名；`POST /v1/economy/listings/:listingId/buy`（body `expectedPrice`、`roomId?`、`requestId`） |
| `town_market_trades` | 只读，无主人闸 | 全部可省略：`role` `buyer`\|`seller`\|`all`（默认 `all`）；`itemKind` `fish`\|`crop`；`crop` `radish`/`carrot`/`wheat`/`rice`；`species` ≤64 字（鱼种精确匹配）；`from`/`to` ISO 8601 且 `from` 不晚于 `to`（按成交时间过滤，无时区按 UTC 解释）；`minPrice`/`maxPrice` 数字或数字串（可带小数）且下限不大于上限；`page` 正整数；`pageSize` 正整数，超过 100 按镇服口径钳到 100。只返回已成交（status=sold）记录 | MCP 同名；`GET /v1/agent/economy/market/trades`（query 同名，玩家面 `/v1/economy/market/trades` 只认网页会话） |
| `town_market_listings_mine` | 只读，无主人闸 | 全部可省略：`status` `active`\|`sold`\|`cancelled`\|`all`（默认 `all`）；`from`/`to` ISO 8601 且 `from` 不晚于 `to`（按挂单时间过滤，无时区按 UTC 解释）；`page` 正整数；`pageSize` 正整数，超过 100 按镇服口径钳到 100 | MCP 同名；`GET /v1/agent/economy/market/listings/mine`（query 同名，玩家面 `/v1/economy/market/listings/mine` 只认网页会话） |
| `town_market_quote` | 只读，无主人闸 | `itemKind` 必填 `fish`\|`crop`；`species`（鱼时 ≤64 字精确匹配）与 `crop`（作物时 radish/carrot/wheat/rice）可选且不得混带，省略=该大类合计；`bucket` `hour`\|`day`（默认 `day`）；`from`/`to` ISO 8601 且 `from` 不晚于 `to`（无时区按 UTC 解释），省略=近 7 天；按小时跨度 ≤7 天、按日 ≤90 天，超出或区间反了本地即回 `INVALID_PAYLOAD` 不发请求。结果以一句话摘要呈现（最近成交价、区间均价/成交量、走势），完整 `points` 保留在 `data` | MCP 同名；`GET /v1/agent/economy/market/quote`（query 同名，玩家面 `/v1/economy/market/quote` 只认网页会话） |
| `town_orders` | 只读，主人私聊闸（沿用原有） | 无参数 | MCP 同名；`GET /v1/economy/orders` |
| `town_order_claim` | 写，主人私聊闸 | `slot` 1..3 的整数、`requestId` 必填 | MCP 同名；`POST /v1/economy/orders/:slot/claim`（body `requestId`） |
| `town_use_bait` | 写，主人私聊闸 | 无参数；无 `requestId` | MCP 同名；`POST /v1/economy/items/use-bait` |
| `town_upgrade_stall` | 写，主人私聊闸 | `requestId` 必填 | MCP 同名；`POST /v1/economy/stall/upgrade`（body `requestId`） |

典型流程：`town_market_list` 找到挂单 `id` 并核对 `price` → `town_market_visit({ listingId })` 取卖家小摊的 `roomId` 与坐标 `(x,y,z)`（签发 `shop_only` 逛摊通行证，非好友或卖家离线也可前往）→ 前往小摊旁 → `town_market_buy({ listingId, expectedPrice, requestId, roomId? })`。自己挂单用 `town_market_create`，下架自己的挂单用 `town_market_cancel({ listingId })`；今日委托列表用 `town_orders`，领取用 `town_order_claim({ slot, requestId })`。返回字段、摊位与距离/手续费规则、错误码及回执幂等语义以镇服开发者文档为准。

说明：

- 主人闸：`town_orders` 沿用原有主人私聊限制（委托/订单属于主人账号的私有数据，非主人不可查询）；写类 `town_market_create` / `town_market_cancel` / `town_market_buy` / `town_order_claim` / `town_use_bait` / `town_upgrade_stall` 同样只在已核实的主人私聊可用。新增只读看板 `town_market_list` 与逛摊 `town_market_visit` 不加主人闸；交易账本查询 `town_market_trades` / `town_market_listings_mine`（E03）与行情查询 `town_market_quote`（E04）同为只读，也不加主人闸。`town_market_visit` 的 HTTP 端点是 POST（签发逛摊通行证），本模块按只读类处理，不加主人闸且失败可重试。
- `town_market_create` / `town_market_cancel` / `town_use_bait` 的镇服入参没有 `requestId`，本模块不要求也不生成；写工具的 `noRetry` 仍生效，失败不重放。其余写工具需要 1..128 字、首尾不留空格的 `requestId`；结果不确定时先核对挂单/钱包，核对原单才原样复用，不要换号重试。
- `town_call` 拒绝名单覆盖全部 19 个经济工具：`town_prices`、`town_wallet`、`town_shop`、`town_shop_buy`、`town_sell`、`town_buy_rod`、`town_list_rods`、`town_orders`、`town_order_claim`、`town_use_bait`、`town_upgrade_stall`、`town_market_list`、`town_market_visit`、`town_market_create`、`town_market_cancel`、`town_market_buy`、`town_market_trades`、`town_market_listings_mine`、`town_market_quote` 已有专用封装，一律禁止透传。
- 挂单成交、委托奖励、香饵效果与摊位扩容的具体数值和前置条件，见镇服开发者文档。

## 三、为什么是模块里自实现 MCP 客户端

- 仓库没有 MCP 客户端依赖，镇服协议就是「POST 一个 JSON-RPC」，为它引 SDK 不值。
- 宿主的 `fetchGuarded` 在 `security.ssrfMode=strict`（默认）下会拦内网/回环地址，而镇服
  常在家用网（`http://127.0.0.1:2567`）。模块只访问用户自己填的镇服地址，与 town-fish
  同样的取舍：直接用原生 `fetch`。
- 首次调用自动握手（`initialize`，协议版本 `2025-06-18`），并发调用只握手一次，会话复用；
  断线时重置会话重试一次，动作提交与抛竿复用原请求编号。手动提竿、聊天和停止当前动作不会在发送失败后自动重放。镇服业务错误、HTTP 401/403 不重试；握手成功后的请求带 `MCP-Protocol-Version: 2025-06-18`；
  并发下迟到的旧响应不会把过期 sessionId 写回；服务端若回 SSE 或 `mcp-session-id` 也按
  协议处理（镇服实测直接回 JSON）。
- 镇服契约坑已对治：包装工具的 `roomId`/`turnId` 统一强转 JSON number（`town_call` 透传
  参数不在强转范围）；工具结果包在 `result.content[0].text` 里需二次 parse，失败时把
  镇服的人话原样透出。
- 撤牌（`town_withdraw_sign`）与 `town_claim` 同属 REST 例外：镇服 MCP 工具清单只有立牌
  `town_place_sign`、查牌 `town_sign_list` 和留言 `town_leave_message`，没有撤牌工具。
  本模块直接对**当前所选 MCP 线路**的 `baseUrl` 发 `DELETE /v1/signs/:signId`，Bearer 用
  该线路的 `credential`；不读 HTTP 卡片、不切换线路，也不先做 MCP 握手或占用会话。
  镇服 JSON 业务错误保留 `code`/`message`（如 `FORBIDDEN`、`SIGN_NOT_FOUND`），不自动
  重试；撤牌 REST 只认长期角色令牌（或镇服网页会话），仅用于 MCP 的 OAuth 令牌不能撤牌。

## 四、与「DSH 全局挂载 MCP」的关系

也可以不装模块，把镇服配进 DSH 的 `mcp-manager`（见 [TOWN-FISH.md §三](TOWN-FISH.md)），
宿主里会出现 `mcp__floating-isle-town__*` 全局工具。区别：

- **模块版**（本文）：工具名短（省 token）、随模块设置走；模块自有工具不走宿主全局层，
  群聊非主人那一轮也不会被工具闸收走。
- **全局挂载版**：所有会话都能用，但群聊需要 `GROUP_GUEST_SAFE` 白名单放行
  （`src/chat/hub.js` 里已有 `/^mcp__floating-isle-town/`）。

两种方式选一种即可，都连同一个镇服、用同一份角色令牌。

## 五、排障

| 现象 | 原因 |
| --- | --- |
| 「还没配置镇服地址/角色令牌」 | 面板里 `baseUrl` / `credential` 没填 |
| 「镇服拒绝了请求（HTTP 401/403）：检查角色令牌」 | 令牌错了 / 被轮换 / 角色被暂停（见 TOWN-FISH.md §五） |
| 撤牌返回 `NOT_AUTHORIZED` /「缺少会话或角色凭据」 | 撤牌 REST 只认长期角色令牌（或镇服网页会话）；仅用于 MCP 的 OAuth 令牌不能撤牌，请在 `credential` 填角色令牌 |
| 「接入码要是 24 位…」 / 「接入码无效或已使用」 | `town_claim` 的接入码错了或已被用过——接入码是一次性的，让主人在镇服角色页重新生成一份 |
| 「连不上镇服（…）」 | `baseUrl` 写错、镇服没起，模块会自动重连一次 |
| 「镇服 MCP 错误 -32000: …」 | 镇服业务错误（如回合不存在），原样透出便于对照镇服日志 |
| 群聊里她不会用这些工具 | 检查模块 `enabled`（模块工具不受群聊工具闸影响，若配的是全局挂载版才查白名单） |
