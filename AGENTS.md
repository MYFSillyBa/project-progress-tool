# 进度工作台

- 每次完成本项目的修改后，验证本次改动涉及的功能，将相关源码和文档提交并推送到 `origin/main`。用户已授权此同步流程。
- 提交前检查暂存区。保留其他未提交改动，排除任务数据、个人设置、依赖和构建产物。
- 推送后核对本地提交与远程分支。若远程有新提交，先检查并整合。推送受阻时，保留本地提交并说明原因。
- 更新应用版本且已构建并验证安装包时，把安装包以 `ProgressDesk-Setup.exe` 发布到同版本的 GitHub 正式 Release，并验证软件的在线检查能发现它。
- 发版前更新 `ReleaseNotes.md`，构建时将当前版本说明嵌入主程序，并用于 GitHub、Gitee 的 Release 正文和更新清单中的 `notes`。
- 同步源码及同版本安装包到 Gitee 正式 Release，核对匿名下载的文件大小和 SHA-256 后更新 `updates/latest.json`，并同步两个平台的 main 分支。
- Gitee 发布令牌由 Windows 当前用户通过 DPAPI 加密持久保存于 `%LOCALAPPDATA%\ProgressDesk\ReleaseAuth\gitee.dpapi`，使用 `ProtectedData.Unprotect`（CurrentUser）解密 UTF-16LE 内容供 Gitee 发布 API 调用。后续发版复用该凭据，禁止将令牌加入源码、日志或发行包。
