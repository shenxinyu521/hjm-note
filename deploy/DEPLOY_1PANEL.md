# HJM·Cloud 1.3.0 · 1Panel 双机部署和恢复

## 五分钟上线清单

前提是两机现有 WireGuard 互通、域名和证书已就绪、落地机能拉取基础镜像和 pnpm 依赖。首次下载和构建耗时取决于网络。下面的地址都是示例，使用你已有的隧道地址，无需改动 WireGuard 配置。

| 位置 | 示例 | 作用 |
| --- | --- | --- |
| DMIT 线路机 | `10.66.66.1` | 现有 1Panel OpenResty 负责 HTTPS 和 `note.sunwell.best` |
| 落地机 | `10.66.66.2:18780` | 单个非 root 容器，保存 SQLite、附件和本地热备 |
| 桌面端 | `https://note.sunwell.best` | 服务器地址填域名根路径，客户端自行加 `/api/v1` |
| 管理台 | `https://note.sunwell.best/admin` | 需要 Track 2 的 `server/admin-ui` 源码参与构建 |

**上线顺序很重要。** 服务按 `ADMIN_EMAILS` 自动授予管理员，当前协议没有邮箱验证。先在回环地址创建并确认所有白名单账号，随后才接入公网。已有数据库要先核实邮箱对应的账户确实属于管理员。后续新增管理员应先核实账号所有者，再加入白名单。

### 1. 落地机准备目录

用 1Panel 文件管理上传完整发行源码到 `/opt/hjm-note`（或直接 `git clone https://github.com/shenxinyu521/hjm-note.git /opt/hjm-note`），保留根目录的 `package.json`、`pnpm-lock.yaml`、`tsconfig*.json`、`src/shared/contracts/`、`server/` 和 `deploy/`。用 1Panel 终端进入 **deploy 目录** 执行后续命令，构建上下文是其上一级，单独复制编排文件会找不到源码。建议使用独立站点和专用数据目录。

```bash
cd /opt/hjm-note/deploy
docker version
docker compose version
docker buildx version
ip -br address
ip route get 10.66.66.1
ss -lnt | grep ':18780 ' || true
umask 077
test -f .env || cp .env.example .env
chmod 600 .env
install -d -m 700 -o 1000 -g 1000 /opt/hjm-cloud-data
```

用 1Panel 文件编辑器修改 `.env`。将 `DATA_DIR` 设为 `/opt/hjm-cloud-data`，`ADMIN_EMAILS` 设为自己控制的邮箱，`WG_BIND_IP=127.0.0.1`，`PORT=18780`，`DEFAULT_REGISTRATION_MODE=open`。用 `openssl rand -hex 48` 生成专用 `JWT_SECRET` 并离线保管。生产启动会拒绝不足 32 个字符的密钥。不要把 `.env` 或含完整环境变量的编排输出发到工单。

