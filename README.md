# LoopLabs 单账号注册助手

在已经打开的 Chrome 里，协助完成 [LoopLabs](https://join.looplabs.meme) 的单账号注册：自动填写邮箱、请求一次验证码、填入验证码。人机验证和钱包相关步骤会暂停，交给你本人处理。用户名会随机生成并填入，但网页上的「完成」按钮需要你自己点。

这是命令行单账号版本。批量导入邮箱表格、对接 Cloud Mail 的工作台还没有放进这个仓库。

## 准备

1. 安装 [Node.js](https://nodejs.org/) 18 或更新版本。
2. 先用调试端口启动 Chrome（默认 `54537`），例如：

```bash
chrome.exe --remote-debugging-port=54537
```

3. 复制配置并填入你的邀请链接：

```bash
cp config.example.json config.local.json
```

把 `signupUrl` 改成你自己的邀请地址。也可以不建这个文件，改用环境变量 `SIGNUP_URL`。`config.local.json` 不会被提交到 Git。

Windows 用户如果习惯用仓库里的 `.cmd`，请确认 `D:\node.exe` 存在，或把脚本里的路径改成你的 `node`。

## 用法

```bash
# 预检查（默认）
node register-one.cjs --email you@example.com

# 开始注册：自动填写邮箱并请求一次验证码
node register-one.cjs --start --email you@example.com

# 在你处理完验证码/人机验证后继续
node register-one.cjs --resume --email you@example.com
```

Windows 也可以双击 `启动单账号注册.cmd` 或 `继续网页验证.cmd`，按提示输入邮箱。

## 说明

- `--start` 必须带 `--email`，一次只处理一个邮箱。
- 每个邮箱的进度保存在 `.private/` 下，权限为仅当前用户可读。验证码和网页正文不会被保存。
- 每个邮箱只会自动请求一次验证码、自动填写一次。
- 若进程异常退出，`.private/` 里的运行锁不会自动清除，需要删掉对应的 `.run.lock` 后再继续。
- 只连接本机 `127.0.0.1` 上的 Chrome 调试端口，网页必须停在 `https://join.looplabs.meme`。

## 测试

```bash
node --test register-one.test.cjs
```
