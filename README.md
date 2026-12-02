# LoopLabs 注册助手

在已经打开调试端口的 Chrome / Edge 里，协助完成 [LoopLabs](https://join.looplabs.meme) 的注册。仓库里有两个命令行脚本：

- `register-one.cjs`：单账号半自动。自动填写邮箱、请求一次验证码并填入，用户名随机生成。人机验证和钱包相关步骤会暂停；网页上的「完成」按钮需要你自己点。
- `batch-register.cjs`：全自动批量。按邮箱名单依次填写邮箱、请求验证码、从 Cloud Mail 读码并填上、生成用户名、点「完成注册」，成功后退出再注册下一个。遇到人机验证或钱包签名仍会停下来。

邀请链接、Cloud Mail 密码和邮箱名单只保存在你本机，不要提交到 Git。

## 准备

1. 安装 [Node.js](https://nodejs.org/) 18 或更新版本。
2. 先用调试端口启动浏览器。单账号脚本默认 `54537`，批量脚本默认 `54539`，都可以用 `--port` 改：

```bash
chrome.exe --remote-debugging-port=54539
```

3. 复制配置并填入你自己的邀请链接和 Cloud Mail 站点地址：

```bash
cp config.example.json config.local.json
```

把 `signupUrl` 改成你的邀请地址，把 `mailBase` 改成你平时打开收件箱的网址（例如 `https://mail.example.com`）。也可以不建这个文件，改用环境变量 `SIGNUP_URL` 和 `MAIL_BASE`。`config.local.json` 不会被提交到 Git。

Windows 用户如果习惯用仓库里的 `.cmd`，请确认 `D:\node.exe` 存在，或把脚本里的路径改成你的 `node`。

## 单账号用法

```bash
# 预检查（默认）
node register-one.cjs --email you@example.com

# 开始注册：自动填写邮箱并请求一次验证码
node register-one.cjs --start --email you@example.com

# 在你处理完验证码/人机验证后继续
node register-one.cjs --resume --email you@example.com
```

Windows 也可以双击 `启动单账号注册.cmd` 或 `继续网页验证.cmd`，按提示输入邮箱。

说明：

- `--start` 必须带 `--email`，一次只处理一个邮箱。
- 每个邮箱的进度保存在 `.private/` 下，权限为仅当前用户可读。验证码和网页正文不会被保存。
- 每个邮箱只会自动请求一次验证码、自动填写一次。
- 若进程异常退出，`.private/` 里的运行锁不会自动清除，需要删掉对应的 `.run.lock` 后再继续。
- 只连接本机 `127.0.0.1` 上的浏览器调试端口，网页必须停在 `https://join.looplabs.meme`。

## 批量用法

批量脚本会从本机文件读取邮箱名单和 Cloud Mail 管理员账号，不会把这些内容写进仓库。

1. 建立本机数据目录（默认是仓库里的 `.private/`，已被忽略）：

```bash
mkdir -p .private
cp emails.example.txt .private/emails.txt
cp cloudmail-creds.example.txt .private/cloudmail-creds.txt
```

2. 编辑 `.private/emails.txt`，每行一个邮箱。
3. 编辑 `.private/cloudmail-creds.txt`：第一行是 Cloud Mail 管理员邮箱，第二行是密码。
4. 邀请链接优先用 `config.local.json` 里的 `signupUrl`，或环境变量 `SIGNUP_URL`。也可以把链接单独放到 `.private/signup-url.txt`，或运行时传 `--signup-url`。
5. Cloud Mail 站点地址优先用 `config.local.json` 里的 `mailBase`，或环境变量 `MAIL_BASE` / `--mail-base`。

然后运行：

```bash
node batch-register.cjs

# 常用参数
node batch-register.cjs --port 54539 --limit 50 --start 0
node batch-register.cjs --dir "C:\path\to\your-private-folder"
node batch-register.cjs --emails .private/emails.txt --creds .private/cloudmail-creds.txt
```

Windows 也可以双击 `启动批量注册.cmd`。若本机数据不在仓库的 `.private/` 里，请加上 `--dir` 指向那个文件夹（里面放 `emails.txt`、`cloudmail-creds.txt`，以及可选的 `signup-url.txt`）。

运行结果会追加到数据目录里的 `batch-results.jsonl`，已用过的随机用户名会记在 `used-usernames.txt`，避免重复。这两份文件同样不应提交。

## 测试

```bash
node --test register-one.test.cjs
```
