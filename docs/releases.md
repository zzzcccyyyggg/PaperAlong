# 发布与升级

同一个服务镜像支持独立使用和[外部平台登录](platform.md)。站点名称、登录入口、模型和密钥留在部署环境里。开源仓库的工作流只负责验证、打包和发布。托管方可以订阅新版本，在自己的仓库中更新镜像摘要，独立做联调、上线和回滚。

## 从源码构建

在仓库根目录执行以下命令。镜像会用锁文件安装构建依赖并生成前端。测试脚本还需本机 Node.js 24.15 或更高的 24.x 版本。

~~~bash
docker build --tag paperalong:local .
bash scripts/test-image.sh paperalong:local
docker run --rm --read-only -p 127.0.0.1:4173:4173 paperalong:local
~~~

打开 [本机工作台](http://127.0.0.1:4173)。默认使用独立模式，未配置账号、云端存储或模型。冒烟测试使用隔离网络和一次性数据卷。镜像内用 UID/GID `1000:1000` 运行，监听 `0.0.0.0:4173`。对外提供服务时，在受信任的 HTTPS 反向代理后使用独立域名的根路径。

需要[跨设备同步](projects.md)时，挂载专用持久卷并设置 `PAPERALONG_DATA_DIR=/data`。例如下面的 `/etc/paperalong/server.env` 是部署方保管的文件，包含独立模式的邀请码或托管模式的桥接配置。用宿主目录替换命名卷时，确保容器内的运行账号能读写该目录。

~~~bash
docker run --read-only -p 127.0.0.1:4173:4173 \
  --env-file /etc/paperalong/server.env \
  --volume paperalong-data:/data --env PAPERALONG_DATA_DIR=/data \
  paperalong:local
~~~

只需要单文件离线版时，仍可使用 `npm ci` 和 `npm run portable` 生成 `portable/PaperAlong.html`。离线版不接入平台账号、云端项目和在线模型。

## 维护者发布

1. 在同一提交中更新 `package.json` 和 `package-lock.json` 的版本，检查 [发布清单脚本](../scripts/release.mjs) 对协议、数据库和工作稿格式的声明。基础镜像按摘要锁定，更新 Node 时同步检查 Dockerfile 中的摘要和版本注释。
2. 在主分支验证通过的提交上创建 `vX.Y.Z` 标签。建议给主分支和发布标签设置仓库保护规则，限制发布权限，已发布的版本使用新标签修订。
3. [工作流](../.github/workflows/release.yml) 对拉取请求、主分支和版本标签运行单元测试、生产构建、浏览器测试、同步与托管集成测试、离线版测试和容器检查。测试账号、授权端和模型由本机临时服务模拟。验证任务只申请仓库读取权限。
4. 只有上游仓库推送与包版本一致的稳定版标签并通过验证后，发布任务才会取得写入权限。它将测试过的 Linux AMD64 镜像推送至 `ghcr.io/zzzcccyyyggg/paperalong:vX.Y.Z`，按镜像摘要生成来源证明，再为发布清单和离线版生成来源证明，最后将两个文件附到 GitHub Release。工作流不需要生产服务器凭据。
5. 首次发布后检查 [GHCR 包访问权限](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility)。需要匿名拉取时，将镜像包可见性设为公开。镜像已推送但证明或发布失败时，托管方继续使用上一个已验证的 Release。

## 托管方接入

以 [GitHub Releases](https://github.com/zzzcccyyyggg/PaperAlong/releases) 中附带的 `paperalong-release.json` 为升级入口。建议在部署方自己的 CI 中定期检查新 Release，验证后将 `image.reference` 和 `revision` 写入版本更新请求。保留上次上线的清单及摘要。

| 清单字段 | 0.8.0 中的含义 |
| --- | --- |
| `schema` | 清单结构版本 1 |
| `version`、`tag` | 应用版本 0.8.0，对应标签 v0.8.0 |
| `repository`、`revision` | GitHub 仓库名和完整提交 SHA |
| `image.name`、`image.digest`、`image.reference` | GHCR 路径、SHA-256 摘要、完整的 `名称@摘要`，部署时固定最后一项 |
| `image.platform` | `linux/amd64`，其他架构可从源码构建 |
| `compatibility.hostProtocol` | 外部账号与模型桥接协议 1 |
| `compatibility.storageSchema` | 项目数据库结构 2，新增外部会话和请求去重表。此编号由发布方维护 |
| `compatibility.workspace.read`、`write` | 可导入工作稿格式 1–4，根据内容写出格式 2–4 |

以下示例用 Bash、已登录的 [GitHub CLI](https://cli.github.com/manual/gh_attestation_verify) 和 jq 校验指定版本。发布完成后在空目录执行，使用有读取权限的账号。这里的兼容范围对应上表，部署方应根据自己已验证的范围调整。

~~~bash
set -euo pipefail
repo=zzzcccyyyggg/PaperAlong
tag=v0.8.0
manifest=paperalong-release.json
gh release download "$tag" --repo "$repo" --pattern "$manifest"
policy=(--repo "$repo" --source-ref "refs/tags/$tag" --signer-workflow "$repo/.github/workflows/release.yml")
gh attestation verify "$manifest" "${policy[@]}"

image=$(jq -er --arg repo "$repo" --arg tag "$tag" '
  select(.schema == 1 and .repository == $repo and .tag == $tag
    and ("v" + .version) == $tag and (.revision | test("^[0-9a-f]{40}$"))
    and .image.platform == "linux/amd64"
    and .image.name == ("ghcr.io/" + ($repo | ascii_downcase))
    and (.image.digest | test("^sha256:[0-9a-f]{64}$"))
    and .image.reference == (.image.name + "@" + .image.digest)
    and .compatibility.hostProtocol == 1 and .compatibility.storageSchema == 2
    and .compatibility.workspace.read == [1,2,3,4]
    and .compatibility.workspace.write == [2,3,4])
  | .image.reference' "$manifest")
revision=$(jq -er .revision "$manifest")
gh attestation verify "oci://$image" "${policy[@]}" --source-digest "$revision"
docker pull "$image"
~~~

升级前在隔离环境中用副本验证登录、项目保存与恢复、模型请求及用量。部署后检查 `GET /api/health` 的 `ok`、`version`、`protocol` 和 `mode`。托管环境应返回 `hosted`。健康检查不调用外部平台，也不产生模型费用。

切换镜像前停写，备份整个数据目录并确认可恢复。不要让两个实例同时写入同一份 SQLite 数据。回滚前先核对旧版本能否读取现有数据和工作稿。若不兼容，请先保留当前数据副本，评估切换后新增的修改，再决定如何恢复旧备份。
