# Codex Remote 2 的运行方式

桌面进程与机器人共享 TypeScript 服务，React 界面通过隔离的 preload 请求本机操作。界面不接触保存的密钥，不开放 HTTP 端口。单实例锁和自有应用标识让新版与旧应用的数据分开。

## 执行权限

桌面个人新会话和新接入的机器人私聊默认使用完全控制。桌面会话按任务记录权限，未标记的旧桌面会话继续使用受限模式。机器人读取各自在本机保存的权限，私聊输入不能修改该配置。创建、恢复、分支和每次执行时使用相同的权限，写操作保留目录互斥。团队需求标记为只读，后续消息不允许通过申请工作区写入修改权限。配置向导使用独立的只读会话。

## 消息流

- `src/hub.ts` 管理桌面、飞书、企微三个来源。每个机器人单独配置项目和所有者，数据按随机账号标识分库。桌面用账号标识和会话编号定位目标。切换账号会重建绑定，不会自动转发旧历史。
- `src/bridge.ts` 管理消息去重、任务状态、语音、会话、授权、结果回传。飞书处理话题与卡片。企微通过消息原始请求编号维护流式回复，超出时限再尝试主动通知。企微语音作为自然语言进入任务，不解释成管理命令。
- `src/coordination.ts` 在异步加载前预留任务名额。同目录或父子目录出现写入时不并行执行。桌面、飞书、企微通过同一个 `src/rpc.ts` 连接本机 Codex app-server，使用用户私有 Unix socket。执行器断开时释放正在运行的任务，重启不重放。
- `src/team.ts` 是独立的群收件箱。校验平台、群、租户及已配对账号。群绑定要求本人在目标群提交一次性码，并在桌面确认尾号。提交和反馈只落库，桌面核对后新建只读任务。群查询只返回群内需求摘要和状态。分享内容限制长度，过滤常见凭证与用户目录名，仍需人在发送前检查。
- `src/auth.ts` 通过 [Codex app-server 账号接口](https://developers.openai.com/codex/app-server/) 验证登录。ChatGPT 检查 account/read 和 account/rateLimits/read。显式新增的 API Key 在应用专用目录下交由 Codex 管理，通过 [OpenAI 模型列表](https://developers.openai.com/api/reference/resources/models/methods/list) 验证。沿用系统 API Key 时只向当前 Codex 查询账户和模型列表，不能保证实时额度。登录文件按[官方凭据存储说明](https://developers.openai.com/codex/auth/)处理。新增登录使用权限 0700 的临时目录，通过后原子替换应用的目录指针。系统登录文件保留，旧应用内凭据移除，原会话文件保留。
- `src/setup.ts` 只向临时只读线程传入固定接入说明、平台类别和是否有旧配置。方案经本机白名单复核。飞书扫码使用[飞书 CLI 的个人应用注册协议](https://github.com/larksuite/cli/blob/main/internal/auth/app_registration.go)。设备授权码仅驻留在主进程，扫码完成、超时或取消后丢弃。企微沿用[官方插件的 Bot ID 和 Secret](https://github.com/WecomTeam/wecom-openclaw-plugin/blob/main/src/onboarding.ts)。
- `src/legacy.ts` 只检查旧文件是否存在。用户启动接入后才核对 ID 和项目目录。用户确认迁移后，读取限定服务和账号的钥匙串密钥及原个人配对，跳过旧会话、群和写权限。机器人 Secret 经 macOS 钥匙串支持的 safeStorage 加密。旧客户端运行时阻止迁移。
- `mac/Voice.swift` 是访问 Apple Speech 的独立短时进程，没有 UI、机器人或会话逻辑。飞书用本地音频文件转写，企微用平台的转写文字。
- `ui/demo.tsx` 使用同一套组件和独立的虚构消息，构建为单文件 HTML。安装包只包含正式入口，演示不会连接任何平台。

## 验收边界

离线测试覆盖消息校验、去重、跨平台隔离、项目互斥、卡片和授权、群需求审批以及选择性分享。真实 Codex 测试通过临时目录和模拟平台验证接续。真实机器人需要接收人自己在平台上启用对应权限并配对。Intel 切片仅交叉构建。商业分发前请配置自己的 Developer ID 和 Apple 公证流程。