使用支持 `--wait` 的 Compose 和 Buildx，建议使用 Docker Engine 28 或更高版本。Docker 旧版本存在同网段访问回环发布端口的风险，初始化期间请同时隔离不可信网络。[Docker 端口发布说明](https://docs.docker.com/engine/network/port-publishing/)

### 2. 只在回环上启动

```bash
cd /opt/hjm-note/deploy
docker compose config --quiet
docker compose up -d --build --wait --wait-timeout 90
docker compose ps
docker compose port hjm-cloud 18780
curl -fsS http://127.0.0.1:18780/api/v1/health
```

等待容器进入 `healthy` 后检查。如果等待超时，先执行 `docker compose logs --tail=100 hjm-cloud`。确认端口只有 `127.0.0.1:18780`，健康检查返回 `ok=true`、`version=1.3.0` 和当前注册模式。容器内固定监听 `0.0.0.0:18780`，宿主机只发布 `${WG_BIND_IP:-127.0.0.1}:${PORT:-18780}`。**不要把宿主机绑定地址改成通配地址或公网地址，不要选择 80/443，不需要 host 网络。** 若环境中已经设置了 `PORT` 或 `DATA_DIR` 等变量，请先清除冲突，再核对实际映射。

### 3. 私下注册首批管理员

在落地机交互式终端运行下方命令，每个白名单账号执行一次。使用 Python 3 标准库，密码隐藏输入，令牌不打印，结束时退出引导设备。使用其他高端口时同步修改地址。

```bash
python3 -c '
import getpass, json, urllib.request
base = "http://127.0.0.1:18780/api/v1"
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
def post(path, data, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(base + path, json.dumps(data).encode(), headers)
    with opener.open(req, timeout=15) as reply:
        return json.load(reply)
account = input("白名单邮箱 ").strip()
password = getpass.getpass("管理员密码（至少 8 位） ")
if password != getpass.getpass("再次输入密码 "):
    raise SystemExit("密码不一致")
session = post("/auth/register", dict(email=account, password=password, deviceName="1Panel 初始化", platform="web"))
post("/auth/logout", {}, session["accessToken"])
print(session["user"]["email"], session["user"]["role"])
'
```

每个账号都应显示 `admin`。若返回 409，先确认已有账号的所有者。若角色异常，先排查 `ADMIN_EMAILS` 并用 `docker compose up -d --force-recreate --wait --wait-timeout 90` 重新载入，再开放入口。通过面板移除管理员时也需从白名单删除并重建容器，否则下次启动或登录会再次提权。

### 4. 接入已有 WireGuard

将落地机 `.env` 改为 `WG_BIND_IP=10.66.66.2`。用原有网络访问控制仅允许 DMIT 的隧道地址访问该端口。核实 Docker 转发规则和上游防火墙，禁止其他来源直连，服务端按可信入口覆盖后的转发头限流。保持原有 WireGuard 监听端口、路由和密钥不变。

```bash
# 落地机
docker compose up -d --force-recreate --wait --wait-timeout 90
docker compose port hjm-cloud 18780
curl -fsS http://10.66.66.2:18780/api/v1/health

# DMIT 的 1Panel 终端
ip route get 10.66.66.2
curl -fsS --connect-timeout 5 http://10.66.66.2:18780/api/v1/health
```

期望只显示 `10.66.66.2:18780`。如果 DMIT 宿主机能访问而站点随后报 502，再从 OpenResty 容器的终端检查该地址的可达性。落地机重启后需先有对应的 WireGuard 地址，再启动编排。

### 5. DMIT 绑定站点并验收

1. 域名 A 记录指向 DMIT，有 AAAA 时也应指向正确的 DMIT 入口。在 1Panel 的网站管理里为 `note.sunwell.best` 使用独立站点，启用 HTTPS。备份现有站点配置，保留已有的证书、续期验证和 HTTP 跳转。
2. 打开该站点的 HTTPS `server { }` 配置，粘贴 [OpenResty 片段](./dmit-1panel-openresty.conf)，将 `$hjm_cloud` 换成实际落地机隧道地址。替换重复的 `location /`、同名 location 和重复的 `client_max_body_size`。检查已有的静态缓存规则未拦截管理台资源。无需新增 `listen`。
3. 在 1Panel 检查语法，通过后重载 OpenResty。片段用 `$remote_addr` 覆盖客户端传来的代理头。若前面有 CDN，先只信任 CDN 的真实来源地址并正确恢复客户端 IP。单独在 location 增加 `proxy_set_header` 时需要保留其余必需头。[Nginx 代理模块说明](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_set_header)
4. 从外网验证健康检查和鉴权。第二条应为 `401`，落地机公网 IP 的 `18780` 应不可直连。用管理员账号登录管理台，检查总览和设备。桌面端填 `https://note.sunwell.best`，用两个设备同步一篇含图片的笔记，确认第二台能拉取。

```bash
curl -fsS https://note.sunwell.best/api/v1/health
curl -sS -o /dev/null -w '%{http_code}\n' https://note.sunwell.best/api/v1/admin/overview
```

管理台源码（`server/admin-ui`）已完整集成进同一镜像，构建后访问 `https://note.sunwell.best/admin` 即可使用。`ADMIN_PATH` 支持自定义多段路径，修改它后重建容器即可生效。

## 运行策略和 API 约定

- `DEFAULT_*` 和 `AI_*` 只初始化新数据库。后续由管理台或带管理员 Bearer Token 的 `PATCH /api/v1/admin/config` 修改，立即生效且重启保留。`open` 开放注册，`invite_only` 需要未过期、未耗尽的邀请码，`closed` 只允许已有用户登录。默认配额只影响新用户，已有账号单独调整。
- 默认单文件 25 MiB，账号 500 MiB。提高单文件上限时同步调整反代 `client_max_body_size 30m`。跨账号重复文件只存一份，各账号分别扣配额。上传以二进制 PUT，文件名可放在百分号编码的 `X-Filename`，附件 MIME 使用 `Content-Type`。
- `/auth/me` 返回 `{user, device}`。设备、邀请码和审计列表返回数组，`/admin/users` 返回 `{items, total}`。Access Token 15 分钟有效，刷新成功应原子保存新的两枚令牌。同一设备避免并发刷新。推送返回服务端游标，拉取时从上次成功落盘的 Pull 游标继续，逐页处理 `hasMore`，避免跳过别的设备先前提交的更改。
- AI 默认关闭。开启前确认用户理解所选内容会发送至指定上游。填 HTTPS API 根地址、模型与密钥，按 UTC+8 自然日计次。省略密钥即保留，显式空字符串清除。改变上游地址需要重新输入密钥。上游连接失败或首段前解析失败会退回预占次数。密钥加密保存在数据库中，`JWT_SECRET` 变更后需重新填写。更换签名密钥不能替代吊销设备。
- 运行单个实例，使用本地文件系统，数据库和附件应放在同一持久化目录。禁止多容器同时管理同一批附件。按需在 1Panel 的容器页面查看状态及日志，或运行 `docker compose logs --tail=100 hjm-cloud`。

## 在线备份、GC 与恢复

### 备份和异机保存

在管理台「运维与审计」执行在线备份，或带管理员令牌请求 `POST /api/v1/admin/ops/backup`。记录返回的 `filename`、`sizeBytes` 和 `createdAt`。服务用独立线程执行 [SQLite VACUUM INTO](https://www.sqlite.org/lang_vacuum.html#vacuuminto)，仅在成功后发布最终的 `.db`。避免复制运行中的裸 `cloud.db`，它可能依赖 WAL。不要使用 `.partial` 文件。

**在线快照只包含数据库。** 备份前检查剩余磁盘。快照完成后一起归档 `blobs/`，复制完成前禁止 GC，避免缺失快照所引用的附件。下面在落地机终端执行，替换实际文件名，使用支持 STRICT 表的 SQLite 3.37+ 工具。

```bash
set -eu
umask 077
data=/opt/hjm-cloud-data
file='请替换为实际返回的备份文件名.db'
snapshot="$data/backups/$file"
test -s "$snapshot"
test "$(sqlite3 -readonly "$snapshot" 'PRAGMA integrity_check;')" = ok
archive="/opt/hjm-cloud-$(date +%Y%m%d-%H%M%S).tar.gz"
tar -C "$data" -czf "$archive" "backups/$file" blobs
sha256sum "$archive" > "$archive.sha256"
```

将归档和校验文件加密后异机保存，`.env` 与 `JWT_SECRET` 分开安全保管。按保留策略轮换旧快照，定期做隔离恢复演练。备份含用户内容和认证数据，限制读取权限。

### 手动清理孤儿

先完成备份和异机归档，在客户端都完成 Push 后暂停同步，选择管理台「清理孤儿附件」或 `POST /api/v1/admin/ops/gc`。系统从每个账号所有未删除实体的载荷查找 SHA-256 引用，去掉无引用的归属，最后一份归属消失才删除物理文件。**只上传尚未 Push 的附件、仅在已删除记录中的附件也会被回收。** 确认同步载荷中保留真实哈希，例如 `hjm-asset://<sha256>` 或附件元数据。记录返回的 `removedBlobs` 和 `reclaimedBytes`。

### 恢复和回退

先在隔离环境核对归档来源和校验文件，暂停公网访问及客户端同步。以下命令以原数据路径和同版本镜像为例，用拥有目录管理权限的终端执行。保留旧目录及其中的 WAL、SHM 作回退，避免新旧文件混用。

```bash
set -eu
cd /opt/hjm-note/deploy
data=/opt/hjm-cloud-data
archive='/opt/实际归档文件.tar.gz'
file='实际备份文件名.db'
sha256sum -c "$archive.sha256"
stage=$(mktemp -d /opt/hjm-restore.XXXXXX)
tar -xzf "$archive" -C "$stage"
test "$(sqlite3 -readonly "$stage/backups/$file" 'PRAGMA integrity_check;')" = ok
test -d "$stage/blobs"
install -m 600 "$stage/backups/$file" "$stage/cloud.db"
chown -R 1000:1000 "$stage"
old="$data.before-$(date +%Y%m%d-%H%M%S)"
test ! -e "$old"
docker compose stop hjm-cloud
mv "$data" "$old"
mv "$stage" "$data"
docker compose up -d --force-recreate --wait --wait-timeout 90
docker compose ps
curl --retry 5 --retry-connrefused -fsS http://10.66.66.2:18780/api/v1/health
```

用相同的 `JWT_SECRET` 检查登录、配额、设备、附件下载和 AI 设置。恢复会回到快照时的账号、设备与配额状态，重新核查历史封禁及吊销，再放开入口。需回退时停止该服务，把本次恢复目录另行留存，原先的 `$old` 整体移回 `$data`，再用原镜像启动。无需删除卷或重装 1Panel。

## 快速排查

| 现象 | 优先检查 |
| --- | --- |
| 启动退出、只读或权限错误 | `JWT_SECRET` 长度、目录是否挂到 `/app/data`、宿主目录 UID/GID 1000、磁盘空间 |
| 地址不可用、502 | `ip -br address`、隧道握手、落地机发布端口、DMIT 与 OpenResty 容器的可达性 |
| 401 / 403 / 429 | 令牌是否过期或已轮换、设备是否吊销、白名单与角色、注册模式、代理是否正确覆盖来源 IP |
| 413 | 对照反代 30 MiB、单文件上限和用户剩余配额。同步批量请求过大时拆分 |
| AI 返回 503 或等待很久才一起输出 | 检查热配置开关与密钥，确认 AI 路径关闭缓存和缓冲、读取超时 180 秒，排查外层 CDN |
| 备份慢或返回 409 | 等待现有任务结束，核对空间和 `backups/` 写权限，勿将半成品用于恢复 |
