/**
 * remote-dsh — Client half.
 *
 * One settings page (`Settings → Remote DSH`). It lists the remote computers
 * this machine can reach: the ones discovered in `~/.ssh/config` and the ones
 * added here by hand. Clicking a row expands it to show this machine's DSH
 * version, the remote one, whether SSH works, and the forwarded URL of a
 * running session.
 *
 * All facts and actions come from the same-origin `/remote-dsh/api` endpoints,
 * which enforce the browser trust fence and session cookie of the GUI. The page
 * keeps only view state: which cards are open, the last check result per host,
 * transient notices, and the form draft. Every refresh re-reads `hosts`, which
 * is cheap because it never opens an SSH connection.
 */
window.__ModuleLoader__.load({
  id: '@local/remote-dsh',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'remote-dsh'
    /** `hosts` is cheap (no SSH), so the list stays current on its own. */
    const REFRESH_MS = 8_000
    /** How long "Copied" stays on the copy button. */
    const COPY_FEEDBACK_MS = 1_500
    /** Font stack for version-ish and URL text; no color involved. */
    const MONO_FONT = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

    const EN = {
      title: 'Remote DSH',
      launcherTitle: 'Remote DSH',
      launcherHint: 'Open the list of remote computers from this conversation.',
      close: 'Close',
      stateVersion: '{state} · {version}',
      panelLabel: '{host} details',
      comparisonNoLocal: "This installation's DSH version cannot be read, so the versions cannot be compared. Restart dsh to make it readable.",
      comparisonNotChecked: 'Run Check to compare the DSH versions.',
      noticeConnectedManual: 'Connected. Press Open remote GUI to open it — the browser blocked the new tab.',
      filterPlaceholder: 'Filter remote computers',
      noMatches: 'No remote computer matches that filter.',
      footerActionLabel: 'Remote DSH',
      favoriteAdd: 'Add {host} to favorites',
      syncExport: 'Export bundle',
      syncExporting: 'Exporting…',
      syncDone: 'Exported to {dir}',
      syncCounts: 'Copied {plugins} homebrewed plugin(s); {web} registry plugin(s) recorded.',
      syncNote: 'Credentials, .env files, session logs, and storage are never exported.',
      syncOptions: 'options',
      syncOptionsHint: 'Sync this plugin settings entries with it. Uncheck to keep the other machine own options (for example a different theme).',
      pullFromHost: 'Pull from this host',
      pullConfirm: 'Pull the plugin commits and settings from {host}? Local checkouts fast-forward only; a dirty local checkout is left untouched.',
      pullConfirmButton: 'Pull',
      pulling: 'Pulling…',
      pullDone: 'Pulled from {host}:',
      pullUnchanged: 'already up to date',
      pullUpdated: 'updated {from} → {to}',
      pullAhead: 'local is ahead ({local} vs {remote}) — push it with Sync to this host',
      pullCloned: 'cloned to {path} (install it from Plugins → Add plugin)',
      pullConflict: 'conflict: {reason}',
      pullRegistry: 'registry: {name} is {local} here, {remote} there',
      pullSettings: 'settings merged from the host (backup kept)',
      pullNoChanges: 'Nothing changed.',
      syncToHostTitle: 'Sync plugins to {host}',
      syncToHost: 'Sync to this host',
      syncingHost: 'Syncing…',
      syncDirMeta: 'Bundle folder: {dir}',
      syncHomebrewed: 'Homebrewed plugins (copied)',
      syncRegistry: 'Registry plugins (recorded only)',
      syncRegistryNote: 'These are written to the manifest as name@version; install them on the target machine separately.',
      syncSettingsToggle: 'Include the profile settings patch',
      syncAll: 'All',
      syncNone: 'None',
      syncEmpty: 'Nothing in this group.',
      syncNothing: 'Select at least one plugin or the settings patch.',
      syncNoGit: 'not under version control',
      syncDirty: 'uncommitted changes',
      syncInstallDone: 'Installed on {host}:',
      syncVersions: 'DSH {local} here, {remote} there.',
      syncCommitMove: '{from} → {to}',
      syncCommitAt: 'at {commit}',
      sessionsKillSelected: 'kill selected ({count})',
      sessionsSelect: 'select {pid}',
      syncRestart: 'Restart dsh on {host} to load the new plugins.',
      restartRemote: 'restart remote',
      restartWarning: 'Restart {host}? {count} DSH session(s) are running there; restarting stops them and starts one fresh session.',
      restartAnyway: 'restart anyway',
      restarting: 'restarting…',
      restarted: 'Restarted {host}.',
      syncedNoSession: 'Synced; nothing was running on {host}, so there was nothing to restart.',
      syncAuthFlag: 'A GitHub key is missing on {host}: add a deploy key for the private repos, then retry.',
      favoriteRemove: 'Remove {host} from favorites',
      factChannel: 'Installed via',
      factPath: 'Install path',
      channelNpm: 'npm global package',
      channelPnpm: 'pnpm global package',
      channelBrew: 'Homebrew cask',
      channelApp: 'DeepSeek Harness app (DMG)',
      channelUnknown: 'unrecognised installation',
      channelMissing: 'not installed',
      notInstalledHelp: 'DeepSeek Harness is not installed on this device. Install it on that machine before trying to connect.',
      installHintsLabel: 'Install it on that machine with one of:',
      updateHintFallback: 'This plugin cannot update that installation; update DSH on that machine manually.',
      killAll: 'Stop all DSH on that machine',
      killAllBody: 'This stops every dsh --profile web process on {host}, including sessions this plugin did not start. The DeepSeek Harness app itself keeps running.',
      killAllConfirm: 'Stop all',
      stoppingAll: 'Stopping…',
      noticeKilled: 'Stopped {count} DSH process(es) on that machine.',
      noticeKilledPids: 'Stopped {count} DSH process(es) on that machine (pids {pids}).',
      sessionEphemeral: 'remote ephemeral session',
      sessionPersistent: 'persistent session ({transport})',
      sessionDetach: 'detach',
      sessionDetails: 'details',
      sessionDetachedLabel: 'detached',
      sessionCommandHint: 'This process is owned by your SSH session. Stop it first (Ctrl-C, which ends any running turn), then run this to keep it alive:',
      sessionPersistentHint: 'This process survives your terminal. pid {pid}, port {port}, started {started}.',
      sessionCopy: 'copy command',
      sessionCopied: 'copied',
      sessionsTitle: 'Sessions on {host}',
      sessionsRefresh: 'refresh',
      sessionsEmpty: 'No running sessions on that machine.',
      sessionsLoading: 'Reading sessions…',
      sessionsAttach: 'attach',
      sessionsKill: 'kill',
      sessionsStarted: 'started {when}',
      sessionsEphemeralTag: 'ephemeral',
      sessionsPersistentTag: 'detached',
      sessionAttachOpened: 'Attached. Open {url}',
      sessionKillError: 'Could not kill that session: {error}',
      sessionDetachedMessage: 'session is detached, you can close the harness and it will still work',
      sessionReattach: 'reattach',
      sessionDetachConfirm: 'Detach this session? The server restarts in place, this tab reconnects, and any running turn ends.',
      sessionDetachNow: 'detach now',
      sessionDetaching: 'detaching… the page will reconnect',
      sessionDetachError: 'Could not detach: {error}',
      lead: 'The list below comes from your ~/.ssh/config, and you can add any other SSH destination here.',
      hostsTitle: 'Remote computers',
      hostLabel: 'SSH destination',
      hostPlaceholder: 'ssh alias or user@host',
      add: 'Add',
      adding: 'Adding…',
      refresh: 'Refresh',
      refreshing: 'Refreshing…',
      loading: 'Loading remote computers…',
      retry: 'Retry',
      configPath: 'SSH config: {path}',
      defaultConfigPath: '~/.ssh/config',
      configError: 'Could not read the SSH config: {error}',
      loadError: 'Could not load remote computers: {error}',
      emptyTitle: 'No remote computers yet',
      emptyBody: 'Add a Host entry to {path}, or add an SSH destination above. It appears after the next Refresh.',
      emptyExample: 'Host macstudio\n  HostName macstudio.local\n  User you',
      needHost: 'Enter an SSH alias or user@host first.',
      noticeRemembered: 'Added {host}.',
      noticeForgotten: 'Removed {host} from the saved list.',
      check: 'Check',
      checking: 'Checking…',
      connect: 'Connect',
      connecting: 'Connecting…',
      stop: 'Stop',
      stopping: 'Stopping…',
      openRemote: 'Open remote GUI',
      copyUrl: 'Copy URL',
      copied: 'Copied',
      copyFailed: 'Could not copy the URL; select it and copy manually.',
      urlHint: 'This address contains the remote launch token; anyone with it can open the session.',
      factLocal: 'This machine',
      factRemote: 'Remote',
      factSsh: 'SSH',
      factSource: 'Source',
      sourceSshConfig: '~/.ssh/config',
      sourceSaved: 'added here',
      unknown: 'unknown',
      notInstalled: 'DSH is not installed',
      notInstalledShort: 'DSH missing',
      notChecked: 'not checked',
      sshReachable: 'reachable',
      sshFailed: 'failed',
      sshFailedDetail: 'SSH failed: {error}',
      inSync: 'Both machines run DSH {version}.',
      remoteOlder: 'The remote DSH ({remote}) is older than this installation ({local}); Connect updates the remote copy automatically.',
      localOlder: 'The remote DSH ({remote}) is newer than this installation ({local}); update this machine to match.',
      comparisonUnknown: 'The DSH versions have not been compared yet; run Check.',
      updateRemote: 'Update remote',
      installRemote: 'Install remote DSH',
      updatingRemote: 'Updating remote…',
      updateLocal: 'Update this machine',
      updatingLocal: 'Updating this machine…',
      confirmLocal: 'This replaces this DSH installation with the latest release. The running app keeps its current code until you restart dsh.',
      confirmNow: 'Update now',
      cancel: 'Cancel',
      forget: 'Forget',
      forgetting: 'Forgetting…',
      noticeConnected: 'Connected. Opening the remote GUI in a new tab.',
      noticeStopped: 'Session stopped.',
      noticeRemote: 'Remote DSH {before} → {after}.',
      noticeRemoteUnchanged: 'Remote DSH is already {after}.',
      noticeLocal: 'This installation {before} → {after}. Restart dsh to use it.',
      noticeLocalUnchanged: 'This installation is already {after}.',
      sessionError: 'Session error: {error}',
      errorLabel: 'Error',
      unknownError: 'Unknown error',
      sshUnavailableHint: 'SSH is not reachable, so Connect is unavailable; run Check after fixing SSH.',
      connected: 'connected',
      starting: 'starting',
      failed: 'failed',
      idle: 'idle',
      ariaConnectHost: 'Connect to {host}',
      ariaStopHost: 'Stop the session on {host}',
      footer: 'SSH must work without a password prompt; the tunnel listens on this machine only.',
    }

    const ZH = {
      title: '远程 DSH',
      launcherTitle: '远程 DSH',
      launcherHint: '在当前会话中打开远程计算机列表。',
      close: '关闭',
      stateVersion: '{state} · {version}',
      panelLabel: '{host} 的详细信息',
      comparisonNoLocal: '无法读取本机 DSH 版本，因此无法比较。重启 dsh 后即可读取。',
      comparisonNotChecked: '点击“检查”以比较 DSH 版本。',
      noticeConnectedManual: '已连接。请点击“打开远程界面”；浏览器拦截了新标签页。',
      filterPlaceholder: '筛选远程计算机',
      noMatches: '没有匹配的远程计算机。',
      footerActionLabel: '远程 DSH',
      favoriteAdd: '将 {host} 加入收藏',
      syncExport: '导出同步包',
      syncExporting: '导出中…',
      syncDone: '已导出到 {dir}',
      syncCounts: '已复制 {plugins} 个自制插件；记录 {web} 个市场插件。',
      syncNote: '凭据、.env 文件、会话日志和存储不会被导出。',
      syncOptions: '选项',
      syncOptionsHint: '连同该插件的设置条目一起同步。取消勾选可保留另一台机器自己的选项（例如不同的主题）。',
      pullFromHost: '从该主机拉取',
      pullConfirm: '从 {host} 拉取插件提交与设置？本地检出只做快进合并；有未提交改动的本地检出会跳过。',
      pullConfirmButton: '拉取',
      pulling: '拉取中…',
      pullDone: '已从 {host} 拉取：',
      pullUnchanged: '已是最新',
      pullUpdated: '已更新 {from} → {to}',
      pullAhead: '本地更新（{local} 对 {remote}）——请用“同步到此主机”推送',
      pullCloned: '已克隆到 {path}（请在 插件 → 添加插件 中安装）',
      pullConflict: '冲突：{reason}',
      pullRegistry: '市场插件：{name} 本地 {local}，远端 {remote}',
      pullSettings: '已合并该主机的设置（保留备份）',
      pullNoChanges: '没有变化。',
      syncToHostTitle: '同步插件到 {host}',
      syncToHost: '同步到此主机',
      syncingHost: '同步中…',
      syncDirMeta: '同步包文件夹：{dir}',
      syncHomebrewed: '自制插件（会复制）',
      syncRegistry: '市场插件（仅记录）',
      syncRegistryNote: '这些只以 name@version 写入清单；请在目标机器上单独安装。',
      syncSettingsToggle: '包含配置设置补丁',
      syncAll: '全选',
      syncNone: '全不选',
      syncEmpty: '此分组为空。',
      syncNothing: '请至少选择一个插件或设置补丁。',
      syncNoGit: '未纳入版本控制',
      syncDirty: '有未提交的改动',
      syncInstallDone: '已安装到 {host}：',
      syncVersions: '本地 DSH {local}，远端 {remote}。',
      syncCommitMove: '{from} → {to}',
      syncCommitAt: '位于 {commit}',
      sessionsKillSelected: '终止所选（{count}）',
      sessionsSelect: '选择 {pid}',
      syncRestart: '请重启 {host} 上的 dsh 以加载新插件。',
      restartRemote: '重启远端',
      restartWarning: '重启 {host}？那台机器上有 {count} 个 DSH 会话；重启会终止它们并启动一个新会话。',
      restartAnyway: '仍然重启',
      restarting: '重启中…',
      restarted: '已重启 {host}。',
      syncedNoSession: '已同步；{host} 上没有运行中的会话，无需重启。',
      syncAuthFlag: '{host} 缺少 GitHub 密钥：请为私有仓库添加部署密钥后重试。',
      favoriteRemove: '将 {host} 移出收藏',
      factChannel: '安装方式',
      factPath: '安装路径',
      channelNpm: 'npm 全局包',
      channelPnpm: 'pnpm 全局包',
      channelBrew: 'Homebrew cask',
      channelApp: 'DeepSeek Harness 应用（DMG）',
      channelUnknown: '无法识别的安装',
      channelMissing: '未安装',
      notInstalledHelp: '该设备上未安装 DeepSeek Harness。请先在那台机器上安装，再尝试连接。',
      installHintsLabel: '可在那台机器上使用以下方式安装：',
      updateHintFallback: '本插件无法更新该安装；请在那台机器上手动更新 DSH。',
      killAll: '终止该机器上的所有 DSH',
      killAllBody: '这会终止 {host} 上所有 dsh --profile web 进程，包括不是本插件启动的会话。DeepSeek Harness 应用本身会继续运行。',
      killAllConfirm: '全部终止',
      stoppingAll: '终止中…',
      noticeKilled: '已在那台机器上终止 {count} 个 DSH 进程。',
      noticeKilledPids: '已在那台机器上终止 {count} 个 DSH 进程（pid：{pids}）。',
      sessionEphemeral: '远程临时会话',
      sessionPersistent: '持久会话（{transport}）',
      sessionDetach: '分离',
      sessionDetails: '详情',
      sessionDetachedLabel: '已分离',
      sessionCommandHint: '此进程归你的 SSH 会话所有。请先停止它（Ctrl-C，会终止正在运行的回合），然后运行以下命令使其常驻：',
      sessionPersistentHint: '此进程不依赖终端。pid {pid}，端口 {port}，启动于 {started}。',
      sessionCopy: '复制命令',
      sessionCopied: '已复制',
      sessionsTitle: '{host} 上的会话',
      sessionsRefresh: '刷新',
      sessionsEmpty: '那台机器上没有运行中的会话。',
      sessionsLoading: '正在读取会话…',
      sessionsAttach: '附加',
      sessionsKill: '终止',
      sessionsStarted: '启动于 {when}',
      sessionsEphemeralTag: '临时',
      sessionsPersistentTag: '已分离',
      sessionAttachOpened: '已附加。打开 {url}',
      sessionKillError: '无法终止该会话：{error}',
      sessionDetachedMessage: '会话已分离，你可以关闭 harness，它仍会继续运行',
      sessionReattach: '重新附加',
      sessionDetachConfirm: '分离此会话？服务器会原地重启，此标签页会重新连接，正在运行的回合会结束。',
      sessionDetachNow: '立即分离',
      sessionDetaching: '正在分离…页面将重新连接',
      sessionDetachError: '无法分离：{error}',
      lead: '下面的列表来自你的 ~/.ssh/config，也可以在这里添加其他 SSH 目标。',
      hostsTitle: '远程计算机',
      hostLabel: 'SSH 目标',
      hostPlaceholder: 'SSH 别名或 user@host',
      add: '添加',
      adding: '添加中…',
      refresh: '刷新',
      refreshing: '刷新中…',
      loading: '正在加载远程计算机…',
      retry: '重试',
      configPath: 'SSH 配置：{path}',
      defaultConfigPath: '~/.ssh/config',
      configError: '无法读取 SSH 配置：{error}',
      loadError: '无法加载远程计算机：{error}',
      emptyTitle: '还没有远程计算机',
      emptyBody: '在 {path} 中添加一个 Host 条目，或在上方添加 SSH 目标。下一次刷新后就会出现。',
      emptyExample: 'Host macstudio\n  HostName macstudio.local\n  User you',
      needHost: '请先输入 SSH 别名或 user@host。',
      noticeRemembered: '已添加 {host}。',
      noticeForgotten: '已从保存列表中移除 {host}。',
      check: '检查',
      checking: '检查中…',
      connect: '连接',
      connecting: '连接中…',
      stop: '停止',
      stopping: '停止中…',
      openRemote: '打开远程界面',
      copyUrl: '复制地址',
      copied: '已复制',
      copyFailed: '无法复制地址；请手动选择并复制。',
      urlHint: '此地址包含远程启动令牌；任何拿到它的人都能打开该会话。',
      factLocal: '本机',
      factRemote: '远程',
      factSsh: 'SSH',
      factSource: '来源',
      sourceSshConfig: '~/.ssh/config',
      sourceSaved: '在此添加',
      unknown: '未知',
      notInstalled: '未安装 DSH',
      notInstalledShort: '未安装 DSH',
      notChecked: '未检查',
      sshReachable: '可连接',
      sshFailed: '失败',
      sshFailedDetail: 'SSH 失败：{error}',
      inSync: '两台机器都运行 DSH {version}。',
      remoteOlder: '远端 DSH（{remote}）比本机（{local}）旧；点击“连接”会自动更新远端。',
      localOlder: '远端 DSH（{remote}）比本机（{local}）新；请更新本机以保持一致。',
      comparisonUnknown: '尚未比较 DSH 版本；请点击“检查”。',
      updateRemote: '更新远端',
      installRemote: '在远端安装 DSH',
      updatingRemote: '正在更新远端…',
      updateLocal: '更新本机',
      updatingLocal: '正在更新本机…',
      confirmLocal: '这会把本机的 DSH 替换为最新版本。正在运行的应用在重启 dsh 之前仍使用当前代码。',
      confirmNow: '立即更新',
      cancel: '取消',
      forget: '移除',
      forgetting: '移除中…',
      noticeConnected: '已连接，正在新标签页中打开远程界面。',
      noticeStopped: '会话已停止。',
      noticeRemote: '远端 DSH {before} → {after}。',
      noticeRemoteUnchanged: '远端 DSH 已经是 {after}。',
      noticeLocal: '本机 {before} → {after}。重启 dsh 后生效。',
      noticeLocalUnchanged: '本机已经是 {after}。',
      sessionError: '会话错误：{error}',
      errorLabel: '错误',
      unknownError: '未知错误',
      sshUnavailableHint: 'SSH 不可连接，因此暂时无法连接；修复 SSH 后请重新检查。',
      connected: '已连接',
      starting: '启动中',
      failed: '失败',
      idle: '空闲',
      ariaConnectHost: '连接到 {host}',
      ariaStopHost: '停止 {host} 上的会话',
      footer: 'SSH 必须无需输入密码即可工作；隧道只监听本机。',
    }

    // Theme tokens only: colors never leave the host palette.
    const styles = {
      page: {
        display: 'flex', flexDirection: 'column', gap: '18px', maxWidth: '720px',
        padding: '4px 0 32px', fontSize: '13px', lineHeight: '20px',
        color: 'var(--dsw-alias-label-primary)',
      },
      header: { display: 'flex', flexDirection: 'column', gap: '6px' },
      title: { margin: 0, fontSize: '15px', lineHeight: '22px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
      lead: { margin: 0, fontSize: '13px', lineHeight: '20px', color: 'var(--dsw-alias-label-secondary)' },
      addBlock: { display: 'flex', flexDirection: 'column', gap: '6px' },
      label: { fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' },
      addRow: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      select: {
        font: 'inherit', fontSize: '13px', lineHeight: '20px', padding: '8px 10px', borderRadius: '8px',
        color: 'var(--dsw-alias-label-primary)', border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-base)', minWidth: '180px', maxWidth: '100%',
      },
      input: {
        flex: '1 1 200px', minWidth: 0, boxSizing: 'border-box', font: 'inherit',
        fontSize: '13px', lineHeight: '20px', padding: '7px 10px', borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)',
      },
      button: {
        font: 'inherit', fontSize: '13px', lineHeight: '20px', padding: '7px 12px',
        borderRadius: '8px', cursor: 'pointer', whiteSpace: 'nowrap',
        color: 'var(--dsw-alias-label-primary)', background: 'transparent',
        border: '1px solid var(--dsw-alias-border-l1)',
      },
      primary: {
        font: 'inherit', fontSize: '13px', lineHeight: '20px', padding: '7px 12px',
        borderRadius: '8px', cursor: 'pointer', whiteSpace: 'nowrap', fontWeight: 500,
        color: 'var(--dsw-alias-bg-base)', background: 'var(--dsw-alias-brand-primary)',
        border: '1px solid var(--dsw-alias-brand-primary)',
      },
      quiet: {
        font: 'inherit', fontSize: '12px', lineHeight: '18px', padding: '4px 9px',
        borderRadius: '7px', cursor: 'pointer', color: 'var(--dsw-alias-label-secondary)',
        background: 'transparent', border: '1px solid var(--dsw-alias-border-l1)',
        whiteSpace: 'nowrap',
      },
      footerGlyph: {
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
        fontSize: '10px', fontWeight: 700, letterSpacing: '0.6px', lineHeight: '14px',
      },
      star: {
        flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: '24px', height: '24px', padding: 0, borderRadius: '6px', cursor: 'pointer',
        border: '1px solid transparent', background: 'transparent',
        color: 'var(--dsw-alias-label-secondary)', font: 'inherit', fontSize: '14px', lineHeight: '16px',
      },
      starActive: {
        flex: '0 0 auto', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: '24px', height: '24px', padding: 0, borderRadius: '6px', cursor: 'pointer',
        border: '1px solid transparent', background: 'transparent',
        color: 'var(--dsw-alias-state-warn-primary)', font: 'inherit', fontSize: '14px', lineHeight: '16px',
      },
      compact: {
        flex: '0 0 auto', font: 'inherit', fontSize: '12px', lineHeight: '18px',
        padding: '5px 11px', borderRadius: '8px', cursor: 'pointer', whiteSpace: 'nowrap',
        color: 'var(--dsw-alias-label-primary)', background: 'transparent',
        border: '1px solid var(--dsw-alias-border-l1)',
      },
      link: {
        font: 'inherit', fontSize: '13px', lineHeight: '20px', padding: '7px 12px',
        borderRadius: '8px', cursor: 'pointer', whiteSpace: 'nowrap',
        color: 'var(--dsw-alias-label-primary)', background: 'transparent',
        border: '1px solid var(--dsw-alias-border-l1)', textDecoration: 'none',
        display: 'inline-flex', alignItems: 'center',
      },
      meta: { margin: 0, fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)', wordBreak: 'break-all' },
      sectionHead: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' },
      sectionTitle: { margin: 0, fontSize: '13px', lineHeight: '20px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
      list: { display: 'flex', flexDirection: 'column', gap: '8px' },
      card: {
        border: '1px solid var(--dsw-alias-settings-card-stroke)',
        borderRadius: 'var(--dsw-radius-xl)',
        background: 'var(--dsw-alias-settings-card-fill)',
      },
      filterRow: { display: 'flex', alignItems: 'center', gap: '8px' },
      cardHead: { display: 'flex', alignItems: 'center', gap: '8px', padding: '4px' },
      toggle: {
        flex: '1 1 auto', minWidth: 0, display: 'flex', alignItems: 'center', gap: '8px',
        padding: '7px 6px', background: 'transparent', border: 'none', borderRadius: '8px',
        cursor: 'pointer', font: 'inherit', fontSize: '13px', lineHeight: '20px',
        color: 'var(--dsw-alias-label-primary)', textAlign: 'left',
      },
      chevron: {
        flex: '0 0 auto', display: 'inline-block', width: '14px', textAlign: 'center',
        color: 'var(--dsw-alias-label-secondary)', transition: 'transform 140ms ease',
        userSelect: 'none',
      },
      dot: { flex: '0 0 auto', width: '7px', height: '7px', borderRadius: '50%' },
      hostName: {
        flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis',
        whiteSpace: 'nowrap', fontWeight: 600,
      },
      versionLabel: {
        flex: '0 0 auto', fontSize: '12px', lineHeight: '18px',
        color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums',
      },
      panel: {
        display: 'flex', flexDirection: 'column', gap: '12px', padding: '6px 14px 14px',
        borderTop: '1px solid var(--dsw-alias-border-l1)',
      },
      facts: {
        margin: 0, display: 'grid', gridTemplateColumns: 'minmax(88px, max-content) 1fr',
        gap: '4px 12px', fontSize: '13px', lineHeight: '20px',
      },
      factName: { margin: 0, color: 'var(--dsw-alias-label-secondary)' },
      factValue: { margin: 0, color: 'var(--dsw-alias-label-primary)', wordBreak: 'break-word' },
      statusLine: { display: 'flex', alignItems: 'flex-start', gap: '8px', margin: 0, fontSize: '13px', lineHeight: '20px' },
      urlBox: {
        display: 'flex', flexDirection: 'column', gap: '8px', padding: '10px 12px',
        borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-base)',
      },
      url: {
        margin: 0, fontFamily: MONO_FONT, fontSize: '12px', lineHeight: '18px',
        wordBreak: 'break-all', color: 'var(--dsw-alias-label-primary)', userSelect: 'text',
      },
      actions: { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' },
      spacer: { flex: '1 1 auto' },
      alert: {
        margin: 0, fontSize: '12px', lineHeight: '18px',
        color: 'var(--dsw-alias-state-error-primary)', whiteSpace: 'pre-wrap',
      },
      notice: {
        margin: 0, fontSize: '12px', lineHeight: '18px',
        color: 'var(--dsw-alias-state-success-primary)', whiteSpace: 'pre-wrap',
      },
      confirm: {
        display: 'flex', flexDirection: 'column', gap: '8px', padding: '10px 12px',
        borderRadius: '8px', border: '1px solid var(--dsw-alias-border-l2)',
        background: 'var(--dsw-alias-bg-layer-2)',
      },
      confirmText: { margin: 0, fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-primary)' },
      syncGroup: { display: 'flex', flexDirection: 'column', gap: '4px' },
      syncGroupHead: { display: 'flex', alignItems: 'center', gap: '8px' },
      syncGroupTitle: {
        flex: '1 1 auto', fontSize: '12px', lineHeight: '18px', fontWeight: 600,
        color: 'var(--dsw-alias-label-primary)',
      },
      checkRow: {
        display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', lineHeight: '18px',
        padding: '2px 0', color: 'var(--dsw-alias-label-primary)',
      },
      checkMain: {
        display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', flex: '0 0 auto',
      },
      optionRow: {
        display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer', flex: '0 0 auto',
        color: 'var(--dsw-alias-label-secondary)', fontSize: '11px', lineHeight: '16px',
      },
      optionLabel: { fontSize: '11px', lineHeight: '16px' },
      checkLabel: { flex: '0 0 auto', fontWeight: 500 },
      checkMeta: {
        flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis',
        whiteSpace: 'nowrap', color: 'var(--dsw-alias-label-secondary)',
      },
      sessionWrap: {
        position: 'fixed', left: '12px', bottom: '52px', zIndex: 30,
        display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '6px',
      },
      sessionBar: {
        display: 'flex', alignItems: 'center', gap: '8px', padding: '5px 9px',
        borderRadius: '999px', fontSize: '11px', lineHeight: '16px',
        color: 'var(--dsw-alias-label-secondary)',
        border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-1)',
      },
      sessionDot: { width: '7px', height: '7px', borderRadius: '50%', flex: '0 0 auto' },
      sessionText: { whiteSpace: 'nowrap' },
      sessionAction: {
        font: 'inherit', fontSize: '11px', lineHeight: '16px', padding: '1px 6px', borderRadius: '6px',
        cursor: 'pointer', color: 'var(--dsw-alias-label-primary)', background: 'transparent',
        border: '1px solid var(--dsw-alias-border-l1)',
      },
      sessionPanel: {
        display: 'flex', flexDirection: 'column', gap: '6px', padding: '10px 12px', maxWidth: '420px',
        borderRadius: '10px', border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-overlay)', fontSize: '11px', lineHeight: '16px',
      },
      sessionHint: { margin: 0, color: 'var(--dsw-alias-label-secondary)' },
      sessionError: { margin: 0, color: 'var(--dsw-alias-state-error-primary)' },
      sessionCommand: {
        margin: 0, fontFamily: MONO_FONT, fontSize: '11px', lineHeight: '16px',
        color: 'var(--dsw-alias-label-primary)', wordBreak: 'break-all', userSelect: 'text',
      },
      syncBox: {
        display: 'flex', flexDirection: 'column', gap: '10px', padding: '14px', marginTop: '4px',
        borderRadius: 'var(--dsw-radius-xl)', border: '1px dashed var(--dsw-alias-border-l1)',
      },
      hintBox: {
        display: 'flex', flexDirection: 'column', gap: '4px', padding: '10px 12px', borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-base)',
      },
      hintCode: {
        margin: 0, fontFamily: MONO_FONT, fontSize: '12px', lineHeight: '18px',
        color: 'var(--dsw-alias-label-primary)', wordBreak: 'break-all', userSelect: 'text',
      },
      hintText: { margin: 0, fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' },
      danger: {
        font: 'inherit', fontSize: '13px', lineHeight: '20px', padding: '7px 12px', borderRadius: '8px',
        cursor: 'pointer', whiteSpace: 'nowrap', fontWeight: 500,
        color: 'var(--dsw-alias-bg-base)', background: 'var(--dsw-alias-state-error-primary)',
        border: '1px solid var(--dsw-alias-state-error-primary)',
      },
      quietDanger: {
        font: 'inherit', fontSize: '12px', lineHeight: '18px', padding: '3px 8px', borderRadius: '6px',
        cursor: 'pointer', color: 'var(--dsw-alias-state-error-primary)', background: 'transparent',
        border: '1px solid var(--dsw-alias-border-l1)',
      },
      empty: {
        display: 'flex', flexDirection: 'column', gap: '10px', padding: '16px',
        borderRadius: '12px', border: '1px dashed var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-1)',
      },
      emptyTitle: { margin: 0, fontSize: '13px', lineHeight: '20px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
      code: {
        margin: 0, padding: '8px 10px', borderRadius: '8px',
        border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-base)',
        fontFamily: MONO_FONT, fontSize: '12px', lineHeight: '18px',
        color: 'var(--dsw-alias-label-primary)', whiteSpace: 'pre-wrap', userSelect: 'text',
      },
      footer: { margin: 0, fontSize: '12px', lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)' },
      chip: {
        font: 'inherit', fontSize: '12px', lineHeight: '18px', padding: '3px 9px', borderRadius: '999px',
        cursor: 'pointer', whiteSpace: 'nowrap', color: 'var(--dsw-alias-label-secondary)',
        border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-layer-1)',
      },
      backdrop: {
        position: 'fixed', inset: 0, zIndex: 60, display: 'flex', alignItems: 'center',
        justifyContent: 'center', padding: '16px',
        background: 'var(--dsw-alias-bg-mask-1)', backdropFilter: 'var(--dsw-mask-blur)',
      },
      dialog: {
        display: 'flex', flexDirection: 'column', width: 'min(760px, 100%)',
        maxHeight: 'min(720px, 88vh)', borderRadius: '14px', overflow: 'hidden', outline: 'none',
        border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-overlay)',
      },
      dialogHead: { display: 'flex', justifyContent: 'flex-end', padding: '6px 8px 0', flex: '0 0 auto' },
      dialogClose: {
        font: 'inherit', fontSize: '13px', lineHeight: '20px', padding: '2px 8px', borderRadius: '6px',
        cursor: 'pointer', color: 'var(--dsw-alias-label-secondary)', background: 'transparent',
        border: '1px solid transparent',
      },
      dialogBody: { overflow: 'auto', padding: '0 18px 4px', flex: '1 1 auto' },
    }

    /** One request against the Host API; throws the Host's own message. */
    async function post(action, payload) {
      const base = typeof document !== 'undefined' && typeof document.baseURI === 'string' && document.baseURI !== ''
        ? document.baseURI
        : 'http://127.0.0.1/'
      const response = await fetch(new URL(`remote-dsh/api/${action}`, base), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload === undefined ? {} : payload),
      })
      const data = await response.json().catch(() => ({ ok: false, error: `HTTP ${response.status}` }))
      if (response.ok !== true || data === null || typeof data !== 'object' || data.ok !== true) {
        const message = data !== null && typeof data === 'object' && typeof data.error === 'string' && data.error.trim() !== ''
          ? data.error
          : `HTTP ${response.status}`
        throw new Error(message)
      }
      return data
    }

    /** Readable text from a thrown value; never throws itself. */
    function errorMessage(error) {
      if (error !== null && typeof error === 'object' && typeof error.message === 'string') return error.message
      if (typeof error === 'string') return error
      return ''
    }

    /** First non-blank string among the candidates. */
    function firstText() {
      for (let index = 0; index < arguments.length; index += 1) {
        const value = arguments[index]
        if (typeof value === 'string' && value.trim() !== '') return value
      }
      return ''
    }

    /** Theme color for one session state. */
    function stateColor(state) {
      if (state === 'connected') return 'var(--dsw-alias-state-success-primary)'
      if (state === 'failed') return 'var(--dsw-alias-state-error-primary)'
      if (state === 'starting') return 'var(--dsw-alias-state-warn-primary)'
      return 'var(--dsw-alias-state-idle-primary)'
    }

    /** Theme color for one comparison tone. */
    function toneColor(tone) {
      if (tone === 'success') return 'var(--dsw-alias-state-success-primary)'
      if (tone === 'warn') return 'var(--dsw-alias-state-warn-primary)'
      if (tone === 'error') return 'var(--dsw-alias-state-error-primary)'
      return 'var(--dsw-alias-state-idle-primary)'
    }

    /** Localized sentence for a session state, keeping every key literal. */
    function stateLabel(t, state) {
      if (state === 'connected') return t('connected')
      if (state === 'starting') return t('starting')
      if (state === 'failed') return t('failed')
      return t('idle')
    }

    /** Recognised install channel, or an empty string. */
    function channelOf(value) {
      return ['npm', 'pnpm', 'brew', 'app', 'unknown', 'missing'].includes(value) ? value : ''
    }

    /** A list of non-blank strings from an untrusted value. */
    function stringList(value) {
      return Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item.trim() !== '') : []
    }

    /** Localized label for one install channel. */
    function channelLabel(t, channel) {
      if (channel === 'npm') return t('channelNpm')
      if (channel === 'pnpm') return t('channelPnpm')
      if (channel === 'brew') return t('channelBrew')
      if (channel === 'app') return t('channelApp')
      if (channel === 'missing') return t('channelMissing')
      return t('channelUnknown')
    }

    /** Stable DOM id fragment for one host. */
    function hostSlug(host) {
      const slug = String(host).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
      return slug === '' ? 'host' : slug.slice(0, 80)
    }

    /** Normalize one HostRow; null when it has no usable host name. */
    function normalizeRow(raw) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
      const host = firstText(raw.host)
      if (host === '') return null
      return {
        host,
        source: raw.source === 'saved' ? 'saved' : 'ssh-config',
        favorite: raw.favorite === true,
        state: ['idle', 'starting', 'connected', 'failed'].includes(raw.state) ? raw.state : 'idle',
        comparison: ['same', 'local-older', 'local-newer', 'unknown'].includes(raw.comparison) ? raw.comparison : 'unknown',
        localVersion: firstText(raw.localVersion) || null,
        remoteVersion: firstText(raw.remoteVersion) || null,
        localReason: firstText(raw.localReason),
        sshOk: typeof raw.sshOk === 'boolean' ? raw.sshOk : undefined,
        remoteInstalled: typeof raw.remoteInstalled === 'boolean' ? raw.remoteInstalled : undefined,
        channel: channelOf(raw.channel),
        canUpdate: typeof raw.canUpdate === 'boolean' ? raw.canUpdate : undefined,
        updateHint: firstText(raw.updateHint),
        installHints: stringList(raw.installHints),
        installPath: firstText(raw.installPath),
        url: firstText(raw.url),
        error: firstText(raw.error),
        checkedAt: typeof raw.checkedAt === 'number' && Number.isFinite(raw.checkedAt) ? raw.checkedAt : undefined,
      }
    }

    /** Normalize the whole `hosts` response, tolerating a malformed payload. */
    function normalizeHosts(data) {
      const rows = []
      const seen = new Set()
      const rawRows = data !== null && typeof data === 'object' && Array.isArray(data.hosts) ? data.hosts : []
      for (const raw of rawRows) {
        const row = normalizeRow(raw)
        if (row === null || seen.has(row.host)) continue
        seen.add(row.host)
        rows.push(row)
      }
      const saved = []
      const rawSaved = data !== null && typeof data === 'object' && Array.isArray(data.saved) ? data.saved : []
      for (const value of rawSaved) {
        if (typeof value === 'string' && value.trim() !== '' && !saved.includes(value)) saved.push(value)
      }
      const rawConfig = data !== null && typeof data === 'object' && data.sshConfig !== null && typeof data.sshConfig === 'object'
        ? data.sshConfig
        : {}
      const capabilities = Array.isArray(data !== null && typeof data === 'object' ? data.capabilities : undefined)
        ? data.capabilities.filter((value) => typeof value === 'string')
        : []
      const favorites = []
      const rawFavorites = data !== null && typeof data === 'object' && Array.isArray(data.favorites) ? data.favorites : []
      for (const value of rawFavorites) {
        if (typeof value === 'string' && value.trim() !== '' && !favorites.includes(value)) favorites.push(value)
      }
      return {
        rows,
        saved,
        capabilities,
        favorites,
        sshConfig: { path: firstText(rawConfig.path), error: firstText(rawConfig.error) },
      }
    }

    /** Normalize one `check` report; null when the Host returned nothing usable. */
    function normalizeReport(raw, fallbackHost) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
      const host = firstText(raw.host, fallbackHost)
      if (host === '') return null
      return {
        host,
        sshOk: raw.sshOk === true,
        sshError: firstText(raw.sshError),
        remoteInstalled: raw.remoteInstalled === true,
        remoteVersion: firstText(raw.remoteVersion) || null,
        localVersion: firstText(raw.localVersion) || null,
        localReason: firstText(raw.localReason),
        comparison: ['same', 'local-older', 'local-newer', 'unknown'].includes(raw.comparison) ? raw.comparison : 'unknown',
        channel: channelOf(raw.channel),
        canUpdate: typeof raw.canUpdate === 'boolean' ? raw.canUpdate : undefined,
        updateHint: firstText(raw.updateHint),
        installHints: stringList(raw.installHints),
        installPath: firstText(raw.installPath),
        checkedAt: typeof raw.checkedAt === 'number' && Number.isFinite(raw.checkedAt) ? raw.checkedAt : undefined,
      }
    }

    /** Turn a HostRow's cached check fields into a report, when it carries any. */
    function reportFromRow(row) {
      if (row === null || typeof row !== 'object') return null
      if (typeof row.checkedAt !== 'number' || !Number.isFinite(row.checkedAt)) return null
      return {
        host: row.host,
        sshOk: typeof row.sshOk === 'boolean' ? row.sshOk : undefined,
        sshError: '',
        remoteInstalled: typeof row.remoteInstalled === 'boolean' ? row.remoteInstalled : undefined,
        remoteVersion: row.remoteVersion,
        localVersion: row.localVersion,
        localReason: row.localReason,
        comparison: row.comparison,
        channel: row.channel,
        canUpdate: row.canUpdate,
        updateHint: row.updateHint,
        installHints: row.installHints,
        installPath: row.installPath,
        checkedAt: row.checkedAt,
      }
    }

    /** Normalize one `connect` session; null when the Host returned nothing usable. */
    function normalizeSession(raw, fallbackHost) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
      const host = firstText(raw.host, fallbackHost)
      if (host === '') return null
      return {
        host,
        state: ['idle', 'starting', 'connected', 'failed'].includes(raw.state) ? raw.state : 'connected',
        url: firstText(raw.url),
        error: firstText(raw.error),
      }
    }

    /** The session a row represents: the live Host state wins over the cached one. */
    function sessionFor(row, stored) {
      if (row.state === 'idle') {
        if (stored !== undefined && stored !== null && stored.state !== 'idle') return stored
        return null
      }
      return {
        host: row.host,
        state: row.state,
        url: firstText(row.url, stored !== undefined && stored !== null ? stored.url : ''),
        error: firstText(row.error, stored !== undefined && stored !== null ? stored.error : ''),
      }
    }

    /** Merge row-carried check facts into the per-host report cache, newest wins. */
    function mergeRowReports(previous, rows) {
      let next = null
      for (const row of rows) {
        const seeded = reportFromRow(row)
        if (seeded === null) continue
        const current = previous[row.host]
        const newer = current === undefined
          || (typeof seeded.checkedAt === 'number'
            && (typeof current.checkedAt !== 'number' || seeded.checkedAt > current.checkedAt))
        if (!newer) continue
        if (next === null) next = { ...previous }
        next[row.host] = seeded
      }
      return next === null ? previous : next
    }

    /** Drop cached sessions whose Host row no longer reports one. */
    function reconcileSessions(previous, rows) {
      const hosts = Object.keys(previous)
      if (hosts.length === 0) return previous
      const byHost = new Map(rows.map((row) => [row.host, row]))
      let changed = false
      const next = {}
      for (const host of hosts) {
        const row = byHost.get(host)
        const stored = previous[host]
        if (row === undefined || row.state === 'idle') {
          changed = true
          continue
        }
        const merged = {
          ...stored,
          host,
          state: row.state,
          url: firstText(row.url, stored.url),
          error: firstText(row.error, stored.error),
        }
        next[host] = merged
        if (merged.state !== stored.state || merged.url !== stored.url || merged.error !== stored.error) changed = true
      }
      return changed ? next : previous
    }

    /** The whole settings page. */
    function RemoteDshPage(props) {
      const t = typeof props?.t === 'function' ? props.t : (key) => key
      const idBase = typeof props?.idPrefix === 'string' && props.idPrefix !== '' ? props.idPrefix : 'remote-dsh'
      const [hosts, setHosts] = React.useState({
        rows: [], saved: [], capabilities: [], favorites: [], sshConfig: { path: '', error: '' },
        loading: true, failed: false, error: '',
      })
      const [expanded, setExpanded] = React.useState({})
      const [reports, setReports] = React.useState({})
      const [sessions, setSessions] = React.useState({})
      const [checking, setChecking] = React.useState({})
      const [busy, setBusy] = React.useState({})
      const [errors, setErrors] = React.useState({})
      const [notices, setNotices] = React.useState({})
      const [confirmingLocal, setConfirmingLocal] = React.useState({})
      const [confirmKill, setConfirmKill] = React.useState({})
      const [sessionLists, setSessionLists] = React.useState({})
      const [sessionBusy, setSessionBusy] = React.useState({})
      const [attachNotice, setAttachNotice] = React.useState(null)
      const [sessionSelection, setSessionSelection] = React.useState({})
      const [confirmRestart, setConfirmRestart] = React.useState({})
      const [restartBusy, setRestartBusy] = React.useState({})
      const [favoriteBusy, setFavoriteBusy] = React.useState({})
      const [syncInfo, setSyncInfo] = React.useState(null)
      const [syncDir, setSyncDir] = React.useState('')
      const [syncBusy, setSyncBusy] = React.useState(false)
      const [syncResult, setSyncResult] = React.useState(null)
      const [syncError, setSyncError] = React.useState('')
      const [syncPlugins, setSyncPlugins] = React.useState([])
      const [syncRegistry, setSyncRegistry] = React.useState([])
      const [syncSettings, setSyncSettings] = React.useState(true)
      const [syncWithoutOptions, setSyncWithoutOptions] = React.useState([])
      const [syncInstallHost, setSyncInstallHost] = React.useState('')
      const [syncInstallBusy, setSyncInstallBusy] = React.useState(false)
      const [syncInstallResult, setSyncInstallResult] = React.useState(null)
      const [syncInstallError, setSyncInstallError] = React.useState('')
      const [syncInstallErrorHost, setSyncInstallErrorHost] = React.useState('')
      const [confirmPull, setConfirmPull] = React.useState({})
      const [pullBusy, setPullBusy] = React.useState(false)
      const [pullResult, setPullResult] = React.useState(null)
      const [pullError, setPullError] = React.useState('')
      const [pullErrorHost, setPullErrorHost] = React.useState('')
      const [copiedHost, setCopiedHost] = React.useState('')
      const [draft, setDraft] = React.useState('')
      const [addBusy, setAddBusy] = React.useState(false)
      const [addError, setAddError] = React.useState('')
      const [pageNotice, setPageNotice] = React.useState('')
      const [manualRefreshing, setManualRefreshing] = React.useState(false)
      const [filter, setFilter] = React.useState('')
      const checkingRef = React.useRef({})
      const runningRef = React.useRef({})
      const copyTimerRef = React.useRef(undefined)
      const mountedRef = React.useRef(true)
      React.useEffect(() => () => {
        mountedRef.current = false
      }, [])

      /** Cheap list refresh: no SSH, no auto-check. */
      const refresh = React.useCallback(async () => {
        try {
          const data = await post('hosts', {})
          const next = normalizeHosts(data)
          setHosts({
            rows: next.rows,
            saved: next.saved,
            capabilities: next.capabilities,
            favorites: next.favorites,
            sshConfig: next.sshConfig,
            loading: false,
            failed: false,
            error: '',
          })
          setReports((previous) => mergeRowReports(previous, next.rows))
          setSessions((previous) => reconcileSessions(previous, next.rows))
          if ((next.capabilities ?? []).includes('syncGit') && syncInfoRef.current === null) {
            syncInfoRef.current = 'loading'
            void post('syncInventory', {}).then((data) => {
              const inventory = data.inventory ?? null
              syncInfoRef.current = inventory
              setSyncInfo(inventory)
              const suggested = inventory !== null && typeof inventory.defaultDir === 'string' ? inventory.defaultDir : ''
              if (suggested !== '') setSyncDir((current) => (current === '' ? suggested : current))
              if (inventory !== null) {
                setSyncPlugins(Array.isArray(inventory.homebrewed)
                  ? inventory.homebrewed.filter((plugin) => plugin.kind === 'git').map((plugin) => plugin.name)
                  : [])
                setSyncRegistry(Array.isArray(inventory.web) ? inventory.web.map((plugin) => plugin.name) : [])
                setSyncWithoutOptions([
                  ...(Array.isArray(inventory.homebrewed) ? inventory.homebrewed : []),
                  ...(Array.isArray(inventory.web) ? inventory.web : []),
                ].filter((plugin) => plugin.hasOptions === true).map((plugin) => plugin.name))
              }
            }).catch(() => {
              syncInfoRef.current = null
            })
          }
        } catch (error) {
          const message = errorMessage(error)
          setHosts((previous) => ({ ...previous, loading: false, failed: true, error: message }))
        }
      }, [])

      const syncCapable = (hosts.capabilities ?? []).includes('syncGit')
      const favoritesCapable = (hosts.capabilities ?? []).includes('favorites')
      const syncInfoRef = React.useRef(null)

      React.useEffect(() => {
        void refresh()
        const timer = window.setInterval(() => {
          void refresh()
        }, REFRESH_MS)
        return () => {
          window.clearInterval(timer)
        }
      }, [refresh])

      React.useEffect(() => () => {
        if (copyTimerRef.current !== undefined) {
          window.clearTimeout(copyTimerRef.current)
          copyTimerRef.current = undefined
        }
      }, [])

      const setHostError = (host, message) => {
        setErrors((previous) => (previous[host] === message ? previous : { ...previous, [host]: message }))
      }
      const clearHostError = (host) => {
        setErrors((previous) => {
          if (previous[host] === undefined) return previous
          const next = { ...previous }
          delete next[host]
          return next
        })
      }
      const setHostNotice = (host, message) => {
        setNotices((previous) => ({ ...previous, [host]: message }))
      }
      const clearHostNotice = (host) => {
        setNotices((previous) => {
          if (previous[host] === undefined) return previous
          const next = { ...previous }
          delete next[host]
          return next
        })
      }
      const forgetHostState = (host) => {
        setErrors((previous) => {
          if (previous[host] === undefined) return previous
          const next = { ...previous }
          delete next[host]
          return next
        })
        setNotices((previous) => {
          if (previous[host] === undefined) return previous
          const next = { ...previous }
          delete next[host]
          return next
        })
        setConfirmingLocal((previous) => {
          if (previous[host] === undefined) return previous
          const next = { ...previous }
          delete next[host]
          return next
        })
        setConfirmKill((previous) => {
          if (previous[host] === undefined) return previous
          const next = { ...previous }
          delete next[host]
          return next
        })
      }

      const setHostBusy = (host, action) => {
        setBusy((previous) => ({ ...previous, [host]: action }))
      }
      const clearHostBusy = (host) => {
        setBusy((previous) => {
          if (previous[host] === undefined) return previous
          const next = { ...previous }
          delete next[host]
          return next
        })
      }

      /** Shared busy/error wrapper for one host action. */
      const runHostAction = async (host, action, work) => {
        if (runningRef.current[host] === true) return
        runningRef.current[host] = true
        setHostBusy(host, action)
        clearHostError(host)
        clearHostNotice(host)
        setPageNotice('')
        try {
          await work()
        } catch (error) {
          setExpanded((previous) => (previous[host] === true ? previous : { ...previous, [host]: true }))
          setHostError(host, errorMessage(error) || t('unknownError'))
          void refresh()
        } finally {
          runningRef.current[host] = false
          clearHostBusy(host)
        }
      }

      /** Probe one host; the only action allowed to run on its own after expanding. */
      const checkHost = async (host) => {
        if (checkingRef.current[host] === true) return
        checkingRef.current[host] = true
        setChecking((previous) => ({ ...previous, [host]: true }))
        try {
          const data = await post('check', { host })
          const report = normalizeReport(data && data.report, host)
          if (report === null) throw new Error(t('unknownError'))
          setReports((previous) => ({ ...previous, [host]: report }))
          clearHostError(host)
        } catch (error) {
          setHostError(host, errorMessage(error) || t('unknownError'))
        } finally {
          checkingRef.current[host] = false
          setChecking((previous) => {
            if (previous[host] === undefined) return previous
            const next = { ...previous }
            delete next[host]
            return next
          })
        }
      }

      const reportFor = (row) => {
        const cached = reports[row.host]
        return cached !== undefined ? cached : reportFromRow(row)
      }

      /** Auto-check a host only the first time its card opens. */
      const ensureChecked = (row) => {
        if (checkingRef.current[row.host] === true) return
        if (reportFor(row) !== null) return
        void checkHost(row.host)
      }

      const loadSessions = async (host, options = {}) => {
        const silent = options.silent === true
        setSessionLists((previous) => {
          const current = previous[host]
          if (silent && current !== undefined && Array.isArray(current.sessions)) return previous
          return { ...previous, [host]: { ...(current ?? {}), loading: true, error: '' } }
        })
        try {
          const data = await post('sessions', { host })
          setSessionLists((previous) => ({
            ...previous,
            [host]: {
              loading: false,
              error: '',
              sessions: Array.isArray(data.sessions) ? data.sessions : [],
              attached: Array.isArray(data.attached) ? data.attached : [],
            },
          }))
        } catch (error) {
          setSessionLists((previous) => ({
            ...previous,
            [host]: { loading: false, error: errorMessage(error) || t('unknownError'), sessions: [], attached: [] },
          }))
        }
      }

      const attachToSession = async (host, pid) => {
        setSessionBusy((previous) => ({ ...previous, [host]: true }))
        setAttachNotice(null)
        try {
          const data = await post('attachSession', { host, pid })
          setAttachNotice({ host, url: String(data.url ?? '') })
          if (mountedRef.current && data.url) {
            try {
              window.open(String(data.url), '_blank', 'noopener,noreferrer')
            } catch {
              // The URL is shown inline when the popup is blocked.
            }
          }
          void loadSessions(host)
        } catch (error) {
          setHostError(host, errorMessage(error) || t('unknownError'))
        } finally {
          setSessionBusy((previous) => ({ ...previous, [host]: false }))
        }
      }

      const toggleSessionSelected = (host, pid) => {
        setSessionSelection((previous) => {
          const list = Array.isArray(previous[host]) ? previous[host] : []
          return {
            ...previous,
            [host]: list.includes(pid) ? list.filter((value) => value !== pid) : [...list, pid],
          }
        })
      }

      const removeSessionEntries = (host, pids) => {
        setSessionLists((previous) => {
          const current = previous[host]
          if (current === undefined || !Array.isArray(current.sessions)) return previous
          return {
            ...previous,
            [host]: { ...current, sessions: current.sessions.filter((entry) => !pids.includes(Number(entry.pid))) },
          }
        })
      }

      const killSessions = async (host, pids) => {
        const targets = Array.isArray(pids) ? pids.filter((pid) => Number.isSafeInteger(pid) && pid > 0) : []
        if (targets.length === 0) return
        setSessionBusy((previous) => ({ ...previous, [host]: true }))
        removeSessionEntries(host, targets)
        setSessionSelection((previous) => ({ ...previous, [host]: [] }))
        for (const pid of targets) {
          try {
            await post('killSession', { host, pid })
          } catch (error) {
            setHostError(host, t('sessionKillError', { error: errorMessage(error) || t('unknownError') }))
          }
        }
        setSessionBusy((previous) => ({ ...previous, [host]: false }))
        void loadSessions(host, { silent: true })
      }

      const killSessionAt = async (host, pid) => {
        await killSessions(host, [pid])
      }

      const toggleCard = (row) => {
        const open = expanded[row.host] === true
        setExpanded((previous) => ({ ...previous, [row.host]: !open }))
        if (!open) {
          ensureChecked(row)
          void loadSessions(row.host)
        }
      }

      const connectHost = (host) => runHostAction(host, 'connect', async () => {
        const data = await post('connect', { host })
        const session = normalizeSession(data && data.session, host)
        if (session === null) throw new Error(t('unknownError'))
        setSessions((previous) => ({ ...previous, [host]: session }))
        setExpanded((previous) => (previous[host] === true ? previous : { ...previous, [host]: true }))
        void refresh()
        if (session.url === '') {
          setHostNotice(host, t('noticeConnected'))
        } else {
          let opened = null
          if (mountedRef.current) {
            try {
              opened = window.open(session.url, '_blank', 'noopener,noreferrer')
            } catch {
              opened = null
            }
          }
          setHostNotice(host, opened == null ? t('noticeConnectedManual') : t('noticeConnected'))
        }
        void checkHost(host)
      })

      const stopHost = (host) => runHostAction(host, 'disconnect', async () => {
        await post('disconnect', { host })
        setSessions((previous) => {
          if (previous[host] === undefined) return previous
          const next = { ...previous }
          delete next[host]
          return next
        })
        setHostNotice(host, t('noticeStopped'))
        void refresh()
      })

      /** Star or unstar one host, updating the cached list optimistically. */
      const toggleFavorite = async (row) => {
        const next = row.favorite !== true
        setFavoriteBusy((previous) => ({ ...previous, [row.host]: true }))
        clearHostError(row.host)
        try {
          await post('favorite', { host: row.host, favorite: next })
          setHosts((previous) => {
            const favorites = next
              ? [...new Set([...(previous.favorites ?? []), row.host])]
              : (previous.favorites ?? []).filter((entry) => entry !== row.host)
            return {
              ...previous,
              favorites,
              rows: previous.rows.map((entry) => (entry.host === row.host ? { ...entry, favorite: next } : entry)),
            }
          })
        } catch (error) {
          setHostError(row.host, errorMessage(error) || t('unknownError'))
          void refresh()
        } finally {
          setFavoriteBusy((previous) => {
            if (previous[row.host] === undefined) return previous
            const cleaned = { ...previous }
            delete cleaned[row.host]
            return cleaned
          })
        }
      }

      const killAllHost = (host) => {
        setConfirmKill((previous) => ({ ...previous, [host]: false }))
        void runHostAction(host, 'killAll', async () => {
          const data = await post('killAll', { host })
          const count = Number.isFinite(Number(data.killed)) ? Number(data.killed) : 0
          const pids = Array.isArray(data.pids) ? data.pids.map((pid) => String(pid)) : []
          setHostNotice(host, pids.length === 0
            ? t('noticeKilled', { count: String(count) })
            : t('noticeKilledPids', { count: String(count), pids: pids.join(', ') }))
          setSessions((previous) => {
            if (previous[host] === undefined) return previous
            const next = { ...previous }
            delete next[host]
            return next
          })
          // The sessions block is the thing that just lost every entry.
          setSessionLists((previous) => {
            if (previous[host] === undefined) return previous
            const next = { ...previous }
            delete next[host]
            return next
          })
          setSessionSelection((previous) => {
            if (previous[host] === undefined) return previous
            const next = { ...previous }
            delete next[host]
            return next
          })
          setAttachNotice((previous) => (previous !== null && previous.host === host ? null : previous))
          void loadSessions(host)
          void refresh()
          void checkHost(host)
        })
      }

      const updateRemoteHost = (host) => runHostAction(host, 'updateRemote', async () => {
        const data = await post('updateRemote', { host })
        const unchanged = data.unchanged === true
        const before = firstText(data.before) || t('unknown')
        const after = firstText(data.after) || t('unknown')
        setHostNotice(host, unchanged
          ? t('noticeRemoteUnchanged', { after })
          : t('noticeRemote', { before, after }))
        void refresh()
        void checkHost(host)
      })

      const updateLocalFor = (host) => {
        setConfirmingLocal((previous) => ({ ...previous, [host]: false }))
        void runHostAction(host, 'updateLocal', async () => {
          const data = await post('updateLocal', {})
          const unchanged = data.unchanged === true
          const before = firstText(data.before) || t('unknown')
          const after = firstText(data.after) || t('unknown')
          setHostNotice(host, unchanged
            ? t('noticeLocalUnchanged', { after })
            : t('noticeLocal', { before, after }))
          void refresh()
          void checkHost(host)
        })
      }

      const forgetHost = (host) => runHostAction(host, 'forget', async () => {
        await post('forget', { host })
        setExpanded((previous) => {
          if (previous[host] === undefined) return previous
          const next = { ...previous }
          delete next[host]
          return next
        })
        setSessions((previous) => {
          if (previous[host] === undefined) return previous
          const next = { ...previous }
          delete next[host]
          return next
        })
        forgetHostState(host)
        setCopiedHost((previous) => (previous === host ? '' : previous))
        setPageNotice(t('noticeForgotten', { host }))
        void refresh()
      })

      const runningInfo = async (host) => {
        const data = await post('sessions', { host })
        return {
          sessions: Array.isArray(data.sessions) ? data.sessions : [],
          processes: Array.isArray(data.processes) ? data.processes : [],
        }
      }

      const restartRemoteHost = async (host) => {
        setConfirmRestart((previous) => {
          if (previous[host] === undefined) return previous
          const next = { ...previous }
          delete next[host]
          return next
        })
        setRestartBusy((previous) => ({ ...previous, [host]: true }))
        try {
          await post('killAll', { host })
          const data = await post('connect', { host })
          const session = normalizeSession(data && data.session, host)
          if (session !== null) {
            setSessions((previous) => ({ ...previous, [host]: session }))
            setExpanded((previous) => (previous[host] === true ? previous : { ...previous, [host]: true }))
            if (session.url !== '' && mountedRef.current) {
              try {
                window.open(session.url, '_blank', 'noopener,noreferrer')
              } catch {
                // The URL is shown on the card when the popup is blocked.
              }
            }
          }
          setHostNotice(host, t('restarted', { host }))
          void refresh()
        } catch (error) {
          setHostError(host, errorMessage(error) || t('unknownError'))
        } finally {
          setRestartBusy((previous) => ({ ...previous, [host]: false }))
        }
      }

      const requestRestart = async (host, options = {}) => {
        if (restartBusy[host] === true) return
        try {
          const info = await runningInfo(host)
          if (info.processes.length > 0 || info.sessions.length > 0) {
            setConfirmRestart((previous) => ({ ...previous, [host]: info }))
            return
          }
          if (options.auto === true) {
            setHostNotice(host, t('syncedNoSession', { host }))
            return
          }
          await restartRemoteHost(host)
        } catch (error) {
          setHostError(host, errorMessage(error) || t('unknownError'))
        }
      }

      const installSyncTo = async (host) => {
        if (syncInstallBusy || host === '') return
        setSyncInstallBusy(true)
        setSyncInstallHost(host)
        setSyncInstallError('')
        setSyncInstallErrorHost('')
        setSyncInstallResult(null)
        try {
          const exported = await post('exportSync', {
            dir: syncDir,
            plugins: syncPlugins,
            registry: syncRegistry,
            settings: syncSettings === true,
            withoutOptions: syncWithoutOptions,
          })
          if (typeof exported.dir === 'string' && exported.dir !== '') setSyncDir(exported.dir)
          setSyncResult({
            dir: String(exported.dir ?? syncDir),
            plugins: Array.isArray(exported.plugins) ? exported.plugins : [],
            registry: Array.isArray(exported.registry) ? exported.registry : [],
          })
          const data = await post('syncInstall', {
            host,
            dir: exported.dir ?? syncDir,
            plugins: syncPlugins,
            registry: syncRegistry,
            settings: syncSettings === true,
            withoutOptions: syncWithoutOptions,
          })
          setSyncInstallResult({
            host: String(data.host ?? host),
            localVersion: data.localVersion,
            remoteVersion: data.remoteVersion,
            installed: Array.isArray(data.installed) ? data.installed : [],
            restartRequired: data.restartRequired === true,
          })
          void refresh()
          if (data.restartRequired === true) {
            void requestRestart(host, { auto: true })
          }
        } catch (error) {
          setSyncInstallError(errorMessage(error) || t('unknownError'))
          setSyncInstallErrorHost(host)
        } finally {
          setSyncInstallBusy(false)
          setSyncInstallHost('')
        }
      }

      const pullFromHost = async (host) => {
        setConfirmPull((previous) => ({ ...previous, [host]: false }))
        if (pullBusy) return
        setPullBusy(true)
        setPullError('')
        setPullErrorHost('')
        setPullResult(null)
        try {
          const data = await post('syncPull', {
            host,
            settings: syncSettings === true,
            withoutOptions: syncWithoutOptions,
          })
          setPullResult({
            host,
            results: Array.isArray(data.results) ? data.results : [],
            registry: Array.isArray(data.registry) ? data.registry : [],
            settingsApplied: data.settingsApplied === true,
            changed: data.changed === true,
          })
          void refresh()
        } catch (error) {
          setPullError(errorMessage(error) || t('unknownError'))
          setPullErrorHost(host)
        } finally {
          setPullBusy(false)
        }
      }

      const toggleName = (list, setList, name) => {
        setList(list.includes(name) ? list.filter((entry) => entry !== name) : [...list, name])
      }

      const toggleOption = (name) => {
        setSyncWithoutOptions((previous) => (previous.includes(name)
          ? previous.filter((entry) => entry !== name)
          : [...previous, name]))
      }

      const exportSync = async () => {
        if (syncBusy) return
        if (syncPlugins.length === 0 && syncRegistry.length === 0 && syncSettings !== true) {
          setSyncError(t('syncNothing'))
          return
        }
        setSyncBusy(true)
        setSyncError('')
        setSyncResult(null)
        try {
          const data = await post('exportSync', {
            dir: syncDir,
            plugins: syncPlugins,
            registry: syncRegistry,
            settings: syncSettings === true,
            withoutOptions: syncWithoutOptions,
          })
          setSyncResult({
            dir: String(data.dir ?? syncDir),
            plugins: Array.isArray(data.plugins) ? data.plugins : [],
            registry: Array.isArray(data.registry) ? data.registry : [],
          })
          if (typeof data.dir === 'string' && data.dir !== '') setSyncDir(data.dir)
        } catch (error) {
          setSyncError(errorMessage(error) || t('unknownError'))
        } finally {
          setSyncBusy(false)
        }
      }

      const addHost = async () => {
        if (addBusy) return
        const host = draft.trim()
        if (host === '') {
          setAddError(t('needHost'))
          return
        }
        setAddBusy(true)
        setAddError('')
        setPageNotice('')
        try {
          const data = await post('remember', { host })
          const saved = Array.isArray(data.saved) ? data.saved.filter((value) => typeof value === 'string') : []
          setHosts((previous) => ({ ...previous, saved }))
          setDraft('')
          setPageNotice(t('noticeRemembered', { host }))
          void refresh()
        } catch (error) {
          setAddError(errorMessage(error) || t('unknownError'))
        } finally {
          setAddBusy(false)
        }
      }

      const manualRefresh = async () => {
        if (manualRefreshing) return
        setManualRefreshing(true)
        await refresh()
        setManualRefreshing(false)
      }

      const copyHostUrl = async (host, url) => {
        try {
          if (typeof navigator === 'undefined' || navigator.clipboard === undefined
            || typeof navigator.clipboard.writeText !== 'function') {
            throw new Error('clipboard unavailable')
          }
          await navigator.clipboard.writeText(url)
          setCopiedHost(host)
          if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current)
          copyTimerRef.current = window.setTimeout(() => {
            setCopiedHost('')
            copyTimerRef.current = undefined
          }, COPY_FEEDBACK_MS)
        } catch {
          setHostError(host, t('copyFailed'))
        }
      }

      const renderFact = (name, value) => h(React.Fragment, { key: name },
        h('dt', { style: styles.factName }, name),
        h('dd', { style: styles.factValue }, value))

      const renderUrl = (row, url) => h('div', { style: styles.urlBox },
        h('p', { style: styles.url }, url),
        h('div', { style: styles.actions },
          h('a', {
            href: url,
            target: '_blank',
            rel: 'noopener noreferrer',
            style: styles.link,
          }, t('openRemote')),
          h('button', {
            type: 'button',
            style: styles.quiet,
            onClick: () => {
              void copyHostUrl(row.host, url)
            },
          }, copiedHost === row.host ? t('copied') : t('copyUrl'))),
        h('p', { style: styles.meta }, t('urlHint')))

      const pullStatusText = (entry) => {
        if (entry.status === 'unchanged') return t('pullUnchanged')
        if (entry.status === 'updated') {
          return t('pullUpdated', {
            from: String(entry.from ?? '').slice(0, 8),
            to: String(entry.to ?? '').slice(0, 8),
          })
        }
        if (entry.status === 'ahead') {
          return t('pullAhead', {
            local: String(entry.local ?? '').slice(0, 8),
            remote: String(entry.remote ?? '').slice(0, 8),
          })
        }
        if (entry.status === 'cloned') return t('pullCloned', { path: String(entry.path ?? '') })
        if (entry.status === 'conflict') return t('pullConflict', { reason: String(entry.error ?? '') })
        return String(entry.error ?? t('unknownError'))
      }

      const describeHomebrewed = (entry) => {
        if (entry.kind !== 'git') return t('syncNoGit')
        const facts = `${String(entry.repo ?? '')} @ ${String(entry.commit ?? '').slice(0, 8)}`
        return entry.dirty === true ? `${facts} · ${t('syncDirty')}` : facts
      }

      /** The per-host sync block, shown under the action row of an expanded card. */
      const renderSessions = (row) => {
        if (!(hosts.capabilities ?? []).includes('sessions')) return null
        if (row.sshOk === false) return null
        const list = sessionLists[row.host]
        const busy = sessionBusy[row.host] === true
        const selected = Array.isArray(sessionSelection[row.host]) ? sessionSelection[row.host] : []
        const notice = attachNotice !== null && attachNotice.host === row.host ? attachNotice : null
        return h('div', { style: styles.syncBox },
          h('div', { style: styles.syncHeader },
            h('span', { style: styles.syncTitle }, t('sessionsTitle', { host: row.host })),
            h('span', { style: styles.spacer }),
            h('button', {
              type: 'button',
              style: styles.quiet,
              disabled: busy,
              onClick: () => {
                void loadSessions(row.host)
              },
            }, t('sessionsRefresh')),
            selected.length > 0
              ? h('button', {
                type: 'button',
                style: styles.quietDanger,
                disabled: busy,
                onClick: () => { void killSessions(row.host, selected) },
              }, t('sessionsKillSelected', { count: String(selected.length) }))
              : null,
            h('button', {
              type: 'button',
              style: styles.quiet,
              disabled: busy || restartBusy[row.host] === true,
              onClick: () => { void requestRestart(row.host) },
            }, restartBusy[row.host] === true ? t('restarting') : t('restartRemote')),
            (hosts.capabilities ?? []).includes('killAll')
              ? h('button', {
                type: 'button',
                style: styles.quietDanger,
                disabled: busy,
                onClick: () => {
                  setConfirmKill((previous) => ({ ...previous, [row.host]: true }))
                },
              }, t('killAll'))
              : null),
          list === undefined || list.loading === true
            ? h('p', { style: styles.meta }, t('sessionsLoading'))
            : list.error !== ''
              ? h('p', { style: styles.alert }, list.error)
              : list.sessions.length === 0
                ? h('p', { style: styles.meta }, t('sessionsEmpty'))
                : h('div', { style: styles.checkList },
                  list.sessions.map((entry) => h('div', { key: `s:${String(entry.pid)}`, style: styles.checkRow },
                    h('input', {
                      type: 'checkbox',
                      checked: selected.includes(Number(entry.pid)),
                      style: { accentColor: 'var(--dsw-alias-brand-primary)' },
                      'aria-label': t('sessionsSelect', { pid: String(entry.pid) }),
                      onChange: () => { toggleSessionSelected(row.host, Number(entry.pid)) },
                    }),
                    h('span', { style: styles.checkLabel }, `pid ${String(entry.pid)}`),
                    h('span', { style: styles.checkMeta }, `${entry.port === null || entry.port === undefined ? '' : `:${String(entry.port)} · `}${entry.persistent === true ? t('sessionsPersistentTag') : t('sessionsEphemeralTag')}${typeof entry.startedAt === 'number' ? ` · ${new Date(entry.startedAt).toLocaleTimeString()}` : ''}`),
                    h('span', { style: styles.spacer }),
                    h('button', {
                      type: 'button',
                      style: styles.button,
                      disabled: busy,
                      onClick: () => { void attachToSession(row.host, Number(entry.pid)) },
                    }, t('sessionsAttach')),
                    h('button', {
                      type: 'button',
                      style: styles.quietDanger,
                      onClick: () => { void killSessionAt(row.host, Number(entry.pid)) },
                    }, t('sessionsKill'))))),
          confirmRestart[row.host] !== undefined
            ? h('div', { style: styles.confirm },
              h('p', { style: styles.confirmText }, t('restartWarning', {
                host: row.host,
                count: String(confirmRestart[row.host].sessions.length > 0
                  ? confirmRestart[row.host].sessions.length
                  : confirmRestart[row.host].processes.length),
              })),
              h('p', { style: styles.meta }, confirmRestart[row.host].sessions.length > 0
                ? confirmRestart[row.host].sessions.map((entry) => `pid ${String(entry.pid)}${entry.port ? ` :${String(entry.port)}` : ''}`).join(', ')
                : `pids ${confirmRestart[row.host].processes.join(', ')}`),
              h('div', { style: styles.actions },
                h('button', {
                  type: 'button',
                  style: styles.button,
                  disabled: restartBusy[row.host] === true,
                  onClick: () => {
                    setConfirmRestart((previous) => {
                      const next = { ...previous }
                      delete next[row.host]
                      return next
                    })
                  },
                }, t('cancel')),
                h('button', {
                  type: 'button',
                  style: styles.quietDanger,
                  disabled: restartBusy[row.host] === true,
                  onClick: () => { void restartRemoteHost(row.host) },
                }, restartBusy[row.host] === true ? t('restarting') : t('restartAnyway'))))
            : null,
          notice !== null
            ? h('p', { style: styles.meta },
              t('sessionAttachOpened', { url: notice.url }),
              ' ',
              h('a', { href: notice.url, target: '_blank', rel: 'noreferrer', style: { color: 'var(--dsw-alias-brand-primary)' } }, notice.url))
            : null)
      }

      const renderSyncToHost = (row) => {
        if (!syncCapable) return null
        const busy = syncInstallBusy && syncInstallHost === row.host
        const result = syncInstallResult !== null && syncInstallResult.host === row.host ? syncInstallResult : null
        const hostError = syncInstallError !== '' && syncInstallErrorHost === row.host ? syncInstallError : ''
        return h('div', { style: styles.syncBox },
          h('div', { style: styles.syncGroupHead },
            h('span', { style: styles.syncGroupTitle }, t('syncToHostTitle', { host: row.host })),
            h('button', {
              type: 'button',
              style: styles.quiet,
              disabled: syncBusy || syncInstallBusy,
              onClick: () => {
                void exportSync()
              },
            }, syncBusy ? t('syncExporting') : t('syncExport'))),
          syncInfo === null
            ? h('p', { style: styles.meta, role: 'status' }, t('loading'))
            : h(React.Fragment, null,
              syncGroup(
                t('syncHomebrewed'),
                Array.isArray(syncInfo.homebrewed) ? syncInfo.homebrewed : [],
                syncPlugins,
                setSyncPlugins,
                '',
                describeHomebrewed,
                (entry) => entry.kind === 'git',
              ),
              syncGroup(
                t('syncRegistry'),
                Array.isArray(syncInfo.web) ? syncInfo.web : [],
                syncRegistry,
                setSyncRegistry,
                t('syncRegistryNote'),
                (entry) => String(entry.version ?? ''),
              ),
              h('label', { style: styles.checkRow },
                h('input', {
                  type: 'checkbox',
                  checked: syncSettings === true,
                  disabled: syncBusy || syncInstallBusy,
                  style: { accentColor: 'var(--dsw-alias-brand-primary)' },
                  onChange: () => {
                    setSyncSettings((value) => value !== true)
                  },
                }),
                h('span', { style: styles.checkLabel }, t('syncSettingsToggle')),
                h('span', { style: styles.checkMeta }, 'settings/cordis.patch.yml'))),
          syncDir === '' ? null : h('p', { style: styles.meta }, t('syncDirMeta', { dir: syncDir })),
          h('div', { style: styles.addRow },
            h('button', {
              type: 'button',
              style: styles.primary,
              disabled: syncBusy || syncInstallBusy || syncInfo === null,
              onClick: () => {
                void installSyncTo(row.host)
              },
            }, busy ? t('syncingHost') : t('syncToHost')),
            h('button', {
              type: 'button',
              style: styles.button,
              disabled: pullBusy || syncInfo === null,
              onClick: () => {
                setConfirmPull((previous) => ({ ...previous, [row.host]: true }))
              },
            }, pullBusy ? t('pulling') : t('pullFromHost'))),
          confirmPull[row.host] === true
            ? h('div', { style: styles.confirm },
              h('p', { style: styles.confirmText }, t('pullConfirm', { host: row.host })),
              h('div', { style: styles.actions },
                h('button', {
                  type: 'button',
                  style: styles.button,
                  disabled: pullBusy,
                  onClick: () => {
                    setConfirmPull((previous) => ({ ...previous, [row.host]: false }))
                  },
                }, t('cancel')),
                h('button', {
                  type: 'button',
                  style: styles.primary,
                  disabled: pullBusy,
                  onClick: () => {
                    void pullFromHost(row.host)
                  },
                }, t('pullConfirmButton'))))
            : null,
          pullResult !== null && pullResult.host === row.host
            ? h('div', { style: styles.hintBox },
              h('p', { style: styles.confirmText }, t('pullDone', { host: row.host })),
              pullResult.results.map((entry) => h('p', {
                key: `pull:${entry.name}`,
                style: entry.ok === true ? styles.meta : styles.alert,
              }, `${entry.ok === true ? '✓' : '✗'} ${String(entry.name)} — ${pullStatusText(entry)}`)),
              pullResult.registry.filter((entry) => entry.differs === true).map((entry) => h('p', {
                key: `pull-registry:${entry.name}`,
                style: styles.meta,
              }, t('pullRegistry', {
                name: entry.name,
                local: String(entry.local ?? ''),
                remote: String(entry.remote ?? ''),
              }))),
              pullResult.settingsApplied === true ? h('p', { style: styles.meta }, t('pullSettings')) : null,
              pullResult.changed !== true ? h('p', { style: styles.meta }, t('pullNoChanges')) : null)
            : null,
          pullError !== '' && pullErrorHost === row.host
            ? h('p', { style: styles.alert, role: 'alert' }, `${t('errorLabel')}: ${pullError}`)
            : null,
          syncResult !== null
            ? h(React.Fragment, null,
              h('p', { style: styles.meta }, t('syncDone', { dir: syncResult.dir })),
              h('p', { style: styles.meta }, t('syncCounts', {
                plugins: String(syncResult.plugins.length),
                web: String(syncResult.registry.length),
              })))
            : null,
          result !== null
            ? h('div', { style: styles.hintBox },
              h('p', { style: styles.confirmText }, t('syncInstallDone', { host: result.host })),
              (result.localVersion || result.remoteVersion) && result.localVersion !== result.remoteVersion
                ? h('p', { style: styles.meta }, t('syncVersions', {
                  local: String(result.localVersion ?? '?'),
                  remote: String(result.remoteVersion ?? '?'),
                }))
                : null,
              result.installed.some((entry) => entry.authFailed === true)
                ? h('p', { style: styles.alert, role: 'alert' }, t('syncAuthFlag', { host: result.host }))
                : null,
              result.installed.map((entry) => {
                const short = (commit) => (typeof commit === 'string' && commit !== '' ? commit.slice(0, 7) : '')
                const detail = entry.ok !== true
                  ? ` — ${String(entry.error ?? '')}`
                  : entry.from !== null && entry.from !== undefined && entry.to !== null && entry.to !== undefined && entry.from !== entry.to
                    ? ` — ${t('syncCommitMove', { from: short(entry.from), to: short(entry.to) })}`
                    : entry.to !== null && entry.to !== undefined
                      ? ` — ${t('syncCommitAt', { commit: short(entry.to) })}`
                      : ''
                return h('p', {
                  key: `${entry.kind ?? 'plugin'}:${entry.name}`,
                  style: entry.ok === true ? styles.meta : styles.alert,
                }, `${entry.ok === true ? '✓' : '✗'} ${String(entry.name)}${detail}`)
              }),
              result.restartRequired === true
                ? h('p', { style: styles.meta }, t('syncRestart', { host: result.host }))
                : null)
            : null,
          hostError !== ''
            ? h('p', { style: styles.alert, role: 'alert' }, `${t('errorLabel')}: ${hostError}`)
            : null,
          h('p', { style: styles.meta }, t('syncNote')))
      }

      const renderPanel = (row, report, session) => {
        const busyAction = busy[row.host]
        const isChecking = checking[row.host] === true
        const disabled = busyAction !== undefined || isChecking
        const confirming = confirmingLocal[row.host] === true
        const localVersion = firstText(report !== null ? report.localVersion : '', row.localVersion)
        const localReason = firstText(report !== null ? report.localReason : '', row.localReason)
        const remoteVersion = firstText(report !== null ? report.remoteVersion : '', row.remoteVersion)
        const remoteInstalled = report !== null && typeof report.remoteInstalled === 'boolean'
          ? report.remoteInstalled
          : row.remoteInstalled
        const sshKnown = report !== null && typeof report.sshOk === 'boolean' ? report.sshOk : row.sshOk
        const comparison = firstText(report !== null ? report.comparison : '', row.comparison) || 'unknown'
        const checked = report !== null || typeof row.checkedAt === 'number'
        const sshError = firstText(report !== null ? report.sshError : '')
        const channel = firstText(report !== null ? report.channel : '', row.channel)
        const canUpdate = report !== null && typeof report.canUpdate === 'boolean' ? report.canUpdate : row.canUpdate
        const updateHint = firstText(report !== null ? report.updateHint : '', row.updateHint)
        const installHints = report !== null ? report.installHints : row.installHints
        const installPath = firstText(report !== null ? report.installPath : '', row.installPath)
        const installed = remoteInstalled !== false
        const confirmingKill = confirmKill[row.host] === true
        const localText = localVersion !== '' ? localVersion : (localReason !== '' ? localReason : t('unknown'))
        const remoteText = remoteVersion !== '' ? remoteVersion : (remoteInstalled === false ? t('notInstalled') : t('unknown'))
        const sshText = sshKnown === true ? t('sshReachable') : (sshKnown === false ? t('sshFailed') : t('unknown'))
        const sourceText = row.source === 'saved' ? t('sourceSaved') : t('sourceSshConfig')
        const url = session !== null && session.url !== '' ? session.url : firstText(row.url)
        const sessionError = session !== null ? session.error : ''
        const hasSession = session !== null
        const sessionActive = session !== null && (session.state === 'starting' || session.state === 'connected')
        const versionForCompare = remoteVersion !== '' ? remoteVersion : t('unknown')
        const localForCompare = localVersion !== '' ? localVersion : t('unknown')
        let statusText = t('comparisonUnknown')
        let statusTone = 'idle'
        if (!installed && checked) {
          statusText = t('notInstalledHelp')
          statusTone = 'warn'
        } else if (comparison === 'same') {
          statusText = t('inSync', { version: versionForCompare })
          statusTone = 'success'
        } else if (comparison === 'local-newer') {
          statusText = t('remoteOlder', { remote: versionForCompare, local: localForCompare })
          statusTone = 'warn'
        } else if (comparison === 'local-older') {
          statusText = t('localOlder', { remote: versionForCompare, local: localForCompare })
          statusTone = 'warn'
        } else if (localVersion === '') {
          statusText = t('comparisonNoLocal')
          statusTone = 'warn'
        } else if (!checked) {
          statusText = t('comparisonNotChecked')
        }
        if (sessionError !== '') statusTone = 'error'
        const needsRemoteUpdate = installed && comparison === 'local-newer'
        const updateBlocked = needsRemoteUpdate && canUpdate === false
        const needsLocalUpdate = comparison === 'local-older'
        const hostError = errors[row.host]
        const hostNotice = notices[row.host]
        const panelId = `remote-dsh-panel-${hostSlug(row.host)}`
        return h('div', {
          id: panelId,
          role: 'region',
          'aria-label': t('panelLabel', { host: row.host }),
          style: styles.panel,
        },
          isChecking ? h('p', { style: styles.meta, role: 'status' }, t('checking')) : null,
          h('dl', { style: styles.facts },
            renderFact(t('factLocal'), localText),
            renderFact(t('factRemote'), remoteText),
            renderFact(t('factSsh'), sshText),
            channel !== '' ? renderFact(t('factChannel'), channelLabel(t, channel)) : null,
            installPath !== '' ? renderFact(t('factPath'), installPath) : null,
            renderFact(t('factSource'), sourceText)),
          h('p', { style: styles.statusLine },
            h('span', {
              style: { ...styles.dot, marginTop: '6px', background: toneColor(statusTone) },
              'aria-hidden': 'true',
            }),
            h('span', null, statusText)),
          sshKnown === false && sshError !== ''
            ? h('p', { style: styles.alert, role: 'alert' }, t('sshFailedDetail', { error: sshError }))
            : null,
          sessionError !== ''
            ? h('p', { style: styles.alert, role: 'alert' }, t('sessionError', { error: sessionError }))
            : null,
          hostError !== undefined
            ? h('p', { style: styles.alert, role: 'alert' }, `${t('errorLabel')}: ${hostError}`)
            : null,
          hostNotice !== undefined
            ? h('p', { style: styles.notice, role: 'status' }, hostNotice)
            : null,
          !installed && checked ? h('div', { style: styles.hintBox },
            h('p', { style: styles.confirmText }, t('installHintsLabel')),
            (installHints ?? []).map((hint) => h('p', { key: hint, style: styles.hintCode }, hint))) : null,
          updateBlocked ? h('p', { style: styles.hintText }, updateHint !== '' ? updateHint : t('updateHintFallback')) : null,
          url !== '' ? renderUrl(row, url) : null,
          h('div', { style: styles.actions },
            h('button', {
              type: 'button',
              style: styles.primary,
              disabled: disabled || sessionActive || sshKnown === false || !installed,
              title: !installed ? t('notInstalledShort') : sshKnown === false ? t('sshUnavailableHint') : undefined,
              onClick: () => {
                void connectHost(row.host)
              },
            }, busyAction === 'connect' ? t('connecting') : t('connect')),
            h('button', {
              type: 'button',
              style: styles.button,
              disabled,
              onClick: () => {
                void checkHost(row.host)
              },
            }, isChecking || busyAction === 'check' ? t('checking') : t('check')),
            needsRemoteUpdate && !updateBlocked
              ? h('button', {
                type: 'button',
                style: styles.button,
                disabled,
                onClick: () => {
                  void updateRemoteHost(row.host)
                },
              }, busyAction === 'updateRemote'
                ? t('updatingRemote')
                : (remoteInstalled === false ? t('installRemote') : t('updateRemote')))
              : null,
            needsLocalUpdate && !confirming
              ? h('button', {
                type: 'button',
                style: styles.button,
                disabled,
                onClick: () => {
                  setConfirmingLocal((previous) => ({ ...previous, [row.host]: true }))
                },
              }, busyAction === 'updateLocal' ? t('updatingLocal') : t('updateLocal'))
              : null,
            hasSession
              ? h('button', {
                type: 'button',
                style: styles.quiet,
                disabled,
                onClick: () => {
                  void stopHost(row.host)
                },
              }, busyAction === 'disconnect' ? t('stopping') : t('stop'))
              : null,
            h('span', { style: styles.spacer }),
            row.source === 'saved'
              ? h('button', {
                type: 'button',
                style: styles.quiet,
                disabled,
                onClick: () => {
                  void forgetHost(row.host)
                },
              }, busyAction === 'forget' ? t('forgetting') : t('forget'))
              : null),
          renderSessions(row),
          renderSyncToHost(row),
          confirming
            ? h('div', { style: styles.confirm },
              h('p', { style: styles.confirmText }, t('confirmLocal')),
              h('div', { style: styles.actions },
                h('button', {
                  type: 'button',
                  style: styles.button,
                  disabled,
                  onClick: () => {
                    setConfirmingLocal((previous) => ({ ...previous, [row.host]: false }))
                  },
                }, t('cancel')),
                h('button', {
                  type: 'button',
                  style: styles.primary,
                  disabled,
                  onClick: () => {
                    updateLocalFor(row.host)
                  },
                }, busyAction === 'updateLocal' ? t('updatingLocal') : t('confirmNow'))))
            : null,
          confirmingKill
            ? h('div', { style: styles.confirm },
              h('p', { style: styles.confirmText }, t('killAllBody', { host: row.host })),
              h('div', { style: styles.actions },
                h('button', {
                  type: 'button',
                  style: styles.button,
                  disabled,
                  onClick: () => {
                    setConfirmKill((previous) => ({ ...previous, [row.host]: false }))
                  },
                }, t('cancel')),
                h('button', {
                  type: 'button',
                  style: styles.danger,
                  disabled,
                  onClick: () => {
                    killAllHost(row.host)
                  },
                }, busyAction === 'killAll' ? t('stoppingAll') : t('killAllConfirm'))))
            : null)
      }

      const renderCard = (row) => {
        const report = reportFor(row)
        const session = sessionFor(row, sessions[row.host])
        const open = expanded[row.host] === true
        const busyAction = busy[row.host]
        const isChecking = checking[row.host] === true
        const disabled = busyAction !== undefined
        const remoteVersion = firstText(report !== null ? report.remoteVersion : '', row.remoteVersion)
        const remoteInstalled = report !== null && typeof report.remoteInstalled === 'boolean'
          ? report.remoteInstalled
          : row.remoteInstalled
        const checked = report !== null || typeof row.checkedAt === 'number'
        let versionText = t('notChecked')
        if (remoteVersion !== '') versionText = `DSH ${remoteVersion}`
        else if (checked && remoteInstalled === false) versionText = t('notInstalledShort')
        const sshKnown = report !== null && typeof report.sshOk === 'boolean' ? report.sshOk : row.sshOk
        const panelId = `remote-dsh-panel-${hostSlug(row.host)}`
        const hasSession = session !== null
        const stateText = stateLabel(t, row.state)
        const headerAction = row.state === 'connected' || row.state === 'starting'
          ? 'stop'
          : row.state === 'failed' ? 'retry' : 'connect'
        return h('div', { key: row.host, style: styles.card },
          h('div', { className: 'dsh-remote-hosts-head', style: styles.cardHead },
            favoritesCapable
              ? h('button', {
                type: 'button',
                className: 'dsh-remote-hosts-star',
                style: row.favorite ? styles.starActive : styles.star,
                disabled: favoriteBusy[row.host] === true,
                'aria-pressed': row.favorite === true,
                'aria-label': row.favorite
                  ? t('favoriteRemove', { host: row.host })
                  : t('favoriteAdd', { host: row.host }),
                title: row.favorite
                  ? t('favoriteRemove', { host: row.host })
                  : t('favoriteAdd', { host: row.host }),
                onClick: (event) => {
                  event.stopPropagation()
                  void toggleFavorite(row)
                },
              }, row.favorite ? '★' : '☆')
              : null,
            h('button', {
              type: 'button',
              style: styles.toggle,
              'aria-expanded': open,
              'aria-controls': panelId,
              'aria-label': `${row.host} — ${stateText}, ${versionText}`,
              onClick: () => {
                toggleCard(row)
              },
            },
              h('span', {
                style: { ...styles.chevron, transform: open ? 'rotate(90deg)' : 'none' },
                'aria-hidden': 'true',
              }, '›'),
              h('span', {
                style: { ...styles.dot, background: stateColor(row.state) },
                'aria-hidden': 'true',
              }),
              h('span', { style: styles.hostName }, row.host),
              h('span', { style: styles.versionLabel }, t('stateVersion', { state: stateText, version: versionText }))),
            h('button', {
              type: 'button',
              style: styles.compact,
              disabled,
              'aria-label': headerAction === 'stop'
                ? t('ariaStopHost', { host: row.host })
                : t('ariaConnectHost', { host: row.host }),
              onClick: (event) => {
                event.stopPropagation()
                if (disabled) return
                if (headerAction === 'stop') {
                  void stopHost(row.host)
                } else if (checked && remoteInstalled === false) {
                  // Nothing to connect to: reveal the warning instead of failing silently.
                  setExpanded((previous) => (previous[row.host] === true ? previous : { ...previous, [row.host]: true }))
                  ensureChecked(row)
                } else {
                  void connectHost(row.host)
                }
              },
            }, busyAction === 'connect'
              ? t('connecting')
              : busyAction === 'disconnect'
                ? t('stopping')
                : headerAction === 'stop'
                  ? t('stop')
                  : headerAction === 'retry' ? t('retry') : t('connect'))),
          open ? renderPanel(row, report, session) : null)
      }

      const configPath = hosts.sshConfig.path !== '' ? hosts.sshConfig.path : t('defaultConfigPath')
      const loadFailed = hosts.failed === true
      const loadError = loadFailed ? (hosts.error !== '' ? hosts.error : t('unknownError')) : ''
      const loading = hosts.loading
      const rows = hosts.rows
      const sshConfigError = hosts.sshConfig.error

      const addBlock = h('div', { style: styles.addBlock },
        h('label', { style: styles.label, htmlFor: `${idBase}-host-input` }, t('hostLabel')),
        h('div', { style: styles.addRow },
          h('input', {
            id: `${idBase}-host-input`,
            style: styles.input,
            value: draft,
            placeholder: t('hostPlaceholder'),
            spellCheck: false,
            autoComplete: 'off',
            onChange: (event) => {
              setDraft(event.target.value)
            },
            onKeyDown: (event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void addHost()
              }
            },
          }),
          h('button', {
            type: 'button',
            style: styles.button,
            disabled: addBusy,
            onClick: () => {
              void addHost()
            },
          }, addBusy ? t('adding') : t('add'))),
        h('p', { style: styles.meta }, t('configPath', { path: configPath })),
        sshConfigError !== ''
          ? h('p', { style: styles.alert, role: 'alert' }, t('configError', { error: sshConfigError }))
          : null,
        addError !== ''
          ? h('p', { style: styles.alert, role: 'alert' }, `${t('errorLabel')}: ${addError}`)
          : null)

      const errorBlock = loadFailed
        ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
          h('p', { style: styles.alert, role: 'alert' }, t('loadError', { error: loadError })),
          h('div', { style: styles.actions },
            h('button', {
              type: 'button',
              style: styles.button,
              disabled: manualRefreshing,
              onClick: () => {
                void manualRefresh()
              },
            }, manualRefreshing ? t('refreshing') : t('retry'))))
        : null

      const emptyBlock = h('div', { style: styles.empty },
        h('p', { style: styles.emptyTitle }, t('emptyTitle')),
        h('p', { style: styles.meta }, t('emptyBody', { path: configPath })),
        h('pre', { style: styles.code }, t('emptyExample')),
        h('div', { style: styles.actions },
          h('button', {
            type: 'button',
            style: styles.button,
            disabled: manualRefreshing,
            onClick: () => {
              void manualRefresh()
            },
          }, manualRefreshing ? t('refreshing') : t('refresh'))))

      const trimmedFilter = filter.trim().toLowerCase()
      const rank = (row) => (row.favorite === true ? 0 : 10)
        + (row.state === 'connected' || row.state === 'starting' ? 0 : row.state === 'failed' ? 1 : 2)
      const orderedRows = rows
        .map((row, index) => ({ row, index }))
        .sort((left, right) => (rank(left.row) - rank(right.row)) || (left.index - right.index))
        .map((entry) => entry.row)
      const visibleRows = trimmedFilter === ''
        ? orderedRows
        : orderedRows.filter((row) => row.host.toLowerCase().includes(trimmedFilter))

      let content
      if (loading && rows.length === 0) {
        content = h('p', { style: styles.meta, role: 'status' }, t('loading'))
      } else if (rows.length > 0) {
        content = h('div', { style: styles.list },
          rows.length > 6
            ? h('div', { style: styles.filterRow },
              h('input', {
                id: `${idBase}-filter`,
                style: styles.input,
                value: filter,
                placeholder: t('filterPlaceholder'),
                'aria-label': t('filterPlaceholder'),
                spellCheck: false,
                autoComplete: 'off',
                onChange: (event) => {
                  setFilter(event.target.value)
                },
              }))
            : null,
          errorBlock,
          visibleRows.map((row) => renderCard(row)),
          visibleRows.length === 0 ? h('p', { style: styles.meta }, t('noMatches')) : null)
      } else if (loadFailed) {
        content = errorBlock
      } else {
        content = emptyBlock
      }


      /** One checkbox group of the sync bundle. */
      function syncGroup(title, entries, selected, setSelected, note, describe, selectable = () => true) {
        return h('div', { style: styles.syncGroup },
        h('div', { style: styles.syncGroupHead },
          h('span', { style: styles.syncGroupTitle }, title),
          h('button', {
            type: 'button',
            style: styles.quiet,
            disabled: syncBusy,
            onClick: () => {
              setSelected(entries.filter((entry) => selectable(entry)).map((entry) => entry.name))
            },
          }, t('syncAll')),
          h('button', {
            type: 'button',
            style: styles.quiet,
            disabled: syncBusy,
            onClick: () => {
              setSelected([])
            },
          }, t('syncNone'))),
        entries.length === 0
          ? h('p', { style: styles.meta }, t('syncEmpty'))
          : entries.map((entry) => h('div', { key: entry.name, style: styles.checkRow },
            h('label', { style: styles.checkMain },
              h('input', {
                type: 'checkbox',
                checked: selectable(entry) && selected.includes(entry.name),
                disabled: syncBusy || !selectable(entry),
                style: { accentColor: 'var(--dsw-alias-brand-primary)' },
                onChange: () => {
                  toggleName(selected, setSelected, entry.name)
                },
              }),
              h('span', { style: styles.checkLabel }, entry.name)),
            h('span', { style: styles.checkMeta }, describe(entry)),
            entry.hasOptions === true
              ? h('label', { style: styles.optionRow, title: t('syncOptionsHint') },
                h('input', {
                  type: 'checkbox',
                  checked: !syncWithoutOptions.includes(entry.name),
                  disabled: syncBusy || syncInstallBusy,
                  style: { accentColor: 'var(--dsw-alias-brand-primary)' },
                  onChange: () => {
                    toggleOption(entry.name)
                  },
                }),
                h('span', { style: styles.optionLabel }, t('syncOptions'))) : null)),
        note === '' ? null : h('p', { style: styles.meta }, note))
      }

      return h('section', { style: styles.page, 'aria-labelledby': `${idBase}-heading` },
        h('style', null,
          '.dsh-remote-hosts-head:hover{background:var(--dsw-alias-interactive-bg-hover)}'
          + '.dsh-remote-hosts-star:hover{background:var(--dsw-alias-interactive-bg-hover)}'
          + '.dsh-remote-hosts-head{border-radius:var(--dsw-radius-lg);transition:background 120ms ease}'),
        h('div', { style: styles.header },
          h('h2', { id: `${idBase}-heading`, style: styles.title }, t('title')),
          h('p', { style: styles.lead }, t('lead'))),
        addBlock,
        pageNotice !== ''
          ? h('p', { style: styles.notice, role: 'status' }, pageNotice)
          : null,
        h('div', { style: styles.sectionHead },
          h('h3', { style: styles.sectionTitle }, t('hostsTitle')),
          h('button', {
            type: 'button',
            style: styles.quiet,
            disabled: manualRefreshing,
            onClick: () => {
              void manualRefresh()
            },
          }, manualRefreshing ? t('refreshing') : t('refresh'))),
        content,
        h('p', { style: styles.footer }, t('footer')))
    }


    /**
     * A minimal shared open/closed flag for the composer chip and the overlay.
     * The two surfaces are separate slot registrations, so the state lives here
     * instead of inside either component.
     */
    /** Bottom-left shell bar that reports an SSH-launched, ephemeral Host. */
    function makeSessionBar() {
      return function SessionBar(props) {
        const t = typeof props?.t === 'function' ? props.t : (key) => key
        const [session, setSession] = React.useState(null)
        const [open, setOpen] = React.useState(false)
        const [copied, setCopied] = React.useState(false)
        const [detaching, setDetaching] = React.useState(false)
        const [error, setError] = React.useState('')
        React.useEffect(() => {
          let live = true
          const load = async () => {
            try {
              const response = await fetch('/remote-dsh/api/session', { headers: { accept: 'application/json' } })
              if (response.ok !== true) {
                if (live) setSession(null)
                return
              }
              const data = await response.json().catch(() => null)
              if (live && data !== null && data.ok === true && data.session !== null && typeof data.session === 'object') {
                setSession(data.session)
              }
            } catch {
              if (live) setSession(null)
            }
          }
          void load()
          const timer = window.setInterval(() => { void load() }, detaching ? 2_000 : 60_000)
          return () => {
            live = false
            window.clearInterval(timer)
          }
        }, [detaching])
        if (session === null || session.launchedThroughSsh !== true) return null
        const persistent = session.persistent === true
        const transport = session.systemd === true ? 'systemd' : session.tmux === true ? 'tmux' : t('sessionDetachedLabel')
        const copyCommand = () => {
          void navigator.clipboard?.writeText(String(session.detachCommand ?? '')).then(() => {
            setCopied(true)
            window.setTimeout(() => { setCopied(false) }, 1_500)
          }).catch(() => {})
        }
        const detachNow = async () => {
          setError('')
          setDetaching(true)
          try {
            const response = await fetch('/remote-dsh/api/detach', {
              method: 'POST',
              headers: { 'content-type': 'application/json', accept: 'application/json' },
              body: JSON.stringify({ confirm: true }),
            })
            const data = await response.json().catch(() => null)
            if (response.ok !== true || data === null || data.ok !== true) {
              throw new Error(String(data?.error ?? `HTTP ${String(response.status)}`))
            }
            setOpen(false)
            window.setTimeout(() => {
              window.location.replace('/')
            }, 6_000)
          } catch (caught) {
            setDetaching(false)
            setError(t('sessionDetachError', { error: String(caught?.message ?? caught) }))
          }
        }
        const details = () => {
          setOpen((value) => value !== true)
        }
        return h('div', { style: styles.sessionWrap },
          open ? h('div', { style: styles.sessionPanel },
            h('p', { style: styles.sessionHint }, persistent
              ? t('sessionPersistentHint', {
                pid: String(session.pid),
                port: String(session.port ?? ''),
                started: new Date(Number(session.startedAt) || Date.now()).toLocaleString(),
              })
              : t('sessionDetachConfirm')),
            !persistent ? h('p', { style: styles.sessionCommand }, String(session.detachCommand ?? '')) : null,
            !persistent ? h('div', { style: styles.actions },
              h('button', {
                type: 'button', style: styles.sessionAction,
                onClick: () => { setOpen(false) },
              }, t('cancel')),
              h('button', {
                type: 'button', style: styles.sessionAction,
                disabled: detaching,
                onClick: () => { void detachNow() },
              }, detaching ? t('sessionDetaching') : t('sessionDetachNow')),
              h('button', {
                type: 'button', style: styles.sessionAction,
                onClick: () => { copyCommand() },
              }, copied ? t('sessionCopied') : t('sessionCopy'))) : null,
            error !== '' ? h('p', { style: styles.sessionError, role: 'alert' }, error) : null) : null,
          h('div', { style: styles.sessionBar },
            h('span', {
              style: { ...styles.sessionDot, background: persistent ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-warn-primary)' },
              'aria-hidden': 'true',
            }),
            h('span', { style: styles.sessionText }, persistent
              ? t('sessionDetachedMessage')
              : t('sessionEphemeral')),
            persistent
              ? h('button', {
                type: 'button', style: styles.sessionAction,
                onClick: () => { window.location.replace('/') },
              }, t('sessionReattach'))
              : null,
            h('button', {
              type: 'button', style: styles.sessionAction,
              onClick: () => { details() },
            }, persistent ? t('sessionDetails') : t('sessionDetach'))))
      }
    }

    function createLauncher() {
      const listeners = new Set()
      return {
        open: false,
        set(next) {
          if (this.open === next) return
          this.open = next
          for (const listener of [...listeners]) listener()
        },
        subscribe(listener) {
          listeners.add(listener)
          return () => {
            listeners.delete(listener)
          }
        },
      }
    }

    /** Subscribe one component to the launcher flag. */
    function useLauncherOpen(launcher) {
      const [open, setOpen] = React.useState(launcher.open)
      React.useEffect(() => launcher.subscribe(() => {
        setOpen(launcher.open)
      }), [launcher])
      return open
    }

    /** The sidebar-foot action beside Settings. */
    function makeFooterAction(launcher) {
      return function RemoteDshFooterAction(props) {
        const t = typeof props?.t === 'function' ? props.t : (key) => key
        return [
          h('style', { key: 'remote-dsh-footer-style' },
            '.dsh-remote-hosts-footer{display:inline-flex;align-items:center;justify-content:center;'
            + 'width:32px;height:32px;border-radius:8px;border:1px solid transparent;background:transparent;'
            + 'color:var(--dsw-alias-label-secondary);cursor:pointer}'
            + '.dsh-remote-hosts-footer:hover{background:var(--dsw-alias-interactive-bg-hover);'
            + 'color:var(--dsw-alias-label-primary)}'
            + '.dsh-remote-hosts-footer:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);'
            + 'outline-offset:1px}'),
          h('button', {
            key: 'remote-dsh-footer-button',
            type: 'button',
            className: 'dsh-remote-hosts-footer',
            title: t('footerActionLabel'),
            'aria-label': t('footerActionLabel'),
            onClick: () => {
              launcher.set(true)
            },
          }, h('span', { 'aria-hidden': 'true', style: styles.footerGlyph }, 'SSH')),
        ]
      }
    }

    /** The composer-dock chip that opens the dialog. */
    function makeDialog(launcher) {
      return function RemoteDshDialog(props) {
        const t = typeof props?.t === 'function' ? props.t : (key) => key
        const open = useLauncherOpen(launcher)
        const panelRef = React.useRef(null)
        const previousFocusRef = React.useRef(null)
        React.useEffect(() => {
          if (!open) return undefined
          previousFocusRef.current = document.activeElement
          const focusableSelector = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
          const onKeyDown = (event) => {
            if (event.key === 'Escape') {
              launcher.set(false)
              return
            }
            if (event.key !== 'Tab' || panelRef.current === null) return
            const focusable = panelRef.current.querySelectorAll(focusableSelector)
            if (focusable.length === 0) return
            const first = focusable[0]
            const last = focusable[focusable.length - 1]
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault()
              last.focus()
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault()
              first.focus()
            }
          }
          window.addEventListener('keydown', onKeyDown)
          const timer = window.setTimeout(() => {
            if (panelRef.current !== null && typeof panelRef.current.focus === 'function') panelRef.current.focus()
          }, 0)
          return () => {
            window.removeEventListener('keydown', onKeyDown)
            window.clearTimeout(timer)
            const previous = previousFocusRef.current
            if (previous !== null && typeof previous.focus === 'function') {
              try {
                previous.focus()
              } catch {
                // The element that opened the dialog is gone.
              }
            }
          }
        }, [open])
        if (!open) return null
        return h('div', {
          style: styles.backdrop,
          onMouseDown: (event) => {
            if (event.target === event.currentTarget) launcher.set(false)
          },
        }, h('div', {
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('title'),
          tabIndex: -1,
          ref: panelRef,
          style: styles.dialog,
        },
        h('div', { style: styles.dialogHead },
          h('button', {
            type: 'button',
            style: styles.dialogClose,
            'aria-label': t('close'),
            onClick: () => {
              launcher.set(false)
            },
          }, '✕')),
        h('div', { style: styles.dialogBody }, h(RemoteDshPage, { t, idPrefix: 'remote-dsh-dialog' }))))
      }
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en: EN, zh: ZH }), 'remote-dsh: dictionaries')
        const t = ctx.locale.bind(NS)
        const launcher = createLauncher()
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'remote-dsh',
          order: 60,
          label: () => t('title'),
          locale: NS,
        }, RemoteDshPage))
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action',
          id: 'remote-dsh-launcher',
          order: 40,
          locale: NS,
        }, makeFooterAction(launcher)))
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'remote-dsh-launcher',
          order: 30,
          locale: NS,
        }, makeDialog(launcher)))
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'remote-dsh-session',
          order: 32,
          locale: NS,
        }, makeSessionBar()))
      },
    }
  },
})
