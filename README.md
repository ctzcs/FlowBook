# FlowBook

基于 [MyGo](https://github.com/egoist/mygo) 构建的极简桌面端**任务聚焦、费曼式 Markdown 区块笔记与复盘工具**，用于减少多任务 / 等待外部异步结果时的上下文切换混乱，并持续沉淀日常思考与纠偏。

## 核心功能

- **今日主线与 `Content` 区块**：极简双栏费曼笔记画布，支持主线目标聚焦、挂起恢复锚点、Notion 风格可拖动 Markdown 区块（支持树形子区块嵌套、折叠、`Tab / Shift+Tab` 快捷缩进、全部区块点击原地修改）
- **多项目归属与跨天衔接**：支持为不同项目（如多个游戏项目）建项筛选、跨天延续未完成主线，以及项目管理弹窗内的归档隐藏 / 恢复
- **想法暂存箱 & 思考与复盘**：随时暂存突发灵感不打断主线；区分「思考沉淀」与「纠偏记录」，支持纯自定义标签
- **GitHub 风格热力图与一键 AI 总结**：支持「月 / 年」贡献热力图，以及日 / 周 / 月一键 AI 总结（兼容 OpenCode Go、DeepSeek、OpenAI 及任意 OpenAI Chat Completions 兼容端点，支持自定义请求头）
- **轻量化桌面形态**：支持右下角系统托盘常驻、桌面透明悬浮图标小窗、窗口置顶（Pin）与极简迷你聚焦条模式
- **版本与自动更新**：内置版本信息、更新日志与 MyGo 签名增量自动更新框架；所有数据与 API 密钥均纯本地存储

## 开发与构建

环境要求：Go `1.27.3+`、Node.js `22.6+`（Windows 10 需 WebView2 Runtime，Windows 11 自带）。

```powershell
# 安装前端依赖
npm install

# 本地开发（热重载）
go tool mygo dev

# 运行测试与类型检查
go test ./...
npm run typecheck

# 打包当前平台可执行文件与安装包（输出至 build/）
go tool mygo build
```

## 启用签名自动更新

1. 运行 `go tool mygo keygen` 生成签名密钥对（私钥 `mygo-update.key` 切勿提交到仓库）。
2. 在 `mygo.config.ts` 中配置 `updates.publicKey` 与发布仓库 `updates.github: "<owner>/<repo>"`（或 HTTPS `url`）。
3. 发版时同步更新 `mygo.config.ts`、`app_service.go` 中的版本号与 `CHANGELOG.md`，通过环境变量 `MYGO_UPDATER_PRIVATE_KEY` 运行 `go tool mygo build -upload` 即可生成并上传签名更新包。
